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

function ancestors(idx: GraphIndex, id: string): GraphNode[] {
  const out: GraphNode[] = [];
  let cur = idx.byId.get(id);
  const seen = new Set<string>();
  while (cur?.parentId && !seen.has(cur.parentId)) {
    seen.add(cur.parentId);
    const p = idx.byId.get(cur.parentId);
    if (!p) break;
    out.push(p);
    cur = p;
  }
  return out;
}

function empty(): ConflictInfo {
  return { kind: null, severity: null, suspected: false, own: [], diagnostics: [], affectedBy: [], coverage: [], checks: [], validation: 'unchecked' };
}

/** Behavior checks covering a node: its own scope, its module's, or (for features and the app) any descendant module's. */
function checksFor(idx: GraphIndex, n: GraphNode, all: Check[]): Check[] {
  const checks = all.filter((c) => c.kind === 'behavior');
  if (n.kind === 'application') return checks;
  if (n.kind === 'feature') {
    const mods = new Set(idx.modules.filter((m) => ancestorOfKind(idx, m.id, 'feature') === n.id).map((m) => m.id));
    return checks.filter((c) => c.nodeIds.some((id) => mods.has(id)));
  }
  const mod = n.kind === 'module' ? n.id : ancestorOfKind(idx, n.id, 'module');
  return checks.filter((c) => c.nodeIds.includes(n.id) || (mod !== null && c.nodeIds.includes(mod)));
}

function validationOf(checks: Check[]): Validation {
  if (!checks.length) return 'unchecked';
  if (checks.some((c) => c.status === 'failed')) return 'failed';
  if (checks.some((c) => c.status === 'skipped' || c.status === 'pending')) return 'skipped';
  return 'passed';
}

export function computeConflicts(idx: GraphIndex, diagnostics: Diagnostic[] = idx.snap.diagnostics, checks: Check[] = idx.snap.checks): Map<string, ConflictInfo> {
  const map = new Map<string, ConflictInfo>();
  const at = (id: string) => {
    let v = map.get(id);
    if (!v) map.set(id, (v = empty()));
    return v;
  };
  const mark = (id: string, kind: ConflictKind, d: Diagnostic) => {
    const v = at(id);
    if (kind === 'affected') {
      if (!v.affectedBy.includes(d)) v.affectedBy.push(d);
    } else {
      if (kind === 'direct' && !v.own.includes(d)) v.own.push(d);
      if (!v.diagnostics.includes(d)) v.diagnostics.push(d);
      if (d.severity === 'error') v.severity = 'error';
      else if (!v.severity) v.severity = 'warning';
      if (d.causeStatus !== 'confirmed') v.suspected = true;
    }
    if (!v.kind || RANK[kind] > RANK[v.kind]) v.kind = kind;
  };
  // A candidate's finding can sit in a file the committed graph does not have yet; it is keyed by its own id.
  const holderOf = (d: Diagnostic) => (d.nodeId && idx.byId.has(d.nodeId) ? d.nodeId : d.moduleId && idx.byId.has(d.moduleId) ? d.moduleId : (d.moduleId ?? d.nodeId ?? 'app'));

  for (const d of diagnostics) {
    const holder = holderOf(d);
    if (d.coverageLimit) {
      for (const id of [holder, ...ancestors(idx, holder).map((a) => a.id)]) {
        const v = at(id);
        if (!v.coverage.includes(d)) v.coverage.push(d);
      }
      continue;
    }
    mark(holder, 'direct', d);
    for (const a of ancestors(idx, holder)) mark(a.id, 'contains', d);
    for (const id of d.affectedNodeIds) {
      if (!idx.byId.has(id)) continue;
      mark(id, 'affected', d);
      for (const a of ancestors(idx, id)) mark(a.id, 'affected', d);
    }
  }
  for (const n of idx.snap.nodes) {
    if (n.kind === 'statement') continue;
    const v = at(n.id);
    v.checks = checksFor(idx, n, checks);
    v.validation = validationOf(v.checks);
  }
  return map;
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
