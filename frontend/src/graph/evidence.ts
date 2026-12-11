// What the analysis says about one component beyond plain calls and imports: the tables, files, queues and
// services it touches, how each relationship is known (stated in the source, or matched by a rule), and the
// connections to code in other languages. Shared by the inspector and the connections list.
import type { CrossLink, EdgeKind, GraphEdge } from '@/api/types';
import { labelOf, moduleOf, qualifiedLabel, type GraphIndex } from './model';

const OUT: Record<EdgeKind, string> = {
  calls: 'calls', imports: 'imports', includes: 'includes', inherits: 'extends', reads: 'reads', writes: 'writes', executes: 'runs', sends: 'sends to',
  receives: 'receives from', requests: 'requests', maps: 'maps to', configures: 'configures', 'stored-in': 'stored in',
};
const IN: Record<EdgeKind, string> = {
  calls: 'called by', imports: 'imported by', includes: 'included by', inherits: 'extended by', reads: 'read by', writes: 'written by', executes: 'run by', sends: 'sent to by',
  receives: 'consumed by', requests: 'requested by', maps: 'mapped by', configures: 'configured in', 'stored-in': 'holds',
};

/** Plain language for an edge seen from one end. */
export function edgeVerb(kind: EdgeKind, incoming: boolean): string {
  return (incoming ? IN : OUT)[kind] ?? kind;
}

export interface EvidenceRow {
  edge: GraphEdge;
  otherId: string;
  incoming: boolean;
}

const FRAMEWORK_KINDS = new Set<EdgeKind>(['reads', 'writes', 'sends', 'receives', 'requests', 'maps', 'configures', 'stored-in', 'executes']);

/** Relationships the framework catalog found for a node (and, for a module, its functions), most certain first. */
export function evidenceOf(idx: GraphIndex, id: string, limit = 40): { rows: EvidenceRow[]; more: number } {
  const n = idx.byId.get(id);
  if (!n) return { rows: [], more: 0 };
  const own = new Set([id]);
  if (n.kind === 'module') for (const c of idx.children.get(id) ?? []) own.add(c.id);
  const rows: EvidenceRow[] = [];
  for (const e of idx.snap.edges) {
    const framework = FRAMEWORK_KINDS.has(e.kind) || (e.kind === 'calls' && !!e.rule && !/^(java|python|cobol|jcl|cics)-/.test(e.rule) && e.rule !== 'call');
    if (!framework) continue;
    const from = own.has(e.fromId);
    const to = own.has(e.toId);
    if (from === to) continue;
    rows.push({ edge: e, otherId: from ? e.toId : e.fromId, incoming: to });
  }
  rows.sort((a, b) => Number(a.edge.confidence === 'inferred') - Number(b.edge.confidence === 'inferred') || Number(a.incoming) - Number(b.incoming));
  return { rows: rows.slice(0, limit), more: Math.max(0, rows.length - limit) };
}

/** Cross-language links with one end in the node (or its module), or that go through it. */
export function linksOf(idx: GraphIndex, id: string): CrossLink[] {
  const n = idx.byId.get(id);
  const links = idx.snap.links ?? [];
  if (!n) return [];
  if (n.kind === 'application') return links;
  const inScope = (x: string) => x === id || (n.kind === 'module' && moduleOf(idx, x) === id) || (n.kind === 'feature' && idx.byId.get(moduleOf(idx, x) ?? '')?.parentId === id);
  return links.filter((l) => inScope(l.fromId) || inScope(l.toId) || l.viaId === id);
}

export const linkKindLabel: Record<CrossLink['kind'], string> = {
  http: 'HTTP call', table: 'Shared table', queue: 'Shared queue', topic: 'Shared topic', file: 'Shared file', dataset: 'Shared data set', cache: 'Shared cache', process: 'Starts a program', rpc: 'RPC call', model: 'Shared model',
};

export function linkSummary(idx: GraphIndex, l: CrossLink): string {
  return `${qualifiedLabel(idx, l.fromId)} → ${qualifiedLabel(idx, l.toId)}${l.viaId ? ` through ${labelOf(idx, l.viaId)}` : ''}`;
}
