// The Workflow tab: for the selection, what comes in and from where, how it is processed, and what goes out and
// to where, drawn as a flowchart. Built only from recorded control flow, edges, call bindings and cross-language
// links; a form the source does not state is reported as not stated.
import type { Confidence, EdgeKind, FlowKind, GraphEdge, GraphNode, NodeKind, Span } from '@/api/types';
import type { ConflictInfo } from './conflicts';
import { WORD, connectionIssue, issueOfIds, parseSignature, type FlowIssue, type LinkIssue } from './flow';
import { typeLabelOf } from './languages';
import { aggregateFeatureEdges, aggregateModuleEdges, descendants, distinctLabels, featureOf, functionOf, moduleOf, type GraphIndex } from './model';

export type WfLevel = 'process' | 'function' | 'line';
export type WfShape = 'start' | 'end' | 'error' | 'process' | 'decision' | 'loop' | 'io' | 'subroutine' | 'store' | 'more';
export type PartyShape = 'component' | 'store' | 'queue' | 'external' | 'line' | 'outside';
export type IOKind = 'request' | 'response' | 'param' | 'call' | 'return' | 'error' | 'read' | 'write' | 'send' | 'receive' | 'run' | 'started' | 'definitions' | 'value' | 'control' | 'config' | 'store';
export type WfEdgeKind = 'flow' | 'branch' | 'loop' | 'back' | 'error' | 'enter' | 'return';

export interface WfCall {
  calleeId: string;
  label: string;
  bindings: string;
  result: string | null;
  key: string;
  expandable: boolean;
  recursive: boolean;
  expanded: boolean;
  /** Why the call cannot be opened in place, when it cannot. */
  why: string | null;
}

export interface WfNode {
  id: string;
  shape: WfShape;
  label: string;
  sub: string;
  refId: string | null;
  span: Span | null;
  calls: WfCall[];
  issue: FlowIssue | null;
  /** 0 for the selection's own steps; 1+ for steps of a call opened in place. */
  depth: number;
  within: string | null;
  members: number;
}

export interface WfEdge {
  id: string;
  from: string;
  to: string;
  label: string;
  kind: WfEdgeKind;
}

export interface WfParty {
  id: string;
  refId: string | null;
  label: string;
  typeLabel: string;
  shape: PartyShape;
  issue: FlowIssue | null;
}

export interface WfIO {
  id: string;
  dir: 'in' | 'out';
  kind: IOKind;
  /** What is passed: a parameter, rows, a message, a return type. */
  label: string;
  /** How and with whom: "from addToCart", "written to orders". */
  sub: string;
  detail: string[];
  parties: string[];
  more: number;
  /** Process nodes that consume (inputs) or produce (outputs) it; empty when it is the whole process. */
  steps: string[];
  confidence: Confidence;
  span: Span | null;
  issue: LinkIssue | null;
}

export interface WorkflowModel {
  subjectId: string;
  scope: NodeKind;
  level: WfLevel;
  levels: WfLevel[];
  nodes: WfNode[];
  edges: WfEdge[];
  inputs: WfIO[];
  outputs: WfIO[];
  parties: WfParty[];
  startId: string | null;
  endId: string | null;
  errorId: string | null;
  notes: string[];
  issueAware: boolean;
}

export interface WorkflowOptions {
  level?: WfLevel;
  conflicts?: Map<string, ConflictInfo>;
  expanded?: ReadonlySet<string>;
}

export const OUTSIDE = 'outside:project';
export const CAP = { nodes: 60, io: 14, parties: 3, units: 40, depth: 5 };
const END = '\u0000end';
const ERR = '\u0000error';

export function levelsFor(kind: NodeKind): WfLevel[] {
  if (kind === 'function') return ['process', 'function', 'line'];
  if (kind === 'statement') return ['line'];
  return ['process'];
}

// ---- control flow of one function ------------------------------------------------------------

interface FlowIdx {
  next: Map<string, string>;
  prev: Map<string, string>;
  branches: Map<string, { to: string; kind: FlowKind }[]>;
}
const flowCache = new WeakMap<GraphIndex, FlowIdx>();
function flowIndex(idx: GraphIndex): FlowIdx {
  const hit = flowCache.get(idx);
  if (hit) return hit;
  const next = new Map<string, string>();
  const prev = new Map<string, string>();
  const branches = new Map<string, { to: string; kind: FlowKind }[]>();
  for (const f of idx.snap.flowEdges) {
    if (f.kind === 'next') {
      next.set(f.fromId, f.toId);
      prev.set(f.toId, f.fromId);
    } else (branches.get(f.fromId) ?? branches.set(f.fromId, []).get(f.fromId)!).push({ to: f.toId, kind: f.kind });
  }
  const out = { next, prev, branches };
  flowCache.set(idx, out);
  return out;
}

const stmtCache = new WeakMap<GraphIndex, Map<string, GraphNode[]>>();
function statementsOf(idx: GraphIndex, fnId: string): GraphNode[] {
  let m = stmtCache.get(idx);
  if (!m) stmtCache.set(idx, (m = new Map()));
  let list = m.get(fnId);
  if (!list) m.set(fnId, (list = descendants(idx, fnId, 'statement')));
  return list;
}

/** The narrowest statement of a function whose source range holds the given location. */
export function statementAt(idx: GraphIndex, fnId: string, sp: Span | null): string | null {
  if (!sp) return null;
  let best: string | null = null;
  let size = Infinity;
  for (const s of statementsOf(idx, fnId)) {
    const a = s.span;
    if (!a || a.path !== sp.path || sp.startLine < a.startLine || sp.startLine > a.endLine) continue;
    if (a.startLine === sp.startLine && a.startColumn && sp.startColumn && sp.startColumn < a.startColumn) continue;
    if (a.endLine === sp.startLine && a.endColumn && sp.startColumn && sp.startColumn > a.endColumn) continue;
    const z = (a.endLine - a.startLine) * 10_000 + ((a.endColumn ?? 9_999) - (a.startColumn ?? 0));
    if (z < size) {
      size = z;
      best = s.id;
    }
  }
  return best;
}

const lastSeg = (id: string) => {
  const k = id.slice(id.lastIndexOf('/') + 1);
  return k.slice(k.lastIndexOf('.') + 1);
};
/** Clause nodes (case, catch, elif, COBOL WHEN and phrases) carry a named last key segment; statements a number. */
const isClauseId = (id: string) => id.startsWith('stmt:') && !/^\d+$/.test(lastSeg(id));

const LOOP = /^(ForStatement|ForOfStatement|ForInStatement|WhileStatement|DoStatement|for_statement|enhanced_for_statement|while_statement|do_statement)$/;
const TRY = /^(TryStatement|try_statement|try_with_resources_statement)$/;
const SWITCHY = /^(SwitchStatement|switch_statement|switch_expression|match_statement|evaluate|search)$/;
const IFLIKE = /^(IfStatement|if_statement|elif_clause|if)$/;
const RETURN = /^(ReturnStatement|return_statement|yield_statement|goback)$/;
const THROW = /^(ThrowStatement|throw_statement|raise_statement)$/;
const BREAK = /^(BreakStatement|break_statement)$/;
const CONTINUE = /^(ContinueStatement|continue_statement)$/;
const REPEAT = /\b(UNTIL|VARYING|TIMES|FOREVER)\b/i;

type Term = 'return' | 'error' | 'break' | 'continue' | 'goto' | null;
type Cls = 'decision' | 'loop' | 'try' | 'block' | 'plain';
interface Out {
  to: string;
  label: string;
  kind: WfEdgeKind;
}

const kindOf = (n: GraphNode | undefined) => n?.detail?.statementKind ?? '';

function termOf(n: GraphNode): Term {
  const k = kindOf(n);
  const l = n.label;
  if (RETURN.test(k) || /^(GOBACK|EXIT\s+PROGRAM|STOP\s+RUN)\b/i.test(l) || /\bEXEC\s+CICS\s+(XCTL|RETURN)\b/i.test(l)) return 'return';
  if (THROW.test(k) || /\bEXEC\s+CICS\s+ABEND\b/i.test(l)) return 'error';
  if (BREAK.test(k)) return 'break';
  if (CONTINUE.test(k)) return 'continue';
  if (/^GO\s+TO\b/i.test(l) || k === 'go') return 'goto';
  return null;
}

