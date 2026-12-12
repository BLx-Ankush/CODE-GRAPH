// One path through a workflow, and its simulation: inputs arrive, each step on the path runs, and the outputs that
// path produces leave. Nothing is executed; a step with an error of its own stops the run, and what follows is not
// reached. Outputs made only on other branches are reported as not produced on this path.
import type { Span } from '@/api/types';
import { spanText } from './model';
import type { IssueRef } from './flow';
import type { WfEdge, WfIO, WfNode, WorkflowModel } from './workflow';

export type WfStatus = 'verified' | 'inferred' | 'check' | 'broken' | 'blocked' | 'unreached' | 'skipped';

export interface WfPath {
  nodes: string[];
  edges: string[];
}

export interface WfStep {
  n: number;
  id: string;
  at: 'input' | 'node' | 'output';
  ref: string;
  edgeId: string | null;
  status: WfStatus;
  title: string;
  detail: string[];
  reason: string;
  span: Span | null;
  issues: IssueRef[];
}

const MAX = 200;
const short = (s: string, n = 150) => (s.length > n ? `${s.slice(0, n - 1)}…` : s);
const where = (r: IssueRef | undefined) => (r ? `${short(r.message)}${r.span ? ` (${spanText(r.span)})` : ''}` : '');

export function outsOf(m: WorkflowModel): Map<string, WfEdge[]> {
  const out = new Map<string, WfEdge[]>();
  for (const e of m.edges) (out.get(e.from) ?? out.set(e.from, []).get(e.from)!).push(e);
  return out;
}

/** Follows the chosen branch at each decision, the first one otherwise; a loop body runs once, then the loop exits. */
export function pathOf(m: WorkflowModel, choices: Record<string, string> = {}): WfPath {
  const outs = outsOf(m);
  const first = m.startId ?? m.nodes[0]?.id;
  if (!first) return { nodes: [], edges: [] };
  const nodes = [first];
  const edges: string[] = [];
  const taken = new Map<string, number>();
  let cur = first;
  for (let i = 0; i < MAX; i++) {
    const list = outs.get(cur) ?? [];
    if (!list.length || cur === m.endId || cur === m.errorId) break;
    const chosen = list.find((e) => e.id === choices[cur]);
    let pick = chosen && !(list.length > 1 && (taken.get(chosen.id) ?? 0) >= 1 && (chosen.kind === 'loop' || chosen.kind === 'back')) ? chosen : undefined;
    pick ??= list.find((e) => !taken.has(e.id)) ?? list.find((e) => e.kind !== 'loop' && e.kind !== 'back') ?? list[0];
    if ((taken.get(pick.id) ?? 0) >= 2) break;
    taken.set(pick.id, (taken.get(pick.id) ?? 0) + 1);
    edges.push(pick.id);
    cur = pick.to;
    nodes.push(cur);
  }
  return { nodes, edges };
}

/** The decisions a path passes through, with the branch it takes at each. */
export function decisionsOn(m: WorkflowModel, path: WfPath): { node: WfNode; options: WfEdge[]; chosen: string }[] {
  const outs = outsOf(m);
  const byId = new Map(m.nodes.map((n) => [n.id, n]));
  const seen = new Set<string>();
  const out: { node: WfNode; options: WfEdge[]; chosen: string }[] = [];
  path.nodes.forEach((id, i) => {
    const options = outs.get(id) ?? [];
    if (options.length < 2 || seen.has(id)) return;
    seen.add(id);
    out.push({ node: byId.get(id)!, options, chosen: path.edges[i] ?? options[0].id });
  });
  return out;
}

const partyError = (m: WorkflowModel, io: WfIO) => m.parties.find((p) => io.parties.includes(p.id) && p.issue?.kind === 'direct' && p.issue.severity === 'error');

function ioStatus(m: WorkflowModel, io: WfIO): { status: WfStatus; reason: string; issues: IssueRef[] } {
  if (io.issue?.state === 'broken') return { status: 'broken', reason: `the connection is not established correctly: ${where(io.issue.refs[0])}`, issues: io.issue.refs };
  if (io.issue) return { status: 'check', reason: `a finding travels along this connection: ${where(io.issue.refs[0])}`, issues: io.issue.refs };
  const bad = partyError(m, io);
  if (bad && io.dir === 'in') return { status: 'check', reason: `${bad.label} has errors of its own, so what it sends may be wrong: ${where(bad.issue!.refs[0])}`, issues: bad.issue!.refs };
  if (io.confidence === 'inferred') return { status: 'inferred', reason: 'matched by a rule (a framework convention or a URL match), not written literally', issues: [] };
  return { status: 'verified', reason: io.span ? 'stated in the source at the cited line' : 'stated in the source', issues: [] };
}

