import { describe, expect, it } from 'vitest';
import type { CrossLink, DataFlow, Diagnostic, GraphEdge, GraphNode, Snapshot } from '@/api/types';
import { computeConflicts } from './conflicts';
import { LAYERS, buildFlow, layerOf, layoutFlow, parseSignature, ITEM } from './flow';
import { blockedItems, contractChecks, traceOf } from './flowTrace';
import { buildIndex } from './model';

const span = (path: string, line: number) => ({ path, startLine: line, endLine: line });
const node = (id: string, kind: GraphNode['kind'], label: string, parentId: string | null, detail: GraphNode['detail'] = {}, line = 1): GraphNode => ({ id, kind, label, parentId, span: kind === 'resource' || kind === 'feature' || kind === 'application' ? null : span(id.replace(/^(module|fn):/, '').split('#')[0], line), detail });

// Java controller -> service -> repository -> table -> database, plus a Python client that calls the route.
const nodes: GraphNode[] = [
  node('app', 'application', 'App', null),
  node('feat:orders', 'feature', 'Orders', 'app'),
  node('feat:client', 'feature', 'Client', 'app'),
  node('feat:ext', 'feature', 'External systems and data', 'app', { role: 'external' }),
  node('module:Ctl.java', 'module', 'OrderController', 'feat:orders', { role: 'controller', path: 'Ctl.java', language: 'java' }),
  node('fn:Ctl.java#create', 'function', 'create', 'module:Ctl.java', { route: 'POST /orders', role: 'route', signature: 'public Order create(@RequestBody OrderDto dto)', exported: true }, 10),
  node('module:Svc.java', 'module', 'OrderService', 'feat:orders', { role: 'service', path: 'Svc.java', language: 'java' }),
  node('fn:Svc.java#place', 'function', 'placeOrder', 'module:Svc.java', { signature: 'public Order placeOrder(OrderDto dto)', exported: true }, 5),
  node('module:Repo.java', 'module', 'OrderRepository', 'feat:orders', { role: 'repository', path: 'Repo.java', language: 'java' }),
  node('fn:Repo.java#save', 'function', 'save', 'module:Repo.java', { signature: 'Order save(Order o)', exported: true }, 3),
  node('res:orders', 'resource', 'orders', 'feat:ext', { resourceType: 'table' }),
  node('res:pg', 'resource', 'PostgreSQL', 'feat:ext', { resourceType: 'database', technology: 'PostgreSQL' }),
  node('module:client.py', 'module', 'client', 'feat:client', { role: 'module', path: 'client.py', language: 'python' }),
  node('fn:client.py#submit', 'function', 'submit', 'module:client.py', { signature: 'def submit(payload: dict) -> dict', exported: true }, 4),
  node('module:lone.py', 'module', 'lone', 'feat:client', { role: 'module', path: 'lone.py', language: 'python' }),
];
const edges: GraphEdge[] = [
  { fromId: 'fn:Ctl.java#create', toId: 'fn:Svc.java#place', kind: 'calls', span: span('Ctl.java', 12) },
  { fromId: 'fn:Svc.java#place', toId: 'fn:Repo.java#save', kind: 'calls', span: span('Svc.java', 7) },
  { fromId: 'fn:Repo.java#save', toId: 'res:orders', kind: 'writes', span: span('Repo.java', 4), confidence: 'inferred', rule: 'spring-data-table', via: 'entity Order' },
  { fromId: 'res:orders', toId: 'res:pg', kind: 'stored-in', span: null, confidence: 'inferred', rule: 'datasource-default' },
];
const dataFlows: DataFlow[] = [{ fromId: 'fn:Svc.java#place', toId: 'fn:Repo.java#save', span: span('Svc.java', 7), bindings: [{ parameter: 'o', argument: 'order' }], resultBinding: 'saved' }];
const links: CrossLink[] = [{ id: 'l1', kind: 'http', fromId: 'fn:client.py#submit', fromLanguage: 'python', toId: 'fn:Ctl.java#create', toLanguage: 'java', viaId: null, confidence: 'inferred', rule: 'url-match', evidence: 'POST /orders', spans: [span('client.py', 5)] }];
const snap = { nodes, edges, flowEdges: [], dataFlows, links, diagnostics: [], checks: [], health: {}, files: [] } as unknown as Snapshot;
const idx = buildIndex(snap);

