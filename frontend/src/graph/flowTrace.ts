// Simulation of a flow: a step-by-step walk along the recorded relationships, and the contract checks
// for the selected component. It runs no code. Each step says what is passed and what comes back as
// the source states it, and whether that is exact, matched by a rule, not stated, or failing: a
// connection with a finding on it, or a component that receives its input and then cannot go on.
import type { Span } from '@/api/types';
import { spanText, type GraphIndex } from './model';
import { LAYERS, parseSignature, type FlowIssue, type FlowItem, type FlowLink, type FlowModel, type IssueRef, type LayerId } from './flow';

export type StepStatus = 'verified' | 'inferred' | 'check' | 'broken' | 'blocked' | 'unreached';

export interface TraceStep {
  n: number;
  linkId: string;
  fromId: string;
  toId: string;
  kind: FlowLink['kind'] | 'process';
  input: string;
  output: string;
  status: StepStatus;
  /** Why the step has this status, in plain words. */
  reason: string;
  span: Span | null;
  rule?: string;
  issues: IssueRef[];
}

const MAX_STEPS = 80;
const isInside = (it: FlowItem | undefined) => it?.place === 'subject' || it?.place === 'inner';
const errorsOf = (i: FlowIssue | null | undefined) => (i && i.kind !== 'affected' && i.severity === 'error' ? i : null);
const short = (s: string, n = 150) => (s.length > n ? `${s.slice(0, n - 1)}…` : s);
const where = (r: IssueRef | undefined) => (r ? `${short(r.message)}${r.span ? ` (${spanText(r.span)})` : ''}` : '');

/** Components inside the flow whose own code has an error: they receive input but cannot complete. */
export function blockedItems(m: FlowModel): FlowItem[] {
  if (m.scope === 'application' || m.scope === 'feature') return [];
  const flagged = m.items.filter((i) => isInside(i) && errorsOf(i.issue));
  const hasChildFlag = flagged.some((i) => i.kind !== 'module');
  return flagged.filter((i) => !(i.kind === 'module' && hasChildFlag));
}

function statusOf(l: FlowLink): { status: StepStatus; reason: string; issues: IssueRef[] } {
  if (l.issue) {
    const first = l.issue.refs[0];
    return {
      status: 'broken',
      issues: l.issue.refs,
      reason: l.issue.state === 'broken' ? `this connection is not established correctly: ${where(first)}` : `a finding travels along this connection: ${where(first)}`,
    };
  }
  const mismatch = l.items.find((i) => i.bound !== null && i.required !== null && i.bound < i.required);
  if (mismatch) return { status: 'check', issues: [], reason: `the call binds ${mismatch.bound} of the ${mismatch.required} required parameters` };
  const open = l.items.find((i) => /not stated/.test(i.input) || /not stated/.test(i.output));
  if (open) return { status: 'check', issues: [], reason: 'the source does not state the argument or return form here' };
  if (l.confidence === 'inferred') return { status: 'inferred', issues: [], reason: `matched by rule ${l.items.find((i) => i.rule)?.rule ?? 'of the framework catalog'}, not written literally` };
  return { status: 'verified', issues: [], reason: l.items.find((i) => i.span)?.span ? 'stated in the source at the cited line' : 'stated in the source' };
}

const layerRank = (it: FlowItem | undefined) => (it ? LAYERS.findIndex((l) => l.id === it.layer) : 9);