export function simulate(m: WorkflowModel, path: WfPath): WfStep[] {
  const byId = new Map(m.nodes.map((n) => [n.id, n]));
  const steps: WfStep[] = [];
  const push = (s: Omit<WfStep, 'n'>) => steps.push({ ...s, n: steps.length + 1 });
  for (const io of m.inputs) {
    const s = ioStatus(m, io);
    push({ id: io.id, at: 'input', ref: io.id, edgeId: null, status: s.status, title: `${io.label} ${io.sub}`, detail: io.detail, reason: s.reason, span: io.span, issues: s.issues });
  }
  let blocked: WfNode | null = null;
  const reached = new Set<string>();
  path.nodes.forEach((id, i) => {
    const n = byId.get(id);
    if (!n) return;
    const edgeId = i > 0 ? path.edges[i - 1] : null;
    const title = n.shape === 'start' ? `Start: ${n.sub}` : n.shape === 'end' ? 'Ends normally' : n.shape === 'error' ? 'Ends with an error raised by the code' : n.label;
    const detail = n.calls.map((c) => `${c.label}(${c.bindings})${c.result ? ` → ${c.result}` : ''}`);
    if (blocked) {
      push({ id: `node:${id}:${i}`, at: 'node', ref: id, edgeId, status: 'unreached', title, detail, reason: `not reached while ${blocked.label} fails`, span: n.span, issues: [] });
      return;
    }
    const iss = n.issue;
    if (iss && iss.kind !== 'affected' && iss.severity === 'error') {
      blocked = n;
      const first = iss.refs.find((r) => r.severity === 'error') ?? iss.refs[0];
      push({ id: `node:${id}:${i}`, at: 'node', ref: id, edgeId, status: 'blocked', title, detail, reason: `${n.label} gets its input but cannot go on: ${where(first)}${iss.refs.length > 1 ? ` (+${iss.refs.length - 1} more)` : ''}`, span: first?.span ?? n.span, issues: iss.refs });
      return;
    }
    reached.add(id);
    const status: WfStatus = iss ? 'check' : 'verified';
    const reason = iss?.kind === 'affected' ? `it uses code with a finding: ${where(iss.refs[0])}` : iss ? `warnings: ${where(iss.refs[0])}` : n.span ? 'stated in the source at the cited line' : 'stated in the source';
    push({ id: `node:${id}:${i}`, at: 'node', ref: id, edgeId, status, title, detail, reason, span: n.span, issues: iss?.refs ?? [] });
  });
  const last = path.nodes.at(-1);
  const terminals = !!m.endId;
  const normal = !blocked && (!terminals || last === m.endId);
  const failed = !blocked && !!m.errorId && last === m.errorId;
  for (const io of m.outputs) {
    const base = { id: io.id, at: 'output' as const, ref: io.id, edgeId: null, title: `${io.label} ${io.sub}`, detail: io.detail, span: io.span };
    if (blocked) {
      push({ ...base, status: 'unreached', reason: `not produced: ${(blocked as WfNode).label} stops first`, issues: [] });
      continue;
    }
    const produced = io.steps.length ? io.steps.some((s) => reached.has(s)) : io.kind === 'error' ? failed : io.kind === 'return' || io.kind === 'response' ? normal : normal || failed;
    if (!produced) {
      push({ ...base, status: 'skipped', reason: io.steps.length ? 'not produced on this path; it comes from a step on another branch' : failed ? 'not produced: this path ends with an error' : 'not produced on this path', issues: [] });
      continue;
    }
    const s = ioStatus(m, io);
    push({ ...base, status: s.status, reason: s.reason, issues: s.issues });
  }
  return steps;
}

export interface WfSummary {
  inputs: number;
  brokenInputs: number;
  produced: number;
  skipped: number;
  unreached: number;
  stopsAt: string | null;
  ends: 'normal' | 'error' | 'stopped' | 'open';
}

export function summaryOf(m: WorkflowModel, steps: WfStep[], path: WfPath): WfSummary {
  const outs = steps.filter((s) => s.at === 'output');
  const stop = steps.find((s) => s.status === 'blocked');
  const last = path.nodes.at(-1);
  return {
    inputs: m.inputs.length,
    brokenInputs: steps.filter((s) => s.at === 'input' && s.status === 'broken').length,
    produced: outs.filter((s) => s.status !== 'skipped' && s.status !== 'unreached').length,
    skipped: outs.filter((s) => s.status === 'skipped').length,
    unreached: outs.filter((s) => s.status === 'unreached').length,
    stopsAt: stop ? stop.title : null,
    ends: stop ? 'stopped' : last && last === m.errorId ? 'error' : last && last === m.endId ? 'normal' : 'open',
  };
}
