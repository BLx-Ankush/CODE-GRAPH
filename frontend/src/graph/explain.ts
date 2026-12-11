// Composes the conflict details (intended, observed, why, where, affected,
// evidence) for one node. Every line carries the source it comes from. When
// nothing states the intended behavior, the result says so instead of guessing.
import type { Diagnostic, Requirement } from '@/api/types';
import type { ConflictInfo } from './conflicts';
import { descendants, featureOf, functionOf, labelOf, moduleOf, qualifiedLabel, spanText, type GraphIndex } from './model';
import { typeLabelOf } from './languages';

export interface Sourced {
  text: string;
  source: string;
  tone?: 'danger' | 'warning' | 'success' | 'neutral';
}

export interface Explanation {
  nodeId: string;
  title: string;
  typeLabel: string;
  kind: ConflictInfo['kind'];
  intended: Sourced[];
  observed: Sourced[];
  why: Sourced[];
  where: { diagnostic: Diagnostic; text: string; fn: string | null; statement: string | null }[];
  affected: { moduleId: string; label: string; feature: string | null; via: string[] }[];
  evidence: Sourced[];
  rootCauses: Diagnostic[];
  plain: string[];
}


/** Plain-language meaning of the backend's rule ids (shown in Learning Mode). */
export const RULE_PLAIN: Record<string, string> = {
  'unresolved-reference': 'The code uses a name that is not defined anywhere the compiler can see, so the program cannot be built until the name exists or the call changes.',
  'missing-module': 'The code imports a package or file that is not part of the analyzed project, so anything using it cannot be checked.',
  'missing-import': 'The code imports a project file that does not exist.',
  'behavior-check-failed': 'A test ran and produced a different result from the one it expects.',
  'type-mismatch': 'A value does not have the type the code around it expects.',
};

function relevantRequirements(idx: GraphIndex, nodeId: string, reqs: Requirement[]): Requirement[] {
  const names = new Set<string>([labelOf(idx, nodeId)]);
  for (const d of descendants(idx, nodeId)) if (d.kind === 'function' || d.kind === 'module') names.add(d.label);
  const fn = functionOf(idx, nodeId);
  if (fn) names.add(labelOf(idx, fn));
  const mod = moduleOf(idx, nodeId);
  if (mod) names.add(labelOf(idx, mod));
  const words = [...names].filter((n) => n.length >= 4).map((n) => n.toLowerCase());
  return reqs.filter((r) => words.some((w) => r.text.toLowerCase().includes(w)));
}

