import path from 'node:path';
import fs from 'node:fs/promises';
import { z } from 'zod';
import { createTwoFilesPatch } from 'diff';
import { aiCall } from '../ai/provider.js';
import { buildContext } from '../ai/context.js';
import { ApiError, invalid, notFound, stale } from '../errors.js';
import { moduleOf, reverseReach } from '../analysis/impact.js';
import { ensureDependencies } from '../project/deps.js';
import { evaluate, type Evaluation } from '../project/evaluate.js';
import { classify, normalizePath } from '../project/paths.js';
import { projectDir, type Projects } from '../project/projects.js';
import type { CheckFile } from '../checks/runner.js';
import type {
  ActivityEntry, BuilderOption, Check, Diagnostic, FileDiff, GraphChanges, GraphEdge, GraphNode, Preview, Requirement, Snapshot, SourceFile,
} from '../types.js';
import { fingerprint, nowIso, randomId, readJson, sha256, writeJson } from '../util.js';

const graphChangesSchema = z.object({
  nodes: z.array(z.object({
    id: z.string(), kind: z.enum(['module', 'function']), label: z.string(),
    parentId: z.string().optional(), path: z.string().optional(),
    change: z.enum(['added', 'modified', 'removed', 'existing']),
  })),
  edges: z.array(z.object({ fromId: z.string(), toId: z.string(), kind: z.enum(['calls', 'imports']), change: z.enum(['added', 'removed', 'existing']) })),
});

const optionsSchema = z.object({
  options: z.array(z.object({
    summary: z.string().min(3),
    rationale: z.string(),
    tradeoff: z.string(),
    files: z.array(z.object({ path: z.string(), change: z.enum(['create', 'modify', 'delete']) })).min(1),
    graphChanges: graphChangesSchema,
    suggestedChecks: z.array(z.string()),
  })).min(1).max(3),
});

const genSchema = z.object({
  plan: z.array(z.string()).min(1),
  edits: z.array(z.object({ path: z.string(), action: z.enum(['create', 'update', 'delete']), content: z.string() })).min(1),
  tests: z.array(z.object({ name: z.string(), content: z.string().min(20) })).min(1).max(4),
  notes: z.string(),
});
type Gen = z.infer<typeof genSchema>;

const PLAN_SYSTEM = `You are the planner of a graph-native AI builder for TypeScript projects.
You receive scoped architectural context: the selected module's line-numbered source, its callers and callees, neighbor interfaces, data flow, deterministic diagnostics with impact paths, and user requirements.
Propose concrete design options. Do NOT write code yet.
Rules:
- intent "repair": return exactly 2 options that both fix the SELECTED ISSUE: (1) the smallest local fix that keeps module boundaries, (2) an alternative that changes the architecture (for example extracting a new module that the host imports). They must differ in which files/modules change.
- intent "create-module": return 1 or 2 options. Each adds at least one NEW module (new file) and connects it to the host module, following the user's brief.
- Every option must preserve all REQUIREMENTS AND DECISIONS and keep existing callers working.
- files: every project-relative .ts path to create, modify or delete. New files go next to related code (e.g. src/<feature>/<name>.ts).
- graphChanges: list affected modules/functions. Reuse existing ids from the NODE INDEX for existing nodes. New nodes use id "new:<path>" for modules and "new:<path>#<functionName>" for functions, and must include path. Mark change as added, modified, removed or existing (existing = unchanged neighbor shown for context). Edges point caller -> callee (kind calls) and importer -> imported module (kind imports).
- suggestedChecks: 2-5 short behavior checks that would prove the option works and the requirements still hold.
- summary is one line (max 90 chars). rationale says why someone would choose it. tradeoff states the cost.
Return JSON only.`;

const GEN_SYSTEM = `You are the code generator of a graph-native AI builder for TypeScript projects. Implement ONLY the chosen option.
Rules:
1. TypeScript strict mode; the result must type-check with the project's tsconfig. Do not add npm packages. Do not use Node built-ins, network, filesystem, timers or randomness in production code unless the project already does.
2. Keep every existing exported function and type that other modules or the EXISTING BEHAVIOR CHECKS use, with the same signature AND the same behavior for existing inputs (same return values, same errors). Add new behavior through new functions or optional parameters with defaults; never make an existing flow require an extra step. Only a repair may change behavior, and only to satisfy the requirements.
2b. File contents are plain source text with real line breaks. Never escape newlines as \\n and never wrap content in markdown fences.
3. Follow the relative import style stated in PROJECT.
4. edits: "create" for new files, "update" with the COMPLETE new file content for modified files, "delete" to remove a file. Paths are project-relative (e.g. src/auth/otp.ts). Never edit __checks__/, brain/, package.json, tsconfig.json or codegraph.json.
5. tests: 1-3 test files proving the requested behavior AND the stated requirements. Each test file is saved as __checks__/generated/<name>.test.ts, so import project modules with paths starting with '../../' (for example '../../src/auth/auth'). Use only: import { test } from 'node:test'; import assert from 'node:assert/strict'. Tests must be deterministic and self-contained. Module state is shared inside one test file, so create fresh data in each test and do not rely on test order. Use only data that exists in the supplied source (e.g. seeded users) or that the test creates.
6. plan: 3-7 short public steps describing what you changed (no private reasoning). notes: one or two sentences for the reviewer.
Return JSON only.`;

