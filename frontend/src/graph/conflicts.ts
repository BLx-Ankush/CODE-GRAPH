// Conflict propagation. Every input comes from the snapshot (or, for the
// Candidate view, from the validated preview): diagnostics with their owning
// node, severity, cause status and impact data, plus checks.
// A node carries a "?" when it holds a finding directly, contains a child that
// does, or is reached by one through calls or imports (potentially affected).
// Coverage limits (a dependency the analyzer could not resolve) are not
// conflicts: they mark the node as only partly analyzed.
import type { Check, Diagnostic, GraphNode } from '@/api/types';
import { ancestorOfKind, type GraphIndex } from './model';

export type ConflictKind = 'direct' | 'contains' | 'affected';
export type Validation = 'passed' | 'failed' | 'skipped' | 'unchecked';

export interface ConflictInfo {
  kind: ConflictKind | null;
  severity: 'error' | 'warning' | null;
  /** At least one relevant finding is only suspected (causeStatus !== confirmed). */
  suspected: boolean;
  /** Findings held by this node itself. */
  own: Diagnostic[];
  /** Findings held by this node or one of its descendants. */
  diagnostics: Diagnostic[];
  /** Findings that reach this node through resolved calls or imports. */
  affectedBy: Diagnostic[];
  /** Coverage limits recorded on this node or its descendants. */
  coverage: Diagnostic[];
  checks: Check[];
  validation: Validation;
}

const RANK: Record<ConflictKind, number> = { direct: 3, contains: 2, affected: 1 };

interface Acc {
  kind: ConflictKind | null;
  severity: 'error' | 'warning' | null;
  suspected: boolean;
  own: Set<Diagnostic>;
  diagnostics: Set<Diagnostic>;
  affectedBy: Set<Diagnostic>;
  coverage: Set<Diagnostic>;
}

/** Ancestor ids, nearest first, cached per node (diagnostics share ancestors). */
function ancestorCache(idx: GraphIndex) {
  const cache = new Map<string, string[]>();
  const get = (id: string): string[] => {
    const hit = cache.get(id);
    if (hit) return hit;
    const n = idx.byId.get(id);
    const out = n?.parentId && idx.byId.has(n.parentId) ? [n.parentId, ...get(n.parentId)] : [];
    cache.set(id, out);
    return out;
  };
  return get;
}

/** Behavior checks covering a node: its own scope, its module's, or (for features and the app) any descendant module's. */
function checksFor(idx: GraphIndex, n: GraphNode, behavior: Check[], featureOfModule: Map<string, string | null>): Check[] {
  if (!behavior.length) return [];
  if (n.kind === 'application') return behavior;
  if (n.kind === 'feature') return behavior.filter((c) => c.nodeIds.some((id) => featureOfModule.get(id) === n.id));
  const mod = n.kind === 'module' ? n.id : ancestorOfKind(idx, n.id, 'module');
  return behavior.filter((c) => c.nodeIds.includes(n.id) || (mod !== null && c.nodeIds.includes(mod)));
}

function validationOf(checks: Check[]): Validation {
  if (!checks.length) return 'unchecked';
  if (checks.some((c) => c.status === 'failed')) return 'failed';
  if (checks.some((c) => c.status === 'skipped' || c.status === 'pending')) return 'skipped';
  return 'passed';
}

export function computeConflicts(idx: GraphIndex, diagnostics: Diagnostic[] = idx.snap.diagnostics, checks: Check[] = idx.snap.checks): Map<string, ConflictInfo> {
  const acc = new Map<string, Acc>();
  const at = (id: string) => {
    let v = acc.get(id);
    if (!v) acc.set(id, (v = { kind: null, severity: null, suspected: false, own: new Set(), diagnostics: new Set(), affectedBy: new Set(), coverage: new Set() }));
    return v;
  };
  const mark = (id: string, kind: ConflictKind, d: Diagnostic) => {
    const v = at(id);
    if (kind === 'affected') v.affectedBy.add(d);
    else {
      if (kind === 'direct') v.own.add(d);
      v.diagnostics.add(d);
      if (d.severity === 'error') v.severity = 'error';
      else if (!v.severity) v.severity = 'warning';
      if (d.causeStatus !== 'confirmed') v.suspected = true;
    }
    if (!v.kind || RANK[kind] > RANK[v.kind]) v.kind = kind;
  };
  const up = ancestorCache(idx);
  // A candidate's finding can sit in a file the committed graph does not have yet; it is keyed by its own id.
  const holderOf = (d: Diagnostic) => (d.nodeId && idx.byId.has(d.nodeId) ? d.nodeId : d.moduleId && idx.byId.has(d.moduleId) ? d.moduleId : (d.moduleId ?? d.nodeId ?? 'app'));

  for (const d of diagnostics) {
    const holder = holderOf(d);
    const chain = idx.byId.has(holder) ? up(holder) : [];
    if (d.coverageLimit) {
      at(holder).coverage.add(d);
      for (const a of chain) at(a).coverage.add(d);
      continue;
    }
    mark(holder, 'direct', d);
    for (const a of chain) mark(a, 'contains', d);
    for (const id of d.affectedNodeIds) {
      if (!idx.byId.has(id)) continue;
      mark(id, 'affected', d);
      for (const a of up(id)) mark(a, 'affected', d);
    }
  }

  const behavior = checks.filter((c) => c.kind === 'behavior');
  const featureOfModule = new Map(idx.modules.map((m) => [m.id, ancestorOfKind(idx, m.id, 'feature')]));
  const out = new Map<string, ConflictInfo>();
  const finish = (id: string, a: Acc | undefined, n?: GraphNode) => {
    const cs = n ? checksFor(idx, n, behavior, featureOfModule) : [];
    out.set(id, {
      kind: a?.kind ?? null,
      severity: a?.severity ?? null,
      suspected: a?.suspected ?? false,
      own: a ? [...a.own] : [],
      diagnostics: a ? [...a.diagnostics] : [],
      affectedBy: a ? [...a.affectedBy] : [],
      coverage: a ? [...a.coverage] : [],
      checks: cs,
      validation: n ? validationOf(cs) : 'unchecked',
    });
  };
  for (const n of idx.snap.nodes) if (n.kind !== 'statement' || acc.has(n.id)) finish(n.id, acc.get(n.id), n.kind === 'statement' ? undefined : n);
  for (const [id, a] of acc) if (!out.has(id)) finish(id, a);
  return out;
}

/** Short text for the indicator's accessible name and tooltip. */
export function conflictLabel(c: ConflictInfo): string {
  if (!c.kind) return '';
  const sev = c.severity === 'error' ? 'error' : 'warning';
  if (c.kind === 'direct') {
    const n = c.own.length;
    const nested = c.diagnostics.length - n;
    return `${c.suspected ? 'Suspected ' : ''}${sev} detected here (${n} finding${n === 1 ? '' : 's'}${nested > 0 ? `, ${nested} more inside` : ''})`;
  }
  if (c.kind === 'contains') return `Contains ${c.diagnostics.length} ${sev} finding${c.diagnostics.length === 1 ? '' : 's'} in a child component`;
  return `Potentially affected: reaches ${c.affectedBy.length} finding${c.affectedBy.length === 1 ? '' : 's'} through calls or imports`;
}