/** Walks the flow from where work enters to where it ends. Each relationship is taken once, in layer order. */
export function traceOf(m: FlowModel): TraceStep[] {
  const item = new Map(m.items.map((i) => [i.id, i]));
  const blocked = new Set(blockedItems(m).map((i) => i.id));
  const out = new Map<string, FlowLink[]>();
  const incoming = new Set<string>();
  for (const l of m.links) {
    if (l.kind === 'contains' && m.scope === 'module') continue;
    (out.get(l.fromId) ?? out.set(l.fromId, []).get(l.fromId)!).push(l);
    incoming.add(l.toId);
  }
  for (const list of out.values()) list.sort((a, b) => layerRank(item.get(a.toId)) - layerRank(item.get(b.toId)) || (item.get(a.toId)?.label ?? '').localeCompare(item.get(b.toId)?.label ?? ''));
  let starts = m.items.filter((i) => !incoming.has(i.id) && (out.has(i.id) || blocked.has(i.id)));
  if (!starts.length) starts = m.items.filter((i) => i.id === m.subjectId);
  starts.sort((a, b) => layerRank(a) - layerRank(b) || a.label.localeCompare(b.label));
  const seen = new Set<string>();
  const stopped = new Set<string>();
  const steps: TraceStep[] = [];

  const stop = (id: string) => {
    const it = item.get(id)!;
    stopped.add(id);
    const got = m.links.filter((l) => l.toId === id && l.kind !== 'contains').slice(0, 3);
    const first = it.issue!.refs.find((r) => r.severity === 'error') ?? it.issue!.refs[0];
    steps.push({
      n: steps.length + 1, linkId: `process:${id}`, fromId: id, toId: id, kind: 'process',
      input: got.length ? `received ${got.map((l) => `${l.items[0].input} from ${item.get(l.fromId)?.label ?? l.fromId}`).join('; ')}` : 'no recorded input',
      output: 'nothing: processing stops here', status: 'blocked', span: first?.span ?? it.span,
      reason: `${it.label} gets its input but cannot go on: ${where(first)}${it.issue!.refs.length > 1 ? ` (+${it.issue!.refs.length - 1} more)` : ''}`, issues: it.issue!.refs,
    });
  };

  const walk = (id: string, depth: number, dead: string | null) => {
    if (depth > 14) return;
    let deadBy = dead;
    if (!deadBy && blocked.has(id) && !stopped.has(id) && steps.length < MAX_STEPS) {
      stop(id);
      deadBy = id;
    }
    for (const l of out.get(id) ?? []) {
      if (seen.has(l.id) || steps.length >= MAX_STEPS) continue;
      seen.add(l.id);
      const first = l.items[0];
      let s = statusOf(l);
      const from = item.get(l.fromId);
      if (deadBy) s = { status: 'unreached', issues: [], reason: `not reached while ${item.get(deadBy)?.label ?? 'an earlier step'} fails` };
      else if ((s.status === 'verified' || s.status === 'inferred') && from && !isInside(from) && errorsOf(from.issue))
        s = { status: 'check', issues: from.issue!.refs, reason: `${from.label} has its own errors, so what it sends may be wrong: ${where(from.issue!.refs[0])}` };
      steps.push({
        n: steps.length + 1, linkId: l.id, fromId: l.fromId, toId: l.toId, kind: l.kind,
        input: l.items.length > 1 ? `${first.input} (+${l.items.length - 1} more)` : first.input,
        output: first.output, status: s.status, reason: s.reason, span: first.span, rule: first.rule, issues: s.issues,
      });
      walk(l.toId, depth + 1, deadBy);
    }
  };
  for (const s of starts) walk(s.id, 0, null);
  return steps;
}

export type CheckState = 'pass' | 'warn' | 'fail' | 'info';
export interface ContractCheck {
  id: string;
  state: CheckState;
  title: string;
  detail: string;
}