const optionsDir = (id: string) => path.join(projectDir(id), 'options');
const proposalsDir = (id: string) => path.join(projectDir(id), 'proposals');

interface StoredOption {
  option: BuilderOption;
  createdAt: string;
}

interface StoredProposal {
  preview: Preview;
  option: BuilderOption;
  baseFingerprint: string;
  candidateFiles: SourceFile[];
  tests: SourceFile[];
  candidateNodes: GraphNode[];
  candidateEdges: GraphEdge[];
  prediction?: unknown;
  appliedRevision?: string;
}

const mapProposedId = (id: string, p?: string) => {
  if (!id.startsWith('new:')) return id;
  const rest = id.slice(4);
  if (rest.includes('#')) return `fn:${rest}`;
  return `module:${p ?? rest}`;
};

export class Builder {
  constructor(private projects: Projects) {}

  async options(id: string, b: { revision: string; moduleId: string; intent: 'repair' | 'create-module'; issueId?: string | null; brief: string }) {
    const { snapshot: s } = await this.projects.ensureFresh(id, b.revision);
    const byId = new Map(s.nodes.map((n) => [n.id, n]));
    const host = byId.get(b.moduleId);
    if (!host || host.kind !== 'module') throw invalid(`moduleId must be a module node of revision ${s.revision}.`, s.revision);
    let issue: Diagnostic | undefined;
    if (b.intent === 'repair') {
      if (!b.issueId) throw invalid('A repair request requires issueId.', s.revision);
      issue = s.diagnostics.find((d) => d.id === b.issueId);
      if (!issue) throw notFound(`Issue ${b.issueId}`, s.revision);
    }
    const rec = await this.projects.record(id, s.revision);
    const ctx = buildContext(s, rec, { nodeId: b.moduleId, issueId: b.issueId ?? null, fullSources: true });
    const paths = new Set(s.files.map((f) => f.path));
    const r = await aiCall({
      op: 'options',
      fingerprint: s.sourceFingerprint,
      target: `${b.moduleId}|${b.intent}|${b.issueId ?? ''}`,
      request: b.brief,
      system: PLAN_SYSTEM,
      user: `${ctx.text}\n\n## REQUEST\nintent: ${b.intent}\nhost module: ${b.moduleId} (${host.label})\n${issue ? `selected issue: ${issue.id} — ${issue.message}\n` : ''}user brief: ${b.brief || '(none)'}`,
      schema: optionsSchema,
      validate: (d) => {
        const p: string[] = [];
        if (b.intent === 'repair' && d.options.length !== 2) p.push('Return exactly 2 options for a repair.');
        d.options.forEach((o, i) => {
          for (const f of o.files) {
            let n: string;
            try {
              n = normalizePath(f.path);
            } catch {
              p.push(`options[${i}].files: invalid path ${f.path}`);
              continue;
            }
            if (!/\.(ts|tsx|mts|cts)$/.test(n)) p.push(`options[${i}].files: ${n} is not a TypeScript file`);
            if (f.change !== 'create' && !paths.has(n)) p.push(`options[${i}].files: ${n} does not exist; use change "create"`);
          }
          for (const n of o.graphChanges.nodes) if (!n.id.startsWith('new:') && !byId.has(n.id)) p.push(`options[${i}].graphChanges: unknown node id ${n.id}; new nodes must use the "new:" prefix`);
          if (b.intent === 'create-module' && !o.files.some((f) => f.change === 'create')) p.push(`options[${i}] must create at least one new module file`);
        });
        return p;
      },
    });
    const options: BuilderOption[] = r.data.options.map((o) => ({
      optionId: randomId('opt'),
      baseRevision: s.revision,
      intent: b.intent,
      moduleId: b.moduleId,
      issueId: b.issueId ?? null,
      brief: b.brief,
      summary: o.summary,
      rationale: o.rationale,
      tradeoff: o.tradeoff,
      affectedPaths: o.files.map((f) => normalizePath(f.path)),
      graphChanges: {
        nodes: o.graphChanges.nodes.map((n) => ({ id: n.id, kind: n.kind, label: n.label, parentId: n.parentId ?? (byId.get(n.id)?.parentId ?? null), ...(n.path ? { path: n.path } : {}), change: n.change })),
        edges: o.graphChanges.edges.filter((e) => (e.fromId.startsWith('new:') || byId.has(e.fromId)) && (e.toId.startsWith('new:') || byId.has(e.toId))),
      },
      suggestedChecks: o.suggestedChecks,
      origin: r.origin,
    }));
    this.projects.meta(id); // the project may have been removed while the model was answering
    for (const o of options) await writeJson(path.join(optionsDir(id), `${o.optionId}.json`), { option: o, createdAt: nowIso() } satisfies StoredOption);
    return {
      revision: s.revision,
      origin: r.origin,
      ...(r.recordedRequest ? { recordedBrief: r.recordedRequest, fallbackReason: r.fallbackReason } : {}),
      options,
      context: { moduleId: b.moduleId, neighborModuleIds: ctx.neighborModuleIds, requirements: rec.requirements.length, issueId: b.issueId ?? null },
    };
  }