function clauseLabel(n: GraphNode | undefined): string {
  if (!n) return '';
  const l = n.label.trim();
  const m =
    /^case\s+(.+?)\s*(:|->)?$/i.exec(l) ??
    /^when\s+(.+)$/i.exec(l) ??
    /^except(?:ion)?\s*\(?\s*([\w.,\s|]+?)(?:\s+as\s+\w+)?\s*\)?\s*:?$/i.exec(l) ??
    /^catch\s*\(\s*(?:final\s+)?([\w.|\s]+?)\s+\w+\s*\)/i.exec(l) ??
    /^elif\s+(.+?):?$/i.exec(l);
  const v = (m?.[1] ?? l).trim();
  if (/^(default:?|other|_)$/i.test(v)) return 'other';
  return v.length > 28 ? `${v.slice(0, 27)}…` : v;
}

interface Ctx {
  idx: GraphIndex;
  conflicts?: Map<string, ConflictInfo>;
  expanded: ReadonlySet<string>;
  budget: { left: number };
  notes: string[];
  names: (ids: string[]) => Map<string, string>;
}

interface Chart {
  nodes: WfNode[];
  edges: WfEdge[];
  entry: string | null;
  /** Statement id → the node that draws it. */
  nodeOf: Map<string, string>;
  /** Steps that end the function normally (return statements, or the last line). */
  returns: string[];
  throws: string[];
}

const LINK_KINDS = new Set<EdgeKind>(['calls', 'executes']);
const IO_KINDS = new Set<EdgeKind>(['reads', 'writes', 'sends', 'receives', 'requests']);

