import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import type { FlowEdge, GraphEdge, GraphNode, Snapshot } from '@/api/types';
import { computeConflicts } from './conflicts';
import { buildIndex } from './model';
import { buildWorkflow, type WorkflowModel } from './workflow';
import { decisionsOn, pathOf, simulate, summaryOf } from './workflowTrace';

const example = <T,>(name: string): T => JSON.parse(readFileSync(fileURLToPath(new URL(`../../../backend/examples/${name}.json`, import.meta.url)), 'utf8')).response as T;
const broken = example<{ snapshot: Snapshot }>('refresh-shop-broken').snapshot;
const shop = buildIndex(broken);
const conflicts = computeConflicts(shop);
const FN = 'fn:src/auth/auth.ts#requireUser';
const S = (k: string) => `stmt:src/auth/auth.ts#requireUser/${k}`;

const edgeSet = (m: WorkflowModel) => m.edges.map((e) => `${e.from.replace(/^stmt:[^#]+#[^/]+\//, '')}-${e.label || '>'}-${e.to.replace(/^stmt:[^#]+#[^/]+\//, '')}`);

describe('function workflow (Shop requireUser)', () => {
  const m = buildWorkflow(shop, FN, { conflicts })!;

  it('draws decisions, the call, the throws and the return as a flowchart', () => {
    expect(m.level).toBe('function');
    expect(m.levels).toEqual(['process', 'function', 'line']);
    const shape = (id: string) => m.nodes.find((n) => n.id === id)?.shape;
    expect(shape(S('1'))).toBe('decision');
    expect(shape(S('3'))).toBe('decision');
    expect(shape(S('2'))).toBe('subroutine');
    expect(shape('wf:start')).toBe('start');
    expect(shape('wf:end')).toBe('end');
    expect(shape('wf:error')).toBe('error');
    expect(edgeSet(m).sort()).toEqual(
      ['wf:start->-0', '0->-1', '1-yes-1.then.0', '1-no-2', '1.then.0-raises-wf:error', '2->-3', '3-yes-3.then.0', '3-no-4', '3.then.0-raises-wf:error', '4-returns-wf:end'].sort(),
    );
  });

  it('lists every input with its source and every output with its destination', () => {
    const ins = m.inputs.map((i) => `${i.kind}:${i.label}`);
    expect(ins).toEqual(['param:token: string', 'param:now = Date.now()']);
    expect(m.inputs[0].parties.length + m.inputs[0].more).toBe(5);
    expect(m.inputs[0].detail.some((d) => /passes/.test(d))).toBe(true);
    const outs = Object.fromEntries(m.outputs.map((o) => [o.kind, o]));
    expect(outs.call.parties).toEqual(['fn:src/auth/auth.ts#findUserById']);
    expect(outs.call.label).toBe('userId');
    expect(outs.call.steps).toEqual([S('2')]);
    expect(outs.return.label).toBe('User');
    expect(outs.return.detail.some((d) => /stores it as user/.test(d))).toBe(true);
    expect(outs.error.steps.sort()).toEqual([S('1.then.0'), S('3.then.0')].sort());
  });

  it('stops the simulation at the line with the error; nothing after it runs or is produced', () => {
    const steps = simulate(m, pathOf(m));
    const nodes = steps.filter((s) => s.at === 'node');
    expect(nodes.map((s) => s.status)).toEqual(['verified', 'blocked', ...nodes.slice(2).map(() => 'unreached')]);
    expect(nodes[1].reason).toMatch(/cannot go on: Cannot find name 'verifySession'/);
    expect(steps.filter((s) => s.at === 'output').every((s) => s.status === 'unreached')).toBe(true);
    expect(summaryOf(m, steps, pathOf(m)).ends).toBe('stopped');
  });

  it('follows a chosen branch and reports outputs made on other branches as not produced', () => {
    const clean = buildWorkflow(shop, FN)!;
    const first = pathOf(clean);
    expect(first.nodes).toEqual(['wf:start', S('0'), S('1'), S('1.then.0'), 'wf:error']);
    const d = decisionsOn(clean, first);
    expect(d.map((x) => x.node.id)).toEqual([S('1')]);
    const no = d[0].options.find((o) => o.label === 'no')!;
    const p2 = pathOf(clean, { [S('1')]: no.id });
    expect(p2.nodes.at(-1)).toBe('wf:error');
    const d2 = decisionsOn(clean, p2);
    const p3 = pathOf(clean, { [S('1')]: no.id, [S('3')]: d2[1].options.find((o) => o.label === 'no')!.id });
    expect(p3.nodes.at(-1)).toBe('wf:end');
    const steps = simulate(clean, p3);
    const out = Object.fromEntries(steps.filter((s) => s.at === 'output').map((s) => [clean.outputs.find((o) => o.id === s.ref)!.kind, s.status]));
    expect(out).toMatchObject({ return: 'verified', error: 'skipped' });
    expect(summaryOf(clean, steps, p3)).toMatchObject({ ends: 'normal', skipped: 1 });
  });

  it('groups plain lines at the Function level and draws each one at the Line level', () => {
    const line = buildWorkflow(shop, FN, { level: 'line' })!;
    expect(line.nodes.filter((n) => n.id.startsWith('stmt:')).length).toBe(7);
    const proc = buildWorkflow(shop, FN, { level: 'process' })!;
    expect(proc.nodes.map((n) => n.id)).toEqual(['wf:start', S('2'), 'wf:end']);
  });

  it('opens a called function in place, between the call and what follows it', () => {
    const key = m.nodes.find((n) => n.id === S('2'))!.calls[0].key;
    const open = buildWorkflow(shop, FN, { expanded: new Set([key]) })!;
    const inner = open.nodes.filter((n) => n.depth === 1);
    expect(inner.length).toBeGreaterThan(0);
    expect(inner.every((n) => n.within === 'findUserById')).toBe(true);
    expect(open.edges.some((e) => e.from === S('2') && e.kind === 'enter')).toBe(true);
    expect(open.edges.some((e) => e.to === S('3') && e.kind === 'return')).toBe(true);
    expect(open.edges.some((e) => e.from === S('2') && e.to === S('3'))).toBe(false);
  });
});