describe('layers', () => {
  it('places each kind of component in its layer', () => {
    expect(layerOf(idx, 'module:Ctl.java')).toBe('entry');
    expect(layerOf(idx, 'fn:Ctl.java#create')).toBe('entry');
    expect(layerOf(idx, 'module:Svc.java')).toBe('logic');
    expect(layerOf(idx, 'fn:Repo.java#save')).toBe('data');
    expect(layerOf(idx, 'res:orders')).toBe('resource');
    expect(layerOf(idx, 'res:pg')).toBe('store');
  });
});

describe('parseSignature', () => {
  it('reads Java, Python and TypeScript signatures', () => {
    expect(parseSignature('public Order create(@RequestBody OrderDto dto, int n)')).toMatchObject({ params: ['@RequestBody OrderDto dto', 'int n'], returns: 'Order', required: 2 });
    expect(parseSignature('def submit(self, payload: dict, retries=3) -> dict:')).toMatchObject({ params: ['payload: dict', 'retries=3'], returns: 'dict', required: 1 });
    expect(parseSignature('function load(id: number): Promise<User> {')).toMatchObject({ params: ['id: number'], returns: 'Promise<User>' });
    expect(parseSignature('def f(*args)').required).toBeNull();
    expect(parseSignature('PROCESS-ORDER').known).toBe(false);
  });
});

describe('buildFlow', () => {
  it('shows what a function receives and what comes back, from the recorded bindings', () => {
    const m = buildFlow(idx, 'fn:Svc.java#place')!;
    const out = m.links.find((l) => l.fromId === 'fn:Svc.java#place' && l.toId === 'fn:Repo.java#save')!;
    expect(out.items[0]).toMatchObject({ input: 'o ← order', output: 'Order, stored in saved', confidence: 'exact', bound: 1, required: 1 });
    expect(out.items[0].span).toEqual(span('Svc.java', 7));
    const inn = m.links.find((l) => l.toId === 'fn:Svc.java#place')!;
    expect(inn.fromId).toBe('fn:Ctl.java#create');
    expect(m.items.find((i) => i.id === 'fn:Svc.java#place')).toMatchObject({ place: 'subject', inputs: ['OrderDto dto'], outputs: ['Order'] });
  });

  it('keeps single-child components and shows module methods and every neighbour', () => {
    const m = buildFlow(idx, 'module:Svc.java')!;
    expect(m.items.map((i) => i.id).sort()).toEqual(['fn:Svc.java#place', 'module:Ctl.java', 'module:Repo.java', 'module:Svc.java']);
    expect(m.items.find((i) => i.id === 'fn:Svc.java#place')!.place).toBe('inner');
    const lone = buildFlow(idx, 'module:lone.py')!;
    expect(lone.items.map((i) => i.id)).toEqual(['module:lone.py']);
  });

  it('draws the table, its inferred link and the database behind it', () => {
    const m = buildFlow(idx, 'res:orders')!;
    const w = m.links.find((l) => l.toId === 'res:orders')!;
    expect(w).toMatchObject({ fromId: 'fn:Repo.java#save', kind: 'writes', confidence: 'inferred' });
    expect(w.items[0].input).toBe('rows to orders');
    expect(m.links.find((l) => l.toId === 'res:pg')?.kind).toBe('stored-in');
  });

  it('links an HTTP caller in another language to the route that serves it', () => {
    const m = buildFlow(idx, 'fn:Ctl.java#create')!;
    const l = m.links.find((x) => x.kind === 'cross')!;
    expect(l).toMatchObject({ fromId: 'fn:client.py#submit', toId: 'fn:Ctl.java#create', confidence: 'inferred' });
    expect(m.items.find((i) => i.id === 'fn:Ctl.java#create')).toMatchObject({ secured: false, route: 'POST /orders' });
  });

  it('groups the whole application by feature and layer', () => {
    const m = buildFlow(idx, 'app')!;
    const ids = m.items.map((i) => i.id).sort();
    expect(ids).toContain('cluster:feat:orders:entry');
    expect(ids).toContain('cluster:feat:orders:logic');
    expect(ids).toContain('cluster:feat:orders:data');
    expect(ids).toContain('cluster:feat:ext:resource');
    expect(ids).toContain('cluster:feat:client:logic');
    expect(m.links.some((l) => l.fromId === 'cluster:feat:orders:logic' && l.toId === 'cluster:feat:orders:data')).toBe(true);
  });

  it('returns null for an unknown node', () => {
    expect(buildFlow(idx, 'nope')).toBeNull();
  });
});