function chartOf(ctx: Ctx, fnId: string, level: 'function' | 'line', prefix: string, depth: number, stack: string[]): Chart {
  const { idx } = ctx;
  const fi = flowIndex(idx);
  const stmts = statementsOf(idx, fnId);
  const byId = new Map(stmts.map((s) => [s.id, s]));
  const empty: Chart = { nodes: [], edges: [], entry: null, nodeOf: new Map(), returns: [], throws: [] };
  if (!stmts.length) return empty;

  const owner = new Map<string, { p: string | null; k: FlowKind | 'top' }>();
  const mark = (first: string, p: string | null, k: FlowKind | 'top') => {
    let c: string | undefined = first;
    while (c && byId.has(c) && !owner.has(c)) {
      owner.set(c, { p, k });
      c = fi.next.get(c);
    }
  };
  const roots = stmts.filter((s) => s.parentId === fnId && !fi.prev.has(s.id)).sort((a, b) => (a.span?.startLine ?? 0) - (b.span?.startLine ?? 0));
  if (!roots.length) return empty;
  mark(roots[0].id, null, 'top');
  for (const s of stmts) for (const b of fi.branches.get(s.id) ?? []) if (byId.has(b.to)) mark(b.to, s.id, b.kind);

  const br = (id: string) => (fi.branches.get(id) ?? []).filter((b) => byId.has(b.to));
  const isElif = (id: string) => isClauseId(id) && br(id).some((b) => b.kind === 'then');
  const cls = (id: string): Cls => {
    const n = byId.get(id)!;
    const k = kindOf(n);
    const bs = br(id);
    if (LOOP.test(k) || (k === 'perform-inline' && REPEAT.test(n.label))) return 'loop';
    if (TRY.test(k)) return 'try';
    if (bs.some((b) => b.kind === 'then' || b.kind === 'else' || b.kind === 'case' || b.kind === 'catch')) return 'decision';
    if (bs.length) return 'block';
    return 'plain';
  };
  const finallyOf = (p: string) => br(p).find((b) => b.kind === 'finally')?.to ?? null;

  const memo = new Map<string, string>();
  const busy = new Set<string>();
  const cont = (s: string): string => {
    const hit = memo.get(s);
    if (hit) return hit;
    if (busy.has(s)) return END;
    busy.add(s);
    const n = fi.next.get(s);
    const r = n && byId.has(n) ? n : blockEnd(owner.get(s));
    busy.delete(s);
    memo.set(s, r);
    return r;
  };
  const blockEnd = (o: { p: string | null; k: FlowKind | 'top' } | undefined): string => {
    if (!o?.p) return END;
    const p = o.p;
    if (isClauseId(p) && !isElif(p)) {
      const q = owner.get(p);
      if (!q?.p) return END;
      if (q.k === 'catch' || TRY.test(kindOf(byId.get(q.p)))) return finallyOf(q.p) ?? cont(q.p);
      return cont(q.p);
    }
    if (isElif(p)) return cont(p);
    if (cls(p) === 'loop' && o.k === 'body') return p;
    if (TRY.test(kindOf(byId.get(p)))) return o.k === 'finally' ? cont(p) : (finallyOf(p) ?? cont(p));
    return cont(p);
  };
  const enclosing = (s: string, test: (id: string) => boolean): string | null => {
    let p = owner.get(s)?.p ?? null;
    const seen = new Set<string>();
    while (p && !seen.has(p)) {
      seen.add(p);
      if (test(p)) return p;
      p = owner.get(p)?.p ?? null;
    }
    return null;
  };
  const target = (x: string): string => {
    if (!isClauseId(x) || isElif(x)) return x;
    const body = br(x).find((b) => b.kind === 'body' || b.kind === 'then');
    return body ? body.to : blockEnd({ p: x, k: 'body' });
  };
  const caseNo = (to: string) => {
    const m = /\.case(\d+)\.\d+$/.exec(to);
    return m ? `case ${Number(m[1]) + 1}` : 'case';
  };
  const succ = (s: string): Out[] => {
    const n = byId.get(s)!;
    const t = termOf(n);
    if (t === 'return') return [{ to: END, label: 'returns', kind: 'return' }];
    if (t === 'error') return [{ to: ERR, label: 'raises', kind: 'error' }];
    if (t === 'goto') return [{ to: END, label: 'jumps away', kind: 'return' }];
    if (t === 'break') {
      const l = enclosing(s, (p) => cls(p) === 'loop' || SWITCHY.test(kindOf(byId.get(p))));
      return [{ to: l ? cont(l) : cont(s), label: 'break', kind: 'flow' }];
    }
    if (t === 'continue') {
      const l = enclosing(s, (p) => cls(p) === 'loop');
      return [{ to: l ?? cont(s), label: 'next round', kind: 'back' }];
    }
    const bs = br(s);
    const c = cls(s);
    if (c === 'plain') return [{ to: cont(s), label: '', kind: 'flow' }];
    if (c === 'block') return [{ to: target(bs[0].to), label: '', kind: 'flow' }];
    if (c === 'loop') {
      const body = bs.find((b) => b.kind === 'body');
      const els = bs.find((b) => b.kind === 'else');
      const out: Out[] = [];
      if (body) out.push({ to: target(body.to), label: /^(ForOf|ForIn|enhanced_for|for_statement)/.test(kindOf(n)) ? 'each item' : 'repeat', kind: 'loop' });
      out.push({ to: els ? target(els.to) : cont(s), label: 'done', kind: 'branch' });
      return out;
    }
    if (c === 'try') {
      const out: Out[] = [];
      const body = bs.find((b) => b.kind === 'body');
      out.push({ to: body ? target(body.to) : (finallyOf(s) ?? cont(s)), label: 'try', kind: 'flow' });
      for (const b of bs.filter((x) => x.kind === 'catch')) out.push({ to: target(b.to), label: isClauseId(b.to) ? `on ${clauseLabel(byId.get(b.to))}` : 'on error', kind: 'error' });
      return out;
    }
    const k = kindOf(n);
    const out: Out[] = bs
      .filter((b) => b.kind !== 'body' && b.kind !== 'finally')
      .map((b) => {
        const clause = isClauseId(b.to) && !isElif(b.to);
        const label = b.kind === 'then' ? (clause ? clauseLabel(byId.get(b.to)) : 'yes') : b.kind === 'else' ? 'no' : b.kind === 'case' ? (clause ? clauseLabel(byId.get(b.to)) : caseNo(b.to)) : clause ? clauseLabel(byId.get(b.to)) : 'on error';
        return { to: target(b.to), label, kind: 'branch' as const };
      });
    if (IFLIKE.test(k) && !bs.some((b) => b.kind === 'else')) out.push({ to: cont(s), label: 'no', kind: 'branch' });
    else if (SWITCHY.test(k)) {
      const clauses = bs.filter((b) => b.kind === 'case' && isClauseId(b.to));
      if (clauses.length && !clauses.some((b) => clauseLabel(byId.get(b.to)) === 'other')) out.push({ to: cont(s), label: 'other', kind: 'branch' });
    } else if (!IFLIKE.test(k) && !(bs.some((b) => b.kind === 'then') && bs.some((b) => b.kind === 'catch'))) out.push({ to: cont(s), label: 'otherwise', kind: 'branch' });
    return out;
  };

  // Reachable statements from the entry, in visiting order.
  const order: string[] = [];
  const reached = new Set<string>();
  const queue = [roots[0].id];
  const outs = new Map<string, Out[]>();
  while (queue.length) {
    const s = queue.shift()!;
    if (reached.has(s) || !byId.has(s)) continue;
    reached.add(s);
    order.push(s);
    const o = succ(s);
    outs.set(s, o);
    for (const x of o) if (x.to !== END && x.to !== ERR && !reached.has(x.to)) queue.push(x.to);
  }
  const unreachable = stmts.filter((s) => !isClauseId(s.id) && !reached.has(s.id)).length;
  if (unreachable && depth === 0) ctx.notes.push(`${unreachable} line${unreachable === 1 ? '' : 's'} that control never reaches ${unreachable === 1 ? 'is' : 'are'} not drawn`);

  // Edges recorded on each statement's line: calls, programs run, data access.
  const own = new Map<string, GraphEdge[]>();
  const drawnOf = (sid: string | null): string | null => {
    let cur = sid;
    const seen = new Set<string>();
    while (cur && !seen.has(cur)) {
      seen.add(cur);
      if (reached.has(cur)) return cur;
      cur = byId.get(cur)?.parentId ?? null;
    }
    return null;
  };
  for (const e of idx.snap.edges) {
    if (e.fromId !== fnId || !e.span || !(LINK_KINDS.has(e.kind) || IO_KINDS.has(e.kind))) continue;
    const d = drawnOf(statementAt(idx, fnId, e.span));
    if (d) (own.get(d) ?? own.set(d, []).get(d)!).push(e);
  }

  const groupable = (s: string) => cls(s) === 'plain' && !termOf(byId.get(s)!) && !own.has(s);
  const groups = new Map<string, string[]>();
  const headOf = new Map<string, string>();
  for (const s of order) {
    if (level === 'function' && groupable(s)) {
      const p = fi.prev.get(s);
      if (p && reached.has(p) && groupable(p)) continue;
      const members = [s];
      let n = fi.next.get(s);
      while (n && reached.has(n) && groupable(n)) {
        members.push(n);
        n = fi.next.get(n);
      }
      groups.set(s, members);
      for (const m of members) headOf.set(m, s);
    } else {
      groups.set(s, [s]);
      headOf.set(s, s);
    }
  }

  const pid = (s: string) => `${prefix}${s}`;
  const nodeOf = new Map<string, string>();
  for (const [m, h] of headOf) nodeOf.set(m, pid(h));
  for (const s of stmts) if (!nodeOf.has(s.id)) {
    const d = drawnOf(s.id);
    if (d && headOf.has(d)) nodeOf.set(s.id, pid(headOf.get(d)!));
  }

  const flows = idx.snap.dataFlows;
  const nodes: WfNode[] = [];
  const edges: WfEdge[] = [];
  const returns: string[] = [];
  const throws: string[] = [];
  const calleeIds = [...new Set([...own.values()].flat().filter((e) => LINK_KINDS.has(e.kind) && idx.byId.get(e.toId)?.kind === 'function').map((e) => e.toId))];
  const names = ctx.names(calleeIds);
  for (const [h, members] of groups) {
    const n = byId.get(h)!;
    const last = byId.get(members.at(-1)!)!;
    const es = members.flatMap((m) => own.get(m) ?? []);
    const c = cls(h);
    const t = termOf(n);
    const span: Span | null = n.span && last.span ? { path: n.span.path, startLine: n.span.startLine, endLine: last.span.endLine } : n.span;
    const inSpan = (sp: Span | null) => !!sp && !!span && sp.path === span.path && sp.startLine >= span.startLine && sp.startLine <= span.endLine;
    const calls: WfCall[] = [];
    for (const e of es) {
      const callee = idx.byId.get(e.toId);
      if (!LINK_KINDS.has(e.kind) || callee?.kind !== 'function' || calls.some((x) => x.calleeId === e.toId)) continue;
      const df = flows.find((f) => f.fromId === fnId && f.toId === e.toId && inSpan(f.span));
      const key = `${pid(h)}>${e.toId}`;
      const recursive = e.toId === fnId || stack.includes(e.toId);
      const size = statementsOf(idx, e.toId).length;
      const why = recursive ? 'recursive call' : !size ? 'no recorded lines' : depth + 1 > CAP.depth ? `deeper than ${CAP.depth} levels` : null;
      calls.push({
        calleeId: e.toId, label: names.get(e.toId) ?? callee.label, bindings: df?.bindings.map((b) => (b.parameter ? `${b.parameter} ← ${b.argument}` : b.argument)).join(', ') ?? '',
        result: df?.resultBinding ?? null, key, expandable: level === 'function' && c === 'plain' && !why, recursive, expanded: false, why,
      });
    }
    const io = es.filter((e) => IO_KINDS.has(e.kind) || (e.kind === 'executes' && idx.byId.get(e.toId)?.kind !== 'function'));
    const shape: WfShape = c === 'decision' ? 'decision' : c === 'loop' ? 'loop' : calls.length ? 'subroutine' : io.length ? 'io' : 'process';
    const lines = span ? (span.startLine === span.endLine ? `line ${span.startLine}` : `lines ${span.startLine}–${span.endLine}`) : '';
    const step = calls.find((x) => idx.byId.get(x.calleeId)?.detail?.role === 'step');
    const sub = step
      ? (idx.byId.get(step.calleeId)?.detail?.description ?? lines)
      : members.length > 1
        ? `${lines} · ${members.length} lines`
        : io.length && !calls.length
          ? `${lines} · ${[...new Set(io.map((e) => e.kind))].join(', ')} ${[...new Set(io.map((e) => idx.byId.get(e.toId)?.label ?? e.toId))].slice(0, 2).join(', ')}`
          : t === 'return'
            ? `${lines} · returns`
            : t === 'error'
              ? `${lines} · raises an error`
              : c === 'loop'
                ? `${lines} · loop`
                : kindOf(n) === 'perform' && REPEAT.test(n.label)
                  ? `${lines} · repeats`
                  : lines;
    nodes.push({
      id: pid(h), shape, label: n.label, sub, refId: step ? step.calleeId : h, span, calls, issue: issueOfIds(ctx.conflicts, members), depth, within: depth ? (idx.byId.get(fnId)?.label ?? null) : null, members: members.length,
    });
    if (t === 'return' || t === 'goto') returns.push(pid(h));
    if (t === 'error') throws.push(pid(h));
    (outs.get(last.id) ?? []).forEach((o, i) => {
      const to = o.to === END || o.to === ERR ? o.to : (nodeOf.get(o.to) ?? END);
      if (to === END && o.to !== END && o.kind !== 'return') return;
      edges.push({ id: `${pid(h)}>${to}>${i}`, from: pid(h), to, label: o.label, kind: o.kind });
    });
    if ((outs.get(last.id) ?? []).some((o) => o.to === END) && !returns.includes(pid(h))) returns.push(pid(h));
  }
  ctx.budget.left -= nodes.length;

  // Calls opened in place: the callee's steps run between the call and what follows it.
  if (level === 'function') {
    for (const node of [...nodes]) {
      const open = node.calls.filter((x) => x.expandable && ctx.expanded.has(x.key));
      if (!open.length) continue;
      const after = edges.filter((e) => e.from === node.id);
      let pending: { from: string; label: string }[] = [{ from: node.id, label: '' }];
      let opened = false;
      for (const call of open) {
        const size = statementsOf(idx, call.calleeId).length;
        if (size > ctx.budget.left) {
          call.expandable = false;
          call.why = `too large to open here (${size} lines)`;
          continue;
        }
        const sub = chartOf(ctx, call.calleeId, 'function', `${call.key}|`, depth + 1, [...stack, call.calleeId]);
        if (!sub.entry) continue;
        call.expanded = true;
        opened = true;
        nodes.push(...sub.nodes);
        for (const p of pending) edges.push({ id: `${p.from}>${sub.entry}>enter`, from: p.from, to: sub.entry, label: p.from === node.id ? `enters ${call.label}` : 'returns', kind: p.from === node.id ? 'enter' : 'return' });
        pending = [];
        for (const e of sub.edges) {
          if (e.to === END) pending.push({ from: e.from, label: e.label });
          else edges.push(e);
        }
      }
      if (!opened) continue;
      for (const a of after) edges.splice(edges.indexOf(a), 1);
      for (const p of pending) for (const a of after) edges.push({ id: `${p.from}>${a.to}>back`, from: p.from, to: a.to, label: 'returns', kind: 'return' });
    }
  }
  return { nodes, edges, entry: nodeOf.get(roots[0].id) ?? null, nodeOf, returns, throws };
}