export function explainNode(idx: GraphIndex, nodeId: string, c: ConflictInfo | undefined, reqs: Requirement[] = []): Explanation {
  const n = idx.byId.get(nodeId);
  const conflict = c ?? { kind: null, severity: null, suspected: false, own: [], diagnostics: [], affectedBy: [], coverage: [], checks: [], validation: 'unchecked' as const };
  const intended: Sourced[] = [];
  const observed: Sourced[] = [];
  const why: Sourced[] = [];
  const evidence: Sourced[] = [];
  const plain: string[] = [];
  const target = n?.kind === 'statement' ? functionOf(idx, nodeId) : nodeId;
  const t = target ? idx.byId.get(target) : undefined;

  // What is intended: only from declared responsibilities, signatures, tests and recorded requirements.
  if (n?.detail?.description) intended.push({ text: n.detail.description, source: n.detail.descriptionSource === 'docstring' ? 'Docstring' : n.detail.descriptionSource === 'javadoc' ? 'Javadoc' : n.detail.descriptionSource === 'comment' ? 'Header comment' : 'Declared responsibility (codegraph.json)' });
  if (t && t !== n && t.detail?.signature) intended.push({ text: t.detail.signature, source: `Declared signature of ${t.label}` });
  if (n?.detail?.signature) intended.push({ text: n.detail.signature, source: 'Declared signature' });
  const mod = moduleOf(idx, nodeId);
  if (n?.kind !== 'module' && mod && idx.byId.get(mod)?.detail?.description) intended.push({ text: idx.byId.get(mod)!.detail!.description!, source: idx.byId.get(mod)!.detail!.descriptionSource === 'docstring' ? `Docstring of ${labelOf(idx, mod)}` : idx.byId.get(mod)!.detail!.descriptionSource === 'javadoc' ? `Javadoc of ${labelOf(idx, mod)}` : `Responsibility of ${labelOf(idx, mod)} (codegraph.json)` });
  for (const ch of conflict.checks.slice(0, 6)) {
    if (ch.name.endsWith('#skipped') || /skipped/i.test(ch.id.split('#')[1] ?? '')) continue;
    intended.push({ text: ch.name, source: `Behavior check · ${ch.status}`, tone: ch.status === 'passed' ? 'success' : ch.status === 'failed' ? 'danger' : 'neutral' });
  }
  for (const r of relevantRequirements(idx, nodeId, reqs)) intended.push({ text: r.text, source: `Project ${r.kind} (brain/history.md, ${r.origin})` });

  // What is happening instead.
  for (const d of conflict.diagnostics) observed.push({ text: d.message, source: `${d.evidence.map((e) => `${e.check}${e.code ? ` ${e.code}` : ''}`).join(' + ')} · ${spanText(d.span)}`, tone: d.severity === 'error' ? 'danger' : 'warning' });
  for (const d of conflict.coverage) observed.push({ text: `Only partly analyzed: ${d.message}`, source: `Coverage limit · ${d.evidence.map((e) => `${e.check}${e.code ? ` ${e.code}` : ''}`).join(' + ')} · ${spanText(d.span)}`, tone: 'neutral' });
  for (const ch of conflict.checks.filter((x) => x.status === 'failed')) {
    const ea = ch.expected !== undefined || ch.actual !== undefined ? ` Expected ${JSON.stringify(ch.expected)}, actual ${JSON.stringify(ch.actual)}.` : '';
    observed.push({ text: `${ch.name} failed.${ea}`, source: 'Behavior check', tone: 'danger' });
  }
  const skipped = conflict.checks.filter((x) => x.status === 'skipped');
  if (skipped.length) observed.push({ text: `${skipped.length} behavior check file${skipped.length === 1 ? '' : 's'} did not run: ${skipped[0].detail}`, source: 'Behavior checks', tone: 'warning' });
  if (conflict.kind === 'affected' && !conflict.diagnostics.length) {
    for (const d of conflict.affectedBy) observed.push({ text: `No finding in ${n?.label ?? nodeId} itself. It reaches ${d.moduleId ? labelOf(idx, d.moduleId) : 'the project'}, where: ${d.message}`, source: 'Impact path (resolved calls and imports)', tone: 'warning' });
  }

  // Why it is a problem: consequences that the snapshot itself records.
  const compile = idx.snap.checks.find((x) => x.kind === 'compile');
  if (conflict.diagnostics.some((d) => d.severity === 'error') && compile?.status === 'failed') why.push({ text: `The project type check fails (${compile.name}: ${compile.detail}), so the code cannot be built as it is.`, source: compile.id, tone: 'danger' });
  const skippedAll = idx.snap.checks.filter((x) => x.status === 'skipped');
  if (conflict.diagnostics.length && skippedAll.length) why.push({ text: `${skippedAll.length} behavior check file${skippedAll.length === 1 ? ' is' : 's are'} skipped while this stands, so their behavior is unverified.`, source: 'Snapshot checks', tone: 'warning' });
  const reach = new Set(conflict.diagnostics.flatMap((d) => d.affectedNodeIds.map((id) => moduleOf(idx, id)).filter(Boolean) as string[]));
  if (reach.size) why.push({ text: `${reach.size} other module${reach.size === 1 ? '' : 's'} reach this code through resolved calls or imports and may fail with it.`, source: 'Impact paths', tone: 'warning' });
  for (const d of conflict.diagnostics) {
    if (d.causeStatus !== 'confirmed') why.push({ text: `The cause is ${d.causeStatus}: the evidence shows the symptom but has not established the cause.`, source: `causeStatus · ${d.rule}`, tone: 'neutral' });
  }
  if (conflict.coverage.length) why.push({ text: 'Part of this component depends on code the analyzer could not resolve, so findings in that part may be missing.', source: 'Coverage limit', tone: 'neutral' });

  // Where.
  const where = conflict.diagnostics.map((d) => {
    const fn = d.nodeId ? functionOf(idx, d.nodeId) : null;
    const st = d.nodeId && idx.byId.get(d.nodeId)?.kind === 'statement' ? idx.byId.get(d.nodeId)!.label : null;
    return { diagnostic: d, text: spanText(d.span), fn: fn ? labelOf(idx, fn) : null, statement: st };
  });

  // What else is affected, grouped by module.
  const byModule = new Map<string, Set<string>>();
  const sources = conflict.kind === 'affected' ? conflict.affectedBy : conflict.diagnostics;
  for (const d of sources) {
    for (const id of conflict.kind === 'affected' ? [d.moduleId ?? 'app'] : d.affectedNodeIds) {
      const m = moduleOf(idx, id) ?? id;
      if (m === mod && conflict.kind !== 'affected') continue;
      const set = byModule.get(m) ?? new Set<string>();
      if (idx.byId.get(id)?.kind === 'function') set.add(labelOf(idx, id));
      byModule.set(m, set);
    }
  }
  const affected = [...byModule.entries()].map(([m, via]) => ({ moduleId: m, label: labelOf(idx, m), feature: featureOf(idx, m) ? labelOf(idx, featureOf(idx, m)!) : null, via: [...via] }));

  for (const d of conflict.diagnostics) for (const e of d.evidence) evidence.push({ text: e.message, source: `${e.check}${e.code ? ` ${e.code}` : ''}`, tone: d.severity === 'error' ? 'danger' : 'warning' });
  for (const ch of conflict.checks.filter((x) => x.status !== 'passed')) evidence.push({ text: `${ch.name}: ${ch.detail}`, source: `${ch.origin} check · ${ch.status}`, tone: ch.status === 'failed' ? 'danger' : 'neutral' });
  if (compile) evidence.push({ text: `${compile.name}: ${compile.detail}`, source: `${compile.id} · ${compile.status}`, tone: compile.status === 'failed' ? 'danger' : 'success' });

  // Learning Mode: plain-language reading of the same facts.
  const typeName = n ? typeLabelOf(idx, nodeId) : 'Component';
  const typeWord = typeName.toLowerCase();
  if (n?.kind === 'module') {
    const used = new Set(idx.snap.edges.filter((e) => moduleOf(idx, e.toId) === nodeId && moduleOf(idx, e.fromId) !== nodeId).map((e) => labelOf(idx, moduleOf(idx, e.fromId) ?? e.fromId)));
    plain.push(`${n.label} is a module: one file (${n.detail?.path ?? n.span?.path}).${used.size ? ` ${[...used].join(', ')} use${used.size === 1 ? 's' : ''} it.` : ''}`);
  } else if (n?.kind === 'function') plain.push(`${n.label} is a function in ${mod ? labelOf(idx, mod) : 'this module'}. Its signature says what it takes and returns.`);
  else if (n?.kind === 'statement') plain.push(`This is one statement (one line of logic) inside ${t ? qualifiedLabel(idx, t.id) : 'a function'}.`);
  else if (n?.kind === 'feature') plain.push(`${n.label} is a feature: a group of modules that serve one purpose.`);
  for (const d of conflict.diagnostics) if (RULE_PLAIN[d.rule]) plain.push(RULE_PLAIN[d.rule]);
  if (conflict.kind === 'contains') plain.push(`The problem is inside this ${typeWord}. Follow the ? markers inward to find the exact line.`);
  if (conflict.kind === 'affected') plain.push(`Nothing is wrong in this ${typeWord} itself, but it depends on code that has a problem, so it may break too.`);
  if (!conflict.kind && conflict.validation === 'unchecked') plain.push('No test covers this yet, so "no problem found" does not mean it was proven correct.');

  const rootCauses = conflict.kind === 'affected' ? conflict.affectedBy : conflict.diagnostics;
  return { nodeId, title: n?.label ?? nodeId, typeLabel: typeName, kind: conflict.kind, intended, observed, why, where, affected, evidence, rootCauses, plain };
}