describe('layout', () => {
  it('orders the lanes left to right without overlaps', () => {
    const m = buildFlow(idx, 'app')!;
    const lay = layoutFlow(m);
    expect(lay.lanes.map((l) => l.id)).toEqual(LAYERS.map((l) => l.id));
    const xs = lay.lanes.map((l) => l.x);
    expect([...xs].sort((a, b) => a - b)).toEqual(xs);
    const boxes = m.items.map((i) => ({ id: i.id, ...lay.positions[i.id] }));
    for (let a = 0; a < boxes.length; a++)
      for (let b = a + 1; b < boxes.length; b++) expect(boxes[a].x === boxes[b].x && Math.abs(boxes[a].y - boxes[b].y) < ITEM.h).toBe(false);
  });
});

describe('simulation', () => {
  it('walks entry to table in layer order and says how each step is known', () => {
    const m = buildFlow(idx, 'module:Svc.java')!;
    const steps = traceOf(m);
    expect(steps.map((s) => `${s.fromId}>${s.toId}`)).toEqual(['module:Ctl.java>fn:Svc.java#place', 'fn:Svc.java#place>module:Repo.java']);
    expect(steps.every((s) => s.status === 'verified')).toBe(true);
    const full = traceOf(buildFlow(idx, 'fn:Ctl.java#create')!);
    expect(full[0]).toMatchObject({ fromId: 'fn:client.py#submit', kind: 'cross', status: 'inferred' });
  });

  it('flags a route with no access rule and a call that binds too few arguments', () => {
    const c = contractChecks(idx, buildFlow(idx, 'fn:Ctl.java#create')!);
    expect(c.find((x) => x.id === 'access')?.state).toBe('warn');
    expect(c.find((x) => x.id === 'in-source')?.state).toBe('pass');
    const bad = buildIndex({ ...snap, dataFlows: [{ ...dataFlows[0], bindings: [] }] } as Snapshot);
    const m = buildFlow(bad, 'fn:Repo.java#save')!;
    expect(contractChecks(bad, m).find((x) => x.id === 'in-args')?.state).toBe('warn');
    expect(traceOf(m)[0].status).toBe('check');
  });

  it('reports a component nothing connects to as undetermined, not as passing', () => {
    const c = contractChecks(idx, buildFlow(idx, 'module:lone.py')!);
    expect(c.find((x) => x.id === 'in-source')?.state).toBe('info');
    expect(c.find((x) => x.id === 'out')?.state).toBe('info');
  });
});

describe('code lines', () => {
  const s1 = node('stmt:Svc.java#place/0', 'statement', 'validate(dto)', 'fn:Svc.java#place', {}, 6);
  const s2 = node('stmt:Svc.java#place/1', 'statement', 'repo.save(order)', 'fn:Svc.java#place', {}, 7);
  const withLines = buildIndex({ ...snap, nodes: [...nodes, s1, s2], flowEdges: [{ fromId: s1.id, toId: s2.id, kind: 'next' }], edges: edges.map((e) => (e.fromId === 'fn:Svc.java#place' ? { ...e, fromId: s2.id } : e)) } as Snapshot);

  it('folds lines into the function by default and says so', () => {
    const m = buildFlow(withLines, 'fn:Svc.java#place')!;
    expect(m.items.some((i) => i.kind === 'statement')).toBe(false);
    expect(m.links.some((l) => l.fromId === 'fn:Svc.java#place' && l.toId === 'fn:Repo.java#save')).toBe(true);
    expect(m.notes[0]).toMatch(/2 lines/);
  });

  it('follows control flow and attributes each call to its line when lines are on', () => {
    const m = buildFlow(withLines, 'fn:Svc.java#place', { lines: true })!;
    expect(m.links.find((l) => l.kind === 'next')).toMatchObject({ fromId: s1.id, toId: s2.id });
    expect(m.links.find((l) => l.toId === 'fn:Repo.java#save')?.fromId).toBe(s2.id);
  });

  it('shows the calls made by one line', () => {
    const m = buildFlow(withLines, s2.id)!;
    expect(m.links.find((l) => l.toId === 'fn:Repo.java#save')?.items[0].input).toBe('o ← order');
    expect(m.links.find((l) => l.kind === 'next')).toMatchObject({ fromId: s1.id, toId: s2.id });
  });
});

