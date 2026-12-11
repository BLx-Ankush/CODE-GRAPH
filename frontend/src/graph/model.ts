// Pure helpers over one snapshot. Everything shown about issues, health and
// coverage comes from the snapshot; this file only indexes and aggregates it.
import type { Diagnostic, EdgeKind, GraphEdge, GraphNode, NodeHealth, Snapshot, Span } from '@/api/types';
import { typeLabelOf } from './languages';

export interface GraphIndex {
  snap: Snapshot;
  byId: Map<string, GraphNode>;
  children: Map<string, GraphNode[]>;
  features: GraphNode[];
  modules: GraphNode[];
  diagById: Map<string, Diagnostic>;
}

export function buildIndex(snap: Snapshot): GraphIndex {
  const byId = new Map<string, GraphNode>();
  const children = new Map<string, GraphNode[]>();
  for (const n of snap.nodes) byId.set(n.id, n);
  for (const n of snap.nodes) {
    if (!n.parentId) continue;
    const list = children.get(n.parentId) ?? [];
    list.push(n);
    children.set(n.parentId, list);
  }
  const byLine = (a: GraphNode, b: GraphNode) => (a.span?.startLine ?? 0) - (b.span?.startLine ?? 0) || a.label.localeCompare(b.label);
  for (const list of children.values()) list.sort(byLine);
  return {
    snap,
    byId,
    children,
    features: snap.nodes.filter((n) => n.kind === 'feature'),
    // Resources (tables, packages, queues…) are module-level units of the external group.
    modules: snap.nodes.filter((n) => n.kind === 'module' || n.kind === 'resource'),
    diagById: new Map(snap.diagnostics.map((d) => [d.id, d])),
  };
}

export function ancestorOfKind(idx: GraphIndex, id: string, kind: GraphNode['kind']): string | null {
  let cur = idx.byId.get(id);
  const seen = new Set<string>();
  while (cur && !seen.has(cur.id)) {
    if (cur.kind === kind) return cur.id;
    seen.add(cur.id);
    cur = cur.parentId ? idx.byId.get(cur.parentId) : undefined;
  }
  return null;
}

export const moduleOf = (idx: GraphIndex, id: string) => (idx.byId.get(id)?.kind === 'resource' ? id : ancestorOfKind(idx, id, 'module'));
export const functionOf = (idx: GraphIndex, id: string) => ancestorOfKind(idx, id, 'function');

export function descendants(idx: GraphIndex, id: string, kind?: GraphNode['kind']): GraphNode[] {
  const out: GraphNode[] = [];
  const walk = (pid: string) => {
    for (const c of idx.children.get(pid) ?? []) {
      if (!kind || c.kind === kind) out.push(c);
      walk(c.id);
    }
  };
  walk(id);
  return out;
}

export function modulesInFeature(idx: GraphIndex, featureId: string): GraphNode[] {
  return (idx.children.get(featureId) ?? []).filter((n) => n.kind === 'module');
}

/** Modules whose parent is not a feature (imported projects may lack declared groups). */
export function ungroupedModules(idx: GraphIndex): GraphNode[] {
  return idx.modules.filter((m) => idx.byId.get(m.parentId ?? '')?.kind !== 'feature');
}

function spanSize(s: Span): number {
  return (s.endLine - s.startLine) * 10_000 + ((s.endColumn ?? 9_999) - (s.startColumn ?? 0));
}

const KIND_RANK: Record<GraphNode['kind'], number> = { statement: 0, function: 1, module: 2, resource: 3, feature: 4, application: 5 };

/**
 * Source → graph: the node with the smallest span containing `line` in `path`,
 * preferring statement, then function, then module (FRONTEND_INTEGRATION §4).
 */
export function narrowestNodeAt(idx: GraphIndex, path: string, line: number): GraphNode | null {
  let best: GraphNode | null = null;
  for (const n of idx.snap.nodes) {
    const s = n.span;
    if (!s || s.path !== path || line < s.startLine || line > s.endLine) continue;
    if (!best) {
      best = n;
      continue;
    }
    const r = KIND_RANK[n.kind] - KIND_RANK[best.kind];
    if (r < 0 || (r === 0 && spanSize(s) < spanSize(best.span!))) best = n;
  }
  return best;
}

