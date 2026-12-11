import fs from 'node:fs/promises';
import path from 'node:path';
import { config, liveConfigured } from '../config.js';
import { ApiError, notFound, stale } from '../errors.js';
import { renderHistory } from '../history.js';
import { hasRecordingsSync } from '../ai/recordings.js';
import type { CheckFile } from '../checks/runner.js';
import type { HistoryEntry, ProjectKind, Requirement, RevisionRecord, Snapshot, SourceFile } from '../types.js';
import { fingerprint, nowIso, randomId, readJson, readTree, renameRetry, withLock, writeJson, writeTree, writeFileAtomic } from '../util.js';
import { dependencyKey, ensureDependencies } from './deps.js';
import { evaluate } from './evaluate.js';
import { classify, filterInput } from './paths.js';
import { MASK, maskSecrets } from '../analysis/frameworks/secrets.js';

export interface ProjectMeta {
  projectId: string;
  displayName: string;
  projectKind: ProjectKind;
  createdAt: string;
}

interface Manifest {
  activeRevision: string | null;
  counter: number;
}

export interface RecoveryRecord {
  requestId: string;
  payloadHash: string;
  proposalId: string;
  baseRevision: string;
  targetFingerprint: string;
  writes: { path: string; before: string | null; after: string | null }[];
  suiteAdds: SourceFile[];
  requirements?: Requirement[];
  entry: Omit<HistoryEntry, 'toRevision' | 'at'>;
}

export interface Receipt {
  requestId: string;
  payloadHash: string;
  proposalId: string;
  baseRevision: string;
  committedRevision: string;
  at: string;
}

export const SAMPLE_ID = 'shop';

const SAMPLE_REQUIREMENTS: Omit<Requirement, 'revision' | 'at'>[] = [
  { id: 'req-1', kind: 'requirement', origin: 'sample', text: 'Signing in with a valid email and password returns a session token; invalid credentials are rejected with AuthError.' },
  { id: 'req-2', kind: 'requirement', origin: 'sample', text: 'Sessions expire 30 minutes after login; expired or unknown tokens must be rejected by every module that calls requireUser.' },
  { id: 'req-3', kind: 'decision', origin: 'sample', text: 'Cart, Payment and User Profile authenticate through Authentication.requireUser instead of reading sessions directly.' },
];

const pDir = (id: string) => path.join(config.dataDir, 'projects', id);
const revDir = (id: string, rev: string) => path.join(pDir(id), 'revisions', rev);
export const workingDir = (id: string) => path.join(pDir(id), 'working');
const suiteDir = (id: string) => path.join(pDir(id), 'suite');
export const projectDir = pDir;

const diffPaths = (a: SourceFile[], b: SourceFile[]) => {
  const am = new Map(a.map((f) => [f.path, f.content]));
  const bm = new Map(b.map((f) => [f.path, f.content]));
  const out = new Set<string>();
  for (const [p, c] of bm) if (am.get(p) !== c) out.add(p);
  for (const p of am.keys()) if (!bm.has(p)) out.add(p);
  return [...out].sort();
};

export class Projects {
  private cache = new Map<string, Snapshot>();
  private metas = new Map<string, ProjectMeta>();

  async init() {
    await fs.mkdir(path.join(config.dataDir, 'projects'), { recursive: true });
    // Leftovers of removals that could not finish (for example a file locked on Windows).
    for (const d of await fs.readdir(path.join(config.dataDir, 'tmp')).catch(() => [] as string[])) {
      if (d.startsWith('removed-')) await fs.rm(path.join(config.dataDir, 'tmp', d), { recursive: true, force: true }).catch(() => undefined);
    }
    for (const id of await fs.readdir(path.join(config.dataDir, 'projects'))) {
      const meta = await readJson<ProjectMeta>(path.join(pDir(id), 'project.json'));
      if (!meta) continue;
      this.metas.set(id, meta);
      await this.cleanStaging(id);
      await this.recover(id);
      const m = await this.manifest(id);
      if (!m.activeRevision) {
        if (meta.projectKind === 'sample') await this.resetSample(true);
        continue;
      }
      if (meta.projectKind === 'sample') {
        const snap = await this.active(id);
        const files = await this.workingSources(id);
        if (fingerprint(files) !== snap.sourceFingerprint) await this.publishObservedEdit(id, files);
      }
    }
    if (!this.metas.has(SAMPLE_ID)) await this.resetSample(true);
  }