// ---- inputs and outputs ----------------------------------------------------------------------

interface IOAcc {
  io: WfIO;
  parties: Set<string>;
  steps: Set<string>;
  conns: { fromId: string; toId: string; span: Span | null }[];
  details: Set<string>;
  inferred: boolean;
}

const paramName = (p: string) => {
  const s = p.replace(/^(@[\w.]+(\([^)]*\))?\s+)+/, '').replace(/^[*.]+/, '').split(/[:=]/)[0].trim();
  return (s.split(/\s+/).at(-1) ?? s).replace(/\?$/, '');
};
const VOID = /^(void|None|Unit|never|undefined|Promise<void>)$/;

interface Scope {
  kind: NodeKind;
  subject: GraphNode;
  inside: (id: string) => boolean;
  fromIn: (e: { fromId: string; span: Span | null }) => boolean;
  toIn: (e: { toId: string }) => boolean;
  /** The inside component an edge end belongs to, at this scope's granularity. */
  step: (insideId: string, span: Span | null) => string | null;
  party: (outsideId: string) => string;
}

function scopeOf(idx: GraphIndex, subject: GraphNode): Scope {
  const sk = subject.kind;
  const id = subject.id;
  const fn = sk === 'statement' ? functionOf(idx, id) : null;
  const ss = subject.span;
  const within = (sp: Span | null) => !!ss && !!sp && sp.path === ss.path && sp.startLine >= ss.startLine && sp.startLine <= ss.endLine;
  const inside = (x: string): boolean => {
    const n = idx.byId.get(x);
    if (!n) return false;
    if (sk === 'application') return n.kind !== 'resource';
    if (sk === 'feature') {
      const m = moduleOf(idx, x);
      return !!m && featureOf(idx, m) === id;
    }
    if (sk === 'module') return moduleOf(idx, x) === id;
    if (sk === 'resource') return x === id;
    if (sk === 'function') return x === id || (n.kind === 'statement' && functionOf(idx, x) === id);
    return false;
  };
  const step = (x: string, sp: Span | null): string | null => {
    if (sk === 'function') return statementAt(idx, id, sp) ?? null;
    if (sk === 'module') return functionOf(idx, x) ?? null;
    if (sk === 'feature') return moduleOf(idx, x);
    if (sk === 'application') return featureOf(idx, moduleOf(idx, x) ?? x);
    return id;
  };
  const party = (x: string) => (sk === 'function' || sk === 'statement' || sk === 'resource' ? (functionOf(idx, x) ?? moduleOf(idx, x) ?? x) : (moduleOf(idx, x) ?? x));
  return {
    kind: sk, subject, inside, step, party,
    fromIn: (e) => (sk === 'statement' ? e.fromId === fn && within(e.span) : inside(e.fromId)),
    toIn: (e) => (sk === 'statement' ? false : inside(e.toId)),
  };
}