export function moduleForPath(idx: GraphIndex, path: string): GraphNode | null {
  return idx.modules.find((m) => m.span?.path === path || m.detail?.path === path) ?? null;
}

export function diagnosticsForModule(idx: GraphIndex, moduleId: string): Diagnostic[] {
  return idx.snap.diagnostics.filter((d) => d.moduleId === moduleId);
}

/** Findings the backend could not attach to a module (typically project-level build failures). */
export function projectDiagnostics(idx: GraphIndex): Diagnostic[] {
  return idx.snap.diagnostics.filter((d) => d.moduleId === null);
}

export function checksForNode(idx: GraphIndex, nodeId: string) {
  return idx.snap.checks.filter((c) => c.nodeIds.includes(nodeId));
}

export interface ModuleEdge {
  key: string;
  fromId: string;
  toId: string;
  kinds: EdgeKind[];
  count: number;
  edges: GraphEdge[];
}

const edgeKey = (from: string, to: string) => `${from}->${to}`;

/** Module → module edges, aggregated from imports and calls (moduleOf(from) → moduleOf(to)). */
export function aggregateModuleEdges(idx: GraphIndex): ModuleEdge[] {
  const out = new Map<string, ModuleEdge>();
  for (const e of idx.snap.edges) {
    const from = moduleOf(idx, e.fromId);
    const to = moduleOf(idx, e.toId);
    if (!from || !to || from === to) continue;
    const key = edgeKey(from, to);
    const agg = out.get(key) ?? { key, fromId: from, toId: to, kinds: [], count: 0, edges: [] };
    if (!agg.kinds.includes(e.kind)) agg.kinds.push(e.kind);
    agg.count += 1;
    agg.edges.push(e);
    out.set(key, agg);
  }
  return [...out.values()];
}

export function findEdge(idx: GraphIndex, fromId: string, toId: string, kind?: EdgeKind): GraphEdge | null {
  return idx.snap.edges.find((e) => e.fromId === fromId && e.toId === toId && (!kind || e.kind === kind)) ?? null;
}

export type Tone = 'danger' | 'warning' | 'success' | 'neutral' | 'info';

/** How the project's build status reads. `unchecked`: no compiler ran, so nothing is claimed either way. */
export function buildText(status: Snapshot['buildStatus']): { pill: string; word: string; tone: Tone; cls: 'is-danger' | 'is-warning' | 'is-ok' | 'is-neutral' } {
  if (status === 'failed') return { pill: 'Build failed', word: 'Failed', tone: 'danger', cls: 'is-danger' };
  if (status === 'partial') return { pill: 'Build partial', word: 'Partial', tone: 'warning', cls: 'is-warning' };
  if (status === 'unchecked') return { pill: 'Not compiled', word: 'Not compiled: no compiler ran for the analyzed languages', tone: 'neutral', cls: 'is-neutral' };
  return { pill: 'Build passed', word: 'Passed', tone: 'success', cls: 'is-ok' };
}

const TONES: Record<NodeHealth['label'], Tone> = {
  Error: 'danger',
  'Build failed': 'danger',
  'Potentially affected': 'warning',
  'Checks passed': 'success',
  'Checks unavailable': 'neutral',
  Unchecked: 'neutral',
  Checking: 'info',
};

const plural = (n: number, word: string) => `${n} ${word}${n === 1 ? '' : 's'}`;

/** Badge text for a node. Always text, never color alone. Counts come straight from health. */
export function healthText(h: NodeHealth | undefined): { text: string; tone: Tone; label: NodeHealth['label'] | null } {
  if (!h) return { text: '', tone: 'neutral', label: null };
  const counts = [h.errors ? plural(h.errors, 'error') : '', h.warnings ? plural(h.warnings, 'warning') : ''].filter(Boolean).join(' · ');
  if (h.label === 'Error') return { text: counts || 'Error', tone: 'danger', label: h.label };
  if (h.label === 'Build failed') return { text: counts ? `Build failed · ${counts}` : 'Build failed', tone: 'danger', label: h.label };
  return { text: counts ? `${h.label} · ${counts}` : h.label, tone: TONES[h.label] ?? 'neutral', label: h.label };
}