  async preview(id: string, b: { revision: string; optionId: string }): Promise<Preview> {
    const stored = await readJson<StoredOption>(path.join(optionsDir(id), `${b.optionId}.json`));
    if (!stored) throw notFound(`Option ${b.optionId}`);
    const option = stored.option;
    const { snapshot: s, files } = await this.projects.ensureFresh(id, b.revision);
    if (option.baseRevision !== s.revision) throw stale(`Option ${option.optionId} was planned for ${option.baseRevision}; the active revision is ${s.revision}. Request new options.`, s.revision);
    const rec = await this.projects.record(id, s.revision);
    const ctx = buildContext(s, rec, { nodeId: option.moduleId, issueId: option.issueId, includeFiles: option.affectedPaths, fullSources: true });
    const activity: ActivityEntry[] = [];
    activity.push({ stage: 'context', status: 'completed', summary: `Assembled scoped context: host ${s.nodes.find((n) => n.id === option.moduleId)?.label}, ${ctx.neighborModuleIds.length} neighbor module(s), ${rec.requirements.length} requirement(s)${option.issueId ? ', selected issue evidence' : ''}.` });
    const existing = new Set(files.map((f) => f.path));
    const validateGen = (d: Gen) => {
      const p: string[] = [];
      for (const e of d.edits) {
        let n: string;
        try {
          n = normalizePath(e.path);
        } catch {
          p.push(`edits: invalid path ${e.path}`);
          continue;
        }
        if (classify(n) !== 'accept' || !/\.(ts|tsx|mts|cts)$/.test(n)) p.push(`edits: ${n} is not an editable TypeScript source`);
        if (/^(__checks__|brain)\//.test(n)) p.push(`edits: ${n} is reserved`);
        if (e.action !== 'create' && !existing.has(n)) p.push(`edits: ${n} does not exist; use action "create"`);
        if (e.action !== 'delete' && !e.content.trim()) p.push(`edits: ${n} has empty content`);
      }
      for (const t of d.tests) if (!/from ['"]\.\.\/\.\.\//.test(t.content)) p.push(`tests[${t.name}] must import project modules with '../../' paths`);
      return p;
    };
    const suite = await this.projects.suite(id);
    const touched = [s.nodes.find((n) => n.id === option.moduleId)?.detail?.path, ...option.affectedPaths]
      .filter((p): p is string => !!p)
      .map((p) => p.replace(/\.[cm]?tsx?$/, ''));
    let budget = 16000;
    const relevantChecks = suite.filter((f) => touched.some((p) => f.content.includes(p))).filter((f) => (budget -= f.content.length) >= 0);
    const checksText = relevantChecks.map((f) => `### ${f.path}\n${f.content}`).join('\n') || 'none';
    const user = `${ctx.text}\n\n## EXISTING BEHAVIOR CHECKS (backend-owned; they run against your candidate, must keep passing and cannot be edited)\n${checksText}\n\n## CHOSEN OPTION\nintent: ${option.intent}\nsummary: ${option.summary}\nrationale: ${option.rationale}\nfiles: ${option.affectedPaths.join(', ')}\nproposed graph changes: ${JSON.stringify(option.graphChanges)}\nsuggested checks: ${option.suggestedChecks.join(' | ')}\nuser brief: ${option.brief || '(none)'}`;
    const normalized = new Set<string>();
    const transform = (g: Gen) => normalizeGen(g, normalized);
    const gen = await aiCall({
      op: 'generate',
      fingerprint: s.sourceFingerprint,
      target: `${option.moduleId}|${option.intent}|${option.summary}`,
      request: option.summary,
      system: GEN_SYSTEM,
      user,
      schema: genSchema,
      transform,
      validate: validateGen,
    });
    activity[0].summary = activity[0].summary.replace(/\.$/, `, ${relevantChecks.length} existing check file(s).`);
    if (gen.origin === 'recorded') activity.push({ stage: 'generate', status: 'completed', summary: `Used the recorded example for this revision (labeled Recorded example). Reason: ${gen.fallbackReason ?? 'recorded mode'}` });
    for (const c of gen.corrections) activity.push({ stage: 'correct', status: 'completed', summary: `Rejected malformed model output and asked for a correction: ${c.slice(0, 200)}` });
    for (const step of gen.data.plan) activity.push({ stage: 'plan', status: 'planned', summary: step });
    const noteNormalized = () => {
      if (!normalized.size) return;
      activity.push({ stage: 'correct', status: 'completed', summary: `Restored real line breaks in ${normalized.size} file(s) the model returned with escaped newlines: ${[...normalized].join(', ')}.` });
      normalized.clear();
    };
    noteNormalized();
    const proposalId = randomId('prop');
    const workDir = path.join(proposalsDir(id), `${proposalId}-work`);
    let result = await this.runCandidate(s, files, gen.data, suite, proposalId, workDir, activity);
    for (let round = 1; round <= 2 && !result.passed && gen.origin === 'live'; round++) {
      const { lines, baselineFiles } = failureReport(result);
      const baselineSrc = suite.filter((f) => baselineFiles.has(f.path) && !relevantChecks.includes(f)).map((f) => `### ${f.path}\n${f.content}`).join('\n');
      try {
        const fix = await aiCall({
          op: 'generate-fix',
          fingerprint: s.sourceFingerprint,
          target: `${option.moduleId}|${option.summary}|${sha256(lines.join('\n')).slice(0, 12)}`,
          request: option.summary,
          system: GEN_SYSTEM,
          user: `${user}${baselineSrc ? `\n\n## FAILING BASELINE CHECK SOURCES\n${baselineSrc}` : ''}\n\n## YOUR PREVIOUS CANDIDATE\n${JSON.stringify({ edits: gen.data.edits, tests: gen.data.tests })}\n\n## VALIDATION FAILURES (observed)\n- ${lines.join('\n- ')}\n\nBASELINE checks are backend-owned, cannot be edited and encode existing behavior and requirements. If one fails, your production change broke existing behavior: restore it and make new behavior opt-in. Fix YOUR checks only if they contradict the requirements or the source. Return a corrected complete response.`,
          schema: genSchema,
          transform,
          validate: validateGen,
        });
        activity.push({ stage: 'correct', status: 'completed', summary: `Correction round ${round}: sent ${lines.length} distinct observed failure(s) back to the model and received a revised candidate.` });
        noteNormalized();
        gen.data = fix.data;
        result = await this.runCandidate(s, files, fix.data, suite, proposalId, workDir, activity);
      } catch (e: any) {
        activity.push({ stage: 'correct', status: 'failed', summary: `Correction round ${round} failed: ${e.message}` });
        break;
      }
    }
    fs.rm(workDir, { recursive: true, force: true }).catch(() => undefined);
    const prediction = option.intent === 'create-module'
      ? { question: `Before applying: which existing modules will reach the new module(s) through calls or imports?`, candidateModuleIds: s.nodes.filter((n) => n.kind === 'module').map((n) => n.id) }
      : null;
    const preview: Preview = {
      proposalId,
      optionId: option.optionId,
      baseRevision: s.revision,
      candidateDigest: result.digest,
      diff: result.fileDiffs.map((f) => f.patch).join('\n'),
      files: result.fileDiffs,
      tests: result.tests.map((t) => ({ path: t.path, content: t.content })),
      proposedGraphChanges: option.graphChanges,
      actualGraphChanges: result.actual,
      discrepancies: compareProposal(option, result.actual, result.fileDiffs.map((f) => f.path)),
      candidateDiagnostics: result.ev.diagnostics,
      checks: result.checks,
      activity,
      canApply: result.passed,
      blockedReasons: result.blocked,
      prediction,
      origin: gen.origin,
      status: 'ready',
    };
    const stored2: StoredProposal = {
      preview, option, baseFingerprint: s.sourceFingerprint, candidateFiles: result.candidate, tests: result.tests,
      candidateNodes: result.ev.analysis.nodes, candidateEdges: result.ev.analysis.edges,
    };
    this.projects.meta(id); // the project may have been removed while the candidate was built
    await writeJson(path.join(proposalsDir(id), `${proposalId}.json`), stored2);
    return preview;
  }

  private async runCandidate(s: Snapshot, files: SourceFile[], gen: Gen, suite: CheckFile[], proposalId: string, workDir: string, activity: ActivityEntry[]) {
    const map = new Map(files.map((f) => [f.path, f.content]));
    for (const e of gen.edits) {
      const p = normalizePath(e.path);
      if (e.action === 'delete') map.delete(p);
      else map.set(p, e.content.replace(/\r\n/g, '\n'));
    }
    const candidate = [...map.entries()].map(([p, c]) => ({ path: p, content: c })).sort((a, b) => (a.path < b.path ? -1 : 1));
    const used = new Set<string>();
    const tests: CheckFile[] = gen.tests.map((t, i) => {
      let slug = t.name.toLowerCase().replace(/\.test\.ts$|\.ts$/g, '').replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 40) || `check-${i + 1}`;
      while (used.has(slug)) slug += `-${i + 1}`;
      used.add(slug);
      return { path: `__checks__/generated/${proposalId}-${slug}.test.ts`, content: t.content.replace(/\r\n/g, '\n'), origin: 'generated' };
    });
    const changed = gen.edits.map((e) => normalizePath(e.path));
    activity.push({ stage: 'generate', status: 'completed', summary: `Model produced ${gen.edits.length} file edit(s) and ${tests.length} test file(s).`, fileRef: changed[0] });
    const deps = await ensureDependencies(candidate);
    const ev = await evaluate(s.displayName, candidate, [...suite, ...tests], workDir, deps.roots);
    const key = (d: Diagnostic) => `${d.rule}|${d.span?.path ?? ''}|${d.message}`;
    const baseKeys = new Set(s.diagnostics.map(key));
    const newErrors = ev.diagnostics.filter((d) => d.severity === 'error' && !d.coverageLimit && d.rule !== 'behavior-check-failed' && !baseKeys.has(key(d)));
    const compile = ev.checks.find((c) => c.kind === 'compile')!;
    activity.push({ stage: 'validate', status: newErrors.length ? 'failed' : 'completed', summary: newErrors.length ? `Type check found ${newErrors.length} new error(s): ${newErrors[0].message.split('\n')[0]}` : `Type check: ${compile.detail}.`, checkRef: compile.id });
    const behavior = ev.checks.filter((c) => c.kind === 'behavior');
    for (const c of behavior) activity.push({ stage: 'validate', status: c.status === 'passed' ? 'completed' : 'failed', summary: `${c.origin === 'generated' ? 'Generated' : 'Baseline'} check "${c.name}": ${c.status}${c.status !== 'passed' ? ` — ${c.detail.split('\n')[0].slice(0, 160)}` : ''}`, checkRef: c.id, fileRef: c.file });
    const actual = graphDiff(s.nodes, s.edges, ev.analysis.nodes, ev.analysis.edges);
    const blocked: string[] = [];
    if (newErrors.length) blocked.push(`Candidate introduces ${newErrors.length} new compile error(s).`);
    const failed = behavior.filter((c) => c.status === 'failed');
    if (failed.length) blocked.push(`${failed.length} behavior check(s) failed.`);
    const genPassed = behavior.filter((c) => c.origin === 'generated' && c.status === 'passed');
    if (!genPassed.length) blocked.push('No generated behavior check ran and passed.');
    const skipped = behavior.filter((c) => c.status === 'skipped');
    if (skipped.length) blocked.push(`${skipped.length} check file(s) were skipped because of compile errors.`);
    const fileDiffs = diffFiles(files, candidate);
    activity.push({ stage: 'analyze', status: 'completed', summary: `Candidate graph: ${countChanges(actual)}.` });
    return { candidate, tests, ev, newErrors, checks: ev.checks, actual, blocked, passed: blocked.length === 0, fileDiffs, digest: sha256(`${fingerprint(candidate)}|${fingerprint(tests)}`) };
  }

  async getProposal(id: string, proposalId: string): Promise<StoredProposal> {
    this.projects.meta(id);
    const p = await readJson<StoredProposal>(path.join(proposalsDir(id), `${proposalId}.json`));
    if (!p) throw notFound(`Proposal ${proposalId}`);
    return p;
  }

  async discard(id: string, proposalId: string) {
    const p = await this.getProposal(id, proposalId);
    if (p.preview.status === 'applied') throw new ApiError(409, 'ALREADY_APPLIED', 'An applied proposal cannot be discarded.', p.appliedRevision ?? null);
    p.preview.status = 'discarded';
    await writeJson(path.join(proposalsDir(id), `${proposalId}.json`), p);
    return { proposalId, status: 'discarded' };
  }

  async apply(id: string, b: { revision: string; proposalId: string; candidateDigest: string; requestId: string }) {
    const payloadHash = sha256(JSON.stringify({ revision: b.revision, proposalId: b.proposalId, candidateDigest: b.candidateDigest }));
    const prior = await readJson<{ payloadHash: string; committedRevision: string; proposalId: string }>(this.projects.receiptPath(id, b.requestId));
    if (prior) {
      if (prior.payloadHash !== payloadHash) throw new ApiError(409, 'REQUEST_CONFLICT', `requestId ${b.requestId} was already used for a different Apply.`, prior.committedRevision);
      const snap = await this.projects.snapshotAt(id, prior.committedRevision);
      return { replayed: true, proposalId: prior.proposalId, committedRevision: prior.committedRevision, receipt: prior, snapshot: this.projects.decorate(snap) };
    }
    const p = await this.getProposal(id, b.proposalId);
    if (p.preview.status === 'applied') throw new ApiError(409, 'ALREADY_APPLIED', `Proposal ${b.proposalId} was already applied as ${p.appliedRevision}.`, p.appliedRevision ?? null);
    if (p.preview.status === 'discarded') throw new ApiError(422, 'BLOCKED_APPROVAL', 'The proposal was discarded.', b.revision);
    if (p.preview.baseRevision !== b.revision) throw stale(`Proposal ${b.proposalId} was validated against ${p.preview.baseRevision}.`, (await this.projects.active(id)).revision);
    const { snapshot: s, files } = await this.projects.ensureFresh(id, b.revision);
    if (b.candidateDigest !== p.preview.candidateDigest) throw new ApiError(422, 'BLOCKED_APPROVAL', 'candidateDigest does not match the tested candidate.', s.revision);
    if (!p.preview.canApply) throw new ApiError(422, 'BLOCKED_APPROVAL', `The candidate cannot be applied: ${p.preview.blockedReasons.join(' ')}`, s.revision, { blockedReasons: p.preview.blockedReasons });
    const cur = new Map(files.map((f) => [f.path, f.content]));
    const cand = new Map(p.candidateFiles.map((f) => [f.path, f.content]));
    const writes: { path: string; before: string | null; after: string | null }[] = [];
    for (const [pth, c] of cand) if (cur.get(pth) !== c) writes.push({ path: pth, before: cur.get(pth) ?? null, after: c });
    for (const [pth, c] of cur) if (!cand.has(pth)) writes.push({ path: pth, before: c, after: null });
    const rec = await this.projects.record(id, s.revision);
    const decision: Requirement = {
      id: `dec-${p.preview.proposalId}`,
      kind: 'decision',
      origin: 'builder',
      text: `${p.option.intent === 'repair' ? 'Repair' : 'New module'}: ${p.option.summary}. Why: ${p.option.rationale}`,
      revision: '',
      at: nowIso(),
    };
    const { snapshot, receipt } = await this.projects.commitApply(id, {
      requestId: b.requestId,
      payloadHash,
      proposalId: b.proposalId,
      baseRevision: s.revision,
      targetFingerprint: fingerprint(p.candidateFiles),
      writes,
      suiteAdds: p.tests,
      requirements: [...rec.requirements, decision],
      entry: {
        kind: 'apply',
        fromRevision: s.revision,
        summary: `Applied ${p.option.intent === 'repair' ? 'repair' : 'new module'}: ${p.option.summary}`,
        request: p.option.brief || undefined,
        optionSummary: `${p.option.summary} — trade-off: ${p.option.tradeoff}`,
        proposalId: b.proposalId,
        changedPaths: writes.map((w) => w.path).sort(),
        changedModules: [],
        checks: p.preview.checks.map((c) => ({ name: c.name, status: c.status })),
      },
    });
    p.preview.status = 'applied';
    p.appliedRevision = snapshot.revision;
    p.preview.activity.push({ stage: 'approve', status: 'completed', summary: `Approved by the user (request ${b.requestId}).` });
    p.preview.activity.push({ stage: 'integrate', status: 'completed', summary: `Published ${snapshot.revision}: wrote ${writes.length} file(s), re-analyzed the graph and refreshed project memory.` });
    await writeJson(path.join(proposalsDir(id), `${b.proposalId}.json`), p);
    return { replayed: false, proposalId: b.proposalId, committedRevision: snapshot.revision, receipt, activity: p.preview.activity, snapshot: this.projects.decorate(snapshot) };
  }

  async predict(id: string, b: { proposalId: string; predictedModuleIds: string[] }) {
    const p = await this.getProposal(id, b.proposalId);
    const byId = new Map(p.candidateNodes.map((n) => [n.id, n]));
    const added = p.preview.actualGraphChanges.nodes.filter((n) => n.change === 'added' && n.kind === 'module').map((n) => n.id);
    if (!added.length) throw invalid('This proposal does not add a module, so there is nothing to predict.');
    const starts = p.candidateNodes.filter((n) => added.includes(n.id) || (n.kind === 'function' && added.includes(n.parentId ?? ''))).map((n) => n.id);
    const { order, pathFrom } = reverseReach(p.candidateEdges, starts);
    const reach = new Map<string, ReturnType<typeof pathFrom>>();
    for (const n of order) {
      const m = byId.get(n)?.kind === 'module' ? n : moduleOf(byId, n);
      if (m && !added.includes(m) && !reach.has(m)) reach.set(m, pathFrom(n));
    }
    const actual = [...reach.keys()];
    const predicted = [...new Set(b.predictedModuleIds)];
    const correct = predicted.filter((x) => reach.has(x));
    const missed = actual.filter((x) => !predicted.includes(x));
    const extra = predicted.filter((x) => !reach.has(x));
    const union = new Set([...actual, ...predicted]).size;
    const result = {
      proposalId: b.proposalId,
      newModuleIds: added,
      actualModuleIds: actual,
      predictedModuleIds: predicted,
      correct, missed, extra,
      score: union ? correct.length / union : 1,
      paths: actual.map((m) => ({ moduleId: m, label: byId.get(m)?.label ?? m, edges: reach.get(m)! })),
    };
    p.prediction = result;
    await writeJson(path.join(proposalsDir(id), `${b.proposalId}.json`), p);
    return result;
  }
}

export function unescapeContent(c: string): string {
  let t = c;
  if (t.split('\n').length <= 3 && (t.match(/\\n/g) ?? []).length >= 3) {
    t = t.replace(/\\(\\|n|r|t|"|')/g, (_m, ch: string) => (ch === 'n' ? '\n' : ch === 'r' ? '' : ch === 't' ? '\t' : ch));
  }
  const fence = /^\s*```[a-zA-Z]*\n([\s\S]*?)\n```\s*$/.exec(t);
  if (fence) t = fence[1] + '\n';
  return t;
}

function normalizeGen(g: Gen, changed: Set<string>): Gen {
  const fix = (name: string, c: string) => {
    const t = unescapeContent(c);
    if (t !== c) changed.add(name);
    return t;
  };
  return {
    ...g,
    edits: g.edits.map((e) => (e.action === 'delete' ? e : { ...e, content: fix(e.path, e.content) })),
    tests: g.tests.map((t) => ({ ...t, content: fix(`test ${t.name}`, t.content) })),
  };
}

function failureReport(r: { newErrors: Diagnostic[]; checks: Check[]; blocked: string[] }) {
  const lines: string[] = [];
  const compile = new Map<string, { n: number; line: number }>();
  for (const d of r.newErrors) {
    const k = `${d.span?.path ?? 'project'}: ${d.message.split('\n')[0]}`;
    const e = compile.get(k);
    if (e) e.n++;
    else compile.set(k, { n: 1, line: d.span?.startLine ?? 0 });
  }
  [...compile].slice(0, 12).forEach(([k, v]) => lines.push(`COMPILE ${k} (first at line ${v.line}${v.n > 1 ? `, ${v.n} occurrences` : ''})`));
  if (compile.size > 12) lines.push(`COMPILE ... ${compile.size - 12} more distinct errors`);
  if ([...compile.keys()].some((k) => /Invalid character/.test(k))) lines.push('HINT "Invalid character" usually means file content was returned with escaped \\n sequences instead of real line breaks.');
  const baselineFiles = new Set<string>();
  for (const c of r.checks.filter((x) => x.kind === 'behavior' && x.status === 'failed').slice(0, 10)) {
    if (c.origin === 'sample-suite' && c.file) baselineFiles.add(c.file);
    const detail = c.detail.split('\n').slice(0, 3).join(' ').slice(0, 300);
    lines.push(`${c.origin === 'sample-suite' ? 'BASELINE' : 'YOUR'} check "${c.name}"${c.file ? ` (${c.file})` : ''} failed: ${detail}${c.expected !== undefined ? ` expected ${JSON.stringify(c.expected)} actual ${JSON.stringify(c.actual)}` : ''}`);
  }
  for (const b of r.blocked) if (!lines.length || /No generated|skipped/.test(b)) lines.push(`BLOCKED ${b}`);
  return { lines, baselineFiles };
}

function graphDiff(bn: GraphNode[], be: GraphEdge[], cn: GraphNode[], ce: GraphEdge[]): GraphChanges {
  const pick = (ns: GraphNode[]) => new Map(ns.filter((n) => n.kind === 'module' || n.kind === 'function').map((n) => [n.id, n]));
  const b = pick(bn);
  const c = pick(cn);
  const nodes: GraphChanges['nodes'] = [];
  for (const [id, n] of c) {
    const o = b.get(id);
    const base = { id, kind: n.kind as 'module' | 'function', label: n.label, parentId: n.parentId, ...(n.detail?.path ? { path: n.detail.path } : {}) };
    if (!o) nodes.push({ ...base, change: 'added' });
    else if (o.detail?.contentHash !== n.detail?.contentHash) nodes.push({ ...base, change: 'modified' });
  }
  for (const [id, n] of b) if (!c.has(id)) nodes.push({ id, kind: n.kind as 'module' | 'function', label: n.label, parentId: n.parentId, change: 'removed' });
  const k = (e: GraphEdge) => `${e.fromId}|${e.toId}|${e.kind}`;
  const bk = new Set(be.map(k));
  const ck = new Set(ce.map(k));
  const edges: GraphChanges['edges'] = [
    ...ce.filter((e) => !bk.has(k(e))).map((e) => ({ fromId: e.fromId, toId: e.toId, kind: e.kind, change: 'added' as const })),
    ...be.filter((e) => !ck.has(k(e))).map((e) => ({ fromId: e.fromId, toId: e.toId, kind: e.kind, change: 'removed' as const })),
  ];
  return { nodes, edges };
}

function compareProposal(o: BuilderOption, actual: GraphChanges, changedPaths: string[]): string[] {
  const out: string[] = [];
  const actualAddedModules = new Set(actual.nodes.filter((n) => n.kind === 'module' && n.change === 'added').map((n) => n.id));
  const proposedModules = o.graphChanges.nodes.filter((n) => n.kind === 'module' && n.change === 'added').map((n) => mapProposedId(n.id, n.path));
  for (const m of proposedModules) if (!actualAddedModules.has(m)) out.push(`Proposed new module ${m.replace('module:', '')} was not created.`);
  for (const m of actualAddedModules) if (!proposedModules.includes(m)) out.push(`Unplanned new module ${m.replace('module:', '')} was created.`);
  const planned = new Set(o.affectedPaths);
  for (const pth of changedPaths) if (!planned.has(pth)) out.push(`Unplanned change to ${pth}.`);
  const actualEdges = new Set(actual.edges.filter((e) => e.change === 'added').map((e) => `${e.fromId}|${e.toId}|${e.kind}`));
  for (const e of o.graphChanges.edges.filter((x) => x.change === 'added' && x.kind === 'imports')) {
    const f = mapProposedId(e.fromId, o.graphChanges.nodes.find((n) => n.id === e.fromId)?.path);
    const t = mapProposedId(e.toId, o.graphChanges.nodes.find((n) => n.id === e.toId)?.path);
    if (!actualEdges.has(`${f}|${t}|imports`)) out.push(`Proposed dependency ${f.replace('module:', '')} → ${t.replace('module:', '')} was not found in the candidate.`);
  }
  return out;
}

function countChanges(g: GraphChanges) {
  const c = (kind: string, change: string) => g.nodes.filter((n) => n.kind === kind && n.change === change).length;
  const e = (change: string) => g.edges.filter((x) => x.change === change).length;
  return `+${c('module', 'added')} module(s), ~${c('module', 'modified')} modified module(s), +${c('function', 'added')} function(s), +${e('added')}/-${e('removed')} edge(s)`;
}

function diffFiles(before: SourceFile[], after: SourceFile[]): FileDiff[] {
  const b = new Map(before.map((f) => [f.path, f.content]));
  const a = new Map(after.map((f) => [f.path, f.content]));
  const out: FileDiff[] = [];
  for (const p of [...new Set([...b.keys(), ...a.keys()])].sort()) {
    const x = b.get(p);
    const y = a.get(p);
    if (x === y) continue;
    out.push({ path: p, status: x === undefined ? 'added' : y === undefined ? 'deleted' : 'modified', patch: createTwoFilesPatch(x === undefined ? '/dev/null' : `a/${p}`, y === undefined ? '/dev/null' : `b/${p}`, x ?? '', y ?? '') });
  }
  return out;
}

