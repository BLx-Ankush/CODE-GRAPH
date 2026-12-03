import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import type { BuilderOption, Preview, Snapshot } from '@/api/types';
import { shouldKeep } from '@/api/files';
import { classifyPrompt } from '@/state/prompt';
import { computeConflicts } from './conflicts';
import { explainNode } from './explain';
import { aggregateFeatureEdges, aggregateModuleEdges, buildIndex, fileTree, healthText, moduleOf, narrowestNodeAt } from './model';
import { buildView, type ViewInput } from './layout';

const example = <T,>(name: string): T => JSON.parse(readFileSync(fileURLToPath(new URL(`../../../backend/examples/${name}.json`, import.meta.url)), 'utf8')).response as T;
const broken = example<{ snapshot: Snapshot }>('refresh-shop-broken').snapshot;
const healthy = example<Snapshot>('snapshot-shop-healthy');
const imported = example<Snapshot>('import-partial-coverage-with-error');
const idx = buildIndex(broken);
const conflicts = computeConflicts(idx);
const view = (over: Partial<ViewInput>) => buildView({ idx, scope: { level: 'application' }, conflicts, showNeighbors: false, overlay: null, highlightNodes: [], highlightEdges: [], selectedId: null, processing: [], ...over });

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
    expect(conflicts.get('module:src/auth/auth.ts')?.severity).toBe('error');
  });
  it('marks callers as potentially affected and leaves unrelated modules neutral', () => {
    expect(conflicts.get('module:src/cart/cart.ts')?.kind).toBe('affected');
    expect(conflicts.get('feature:Checkout')?.kind).toBe('affected');
    expect(conflicts.get('module:src/products/products.ts')?.kind).toBeNull();
    expect(conflicts.get('module:src/products/products.ts')?.validation).toBe('passed');
  });
  it('has no ? anywhere in a healthy snapshot', () => {
    const c = computeConflicts(buildIndex(healthy));
    expect([...c.values()].some((x) => x.kind)).toBe(false);
  });
  it('explains intended behavior only from declared sources', () => {
    const ex = explainNode(idx, 'module:src/auth/auth.ts', conflicts.get('module:src/auth/auth.ts'));
    expect(ex.intended.every((x) => x.source.length > 0)).toBe(true);
    expect(ex.intended[0].source).toContain('codegraph.json');
    expect(ex.observed[0].text).toBe("Cannot find name 'verifySession'.");
    expect(ex.where[0].text).toBe('src/auth/auth.ts:46');
    expect(ex.affected.map((a) => a.label).sort()).toEqual(['Cart', 'Payment', 'User Profile']);
  });
});

describe('overview edges and badges', () => {
  it('aggregates calls and imports to module and feature level without self loops', () => {
    const edges = aggregateModuleEdges(idx);
    expect(edges.every((e) => e.fromId !== e.toId)).toBe(true);
    expect(edges.find((e) => e.fromId === 'module:src/cart/cart.ts' && e.toId === 'module:src/auth/auth.ts')?.kinds.sort()).toEqual(['calls', 'imports']);
    expect(aggregateFeatureEdges(idx).some((e) => e.fromId === 'feature:Checkout' && e.toId === 'feature:Identity')).toBe(true);
  });
  it('renders counts from the backend health map as text', () => {
    expect(healthText(broken.health['module:src/auth/auth.ts']).text).toBe('1 error');
    expect(healthText(imported.health['module:src/add.ts']).text).toBe('1 error · 1 warning');
  });
});

describe('layout', () => {
  it('opens at application level with the app and its features', () => {
    const v = view({});
    expect(v.nodes.filter((n) => n.data.role === 'feature').map((n) => n.data.label).sort()).toEqual(['Catalog', 'Checkout', 'Identity']);
    expect(v.nodes.find((n) => n.id === 'feature:Identity')?.data.conflict?.kind).toBe('contains');
    expect(v.nodes.find((n) => n.id === 'feature:Catalog')?.data.conflict).toBeNull();
  });
  it('shows a feature’s modules inside its frame', () => {
    const v = view({ scope: { level: 'feature', featureId: 'feature:Identity' } });
    expect(v.nodes.filter((n) => n.parentId === 'frame:feature:Identity').map((n) => n.id).sort()).toEqual(['module:src/auth/auth.ts', 'module:src/profile/profile.ts']);
  });
  it('places a proposed new module and its import edge in module scope', () => {
    const opt = example<{ options: BuilderOption[] }>('options-repair-two-architectures').options[1];
    const v = view({ scope: { level: 'module', moduleId: opt.moduleId }, overlay: opt.graphChanges });
    expect(v.nodes.find((n) => n.id === 'new:src/auth/session.ts')?.data.change).toBe('added');
    expect(v.edges.some((e) => e.target === 'new:src/auth/session.ts' && e.data?.change === 'added')).toBe(true);
  });
  it('shows a measured candidate module inside its feature', () => {
    const p = example<Preview>('preview-passing-repair');
    const v = view({ scope: { level: 'feature', featureId: 'feature:Identity' }, overlay: p.actualGraphChanges });
    expect(v.nodes.find((n) => n.id === 'module:src/auth/session.ts')?.data.change).toBe('added');
    expect(v.nodes.find((n) => n.id === 'module:src/auth/auth.ts')?.data.change).toBe('modified');
  });
  it('maps function-level impact edges onto visible features', () => {
    const d = broken.diagnostics[0];
    const v = view({ highlightNodes: d.affectedNodeIds, highlightEdges: d.impactPaths.flatMap((p) => p.edges) });
    expect(v.edges.filter((e) => e.data?.highlighted).map((e) => `${e.source}->${e.target}`)).toContain('feature:Checkout->feature:Identity');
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
    expect(shouldKeep('app/tsconfig.base.json')).toBe(true);
    expect(shouldKeep('app/node_modules/x/index.d.ts')).toBe(false);
    expect(shouldKeep('app/dist/a.ts')).toBe(false);
    expect(shouldKeep('app/brain/history.md')).toBe(false);
  });
  it('builds a directory-first tree', () => {
    const t = fileTree(broken.files.map((f) => f.path));
    expect(t.children[0].type).toBe('dir');
    expect(t.children.find((c) => c.name === 'src')?.children.map((c) => c.name)).toContain('auth');
  });
});