export function evidenceSource(d: Diagnostic): string {
  const names = d.evidence.map((e) => (e.check === 'tsc' ? 'tsc' : e.check.replace(/-/g, ' ')));
  return [...new Set(names)].join(' + ');
}

export function spanText(s: Span | null): string {
  if (!s) return 'No source location';
  return s.startLine === s.endLine ? `${s.path}:${s.startLine}` : `${s.path}:${s.startLine}–${s.endLine}`;
}

export function labelOf(idx: GraphIndex, id: string): string {
  return idx.byId.get(id)?.label ?? id.replace(/^(module|fn|new):/, '');
}

export const featureOf = (idx: GraphIndex, id: string) => ancestorOfKind(idx, id, 'feature');

/** Ancestors from the application down to (and including) the node: the breadcrumb trail. */
export function trail(idx: GraphIndex, id: string): GraphNode[] {
  const out: GraphNode[] = [];
  let cur = idx.byId.get(id);
  const seen = new Set<string>();
  while (cur && !seen.has(cur.id)) {
    seen.add(cur.id);
    out.unshift(cur);
    cur = cur.parentId ? idx.byId.get(cur.parentId) : undefined;
  }
  return out;
}

export interface FeatureEdge {
  key: string;
  fromId: string;
  toId: string;
  kinds: EdgeKind[];
  count: number;
  edges: GraphEdge[];
}

/** Feature → feature dependencies, aggregated from module edges that cross a feature boundary. */
export function aggregateFeatureEdges(idx: GraphIndex): FeatureEdge[] {
  const out = new Map<string, FeatureEdge>();
  for (const m of aggregateModuleEdges(idx)) {
    const a = featureOf(idx, m.fromId);
    const b = featureOf(idx, m.toId);
    if (!a || !b || a === b) continue;
    const key = `${a}->${b}`;
    const agg = out.get(key) ?? { key, fromId: a, toId: b, kinds: [], count: 0, edges: [] };
    for (const k of m.kinds) if (!agg.kinds.includes(k)) agg.kinds.push(k);
    agg.count += m.count;
    agg.edges.push(...m.edges);
    out.set(key, agg);
  }
  return [...out.values()];
}

/** Best feature for a path that is not analyzed yet (a proposed file): the feature of the module sharing the longest directory. */
export function featureForPath(idx: GraphIndex, path: string | undefined): string | null {
  if (!path) return null;
  const dir = path.split('/').slice(0, -1);
  let best: { f: string; score: number } | null = null;
  for (const m of idx.modules) {
    const mp = (m.detail?.path ?? m.span?.path ?? '').split('/').slice(0, -1);
    let score = 0;
    while (score < dir.length && score < mp.length && dir[score] === mp[score]) score++;
    const f = featureOf(idx, m.id);
    if (f && score > 0 && (!best || score > best.score)) best = { f, score };
  }
  return best?.f ?? null;
}

export interface FileNode {
  name: string;
  path: string;
  type: 'dir' | 'file';
  children: FileNode[];
}

/** The project's directory tree from snapshot.files (directories first, then files). */
export function fileTree(paths: string[]): FileNode {
  const root: FileNode = { name: '', path: '', type: 'dir', children: [] };
  for (const p of paths) {
    const parts = p.split('/');
    let cur = root;
    parts.forEach((part, i) => {
      const isFile = i === parts.length - 1;
      const path = parts.slice(0, i + 1).join('/');
      let next = cur.children.find((c) => c.name === part && c.type === (isFile ? 'file' : 'dir'));
      if (!next) {
        next = { name: part, path, type: isFile ? 'file' : 'dir', children: [] };
        cur.children.push(next);
      }
      cur = next;
    });
  }
  const sort = (n: FileNode) => {
    n.children.sort((a, b) => (a.type !== b.type ? (a.type === 'dir' ? -1 : 1) : a.name.localeCompare(b.name)));
    n.children.forEach(sort);
  };
  sort(root);
  return root;
}

