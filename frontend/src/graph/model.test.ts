import { existsSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import type { BuilderOption, Preview, Snapshot } from '@/api/types';
import { shouldKeep } from '@/api/files';
import { computePositions } from '@/state/positions';
import { classifyPrompt } from '@/state/prompt';
import { computeConflicts } from './conflicts';
import { explainNode } from './explain';
import { aggregateFeatureEdges, aggregateModuleEdges, buildIndex, buildText, distinctLabels, fileTree, healthText, moduleOf, narrowestNodeAt, type GraphIndex } from './model';
import { typeLabelOf } from './languages';
import { autoLayout, buildLevel, placeNew, type Level, type LevelInput, type Scope } from './layout';
import { overlaps, pack } from './pack';

const example = <T,>(name: string): T => JSON.parse(readFileSync(fileURLToPath(new URL(`../../../backend/examples/${name}.json`, import.meta.url)), 'utf8')).response as T;
const broken = example<{ snapshot: Snapshot }>('refresh-shop-broken').snapshot;
const healthy = example<Snapshot>('snapshot-shop-healthy');
const imported = example<Snapshot>('import-partial-coverage-with-error');
const idx = buildIndex(broken);
const conflicts = computeConflicts(idx);
const input = (i: GraphIndex, scope: Scope, over: Partial<LevelInput> = {}): LevelInput => ({ idx: i, scope, conflicts: over.conflicts ?? computeConflicts(i), edgeMode: 'architecture', overlay: null, overlayKind: null, reveal: 0, pinned: [], impactEdges: [], ...over });
const level = (scope: Scope, over: Partial<LevelInput> = {}) => buildLevel(input(idx, scope, over));

function assertNoOverlap(l: Level, pos: Record<string, { x: number; y: number }>) {
  const boxes = l.items.map((i) => ({ id: i.id, x: pos[i.id].x, y: pos[i.id].y, w: i.w, h: i.h }));
  for (let a = 0; a < boxes.length; a++) for (let b = a + 1; b < boxes.length; b++) if (overlaps(boxes[a], boxes[b])) throw new Error(`${l.key}: ${boxes[a].id} overlaps ${boxes[b].id}`);
}

describe('source → graph', () => {
  it('maps the failing line to its statement', () => {
    expect(narrowestNodeAt(idx, 'src/auth/auth.ts', 46)?.id).toBe('stmt:src/auth/auth.ts#requireUser/0');
  });
  it('maps a signature line to the function and a blank line to the module', () => {
    expect(narrowestNodeAt(idx, 'src/auth/auth.ts', 45)?.kind).toBe('function');
    expect(narrowestNodeAt(idx, 'src/auth/auth.ts', 44)?.kind).toBe('module');
  });
  it('finds the module of a nested statement', () => {
    expect(moduleOf(idx, 'stmt:src/auth/auth.ts#hashPassword/1.body.0')).toBe('module:src/auth/auth.ts');
  });
});

describe('conflict propagation', () => {
  it('puts a direct ? on the statement and propagates "contains" to its ancestors', () => {
    expect(conflicts.get('stmt:src/auth/auth.ts#requireUser/0')?.kind).toBe('direct');
    for (const id of ['fn:src/auth/auth.ts#requireUser', 'module:src/auth/auth.ts', 'feature:Identity', 'app']) expect(conflicts.get(id)?.kind).toBe('contains');
  });
  it('marks callers as potentially affected and leaves unrelated modules neutral', () => {
    expect(conflicts.get('module:src/cart/cart.ts')?.kind).toBe('affected');
    expect(conflicts.get('module:src/products/products.ts')?.kind).toBeNull();
    expect(conflicts.get('module:src/products/products.ts')?.validation).toBe('passed');
  });
  it('has no ? anywhere in a healthy snapshot', () => {
    expect([...computeConflicts(buildIndex(healthy)).values()].some((x) => x.kind)).toBe(false);
  });
  it('explains intended behavior only from declared sources', () => {
    const ex = explainNode(idx, 'module:src/auth/auth.ts', conflicts.get('module:src/auth/auth.ts'));
    expect(ex.intended[0].source).toContain('codegraph.json');
    expect(ex.where[0].text).toBe('src/auth/auth.ts:46');
    expect(ex.affected.map((a) => a.label).sort()).toEqual(['Cart', 'Payment', 'User Profile']);
  });
});

describe('edges and badges', () => {
  it('aggregates calls and imports to module and feature level without self loops', () => {
    expect(aggregateModuleEdges(idx).every((e) => e.fromId !== e.toId)).toBe(true);
    expect(aggregateFeatureEdges(idx).some((e) => e.fromId === 'feature:Checkout' && e.toId === 'feature:Identity')).toBe(true);
  });
  it('renders backend health counts as text', () => {
    expect(healthText(imported.health['module:src/add.ts']).text).toBe('1 error · 1 warning');
  });
});

describe('levels', () => {
  it('opens at application level with the app and its features, ? only where evidence exists', () => {
    const l = level({ level: 'application' });
    expect(l.items.filter((i) => i.data.role === 'feature').map((i) => i.data.label).sort()).toEqual(['Catalog', 'Checkout', 'Identity']);
    expect(l.items.find((i) => i.id === 'feature:Identity')?.data.conflict?.kind).toBe('contains');
    expect(l.items.find((i) => i.id === 'feature:Catalog')?.data.conflict).toBeNull();
  });
  it('Architecture mode keeps a feature level to its own modules; Dependencies adds callers outside it', () => {
    const arch = level({ level: 'feature', featureId: 'feature:Identity' });
    expect(arch.items.map((i) => i.id).sort()).toEqual(['module:src/auth/auth.ts', 'module:src/profile/profile.ts']);
    const deps = level({ level: 'feature', featureId: 'feature:Identity' }, { edgeMode: 'dependencies' });
    expect(deps.items.some((i) => i.data.external === 'caller' && i.id === 'feature:Checkout')).toBe(true);
  });
  it('Impact mode keeps only relationships on the traced paths', () => {
    const d = broken.diagnostics[0];
    const l = level({ level: 'application' }, { edgeMode: 'impact', impactEdges: d.impactPaths.flatMap((p) => p.edges) });
    const deps = l.edges.filter((e) => e.data.kind === 'dependency');
    expect(deps.length).toBeGreaterThan(0);
    expect(deps.every((e) => e.target === 'feature:Identity')).toBe(true);
  });
  it('places a proposed new module and its import edge in module scope', () => {
    const opt = example<{ options: BuilderOption[] }>('options-repair-two-architectures').options[1];
    const l = level({ level: 'module', moduleId: opt.moduleId }, { overlay: opt.graphChanges, overlayKind: 'proposed' });
    expect(l.items.find((i) => i.id === 'new:src/auth/session.ts')?.data.change).toBe('added');
    expect(l.edges.some((e) => e.target === 'new:src/auth/session.ts' && e.data.proposed)).toBe(true);
  });
  it('shows a measured candidate module inside its feature', () => {
    const p = example<Preview>('preview-passing-repair');
    const l = level({ level: 'feature', featureId: 'feature:Identity' }, { overlay: p.actualGraphChanges, overlayKind: 'candidate' });
    expect(l.items.find((i) => i.id === 'module:src/auth/session.ts')?.data.change).toBe('added');
  });
});

describe('layout and positions', () => {
  it('packs disconnected items into rows, not a single column', () => {
    const items = Array.from({ length: 40 }, (_, i) => ({ id: `m${i}`, w: 212, h: 58, rank: i, label: `m${i}` }));
    const r = pack(items, []);
    expect(r.w / r.h).toBeGreaterThan(0.8);
    expect(r.w / r.h).toBeLessThan(4);
  });
  it('lays out dependency cycles without overlap', () => {
    const items = ['a', 'b', 'c', 'd'].map((id, i) => ({ id, w: 200, h: 56, rank: i, label: id }));
    const r = pack(items, [['a', 'b'], ['b', 'c'], ['c', 'a'], ['c', 'd']]);
    for (let i = 0; i < 4; i++) for (let j = i + 1; j < 4; j++) expect(overlaps({ ...r.pos[items[i].id], w: 200, h: 56 }, { ...r.pos[items[j].id], w: 200, h: 56 })).toBe(false);
  });
  it('keeps manual and known positions and places only new nodes, without overlap', () => {
    const l = level({ level: 'feature', featureId: 'feature:Identity' }, { edgeMode: 'dependencies' });
    const first = autoLayout(l);
    const manual = { 'module:src/auth/auth.ts': { x: 900, y: 600 } };
    const known = { ...first };
    delete known['feature:Checkout'];
    const { pos, added } = computePositions(l, { auto: known, manual });
    expect(pos['module:src/auth/auth.ts']).toEqual({ x: 900, y: 600 });
    expect(pos['module:src/profile/profile.ts']).toEqual(first['module:src/profile/profile.ts']);
    expect(Object.keys(added)).toEqual(['feature:Checkout']);
    assertNoOverlap(l, pos);
  });
  it('places nodes from a graph update next to their neighbors', () => {
    const p = example<Preview>('preview-passing-repair');
    const before = level({ level: 'feature', featureId: 'feature:Identity' });
    const pos0 = autoLayout(before);
    const after = level({ level: 'feature', featureId: 'feature:Identity' }, { overlay: p.actualGraphChanges, overlayKind: 'candidate' });
    const pos1 = placeNew(after, pos0);
    for (const id of Object.keys(pos0)) expect(pos1[id]).toEqual(pos0[id]);
    expect(pos1['module:src/auth/session.ts']).toBeDefined();
    assertNoOverlap(after, pos1);
  });
});

// The repository in the reference screenshot (this repo, imported into CodeGraph). Run `e2e` once to fetch it.
const cbitPath = fileURLToPath(new URL('../../e2e/artifacts/cbit-snapshot.json', import.meta.url));
describe.skipIf(!existsSync(cbitPath))('real repository: CBIT_hackthone (188 modules, 7064 findings)', () => {
  const snap = existsSync(cbitPath) ? (JSON.parse(readFileSync(cbitPath, 'utf8')) as Snapshot) : healthy;
  const ci = buildIndex(snap);
  const cc = computeConflicts(ci);
  const lv = (scope: Scope, edgeMode: LevelInput['edgeMode'] = 'architecture') => buildLevel(input(ci, scope, { conflicts: cc, edgeMode }));
  const scopes: Scope[] = [{ level: 'application' }];
  for (const f of ci.features) {
    scopes.push({ level: 'feature', featureId: f.id });
    for (const i of lv({ level: 'feature', featureId: f.id }).items) if (i.data.drill?.kind === 'folder') scopes.push({ level: 'feature', featureId: f.id, folder: i.data.drill.folder });
  }
  const busiest = [...ci.modules].sort((a, b) => (ci.children.get(b.id)?.length ?? 0) - (ci.children.get(a.id)?.length ?? 0)).slice(0, 5);
  for (const m of busiest) scopes.push({ level: 'module', moduleId: m.id });

  it('lays out every level without overlap, in Architecture and Dependencies modes', () => {
    for (const s of scopes)
      for (const mode of ['architecture', 'dependencies'] as const) {
        const l = lv(s, mode);
        assertNoOverlap(l, autoLayout(l));
      }
  });
  it('discloses large levels progressively instead of shrinking everything', () => {
    for (const s of scopes) expect(lv(s).items.length).toBeLessThanOrEqual(46);
    const feat = ci.features.map((f) => lv({ level: 'feature', featureId: f.id }));
    expect(feat.some((l) => l.items.some((i) => i.data.role === 'folder'))).toBe(true);
  });
  it('keeps a readable shape (not one long strip)', () => {
    for (const s of scopes) {
      const l = lv(s);
      if (l.items.length < 6) continue;
      const pos = autoLayout(l);
      const xs = l.items.map((i) => [pos[i.id].x, pos[i.id].x + i.w]).flat();
      const ys = l.items.map((i) => [pos[i.id].y, pos[i.id].y + i.h]).flat();
      const ratio = (Math.max(...xs) - Math.min(...xs)) / (Math.max(...ys) - Math.min(...ys));
      expect(ratio).toBeGreaterThan(0.35);
      expect(ratio).toBeLessThan(6);
    }
  });
  it('treats coverage limits as notes, not conflicts', () => {
    const app = cc.get('app')!;
    expect(app.coverage.length).toBe(snap.diagnostics.filter((d) => d.coverageLimit).length);
    expect(app.diagnostics.every((d) => !d.coverageLimit)).toBe(true);
  });
});

describe('prompt classification', () => {
  it('treats an open-ended request as guided and a specific one as technical, regardless of length', () => {
    expect(classifyPrompt('Build a login system', idx)).toBe('guided');
    expect(classifyPrompt('Add email OTP to Authentication login using a 5 minute expiry', idx)).toBe('technical');
    expect(classifyPrompt('I would really love it if you could please help me make the whole thing much better and nicer for everyone who uses it', idx)).toBe('guided');
  });
});

describe('folder filter and tree', () => {
  it('keeps TypeScript and config, skips vendor, build output and project memory', () => {
    expect(shouldKeep('app/src/a.ts')).toBe(true);
    expect(shouldKeep('app/node_modules/x/index.d.ts')).toBe(false);
    expect(shouldKeep('app/brain/history.md')).toBe(false);
  });
  it('keeps source in other recognized languages, skips their build output and secrets', () => {
    for (const p of ['app/src/main/java/com/x/Api.java', 'app/svc/worker.py', 'app/cbl/COACTUPC.CBL', 'app/cpy/CVACT01Y.cpy', 'app/jcl/ACCTFILE.jcl', 'app/go/main.go']) expect(shouldKeep(p)).toBe(true);
    for (const p of ['app/target/classes/X.java', 'app/.venv/lib/site.py', 'app/svc/__pycache__/w.py', 'app/.env', 'app/certs/server.key', 'app/data/ACCTDATA.txt']) expect(shouldKeep(p)).toBe(false);
  });
  it('names each level in the language of the node', () => {
    const s = structuredClone(healthy);
    s.nodes.push(
      { id: 'feature:billing', kind: 'feature', label: 'billing', parentId: 'app', span: null },
      { id: 'module:src/billing/Invoice.java', kind: 'module', label: 'Invoice', parentId: 'feature:billing', span: { path: 'src/billing/Invoice.java', startLine: 1, endLine: 9 }, detail: { path: 'src/billing/Invoice.java', language: 'java' } },
      { id: 'fn:src/billing/Invoice.java#total', kind: 'function', label: 'total', parentId: 'module:src/billing/Invoice.java', span: null },
      { id: 'module:app/cbl/COBIL00C.cbl', kind: 'module', label: 'COBIL00C', parentId: 'feature:billing', span: null, detail: { path: 'app/cbl/COBIL00C.cbl' } },
      { id: 'res:table:ACCOUNT', kind: 'resource', label: 'ACCOUNT', parentId: 'feature:@external', span: null, detail: { resourceType: 'table' } },
    );
    const i = buildIndex(s);
    expect(typeLabelOf(i, 'module:src/billing/Invoice.java')).toBe('Class');
    expect(typeLabelOf(i, 'fn:src/billing/Invoice.java#total')).toBe('Method');
    expect(typeLabelOf(i, 'module:app/cbl/COBIL00C.cbl')).toBe('Program');
    expect(typeLabelOf(i, 'res:table:ACCOUNT')).toBe('Table');
    expect(typeLabelOf(i, 'module:src/auth/auth.ts')).toBe('Module');
    expect(buildText('unchecked').pill).toBe('Not compiled');
    expect(buildText('passed').pill).toBe('Build passed');
  });
  it('tells same-named components apart by module, then type, then file', () => {
    const s = structuredClone(healthy);
    const mod = (path: string, label: string, role: string) => ({ id: `module:${path}`, kind: 'module' as const, label, parentId: 'feature:billing', span: null, detail: { path, role } });
    const fn = (path: string, name: string, role = 'paragraph') => ({ id: `fn:${path}#${name}`, kind: 'function' as const, label: name, parentId: `module:${path}`, span: null, detail: { role } });
    s.nodes.push(
      { id: 'feature:billing', kind: 'feature', label: 'billing', parentId: 'app', span: null },
      mod('app/cbl/COSGN00C.cbl', 'COSGN00C', 'cics-program'),
      fn('app/cbl/COSGN00C.cbl', 'MAIN-PARA'),
      fn('app/cbl/COSGN00C.cbl', 'PROCESS-ENTER-KEY'),
      mod('app/cbl/COADM01C.cbl', 'COADM01C', 'cics-program'),
      fn('app/cbl/COADM01C.cbl', 'RETURN-TO-PREV-SCREEN'),
      mod('app/cbl/COMEN01C.cbl', 'COMEN01C', 'cics-program'),
      fn('app/cbl/COMEN01C.cbl', 'RETURN-TO-PREV-SCREEN'),
      mod('app/bms/COSGN00.bms', 'COSGN00', 'mapset'),
      mod('app/cpy-bms/COSGN00.cpy', 'COSGN00', 'screen-copybook'),
      mod('app/cbl/CBEXPORT.cbl', 'CBEXPORT', 'batch-program'),
      mod('app/jcl/CBEXPORT.jcl', 'CBEXPORT', 'job'),
      fn('app/jcl/CBEXPORT.jcl', 'CBEXPORT', 'job'),
      mod('a/cbl/DUP.cbl', 'DUP', 'batch-program'),
      mod('b/cbl/DUP.cbl', 'DUP', 'batch-program'),
    );
    const i = buildIndex(s);
    const from = 'fn:app/cbl/COSGN00C.cbl#MAIN-PARA';
    const deps = distinctLabels(i, ['fn:app/cbl/COSGN00C.cbl#PROCESS-ENTER-KEY', 'fn:app/cbl/COADM01C.cbl#RETURN-TO-PREV-SCREEN', 'fn:app/cbl/COMEN01C.cbl#RETURN-TO-PREV-SCREEN', 'module:app/bms/COSGN00.bms', 'module:app/cpy-bms/COSGN00.cpy'], from);
    expect([...deps.values()]).toEqual(['PROCESS-ENTER-KEY', 'COADM01C · RETURN-TO-PREV-SCREEN', 'COMEN01C · RETURN-TO-PREV-SCREEN', 'COSGN00 (Mapset)', 'COSGN00 (Screen copybook)']);
    const mods = distinctLabels(i, ['module:app/cbl/CBEXPORT.cbl', 'module:app/jcl/CBEXPORT.jcl', 'module:a/cbl/DUP.cbl', 'module:b/cbl/DUP.cbl', 'module:app/cbl/COADM01C.cbl']);
    expect([...mods.values()]).toEqual(['CBEXPORT (Program)', 'CBEXPORT (Job)', 'DUP (a/cbl/DUP.cbl)', 'DUP (b/cbl/DUP.cbl)', 'COADM01C']);
    expect(typeLabelOf(i, 'fn:app/jcl/CBEXPORT.jcl#CBEXPORT')).toBe('Job');
    expect(typeLabelOf(i, 'module:app/cbl/COSGN00C.cbl')).toBe('CICS program');
    expect(typeLabelOf(i, 'fn:app/cbl/COSGN00C.cbl#MAIN-PARA')).toBe('Paragraph');
  });
  it('keeps JavaScript sources, skips bundles, static and vendored scripts', () => {
    expect(shouldKeep('app/frontend/src/App.jsx')).toBe(true);
    expect(shouldKeep('app/frontend/src/services/api.js', 26 * 1024)).toBe(true);
    expect(shouldKeep('app/frontend/public/sw.js')).toBe(false);
    expect(shouldKeep('app/frontend/src/lib/chart.min.js')).toBe(false);
    expect(shouldKeep('app/frontend/src/generated.js', 600 * 1024)).toBe(false);
    expect(shouldKeep('app/.wrangler/tmp/bundle.js')).toBe(false);
    expect(shouldKeep('app/index.html')).toBe(false);
  });
  it('builds a directory-first tree', () => {
    const t = fileTree(broken.files.map((f) => f.path));
    expect(t.children[0].type).toBe('dir');
  });
});