/** What the analysis can confirm about the selected component's inputs and outputs. */
export function contractChecks(idx: GraphIndex, m: FlowModel): ContractCheck[] {
  const checks: ContractCheck[] = [];
  const subject = idx.byId.get(m.subjectId);
  const label = (id: string) => m.items.find((i) => i.id === id)?.label ?? idx.byId.get(id)?.label ?? id;
  const flowLinks = m.links.filter((l) => l.kind !== 'contains');
  const brokenLinks = flowLinks.filter((l) => l.issue);
  if (brokenLinks.length)
    checks.push({
      id: 'connections', state: 'fail', title: 'Connections are established',
      detail: `${brokenLinks.length} connection${brokenLinks.length === 1 ? '' : 's'} with a finding: ${brokenLinks.slice(0, 3).map((l) => `${label(l.fromId)} → ${label(l.toId)} (${where(l.issue!.refs[0])})`).join('; ')}${brokenLinks.length > 3 ? `; ${brokenLinks.length - 3} more` : ''}.`,
    });
  else if (m.issueAware) checks.push({ id: 'connections', state: 'pass', title: 'Connections are established', detail: 'No connection in this flow has a finding on it.' });
  if (!subject || m.scope === 'application' || m.scope === 'feature') {
    const inferred = m.links.filter((l) => l.confidence === 'inferred').length;
    checks.push({ id: 'evidence', state: inferred ? 'info' : 'pass', title: 'Evidence', detail: `${m.links.length - inferred} of ${m.links.length} connections are stated in the source${inferred ? `; ${inferred} are matched by a rule` : ''}.` });
    return checks;
  }
  const stops = blockedItems(m);
  const upstreamBad = m.items.filter((i) => !isInside(i) && errorsOf(i.issue) && m.links.some((l) => l.fromId === i.id && isInside(m.items.find((x) => x.id === l.toId))));
  if (upstreamBad.length)
    checks.push({ id: 'input-valid', state: 'warn', title: 'Input comes from sound components', detail: `${upstreamBad.slice(0, 4).map((i) => i.label).join(', ')} ${upstreamBad.length === 1 ? 'has' : 'have'} errors of their own, so what ${upstreamBad.length === 1 ? 'it sends' : 'they send'} may be wrong.` });
  if (stops.length)
    checks.push({ id: 'processing', state: 'fail', title: 'Processes its input', detail: stops.slice(0, 3).map((i) => `${i.label}: ${where(i.issue!.refs.find((r) => r.severity === 'error') ?? i.issue!.refs[0])}`).join('; ') + '. It receives its input but cannot go on until this is fixed.' });
  else if (m.issueAware) {
    const warns = m.items.filter((i) => isInside(i) && i.issue && i.issue.kind !== 'affected');
    const hit = m.items.find((i) => isInside(i) && i.issue?.kind === 'affected');
    checks.push(
      warns.length
        ? { id: 'processing', state: 'warn', title: 'Processes its input', detail: `Warnings inside: ${where(warns[0].issue!.refs[0])}.` }
        : hit
          ? { id: 'processing', state: 'warn', title: 'Processes its input', detail: `No finding in its own code, but it uses code that has one: ${where(hit.issue!.refs[0])}.` }
          : { id: 'processing', state: 'pass', title: 'Processes its input', detail: 'No finding in its own code.' },
    );
  }
  const inbound = new Set(m.links.filter((l) => l.kind !== 'contains' && !isInside(m.items.find((i) => i.id === l.fromId)) && isInside(m.items.find((i) => i.id === l.toId))).map((l) => l.fromId));
  const routeIn = subject.detail?.route || (m.scope === 'module' && m.items.some((i) => i.route));
  checks.push(
    inbound.size
      ? { id: 'in-source', state: 'pass', title: 'Input has a source', detail: `Called or fed by ${[...inbound].slice(0, 4).map(label).join(', ')}${inbound.size > 4 ? ` and ${inbound.size - 4} more` : ''}.` }
      : routeIn
        ? { id: 'in-source', state: 'pass', title: 'Input has a source', detail: `Entered from outside the project as ${subject.detail?.route ?? 'a route'}.` }
        : { id: 'in-source', state: 'info', title: 'Input has a source', detail: 'No caller or feeder was found in the analyzed code. It may be an entry point, or called from outside the project.' },
  );
  const sig = parseSignature(subject.kind === 'function' ? subject.detail?.signature : null);
  if (subject.kind === 'function' && sig.known && sig.required !== null) {
    const calls = m.links.filter((l) => l.toId === subject.id).flatMap((l) => l.items).filter((i) => i.bound !== null && i.kind === 'calls');
    const bad = calls.filter((i) => (i.bound ?? 0) < sig.required!);
    if (calls.length)
      checks.push(bad.length
        ? { id: 'in-args', state: 'warn', title: 'Callers supply every parameter', detail: `${bad.length} of ${calls.length} calls bind fewer than the ${sig.required} required parameters (${bad.slice(0, 2).map((i) => label(i.fromId)).join(', ')}).` }
        : { id: 'in-args', state: 'pass', title: 'Callers supply every parameter', detail: `All ${calls.length} recorded calls bind the ${sig.required} required parameters.` });
  }
  const leaves = m.links.some((l) => l.fromId === subject.id && l.kind !== 'contains' && l.kind !== 'next') || m.links.some((l) => {
    const from = m.items.find((i) => i.id === l.fromId);
    const to = m.items.find((i) => i.id === l.toId);
    return from?.place === 'inner' && (to?.place === 'downstream' || to?.place === 'both');
  });
  checks.push(
    leaves || sig.returns
      ? { id: 'out', state: 'pass', title: 'Output goes somewhere', detail: leaves ? `Sends to ${[...new Set(m.links.filter((l) => !isInside(m.items.find((i) => i.id === l.toId)) && l.kind !== 'contains').map((l) => label(l.toId)))].slice(0, 4).join(', ') || 'other components'}.` : `Returns ${sig.returns}.` }
      : { id: 'out', state: 'info', title: 'Output goes somewhere', detail: 'No outgoing call, write, message or return type was found, so nothing leaves this component as far as the analysis can see.' },
  );
  const inferred = m.links.filter((l) => l.confidence === 'inferred').length;
  checks.push({ id: 'evidence', state: inferred ? 'info' : 'pass', title: 'Evidence strength', detail: `${m.links.length - inferred} of ${m.links.length} connections are stated in the source${inferred ? `; ${inferred} are matched by a rule and should be confirmed` : ''}.` });
  if (subject.detail?.route)
    checks.push((subject.detail.security?.length ?? 0) > 0
      ? { id: 'access', state: 'pass', title: 'Access rule on the route', detail: subject.detail.security!.map((r) => r.rule).slice(0, 3).join('; ') }
      : { id: 'access', state: 'warn', title: 'Access rule on the route', detail: 'No access rule was found for this route. It may be open, or protected somewhere the analysis does not read.' });
  const open = m.links.filter((l) => !l.issue && statusOf(l).status === 'check').length;
  if (open) checks.push({ id: 'format', state: 'info', title: 'Forms of input and output', detail: `${open} connection${open === 1 ? '' : 's'} do not state the argument or return form in the source.` });
  return checks;
}

export const layerLabel = (id: LayerId) => LAYERS.find((l) => l.id === id)?.label ?? id;