/** Calls made from a statement and the argument bindings recorded for them. */
export function statementDependencies(idx: GraphIndex, stmtId: string) {
  const s = idx.byId.get(stmtId)?.span;
  if (!s) return { calls: [] as { toId: string; kind: EdgeKind; span: Span | null }[], bindings: [] as { toId: string; parameter: string; argument: string; result: string | null }[] };
  const inside = (sp: Span | null) => !!sp && sp.path === s.path && sp.startLine >= s.startLine && sp.endLine <= s.endLine;
  const calls = idx.snap.edges.filter((e) => e.kind === 'calls' && inside(e.span)).map((e) => ({ toId: e.toId, kind: e.kind, span: e.span }));
  const bindings = idx.snap.dataFlows
    .filter((f) => inside(f.span))
    .flatMap((f) => (f.bindings.length ? f.bindings.map((b) => ({ toId: f.toId, parameter: b.parameter, argument: b.argument, result: f.resultBinding })) : [{ toId: f.toId, parameter: '', argument: '', result: f.resultBinding }]));
  return { calls, bindings };
}

/** Direct callers and callees of a node, at module granularity for modules and function granularity otherwise. */
export function neighborsOf(idx: GraphIndex, id: string) {
  const n = idx.byId.get(id);
  if (!n) return { callers: [] as string[], callees: [] as string[] };
  const level = (x: string) => (n.kind === 'module' || n.kind === 'feature' ? moduleOf(idx, x) : (functionOf(idx, x) ?? moduleOf(idx, x)));
  const self = n.kind === 'feature' ? null : level(id);
  const inSelf = (x: string) => (n.kind === 'feature' ? featureOf(idx, x) === id : level(x) === self);
  const callers = new Set<string>();
  const callees = new Set<string>();
  for (const e of idx.snap.edges) {
    const a = inSelf(e.fromId);
    const b = inSelf(e.toId);
    if (a && !b) {
      const t = level(e.toId);
      if (t) callees.add(t);
    }
    if (b && !a) {
      const f = level(e.fromId);
      if (f) callers.add(f);
    }
  }
  return { callers: [...callers], callees: [...callees] };
}

/** "Cart.addToCart" style label for a function, or the module label. */
export function qualifiedLabel(idx: GraphIndex, id: string): string {
  const n = idx.byId.get(id);
  if (!n) return labelOf(idx, id);
  if (n.kind === 'function') {
    const m = moduleOf(idx, id);
    return m ? `${labelOf(idx, m)} · ${n.label}` : n.label;
  }
  return n.label;
}

/**
 * Names for a list of components shown together. Seen from `fromId`, a function in another module
 * carries its module's name; a name that still repeats carries its type, and then its file.
 */
export function distinctLabels(idx: GraphIndex, ids: string[], fromId?: string): Map<string, string> {
  const home = fromId ? moduleOf(idx, fromId) : null;
  const count = (m: Map<string, string>) => {
    const c = new Map<string, number>();
    for (const l of m.values()) c.set(l, (c.get(l) ?? 0) + 1);
    return c;
  };
  const base = new Map(ids.map((id) => [id, fromId && idx.byId.get(id)?.kind === 'function' && moduleOf(idx, id) !== home ? qualifiedLabel(idx, id) : labelOf(idx, id)]));
  const nb = count(base);
  const typed = new Map([...base].map(([id, l]) => [id, nb.get(l)! > 1 ? `${l} (${typeLabelOf(idx, id)})` : l]));
  const nt = count(typed);
  return new Map(
    [...typed].map(([id, l]) => {
      if (nt.get(l)! < 2) return [id, l];
      const n = idx.byId.get(id);
      return [id, `${base.get(id)} (${n?.detail?.path ?? n?.span?.path ?? id})`];
    }),
  );
}