describe('findings in the flow', () => {
  const diag = (id: string, nodeId: string, line: number, path: string, over: Partial<Diagnostic> = {}): Diagnostic => ({ id, category: 'code', severity: 'error', rule: 'type', message: `broken: ${id}`, moduleId: null, nodeId, span: span(path, line), evidence: [], causeStatus: 'confirmed', coverageLimit: false, affectedNodeIds: [], impactPaths: [], ...over });
  const flowWith = (ds: Diagnostic[], id: string) => {
    const i = buildIndex({ ...snap, diagnostics: ds } as Snapshot);
    return { i, m: buildFlow(i, id, { conflicts: computeConflicts(i) })! };
  };
  const inner = diag('d-inner', 'fn:Svc.java#place', 6, 'Svc.java', {
    affectedNodeIds: ['fn:Ctl.java#create'],
    impactPaths: [{ affectedNodeId: 'fn:Ctl.java#create', edges: [{ fromId: 'fn:Ctl.java#create', toId: 'fn:Svc.java#place', kind: 'calls' }] }],
  });

  it('shows that the selected module is the one failing: input arrives, then it stops, the rest is not reached', () => {
    const { i, m } = flowWith([inner], 'module:Svc.java');
    expect(m.items.find((x) => x.id === 'fn:Svc.java#place')!.issue).toMatchObject({ kind: 'direct', severity: 'error', own: 1 });
    expect(blockedItems(m).map((x) => x.id)).toEqual(['fn:Svc.java#place']);
    const steps = traceOf(m);
    expect(steps.map((s) => `${s.status}:${s.kind === 'process' ? 'stop' : s.toId}`)).toEqual(['broken:fn:Svc.java#place', 'blocked:stop', 'unreached:module:Repo.java']);
    expect(steps[1].reason).toMatch(/cannot go on: broken: d-inner/);
    const c = contractChecks(i, m);
    expect(c.find((x) => x.id === 'processing')?.state).toBe('fail');
  });

  it('marks the connection that is not established, with the finding on the line that makes it', () => {
    const { i, m } = flowWith([diag('d-call', 'fn:Ctl.java#create', 12, 'Ctl.java')], 'module:Svc.java');
    const l = m.links.find((x) => x.toId === 'fn:Svc.java#place' && x.fromId === 'module:Ctl.java')!;
    expect(l.issue).toMatchObject({ state: 'broken' });
    expect(blockedItems(m)).toEqual([]);
    const c = contractChecks(i, m);
    expect(c.find((x) => x.id === 'connections')).toMatchObject({ state: 'fail' });
    expect(c.find((x) => x.id === 'processing')?.state).toBe('pass');
  });

  it('warns that input from a component with its own errors may be wrong, without blaming the selection', () => {
    const { i, m } = flowWith([diag('d-up', 'fn:Ctl.java#create', 10, 'Ctl.java')], 'module:Svc.java');
    const steps = traceOf(m);
    expect(steps[0]).toMatchObject({ status: 'check', fromId: 'module:Ctl.java' });
    expect(steps[0].reason).toMatch(/has its own errors/);
    expect(blockedItems(m)).toEqual([]);
    expect(contractChecks(i, m).find((x) => x.id === 'input-valid')?.state).toBe('warn');
  });

  it('shows no findings when there are none', () => {
    const { i, m } = flowWith([], 'module:Svc.java');
    expect(m.items.every((x) => x.issue === null)).toBe(true);
    expect(m.links.every((l) => !l.issue)).toBe(true);
    expect(contractChecks(i, m).find((x) => x.id === 'connections')?.state).toBe('pass');
  });
});