describe('module and line workflows (Shop)', () => {
  it('a module takes calls in from other modules and sends work out', () => {
    const m = buildWorkflow(shop, 'module:src/auth/auth.ts', { conflicts })!;
    expect(m.levels).toEqual(['process']);
    expect(m.nodes.some((n) => n.id === FN && n.shape === 'subroutine')).toBe(true);
    const callIn = m.inputs.find((i) => i.id === `in:call:${FN}`)!;
    expect(callIn.parties.length + callIn.more).toBeGreaterThanOrEqual(3);
    expect(callIn.steps).toEqual([FN]);
    expect(m.edges.some((e) => e.from === 'wf:start' && e.to === FN)).toBe(true);
    expect(m.nodes.find((n) => n.id === FN)!.issue?.kind).toBe('contains');
  });

  it('a line shows where control comes from, what it passes and where it goes', () => {
    const m = buildWorkflow(shop, S('2'))!;
    expect(m.startId).toBeNull();
    expect(m.nodes.map((n) => n.id)).toEqual([S('2')]);
    expect(m.inputs.find((i) => i.kind === 'control')?.parties).toEqual([S('1')]);
    expect(m.inputs.find((i) => i.kind === 'value')?.label).toBe('userId');
    expect(m.outputs.find((o) => o.kind === 'call')?.parties).toEqual(['fn:src/auth/auth.ts#findUserById']);
    expect(m.outputs.find((o) => o.kind === 'value')?.label).toBe('user');
    expect(m.outputs.find((o) => o.kind === 'control')?.parties).toEqual([S('3')]);
  });
});

// ---- fixtures for loops, switches, try, COBOL and JCL ----------------------------------------

const span = (path: string, a: number, b = a) => ({ path, startLine: a, endLine: b });
const st = (fn: string, key: string, kind: string, label: string, line: number, end = line, parent?: string): GraphNode => ({
  id: `stmt:${fn}/${key}`, kind: 'statement', label, parentId: parent ?? `fn:${fn}`, span: span(fn.split('#')[0], line, end), detail: { statementKind: kind },
});
const snapOf = (nodes: GraphNode[], flowEdges: FlowEdge[], edges: GraphEdge[] = []) =>
  buildIndex({ nodes, edges, flowEdges, dataFlows: [], links: [], diagnostics: [], checks: [], health: {}, files: [] } as unknown as Snapshot);