function ioOf(idx: GraphIndex, sc: Scope, statementChart: Chart | null) {
  const acc = { in: new Map<string, IOAcc>(), out: new Map<string, IOAcc>() };
  const label = (x: string) => idx.byId.get(x)?.label ?? x;
  const add = (dir: 'in' | 'out', key: string, kind: IOKind, what: string, sub: string, o: { party?: string | null; step?: string | null; conn?: { fromId: string; toId: string; span: Span | null } | null; inferred?: boolean; detail?: string; span?: Span | null } = {}) => {
    const m = acc[dir];
    let a = m.get(key);
    if (!a) {
      a = { io: { id: `${dir}:${key}`, dir, kind, label: what, sub, detail: [], parties: [], more: 0, steps: [], confidence: 'exact', span: o.span ?? o.conn?.span ?? null, issue: null }, parties: new Set(), steps: new Set(), conns: [], details: new Set(), inferred: false };
      m.set(key, a);
    }
    if (o.party) a.parties.add(o.party);
    if (o.step) a.steps.add(o.step);
    if (o.conn) a.conns.push(o.conn);
    if (o.detail) a.details.add(o.detail);
    if (o.inferred) a.inferred = true;
    if (!a.io.span) a.io.span = o.span ?? o.conn?.span ?? null;
    return a;
  };
  const word = (x: string) => {
    const rt = idx.byId.get(x)?.detail?.resourceType;
    return (rt && WORD[rt]) || 'data';
  };
  const subj = sc.subject;
  const sk = sc.kind;
  const flows = idx.snap.dataFlows;

  // A cross-language link replaces the plain request edge recorded on the same line.
  const linked = new Set<string>();
  for (const l of idx.snap.links ?? []) if (l.kind === 'http' || l.kind === 'process' || l.kind === 'rpc') for (const sp of l.spans) linked.add(`${l.fromId}|${sp.path}:${sp.startLine}`);

  const callIn = new Map<string, GraphEdge[]>();
  for (const e of idx.snap.edges) {
    const a = sc.fromIn(e);
    const b = sc.toIn(e);
    if (a === b) continue;
    const conn = { fromId: e.fromId, toId: e.toId, span: e.span };
    const inferred = e.confidence === 'inferred';
    if (a) {
      const st = sc.step(e.fromId, e.span);
      const p = sc.party(e.toId);
      const toN = idx.byId.get(e.toId);
      switch (e.kind) {
        case 'calls': {
          const df = flows.find((f) => f.fromId === e.fromId && f.toId === e.toId && (!e.span || !f.span || (f.span.path === e.span.path && f.span.startLine === e.span.startLine)));
          const args = df?.bindings.map((x) => x.argument).filter(Boolean).join(', ');
          const sig = parseSignature(toN?.kind === 'function' ? toN.detail?.signature : null);
          const back = df?.resultBinding ? `gets back ${sig.returns ?? 'a value'} as ${df.resultBinding}` : sig.returns && !VOID.test(sig.returns) ? `gets back ${sig.returns}` : '';
          // A PERFORM of a paragraph in the same program passes no data; it is drawn as a step, not listed as an output.
          if (sk === 'function' && !args && !sig.known && moduleOf(idx, e.toId) === moduleOf(idx, e.fromId)) break;
          const key = sk === 'function' || sk === 'statement' ? `call:${e.toId}` : `call:${p}`;
          add('out', key, 'call', args || (sig.known ? `(${sig.params.map(paramName).join(', ')})` : 'control'), `passed to ${label(sk === 'function' || sk === 'statement' ? e.toId : p)}`, {
            party: sk === 'function' || sk === 'statement' ? e.toId : p, step: st, conn, inferred, detail: [`${label(e.toId)}${df?.bindings.length ? `(${df.bindings.map((x) => (x.parameter ? `${x.parameter} ← ${x.argument}` : x.argument)).join(', ')})` : ''}`, back].filter(Boolean).join(' · '),
          });
          break;
        }
        case 'executes':
          add('out', `run:${p}`, 'run', toN?.kind === 'function' ? label(e.toId) : `program ${label(e.toId)}`, `started: ${label(p)}`, { party: p, step: st, conn, inferred, detail: e.via });
          break;
        case 'requests': {
          if (e.span && linked.has(`${e.fromId}|${e.span.path}:${e.span.startLine}`)) break;
          const ep = toN?.detail?.endpoint;
          add('out', `req:${p}`, 'request', ep ? `HTTP ${ep.method} ${ep.path}` : 'HTTP request', `sent to ${label(p)}`, { party: p, step: st, conn, inferred, detail: e.via });
          break;
        }
        case 'writes':
          add('out', `write:${p}`, 'write', word(e.toId), `written to ${label(p)}`, { party: p, step: st, conn, inferred, detail: e.via });
          break;
        case 'sends':
          add('out', `send:${p}`, 'send', 'message', `sent to ${label(p)}`, { party: p, step: st, conn, inferred, detail: e.via });
          break;
        case 'reads':
          add('in', `read:${p}`, 'read', word(e.toId), `read from ${label(p)}`, { party: p, step: st, conn, inferred, detail: e.via });
          break;
        case 'receives':
          add('in', `recv:${p}`, 'receive', 'message', `received from ${label(p)}`, { party: p, step: st, conn, inferred, detail: e.via });
          break;
        case 'imports':
        case 'includes':
        case 'inherits':
          if (sk === 'function' || sk === 'statement') break;
          add('in', 'defs', 'definitions', 'definitions', 'used from', { party: p, step: null, conn, inferred, detail: `${e.kind} ${label(e.toId)}` });
          break;
        case 'maps':
        case 'stored-in':
          add('out', `store:${p}`, 'store', word(e.toId), `${e.kind === 'maps' ? 'mapped to' : 'stored in'} ${label(p)}`, { party: p, step: st, conn, inferred });
          break;
        case 'configures':
          add('out', `cfg:${p}`, 'config', 'settings', `configure ${label(p)}`, { party: p, step: st, conn, inferred, detail: e.via });
          break;
      }
    } else {
      const st = sc.step(e.toId, null);
      const p = sc.party(e.fromId);
      switch (e.kind) {
        case 'calls':
          (callIn.get(e.toId) ?? callIn.set(e.toId, []).get(e.toId)!).push(e);
          break;
        case 'executes':
          add('in', `started:${e.toId}`, 'started', label(e.toId), `started by ${label(p)}`, { party: p, step: st, conn, inferred, detail: e.via });
          break;
        case 'imports':
        case 'includes':
        case 'inherits':
          add('out', 'defs', 'definitions', 'definitions', 'used by', { party: p, step: null, conn, inferred, detail: `${label(e.fromId)} ${e.kind === 'inherits' ? 'extends' : e.kind} it` });
          break;
        case 'writes':
        case 'sends':
          add('in', `w:${p}`, e.kind === 'sends' ? 'receive' : 'write', e.kind === 'sends' ? 'message' : word(e.toId), `${e.kind === 'sends' ? 'sent' : 'written'} by ${label(p)}`, { party: p, step: st, conn, inferred, detail: e.via });
          break;
        case 'reads':
        case 'receives':
          add('out', `r:${p}`, e.kind === 'receives' ? 'send' : 'read', e.kind === 'receives' ? 'message' : word(e.toId), `${e.kind === 'receives' ? 'consumed' : 'read'} by ${label(p)}`, { party: p, step: st, conn, inferred, detail: e.via });
          break;
        case 'stored-in':
        case 'maps':
          add('in', `held:${p}`, 'store', word(e.fromId), `${e.kind === 'maps' ? 'mapped from' : 'holds'} ${label(p)}`, { party: p, step: st, conn, inferred });
          break;
      }
    }
  }

  // Cross-language links: an HTTP call matched to the route that serves it, a started program, an RPC.
  const routeClients = new Map<string, Set<string>>();
  for (const l of idx.snap.links ?? []) {
    if (l.kind !== 'http' && l.kind !== 'process' && l.kind !== 'rpc') continue;
    const sp = l.spans[0] ?? null;
    const a = sc.fromIn({ fromId: l.fromId, span: sp });
    const b = sc.toIn({ toId: l.toId });
    if (a === b) continue;
    const inferred = l.confidence === 'inferred';
    const conn = { fromId: l.fromId, toId: l.toId, span: sp };
    if (a) {
      const route = idx.byId.get(l.toId)?.detail?.route;
      const p = sc.party(l.toId);
      add('out', `x:${p}`, 'request', route ? `HTTP ${route}` : l.evidence, `served by ${label(l.toId)}`, { party: sc.kind === 'function' || sc.kind === 'statement' ? l.toId : p, step: sc.step(l.fromId, sp), conn, inferred, detail: `${l.fromLanguage ?? '?'} → ${l.toLanguage ?? '?'} · ${l.evidence}` });
    } else {
      const set = routeClients.get(l.toId) ?? routeClients.set(l.toId, new Set()).get(l.toId)!;
      set.add(sc.party(l.fromId));
      const a2 = add('in', `route:${l.toId}`, 'request', '', '', { party: sc.party(l.fromId), step: sc.step(l.toId, null), conn, inferred, detail: `${label(l.fromId)} (${l.fromLanguage ?? '?'}) · ${l.evidence}` });
      a2.io.label ||= idx.byId.get(l.toId)?.detail?.route ? `HTTP ${idx.byId.get(l.toId)!.detail!.route}` : l.evidence;
    }
  }

  for (const a of acc.in.values()) if (!a.io.sub && a.parties.size) a.io.sub = `from ${[...a.parties].map(label).slice(0, 2).join(', ')}`;

  // Routes, jobs, schedules and scripts started from outside the project.
  const entries = sk === 'statement' ? [] : sk === 'function' ? [subj] : sk === 'resource' ? [] : idx.snap.nodes.filter((n) => n.kind === 'function' && sc.inside(n.id));
  for (const n of entries) {
    const d = n.detail;
    const st = sc.step(n.id, null);
    if (d?.route) {
      const clients = routeClients.get(n.id);
      const a2 = add('in', `route:${n.id}`, 'request', `HTTP ${d.route}`, clients?.size ? `from ${[...clients].map(label).slice(0, 2).join(', ')}` : 'from a client outside the project', { party: clients?.size ? null : OUTSIDE, step: st });
      a2.io.label = `HTTP ${d.route}`;
      a2.io.sub = clients?.size ? `from ${[...clients].map(label).slice(0, 2).join(', ')}${clients.size > 2 ? ` and ${clients.size - 2} more` : ''}` : 'from a client outside the project';
      const ret = parseSignature(d.signature).returns;
      add('out', `resp:${n.id}`, 'response', `HTTP response${ret && !VOID.test(ret) ? ` (${ret})` : ''}`, clients?.size ? 'back to the caller' : 'back to the client', { party: clients?.size ? null : OUTSIDE, step: st });
      for (const c of clients ?? []) acc.out.get(`resp:${n.id}`)!.parties.add(c);
      if (d.security?.length) acc.in.get(`route:${n.id}`)!.details.add(`access: ${d.security.map((r) => r.rule).join('; ')}`);
    } else if (d?.role === 'job' && !idx.snap.edges.some((e) => e.kind === 'executes' && e.toId === n.id)) add('in', `started:${n.id}`, 'started', n.label, 'submitted by a scheduler or an operator', { party: OUTSIDE, step: st });
    else if (d?.role === 'scheduled') add('in', `started:${n.id}`, 'started', n.label, 'runs on a schedule', { party: OUTSIDE, step: st, detail: d.description });
    else if (d?.role === 'entry' && n.label === '__main__') add('in', `started:${n.id}`, 'started', 'script run', 'run from the command line', { party: OUTSIDE, step: st });
  }

  // Calls into the selection: one input per entry point, with the callers and what each passes.
  for (const [target, es] of callIn) {
    const tn = idx.byId.get(target);
    const sig = parseSignature(tn?.kind === 'function' ? tn.detail?.signature : null);
    const st = sc.step(target, null);
    const callers = [...new Set(es.map((e) => sc.party(e.fromId)))];
    const dfs = flows.filter((f) => f.toId === target && es.some((e) => e.fromId === f.fromId));
    const conns = es.map((e) => ({ fromId: e.fromId, toId: e.toId, span: e.span }));
    const inferred = es.some((e) => e.confidence === 'inferred');
    const verb = tn?.detail?.language === 'cobol' || idx.byId.get(moduleOf(idx, target) ?? '')?.detail?.language === 'cobol' ? 'performed' : 'called';
    if (sk === 'function' && sig.known && sig.params.length) {
      for (const [pi, prm] of sig.params.entries()) {
        if (prm === '*' || prm === '/') continue;
        const name = paramName(prm);
        const bound = (f: (typeof dfs)[number]) => f.bindings.filter((x, bi) => x.parameter === name || (!x.parameter && bi === pi));
        const by = dfs.filter((f) => bound(f).length > 0);
        const a2 = add('in', `param:${name}`, 'param', prm, by.length ? `from ${[...new Set(by.map((f) => label(sc.party(f.fromId))))].slice(0, 2).join(', ')}` : `from ${callers.length} caller${callers.length === 1 ? '' : 's'}`, { step: st, inferred });
        for (const f of by) {
          a2.parties.add(sc.party(f.fromId));
          for (const x of bound(f)) a2.details.add(x.argument === '(default)' ? `${label(f.fromId)} leaves it at its default` : `${label(f.fromId)} passes ${x.argument}`);
        }
        if (!by.length) for (const c of callers) a2.parties.add(c);
        a2.conns.push(...conns.filter((c) => !by.length || by.some((f) => f.fromId === c.fromId)));
      }
    } else {
      const what = sk === 'function' ? (sig.known ? 'no arguments' : verb === 'performed' ? 'control' : 'arguments not recorded') : `${tn?.label ?? target}${sig.known ? `(${sig.params.map(paramName).join(', ')})` : ''}`;
      const a2 = add('in', `call:${target}`, 'call', what, `${verb} by ${callers.length} component${callers.length === 1 ? '' : 's'}`, { step: st, inferred });
      for (const c of callers) a2.parties.add(c);
      a2.conns.push(...conns);
      for (const f of dfs) if (f.bindings.length) a2.details.add(`${label(f.fromId)} passes ${f.bindings.map((x) => (x.parameter ? `${x.parameter} ← ${x.argument}` : x.argument)).join(', ')}`);
    }
    const stored = dfs.filter((f) => f.resultBinding);
    const ret = sig.returns && !VOID.test(sig.returns) ? sig.returns : null;
    if (ret || stored.length || verb === 'performed') {
      const a2 = add('out', `ret:${target}`, 'return', ret ?? (verb === 'performed' ? 'control' : 'a value'), `returned to ${callers.length === 1 ? label(callers[0]) : `${callers.length} callers`}`, { step: sk === 'function' ? null : st, inferred });
      for (const c of callers) a2.parties.add(c);
      for (const f of stored) a2.details.add(`${label(f.fromId)} stores it as ${f.resultBinding}`);
      if (!ret && !stored.length && verb !== 'performed') a2.details.add('the form of the value is not stated in the source');
    }
  }
  if (sk === 'function' && !callIn.size && parseSignature(subj.detail?.signature).params.length) {
    const fromRoute = !!subj.detail?.route;
    for (const prm of parseSignature(subj.detail?.signature).params.filter((x) => x !== '*' && x !== '/')) add('in', `param:${paramName(prm)}`, 'param', prm, fromRoute ? 'from the HTTP request' : 'no caller found in the analyzed code', {});
  }
  if (sk === 'function') {
    const thrown = statementsOf(idx, subj.id).filter((s) => termOf(s) === 'error');
    if (thrown.length) {
      const callers = [...new Set((callIn.get(subj.id) ?? []).map((e) => sc.party(e.fromId)))];
      const a2 = add('out', 'error', 'error', thrown.length === 1 ? thrown[0].label : `${thrown.length} errors`, callers.length ? `raised to ${callers.length === 1 ? label(callers[0]) : `${callers.length} callers`}` : 'raised to the caller', { party: callers.length ? null : OUTSIDE, span: thrown[0].span });
      for (const c of callers) a2.parties.add(c);
      for (const s of thrown) {
        a2.steps.add(s.id);
        a2.details.add(`line ${s.span?.startLine ?? '?'}: ${s.label}`);
      }
    }
    const ret = parseSignature(subj.detail?.signature).returns;
    if (ret && !VOID.test(ret) && !acc.out.has(`ret:${subj.id}`) && !subj.detail?.route) add('out', `ret:${subj.id}`, 'return', ret, 'returned to the caller', { party: OUTSIDE });
  }

  // A single line: the lines before it, the values it uses, the result it stores and where control goes next.
  if (sk === 'statement' && statementChart) {
    const me = statementChart.nodeOf.get(subj.id);
    const fn = functionOf(idx, subj.id);
    for (const e of statementChart.edges) {
      if (e.to === me && e.from !== me) add('in', 'control', 'control', 'control', 'comes from', { party: e.from, detail: e.label ? `${e.label}` : undefined });
      if (e.from === me && e.to !== me) {
        if (e.to === END) add('out', 'return', 'return', 'value', 'returned to the caller', { party: OUTSIDE, span: subj.span });
        else if (e.to === ERR) add('out', 'error', 'error', subj.label, 'raised to the caller', { party: OUTSIDE, span: subj.span });
        else add('out', `control:${e.label || 'next'}`, 'control', e.label || 'next', 'continues to', { party: e.to });
      }
    }
    const ss = subj.span;
    for (const f of flows) {
      if (f.fromId !== fn || !ss || !f.span || f.span.path !== ss.path || f.span.startLine < ss.startLine || f.span.startLine > ss.endLine) continue;
      for (const x of f.bindings) add('in', `value:${x.argument}`, 'value', x.argument, `passed as ${x.parameter || 'an argument'} of ${label(f.toId)}`, { span: f.span });
      if (f.resultBinding) add('out', `value:${f.resultBinding}`, 'value', f.resultBinding, `holds the result of ${label(f.toId)}`, { span: f.span });
    }
  }

  const finish = (a: IOAcc): WfIO => {
    const parties = [...a.parties];
    return {
      ...a.io, parties: parties.slice(0, CAP.parties), more: Math.max(0, parties.length - CAP.parties), steps: [...a.steps], detail: [...a.details].slice(0, 12),
      confidence: a.inferred ? 'inferred' : 'exact', issue: a.conns.length ? connectionIssue(idx, a.conns) : null,
    };
  };
  const ORDER: IOKind[] = ['request', 'started', 'param', 'call', 'receive', 'read', 'write', 'value', 'control', 'store', 'definitions', 'response', 'return', 'error', 'send', 'run', 'config'];
  const sort = (xs: WfIO[]) => xs.sort((x, y) => ORDER.indexOf(x.kind) - ORDER.indexOf(y.kind) || (x.kind === 'param' ? 0 : x.label.localeCompare(y.label)));
  return { inputs: sort([...acc.in.values()].map(finish)), outputs: sort([...acc.out.values()].map(finish)) };
}