  /** Projects with their active revision; snapshots that are not loaded yet are read from their manifest. */
  async list() {
    return Promise.all([...this.metas.values()].map(async (m) => ({ ...m, activeRevision: this.cache.get(m.projectId)?.revision ?? (await this.manifest(m.projectId)).activeRevision })));
  }

  /**
   * Removes an imported project and everything CodeGraph keeps for it: revisions, the managed copy,
   * options, proposals, receipts and generated checks. The user's own folder is never touched, and
   * the shared npm install cache stays (other projects may use it). The bundled sample can only be reset.
   */
  async remove(id: string): Promise<void> {
    if (this.meta(id).projectKind === 'sample') throw new ApiError(409, 'SAMPLE_PROJECT', 'The bundled Shop sample cannot be removed. Use Reset exercise to restore it.', null);
    await withLock(id, async () => {
      const meta = this.meta(id); // a second removal that waited for the lock gets 404
      const snap = this.cache.get(id);
      // Hidden first, so requests that arrive meanwhile get 404 instead of reading a folder that is moving.
      this.metas.delete(id);
      this.cache.delete(id);
      // Moved aside in one step, so a half-deleted folder can never be loaded as a project after a restart.
      const trash = path.join(config.dataDir, 'tmp', `removed-${id}-${Date.now()}`);
      try {
        await fs.mkdir(path.dirname(trash), { recursive: true });
        await renameRetry(pDir(id), trash);
      } catch (e: any) {
        // Nothing was moved or deleted: the project stays as it was.
        this.metas.set(id, meta);
        if (snap) this.cache.set(id, snap);
        throw new ApiError(409, 'PROJECT_BUSY', `CodeGraph could not remove ${meta.displayName}: ${e?.code ?? 'error'} while moving its data folder. Close programs that use files in ${pDir(id)} and try again.`, null);
      }
      await fs.rm(trash, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }).catch(() => undefined);
    });
  }

  meta(id: string): ProjectMeta {
    const m = this.metas.get(id);
    if (!m) throw notFound(`Project ${id}`);
    return m;
  }

  private async manifest(id: string): Promise<Manifest> {
    return (await readJson<Manifest>(path.join(pDir(id), 'manifest.json'))) ?? { activeRevision: null, counter: 0 };
  }

  private async cleanStaging(id: string) {
    const dir = path.join(pDir(id), 'revisions');
    for (const d of await fs.readdir(dir).catch(() => [] as string[])) if (d.endsWith('.staging')) await fs.rm(path.join(dir, d), { recursive: true, force: true });
  }

  async active(id: string): Promise<Snapshot> {
    this.meta(id);
    const cached = this.cache.get(id);
    if (cached) return cached;
    const m = await this.manifest(id);
    if (!m.activeRevision) throw notFound(`Active revision of ${id}`);
    const s = await this.snapshotAt(id, m.activeRevision);
    this.cache.set(id, s);
    return s;
  }

  async snapshotAt(id: string, rev: string): Promise<Snapshot> {
    const s = await readJson<Snapshot>(path.join(revDir(id, rev), 'snapshot.json'));
    if (!s) throw notFound(`Revision ${rev}`);
    return s;
  }

  async record(id: string, rev: string): Promise<RevisionRecord> {
    const r = await readJson<RevisionRecord>(path.join(revDir(id, rev), 'record.json'));
    if (!r) throw notFound(`Revision ${rev}`);
    return r;
  }

  async historyMarkdown(id: string, rev: string): Promise<string> {
    try {
      return await fs.readFile(path.join(revDir(id, rev), 'history.md'), 'utf8');
    } catch {
      const s = await this.snapshotAt(id, rev);
      const md = renderHistory(s, await this.record(id, rev));
      await writeFileAtomic(path.join(revDir(id, rev), 'history.md'), md);
      return md;
    }
  }

  decorate(s: Snapshot): Snapshot {
    const recorded = hasRecordingsSync(s.sourceFingerprint);
    const ai = liveConfigured() || recorded;
    // Builder generates and validates TypeScript; until it supports more languages it needs a TypeScript module.
    const buildable = ai && s.nodes.some((n) => n.kind === 'module' && (n.detail?.language ?? 'typescript') === 'typescript');
    return {
      ...s,
      ai: { mode: config.ai.mode, liveConfigured: liveConfigured(), recordedAvailable: recorded },
      capabilities: { analyze: true, navigate: true, explore: ai, suggest: buildable, preview: buildable, apply: true, reset: s.projectKind === 'sample', createModule: buildable },
    };
  }

  async workingSources(id: string): Promise<SourceFile[]> {
    const all = await readTree(workingDir(id));
    return all
      .map((f) => ({ path: f.path, content: f.content.replace(/\r\n/g, '\n') }))
      .filter((f) => classify(f.path) === 'accept')
      .sort((a, b) => (a.path < b.path ? -1 : 1));
  }

  async suite(id: string): Promise<CheckFile[]> {
    const files = await readTree(suiteDir(id));
    return files.map((f) => ({ path: `__checks__/${f.path}`, content: f.content, origin: f.path.startsWith('baseline/') ? 'sample-suite' : 'generated' }));
  }

  private async replaceWorking(id: string, files: SourceFile[]) {
    const dir = workingDir(id);
    for (const f of await readTree(dir).catch(() => [] as SourceFile[])) {
      if (f.path.startsWith('brain/')) continue;
      await fs.rm(path.join(dir, ...f.path.split('/')), { force: true });
    }
    await writeTree(dir, files);
  }

  async publish(
    id: string,
    copy: SourceFile[],
    entry: Omit<HistoryEntry, 'toRevision' | 'at' | 'fromRevision'>,
    opts: { force?: boolean; requirements?: Requirement[]; resetHistory?: boolean; skipped?: { path: string; reason: string }[]; masked?: { path: string; count: number }[] } = {},
  ): Promise<Snapshot> {
    const meta = this.meta(id);
    const m = await this.manifest(id);
    const prev = m.activeRevision ? await this.active(id) : null;
    const fp = fingerprint(copy);
    if (!opts.force && prev && prev.sourceFingerprint === fp) return prev;
    // Values written after import (by Builder or an outside edit) are masked here too, so the snapshot, the code
    // viewer and AI prompts never carry them. The fingerprint stays that of the managed copy.
    const masking = copy.map((f) => ({ f, m: maskSecrets(f.path, f.content) }));
    const files = masking.map(({ f, m }) => (m.masked ? { ...f, content: m.content } : f));
    const maskedNow = [...(opts.masked ?? []), ...masking.filter((x) => x.m.masked).map((x) => ({ path: x.f.path, count: x.m.masked }))];
    const rev = `r${m.counter + 1}`;
    const tmpDir = path.join(config.dataDir, 'tmp', `${id}-${rev}-${Date.now()}`);
    // The project's npm packages are installed (or reused) first, so the analysis sees what the real project sees.
    const deps = await ensureDependencies(files);
    const ev = await evaluate(meta.displayName, files, await this.suite(id), tmpDir, deps.roots);
    fs.rm(tmpDir, { recursive: true, force: true }).catch(() => undefined);
    const coverage = { ...ev.analysis.coverage, notes: [...ev.analysis.coverage.notes, ...deps.notes], reasons: [...ev.analysis.coverage.reasons, ...deps.reasons] };
    if (deps.reasons.length) coverage.status = 'partial';
    if (opts.skipped?.length) {
      const by = (r: string) => opts.skipped!.filter((s) => s.reason === r).length;
      coverage.notes = [...coverage.notes, `Skipped ${opts.skipped.length} file(s): ${by('excluded')} in excluded folders, ${by('secret')} secret-like, ${by('unsupported')} unsupported types.`];
    }
    // The stored copy keeps its masked values, so a later re-analysis from it repeats the note.
    const maskNote = maskedNow.length
      ? `Secrets masked before analysis: ${maskedNow.reduce((n, m) => n + m.count, 0)} value(s) in ${maskedNow.length} file(s) (${maskedNow.slice(0, 3).map((m) => m.path).join(', ')}${maskedNow.length > 3 ? ', …' : ''}). Keys and lines stay visible; values show as ${MASK}.`
      : opts.masked
        ? null
        : (prev?.coverage.notes.find((n) => n.startsWith('Secrets masked before analysis')) ?? null);
    if (maskNote) coverage.notes = [...coverage.notes, maskNote];
    const snapshot: Snapshot = {
      schemaVersion: 1,
      projectId: id,
      displayName: meta.displayName,
      revision: rev,
      sourceFingerprint: fp,
      publishedAt: nowIso(),
      projectKind: meta.projectKind,
      nodes: ev.analysis.nodes,
      edges: ev.analysis.edges,
      flowEdges: ev.analysis.flowEdges,
      dataFlows: ev.analysis.dataFlows,
      files,
      diagnostics: ev.diagnostics,
      buildStatus: ev.buildStatus,
      checks: ev.checks,
      health: ev.health,
      historyPath: 'brain/history.md',
      coverage,
      capabilities: { analyze: true, navigate: true, explore: false, suggest: false, preview: false, apply: true, reset: false, createModule: false },
      ai: { mode: config.ai.mode, liveConfigured: false, recordedAvailable: false },
      dependencies: deps.summary,
      languages: ev.analysis.languages,
      frameworks: ev.analysis.frameworks,
      links: ev.analysis.links,
    };
    const prevRecord = prev ? await this.record(id, prev.revision) : null;
    const changed = prev ? diffPaths(prev.files, files) : [];
    const labels = new Map(snapshot.nodes.filter((n) => n.kind === 'module').map((n) => [n.detail?.path, n.label]));
    const prevLabels = new Map((prev?.nodes ?? []).filter((n) => n.kind === 'module').map((n) => [n.detail?.path, n.label]));
    const full: HistoryEntry = {
      ...entry,
      at: snapshot.publishedAt,
      fromRevision: prev?.revision ?? null,
      toRevision: rev,
      changedPaths: entry.changedPaths.length ? entry.changedPaths : changed,
      changedModules: entry.changedModules.length
        ? entry.changedModules
        : [...new Set((entry.changedPaths.length ? entry.changedPaths : changed).map((p) => labels.get(p) ?? prevLabels.get(p)).filter((x): x is string => !!x))],
      checks: entry.checks.length ? entry.checks : ev.checks.map((c) => ({ name: c.name, status: c.status })),
    };
    const record: RevisionRecord = {
      revision: rev,
      parentRevision: prev?.revision ?? null,
      fingerprint: fp,
      publishedAt: snapshot.publishedAt,
      requirements: opts.requirements ?? prevRecord?.requirements ?? [],
      history: [...(opts.resetHistory ? [] : prevRecord?.history ?? []), full],
    };
    const md = renderHistory(snapshot, record);
    const stage = path.join(pDir(id), 'revisions', `${rev}.staging`);
    await fs.rm(stage, { recursive: true, force: true });
    await fs.mkdir(stage, { recursive: true });
    await fs.writeFile(path.join(stage, 'snapshot.json'), JSON.stringify(snapshot), 'utf8');
    await fs.writeFile(path.join(stage, 'record.json'), JSON.stringify(record, null, 2), 'utf8');
    await fs.writeFile(path.join(stage, 'history.md'), md, 'utf8');
    await renameRetry(stage, revDir(id, rev));
    await writeJson(path.join(pDir(id), 'manifest.json'), { activeRevision: rev, counter: m.counter + 1 } satisfies Manifest);
    this.cache.set(id, snapshot);
    await writeFileAtomic(path.join(workingDir(id), 'brain', 'history.md'), md).catch(() => undefined);
    return snapshot;
  }

  /**
   * True when analyzing these files with the npm packages they declare would differ from `cur`:
   * the snapshot predates installs, the dependency lists changed, or a failed install now succeeds.
   */
  private async dependenciesImproved(cur: Snapshot, files: SourceFile[]): Promise<boolean> {
    const want = dependencyKey(files);
    if (!want.includes('=')) return false;
    const have = cur.dependencies;
    if (!have || have.key !== want) return true;
    if (have.status !== 'failed' && have.status !== 'partial') return false;
    const now = await ensureDependencies(files);
    return now.roots.length > have.roots.length;
  }

  private publishReanalysis(id: string, files: SourceFile[]) {
    return this.publish(id, files, { kind: 'observed-edit', summary: "No source changes; re-analyzed with the project's npm dependencies installed", changedPaths: [], changedModules: [], checks: [] }, { force: true });
  }

  private publishObservedEdit(id: string, files: SourceFile[]) {
    return this.publish(id, files, { kind: 'observed-edit', summary: 'Observed source edit outside Builder', changedPaths: [], changedModules: [], checks: [] });
  }

  async importProject(displayName: string, input: { path: string; content: string }[], stripRootFolder: boolean): Promise<Snapshot> {
    const { files, skipped, masked } = filterInput(input, stripRootFolder);
    const id = randomId('p');
    const meta: ProjectMeta = { projectId: id, displayName: displayName || 'Imported project', projectKind: 'imported', createdAt: nowIso() };
    await fs.mkdir(pDir(id), { recursive: true });
    await writeJson(path.join(pDir(id), 'project.json'), meta);
    this.metas.set(id, meta);
    return withLock(id, async () => {
      await this.replaceWorking(id, files);
      return this.publish(id, files, { kind: 'import', summary: `Imported ${files.length} file(s) from "${meta.displayName}"`, changedPaths: [], changedModules: [], checks: [] }, { skipped, masked, force: true });
    });
  }

  async refresh(id: string, revision: string, input?: { path: string; content: string }[], stripRootFolder = false): Promise<{ snapshot: Snapshot; changed: boolean }> {
    const meta = this.meta(id);
    return withLock(id, async () => {
      const cur = await this.active(id);
      if (revision !== cur.revision) throw stale(`You are viewing ${revision} but the active revision is ${cur.revision}. Reload the snapshot.`, cur.revision);
      let files: SourceFile[];
      let skipped: { path: string; reason: string }[] | undefined;
      let masked: { path: string; count: number }[] | undefined;
      if (meta.projectKind === 'imported' && input) {
        ({ files, skipped, masked } = filterInput(input, stripRootFolder));
      } else {
        // Without a reselected folder an imported project is re-analyzed from CodeGraph's managed copy,
        // for example to pick up its npm packages; the user's own folder is never read from here.
        files = await this.workingSources(id);
      }
      if (fingerprint(files) === cur.sourceFingerprint) {
        if (!(await this.dependenciesImproved(cur, files))) return { snapshot: cur, changed: false };
        return { snapshot: await this.publishReanalysis(id, files), changed: true };
      }
      if (meta.projectKind === 'imported' && input) await this.replaceWorking(id, files);
      const snapshot = await this.publish(id, files, { kind: 'observed-edit', summary: meta.projectKind === 'imported' ? 'Re-imported folder with changed sources' : 'Observed source edit outside Builder', changedPaths: [], changedModules: [], checks: [] }, { skipped, masked });
      return { snapshot, changed: true };
    });
  }

  async resetSample(initial = false, revision?: string): Promise<Snapshot> {
    const id = SAMPLE_ID;
    if (!this.metas.has(id)) {
      const meta: ProjectMeta = { projectId: id, displayName: 'Shop', projectKind: 'sample', createdAt: nowIso() };
      await fs.mkdir(pDir(id), { recursive: true });
      await writeJson(path.join(pDir(id), 'project.json'), meta);
      this.metas.set(id, meta);
    }
    return withLock(id, async () => {
      if (revision && !initial) {
        const cur = await this.active(id);
        if (cur.revision !== revision) throw stale(`Reset requested from ${revision} but the active revision is ${cur.revision}.`, cur.revision);
      }
      const files = (await readTree(config.sampleDir)).sort((a, b) => (a.path < b.path ? -1 : 1));
      await fs.rm(workingDir(id), { recursive: true, force: true });
      await writeTree(workingDir(id), files);
      await fs.rm(suiteDir(id), { recursive: true, force: true });
      const checks = await readTree(config.sampleChecksDir);
      await writeTree(suiteDir(id), checks.map((c) => ({ path: `baseline/${c.path}`, content: c.content })));
      const m = await this.manifest(id);
      const rev = `r${m.counter + 1}`;
      const requirements = SAMPLE_REQUIREMENTS.map((r) => ({ ...r, revision: rev, at: nowIso() }));
      await fs.rm(path.join(pDir(id), 'recovery.json'), { force: true });
      return this.publish(id, files, { kind: initial ? 'import' : 'reset', summary: initial ? 'Loaded the bundled Shop sample (healthy baseline)' : 'Reset to the healthy Shop baseline', changedPaths: [], changedModules: [], checks: [] }, { force: true, requirements, resetHistory: true });
    });
  }

  async addRequirement(id: string, revision: string, text: string, kind: 'requirement' | 'decision'): Promise<Snapshot> {
    return withLock(id, async () => {
      const cur = await this.active(id);
      if (revision !== cur.revision) throw stale(`The active revision is ${cur.revision}.`, cur.revision);
      const rec = await this.record(id, cur.revision);
      const req: Requirement = { id: `req-${rec.requirements.length + 1}-${Date.now().toString(36)}`, kind, text, origin: 'user', revision: `r${(await this.manifest(id)).counter + 1}`, at: nowIso() };
      return this.publish(id, cur.files, { kind: 'requirement', summary: `Recorded ${kind}: ${text}`, changedPaths: [], changedModules: [], checks: cur.checks.map((c) => ({ name: c.name, status: c.status })) }, { force: true, requirements: [...rec.requirements, req] });
    });
  }

  async ensureFresh(id: string, revision: string): Promise<{ snapshot: Snapshot; files: SourceFile[] }> {
    const cur = await this.active(id);
    if (revision !== cur.revision) throw stale(`You are viewing ${revision} but the active revision is ${cur.revision}.`, cur.revision);
    const files = await this.workingSources(id);
    if (fingerprint(files) !== cur.sourceFingerprint) {
      const s = await withLock(id, () => this.publishObservedEdit(id, files));
      throw stale('The source changed outside Builder. The analysis was refreshed; review a fresh preview.', s.revision);
    }
    if (await this.dependenciesImproved(cur, files)) {
      const s = await withLock(id, () => this.publishReanalysis(id, files));
      throw stale(`${s.revision} re-analyzed the project with its npm dependencies installed, so its findings changed. Review them and start again from ${s.revision}.`, s.revision);
    }
    return { snapshot: cur, files };
  }

  receiptPath(id: string, requestId: string) {
    return path.join(pDir(id), 'receipts', `${encodeURIComponent(requestId)}.json`);
  }

  async commitApply(id: string, rec: RecoveryRecord): Promise<{ snapshot: Snapshot; receipt: Receipt }> {
    return withLock(id, async () => {
      const cur = await this.active(id);
      if (cur.revision !== rec.baseRevision) throw stale(`The active revision changed to ${cur.revision}.`, cur.revision);
      const recoveryFile = path.join(pDir(id), 'recovery.json');
      await writeJson(recoveryFile, rec);
      const result = await this.finishApply(id, rec);
      await fs.rm(recoveryFile, { force: true });
      return result;
    });
  }

  private async finishApply(id: string, rec: RecoveryRecord, recovered = false) {
    const dir = workingDir(id);
    for (const w of rec.writes) {
      const target = path.join(dir, ...w.path.split('/'));
      if (w.after === null) await fs.rm(target, { force: true });
      else {
        await fs.mkdir(path.dirname(target), { recursive: true });
        await fs.writeFile(target, w.after, 'utf8');
      }
    }
    if (rec.suiteAdds.length) await writeTree(suiteDir(id), rec.suiteAdds.map((f) => ({ path: f.path.replace(/^__checks__\//, ''), content: f.content })));
    const files = await this.workingSources(id);
    if (fingerprint(files) !== rec.targetFingerprint) throw new ApiError(500, 'APPLY_VERIFY_FAILED', 'The written files do not match the tested candidate.');
    const cur = await this.active(id);
    const snapshot =
      cur.sourceFingerprint === rec.targetFingerprint && cur.revision !== rec.baseRevision
        ? cur
        : await this.publish(id, files, { ...rec.entry, summary: rec.entry.summary + (recovered ? ' (completed after restart)' : '') }, { force: true, requirements: rec.requirements?.map((r) => (r.revision ? r : { ...r, revision: `r${cur.revision.slice(1) === '' ? 1 : Number(cur.revision.slice(1)) + 1}` })) });
    const receipt: Receipt = { requestId: rec.requestId, payloadHash: rec.payloadHash, proposalId: rec.proposalId, baseRevision: rec.baseRevision, committedRevision: snapshot.revision, at: nowIso() };
    await writeJson(this.receiptPath(id, rec.requestId), receipt);
    return { snapshot, receipt };
  }

  private async recover(id: string) {
    const file = path.join(pDir(id), 'recovery.json');
    const rec = await readJson<RecoveryRecord>(file);
    if (!rec) return;
    const current = new Map((await this.workingSources(id)).map((f) => [f.path, f.content]));
    const conflict = rec.writes.some((w) => {
      const c = current.get(w.path) ?? null;
      return c !== w.before && c !== w.after;
    });
    if (!conflict) await this.finishApply(id, rec, true);
    else {
      this.cache.delete(id);
      await this.publish(id, await this.workingSources(id), { kind: 'recovery', summary: `Interrupted Apply of ${rec.proposalId} found external edits; they were preserved for review and the Apply was not completed.`, changedPaths: [], changedModules: [], checks: [] }, { force: true });
    }
    await fs.rm(file, { force: true });
  }
}