describe('control-flow shapes', () => {
  it('a loop repeats its body, then exits by "done"', () => {
    const F = 'a.ts#run';
    const loop = st(F, '0', 'ForOfStatement', 'for (const x of xs)', 2, 4);
    const body = st(F, '0.body.0', 'ExpressionStatement', 'handle(x);', 3, 3, loop.id);
    const after = st(F, '1', 'ReturnStatement', 'return n;', 5);
    const idx = snapOf(
      [{ id: 'fn:a.ts#run', kind: 'function', label: 'run', parentId: null, span: span('a.ts', 1, 6), detail: { signature: 'function run(xs: X[]): number' } }, loop, body, after],
      [{ fromId: loop.id, toId: body.id, kind: 'body' }, { fromId: loop.id, toId: after.id, kind: 'next' }],
    );
    const m = buildWorkflow(idx, 'fn:a.ts#run', { level: 'line' })!;
    expect(m.nodes.find((n) => n.id === loop.id)?.shape).toBe('loop');
    expect(edgeSet(m)).toEqual(expect.arrayContaining(['0-each item-0.body.0', '0.body.0->-0', '0-done-1', '1-returns-wf:end']));
    const p = pathOf(m);
    expect(p.nodes).toEqual(['wf:start', loop.id, body.id, loop.id, after.id, 'wf:end']);
  });

  it('a switch takes each case, and "other" when no default is written', () => {
    const F = 'b.java#pick';
    const sw = st(F, '0', 'switch_expression', 'switch (k)', 2, 6);
    const c0 = st(F, '0.case0', 'switch_block_statement_group', 'case A:', 3, 3, sw.id);
    const b0 = st(F, '0.case0.0', 'return_statement', 'return 1;', 3, 3, c0.id);
    const c1 = st(F, '0.case1', 'switch_block_statement_group', 'case B:', 4, 4, sw.id);
    const b1 = st(F, '0.case1.0', 'expression_statement', 'log();', 4, 4, c1.id);
    const tail = st(F, '1', 'return_statement', 'return 0;', 7);
    const idx = snapOf(
      [{ id: 'fn:b.java#pick', kind: 'function', label: 'pick', parentId: null, span: span('b.java', 1, 8), detail: {} }, sw, c0, b0, c1, b1, tail],
      [{ fromId: sw.id, toId: c0.id, kind: 'case' }, { fromId: c0.id, toId: b0.id, kind: 'body' }, { fromId: sw.id, toId: c1.id, kind: 'case' }, { fromId: c1.id, toId: b1.id, kind: 'body' }, { fromId: sw.id, toId: tail.id, kind: 'next' }],
    );
    const m = buildWorkflow(idx, 'fn:b.java#pick', { level: 'line' })!;
    expect(m.nodes.some((n) => n.id === c0.id)).toBe(false);
    expect(edgeSet(m)).toEqual(expect.arrayContaining(['0-A-0.case0.0', '0-B-0.case1.0', '0-other-1', '0.case1.0->-1', '0.case0.0-returns-wf:end']));
  });

  it('a try runs its body, an error goes to the handler, and both rejoin', () => {
    const F = 'c.py#load';
    const tr = st(F, '0', 'try_statement', 'try:', 2, 6);
    const tb = st(F, '0.try.0', 'expression_statement', 'x = read()', 3, 3, tr.id);
    const ex = st(F, '0.except0', 'except_clause', 'except IOError as e:', 4, 5, tr.id);
    const eb = st(F, '0.except0.0', 'expression_statement', 'x = None', 5, 5, ex.id);
    const tail = st(F, '1', 'return_statement', 'return x', 7);
    const idx = snapOf(
      [{ id: 'fn:c.py#load', kind: 'function', label: 'load', parentId: null, span: span('c.py', 1, 8), detail: {} }, tr, tb, ex, eb, tail],
      [{ fromId: tr.id, toId: tb.id, kind: 'body' }, { fromId: tr.id, toId: ex.id, kind: 'catch' }, { fromId: ex.id, toId: eb.id, kind: 'body' }, { fromId: tr.id, toId: tail.id, kind: 'next' }],
    );
    const m = buildWorkflow(idx, 'fn:c.py#load', { level: 'line' })!;
    expect(edgeSet(m)).toEqual(expect.arrayContaining(['0-try-0.try.0', '0-on IOError-0.except0.0', '0.try.0->-1', '0.except0.0->-1']));
  });

  it('COBOL: a PERFORM is a call to a paragraph and GOBACK ends the program', () => {
    const P = 'P.cbl';
    const main = 'fn:P.cbl#MAIN-PARA';
    const sub = 'fn:P.cbl#1000-INIT';
    const s0 = st(`${P}#MAIN-PARA`, '0', 'perform', 'PERFORM 1000-INIT', 10);
    const s1 = st(`${P}#MAIN-PARA`, '1', 'goback', 'GOBACK', 11);
    const i0 = st(`${P}#1000-INIT`, '0', 'move', 'MOVE 0 TO WS-COUNT', 20);
    const idx = snapOf(
      [
        { id: 'module:P.cbl', kind: 'module', label: 'P', parentId: null, span: span(P, 1, 30), detail: { language: 'cobol', path: P } },
        { id: main, kind: 'function', label: 'MAIN-PARA', parentId: 'module:P.cbl', span: span(P, 9, 12), detail: { role: 'entry', exported: true } },
        { id: sub, kind: 'function', label: '1000-INIT', parentId: 'module:P.cbl', span: span(P, 19, 21), detail: { role: 'paragraph' } },
        { ...s0, parentId: main }, { ...s1, parentId: main }, { ...i0, parentId: sub },
      ],
      [{ fromId: s0.id, toId: s1.id, kind: 'next' }],
      [{ fromId: main, toId: sub, kind: 'calls', span: span(P, 10) }],
    );
    const m = buildWorkflow(idx, main)!;
    expect(m.nodes.find((n) => n.id === s0.id)?.shape).toBe('subroutine');
    expect(edgeSet(m)).toEqual(expect.arrayContaining(['0->-1', '1-returns-wf:end']));
    const mod = buildWorkflow(idx, 'module:P.cbl')!;
    expect(mod.edges.some((e) => e.from === main && e.to === sub)).toBe(true);
    expect(mod.edges.some((e) => e.from === 'wf:start' && e.to === main)).toBe(true);
    const inner = buildWorkflow(idx, sub)!;
    expect(inner.inputs.find((i) => i.kind === 'call')).toMatchObject({ label: 'control', sub: 'performed by 1 component' });
    expect(inner.outputs.find((o) => o.kind === 'return')).toMatchObject({ label: 'control' });
  });

  it('JCL: a job is its steps in order, each running a program, with data sets in and out', () => {
    const J = 'J.jcl';
    const job = 'fn:J.jcl#J1';
    const step = 'fn:J.jcl#J1.STEP1';
    const ex = st(`${J}#J1`, '0', 'exec', 'STEP1 EXEC PGM=CBACT01C', 2);
    const idx = snapOf(
      [
        { id: 'module:J.jcl', kind: 'module', label: 'J', parentId: null, span: span(J, 1, 9), detail: { language: 'jcl', role: 'job', path: J } },
        { id: job, kind: 'function', label: 'J1 JOB', parentId: 'module:J.jcl', span: span(J, 1, 9), detail: { role: 'job' } },
        { id: step, kind: 'function', label: 'STEP1 · CBACT01C', parentId: 'module:J.jcl', span: span(J, 2, 4), detail: { role: 'step', description: 'Runs COBOL program CBACT01C' } },
        { ...ex, parentId: job },
        { id: 'res:ACCT', kind: 'resource', label: 'AWS.ACCTDATA', parentId: null, span: null, detail: { resourceType: 'dataset' } },
        { id: 'res:OUT', kind: 'resource', label: 'AWS.REPORT', parentId: null, span: null, detail: { resourceType: 'dataset' } },
        { id: 'module:CBACT01C.cbl', kind: 'module', label: 'CBACT01C', parentId: null, span: span('CBACT01C.cbl', 1, 9), detail: { language: 'cobol' } },
      ],
      [],
      [
        { fromId: job, toId: step, kind: 'executes', span: span(J, 2) },
        { fromId: step, toId: 'module:CBACT01C.cbl', kind: 'executes', span: span(J, 2) },
        { fromId: step, toId: 'res:ACCT', kind: 'reads', span: span(J, 3) },
        { fromId: step, toId: 'res:OUT', kind: 'writes', span: span(J, 4) },
      ],
    );
    const m = buildWorkflow(idx, 'module:J.jcl')!;
    const n = m.nodes.find((x) => x.id === ex.id)!;
    expect(n).toMatchObject({ shape: 'subroutine', refId: step, sub: 'Runs COBOL program CBACT01C' });
    expect(m.inputs.find((i) => i.kind === 'read')).toMatchObject({ parties: ['res:ACCT'], steps: [ex.id] });
    expect(m.inputs.find((i) => i.kind === 'started')).toMatchObject({ parties: ['outside:project'] });
    expect(m.outputs.find((o) => o.kind === 'write')).toMatchObject({ parties: ['res:OUT'], steps: [ex.id] });
    expect(m.outputs.find((o) => o.kind === 'run')).toMatchObject({ parties: ['module:CBACT01C.cbl'] });
    expect(m.parties.find((p) => p.id === 'res:ACCT')?.shape).toBe('store');
  });
});