// ---- process of a module, feature or the application -----------------------------------------

function unitsChart(ctx: Ctx, units: GraphNode[], links: { from: string; to: string; label: string }[], entries: Set<string>): Chart {
  const ids = new Set(units.map((u) => u.id));
  const names = ctx.names(units.map((u) => u.id));
  const nodes: WfNode[] = units.map((u) => ({
    id: u.id, shape: u.kind === 'resource' ? 'store' : 'subroutine', label: names.get(u.id) ?? u.label, sub: [typeLabelOf(ctx.idx, u.id), u.detail?.route].filter(Boolean).join(' · '),
    refId: u.id, span: u.span, calls: [], issue: issueOfIds(ctx.conflicts, [u.id]), depth: 0, within: null, members: 1,
  }));
  const edges: WfEdge[] = links.filter((l) => ids.has(l.from) && ids.has(l.to) && l.from !== l.to).map((l, i) => ({ id: `${l.from}>${l.to}>${i}`, from: l.from, to: l.to, label: l.label, kind: 'flow' }));
  const hasIn = new Set(edges.map((e) => e.to));
  const starts = units.filter((u) => entries.has(u.id));
  const first = starts.length ? starts : units.filter((u) => !hasIn.has(u.id));
  const nodeOf = new Map(units.map((u) => [u.id, u.id]));
  const outIds = new Set(edges.map((e) => e.from));
  return { nodes, edges, entry: null, nodeOf, returns: units.filter((u) => !outIds.has(u.id)).map((u) => u.id), throws: first.map((u) => u.id) };
}

const kindsLabel = (kinds: EdgeKind[], count: number) => `${kinds.filter((k) => k !== 'imports' || kinds.length === 1).slice(0, 2).join(', ')}${count > 1 ? ` ×${count}` : ''}`;

// ---- the model -------------------------------------------------------------------------------

export function buildWorkflow(idx: GraphIndex, subjectId: string, opts: WorkflowOptions = {}): WorkflowModel | null {
  const subject = idx.byId.get(subjectId);
  if (!subject) return null;
  const levels = levelsFor(subject.kind);
  const level = opts.level && levels.includes(opts.level) ? opts.level : subject.kind === 'function' ? 'function' : levels[0];
  const notes: string[] = [];
  const nameCache = new Map<string, Map<string, string>>();
  const ctx: Ctx = {
    idx, conflicts: opts.conflicts, expanded: opts.expanded ?? new Set(), budget: { left: CAP.nodes }, notes,
    names: (ids) => {
      const k = ids.join('|');
      return nameCache.get(k) ?? nameCache.set(k, distinctLabels(idx, ids, subjectId)).get(k)!;
    },
  };
  const sc = scopeOf(idx, subject);
  let chart: Chart;
  let entryLinks: string[] = [];
  let mapStep: (raw: string) => string | null = (raw) => raw;
  let withTerminals = true;

  if (subject.kind === 'function') {
    if (level === 'process') {
      const line = chartOf({ ...ctx, budget: { left: 1e9 }, notes: [] }, subjectId, 'line', '', 0, [subjectId]);
      const steps = line.nodes.filter((n) => n.shape === 'subroutine' || n.shape === 'io').sort((a, b) => (a.span?.startLine ?? 0) - (b.span?.startLine ?? 0));
      const kept = steps.slice(0, CAP.nodes);
      if (steps.length > kept.length) notes.push(`${steps.length - kept.length} more steps are not drawn`);
      chart = { nodes: kept.map((n) => ({ ...n, calls: n.calls.map((c) => ({ ...c, expandable: false, why: 'open it at the Function level' })) })), edges: [], entry: kept[0]?.id ?? null, nodeOf: line.nodeOf, returns: kept.length ? [kept.at(-1)!.id] : [], throws: [] };
      for (let i = 1; i < kept.length; i++) chart.edges.push({ id: `${kept[i - 1].id}>${kept[i].id}`, from: kept[i - 1].id, to: kept[i].id, label: '', kind: 'flow' });
      if (!kept.length) notes.push('It makes no calls and touches no data, so the process has no steps to draw');
      else notes.push('Shows the calls and data access in the order they appear; decisions and every line are at the Function and Line levels');
      const keptIds = new Set(kept.map((n) => n.id));
      mapStep = (raw) => {
        const n = line.nodeOf.get(raw);
        return n && keptIds.has(n) ? n : null;
      };
    } else {
      const full = chartOf(ctx, subjectId, level === 'line' ? 'line' : 'function', '', 0, [subjectId]);
      chart = full;
      mapStep = (raw) => full.nodeOf.get(raw) ?? null;
      if (ctx.budget.left < 0) notes.push('The chart is larger than the drawing limit; open the source for the rest');
    }
  } else if (subject.kind === 'statement') {
    const fn = functionOf(idx, subjectId);
    const line = fn ? chartOf({ ...ctx, budget: { left: 1e9 }, notes: [] }, fn, 'line', '', 0, [fn]) : null;
    const me = line ? line.nodes.find((n) => n.id === line.nodeOf.get(subjectId)) : undefined;
    chart = { nodes: me ? [{ ...me, calls: me.calls.map((c) => ({ ...c, expandable: false, why: 'open the function to follow calls' })) }] : [], edges: [], entry: me?.id ?? null, nodeOf: line?.nodeOf ?? new Map(), returns: [], throws: [] };
    if (!me) notes.push('Control never reaches this line, or it is part of a clause drawn with its statement');
    withTerminals = false;
    const io = ioOf(idx, sc, line);
    return finishModel(idx, ctx, subject, level, levels, chart, io, () => me?.id ?? null, false, notes, opts);
  } else if (subject.kind === 'resource') {
    chart = { nodes: [{ id: subjectId, shape: 'store', label: subject.label, sub: typeLabelOf(idx, subjectId), refId: subjectId, span: subject.span, calls: [], issue: issueOfIds(opts.conflicts, [subjectId]), depth: 0, within: null, members: 1 }], edges: [], entry: subjectId, nodeOf: new Map(), returns: [], throws: [] };
    withTerminals = false;
    mapStep = () => subjectId;
  } else if (subject.kind === 'module' && (subject.detail?.language === 'jcl' || subject.detail?.role === 'job' || subject.detail?.role === 'proc')) {
    const scopeFn = (idx.children.get(subjectId) ?? []).find((c) => c.kind === 'function' && /^(job|proc|instream-proc)$/.test(c.detail?.role ?? ''));
    chart = scopeFn ? chartOf(ctx, scopeFn.id, 'line', '', 0, [scopeFn.id]) : { nodes: [], edges: [], entry: null, nodeOf: new Map(), returns: [], throws: [] };
    const byRef = new Map(chart.nodes.map((n) => [n.refId, n.id]));
    mapStep = (raw) => byRef.get(raw) ?? (scopeFn && raw === scopeFn.id ? chart.entry : null);
  } else {
    let units: GraphNode[];
    let links: { from: string; to: string; label: string }[];
    if (subject.kind === 'module') {
      units = descendants(idx, subjectId, 'function').filter((f) => f.parentId === subjectId || idx.byId.get(f.parentId ?? '')?.kind !== 'function');
      const ids = new Set(units.map((u) => u.id));
      const agg = new Map<string, { from: string; to: string; n: number }>();
      for (const e of idx.snap.edges) {
        if (!LINK_KINDS.has(e.kind)) continue;
        const a = functionOf(idx, e.fromId);
        const b = functionOf(idx, e.toId);
        if (!a || !b || a === b || !ids.has(a) || !ids.has(b)) continue;
        const k = `${a}>${b}`;
        const x = agg.get(k) ?? agg.set(k, { from: a, to: b, n: 0 }).get(k)!;
        x.n++;
      }
      links = [...agg.values()].map((x) => ({ from: x.from, to: x.to, label: x.n > 1 ? `calls ×${x.n}` : 'calls' }));
      mapStep = (raw) => (ids.has(raw) ? raw : null);
    } else if (subject.kind === 'feature') {
      units = (idx.children.get(subjectId) ?? []).filter((c) => c.kind === 'module' || c.kind === 'resource');
      const ids = new Set(units.map((u) => u.id));
      links = aggregateModuleEdges(idx).filter((m) => ids.has(m.fromId) && ids.has(m.toId)).map((m) => ({ from: m.fromId, to: m.toId, label: kindsLabel(m.kinds, m.count) }));
      mapStep = (raw) => (ids.has(raw) ? raw : null);
    } else {
      units = idx.features.filter((f) => f.detail?.role !== 'external');
      const ids = new Set(units.map((u) => u.id));
      links = aggregateFeatureEdges(idx).filter((m) => ids.has(m.fromId) && ids.has(m.toId)).map((m) => ({ from: m.fromId, to: m.toId, label: kindsLabel(m.kinds, m.count) }));
      mapStep = (raw) => (ids.has(raw) ? raw : null);
    }
    if (units.length > CAP.units) {
      notes.push(`${units.length - CAP.units} more components are not drawn`);
      units = units.slice(0, CAP.units);
    }
    const io = ioOf(idx, sc, null);
    const entries = new Set(io.inputs.flatMap((i) => i.steps.map((s) => mapStep(s)).filter((x): x is string => !!x)));
    chart = unitsChart(ctx, units, links, entries);
    entryLinks = chart.throws;
    chart.throws = [];
    return finishModel(idx, ctx, subject, level, levels, chart, io, mapStep, true, notes, opts, entryLinks);
  }
  const io = ioOf(idx, sc, null);
  return finishModel(idx, ctx, subject, level, levels, chart, io, mapStep, withTerminals, notes, opts, entryLinks);
}

function finishModel(
  idx: GraphIndex, ctx: Ctx, subject: GraphNode, level: WfLevel, levels: WfLevel[], chart: Chart, io: { inputs: WfIO[]; outputs: WfIO[] },
  mapStep: (raw: string) => string | null, withTerminals: boolean, notes: string[], opts: WorkflowOptions, entryIds: string[] = [],
): WorkflowModel {
  const nodes = [...chart.nodes];
  const edges = [...chart.edges];
  let startId: string | null = null;
  let endId: string | null = null;
  let errorId: string | null = null;
  if (withTerminals) {
    startId = 'wf:start';
    endId = 'wf:end';
    nodes.unshift({ id: startId, shape: 'start', label: 'Start', sub: subject.label, refId: null, span: null, calls: [], issue: null, depth: 0, within: null, members: 0 });
    nodes.push({ id: endId, shape: 'end', label: 'End', sub: subject.kind === 'function' ? 'returns to the caller' : 'work done', refId: null, span: null, calls: [], issue: null, depth: 0, within: null, members: 0 });
    const firsts = entryIds.length ? entryIds : chart.entry ? [chart.entry] : [];
    const trigger = (f: string) => (firsts.length > 1 ? io.inputs.find((x) => x.steps.some((s) => mapStep(s) === f))?.label ?? '' : '');
    if (firsts.length) firsts.forEach((f, i) => edges.unshift({ id: `start>${f}>${i}`, from: startId!, to: f, label: trigger(f).length > 26 ? `${trigger(f).slice(0, 25)}…` : trigger(f), kind: 'flow' }));
    else edges.push({ id: 'start>end', from: startId, to: endId, label: '', kind: 'flow' });
    for (const e of edges) {
      if (e.to === END) e.to = endId;
      if (e.to === ERR) {
        errorId = 'wf:error';
        e.to = errorId;
      }
    }
    if (chart.nodeOf.size === 0 || subject.kind !== 'function') for (const r of chart.returns) if (!edges.some((e) => e.from === r && e.to === endId)) edges.push({ id: `${r}>end`, from: r, to: endId, label: '', kind: 'flow' });
    if (subject.kind === 'function' && level === 'process') for (const r of chart.returns) edges.push({ id: `${r}>end`, from: r, to: endId, label: '', kind: 'flow' });
    if (errorId) nodes.push({ id: errorId, shape: 'error', label: 'Ends with an error', sub: 'raised to the caller', refId: null, span: null, calls: [], issue: null, depth: 0, within: null, members: 0 });
  } else for (let i = edges.length - 1; i >= 0; i--) if (edges[i].to === END || edges[i].to === ERR) edges.splice(i, 1);

  // Keep only drawn ids; anything beyond the node budget becomes one "more" box.
  if (nodes.length > CAP.nodes + 3) {
    const keep = new Set<string>([startId, endId, errorId].filter((x): x is string => !!x));
    const order: string[] = [];
    const q = startId ? [startId] : chart.entry ? [chart.entry] : [];
    const seen = new Set<string>();
    while (q.length && order.length < CAP.nodes) {
      const x = q.shift()!;
      if (seen.has(x)) continue;
      seen.add(x);
      order.push(x);
      for (const e of edges) if (e.from === x && !seen.has(e.to)) q.push(e.to);
    }
    for (const x of order) keep.add(x);
    const dropped = nodes.filter((n) => !keep.has(n.id)).length;
    if (dropped) {
      const more = 'wf:more';
      notes.push(`${dropped} more steps are not drawn`);
      const kept = nodes.filter((n) => keep.has(n.id));
      kept.push({ id: more, shape: 'more', label: `${dropped} more steps`, sub: 'open the source or a lower level', refId: null, span: null, calls: [], issue: null, depth: 0, within: null, members: dropped });
      nodes.length = 0;
      nodes.push(...kept);
      const rewired: WfEdge[] = [];
      for (const e of edges) {
        if (!keep.has(e.from)) continue;
        rewired.push(keep.has(e.to) ? e : { ...e, id: `${e.id}>more`, to: more });
      }
      edges.length = 0;
      edges.push(...rewired.filter((e, i, all) => all.findIndex((x) => x.from === e.from && x.to === e.to && x.label === e.label) === i));
    }
  }
  const ids = new Set(nodes.map((n) => n.id));
  const cleanEdges = edges.filter((e) => ids.has(e.from) && ids.has(e.to));

  const mapIO = (x: WfIO): WfIO => ({ ...x, steps: [...new Set(x.steps.map(mapStep).filter((s): s is string => !!s && ids.has(s)))] });
  const cut = (list: WfIO[], what: string) => {
    if (list.length > CAP.io) notes.push(`${list.length - CAP.io} more ${what} are not drawn`);
    return list.slice(0, CAP.io).map(mapIO);
  };
  const inputs = cut(io.inputs, 'inputs');
  const outputs = cut(io.outputs, 'outputs');
  const partyIds = [...new Set([...inputs, ...outputs].flatMap((x) => x.parties))];
  const real = partyIds.filter((p) => idx.byId.has(p) && !p.startsWith('wf:') && !ids.has(p));
  const names = distinctLabels(idx, real, subject.id);
  const parties: WfParty[] = partyIds.map((p) => {
    if (p === OUTSIDE) return { id: p, refId: null, label: 'Outside the project', typeLabel: 'Not in the analyzed code', shape: 'outside', issue: null };
    const n = idx.byId.get(p);
    const own = nodes.find((x) => x.id === p);
    if (!n) return { id: p, refId: null, label: own?.label ?? p, typeLabel: own?.sub ?? '', shape: 'line', issue: own?.issue ?? null };
    const rt = n.detail?.resourceType;
    const shape: PartyShape = n.kind === 'resource' ? (rt === 'queue' || rt === 'topic' ? 'queue' : rt === 'api' || rt === 'service' || rt === 'auth-provider' || rt === 'program' || rt === 'package' ? 'external' : 'store') : n.kind === 'statement' ? 'line' : 'component';
    return { id: p, refId: p, label: n.kind === 'statement' ? `Line ${n.span?.startLine ?? ''}: ${n.label}` : (names.get(p) ?? n.label), typeLabel: typeLabelOf(idx, p), shape, issue: issueOfIds(opts.conflicts, [p]) };
  });
  return { subjectId: subject.id, scope: subject.kind, level, levels, nodes, edges: cleanEdges, inputs, outputs, parties, startId, endId, errorId, notes: [...new Set([...notes, ...ctx.notes])], issueAware: !!opts.conflicts };
}
