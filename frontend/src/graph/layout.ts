// Builds one visible level of the architecture and positions it with Dagre.
// Levels: application (app + features), feature (its modules), module (its
// functions), function (its statements and control flow). Statement level is
// a selected statement inside the function level. A Builder overlay (proposed
// or measured graph changes) merges into whichever level is visible.
import dagre from '@dagrejs/dagre';
import { MarkerType, Position, type Edge, type Node } from '@xyflow/react';
import type { EdgeKind, GraphChangeNode, GraphChanges } from '@/api/types';
import { type ConflictInfo, type Validation } from './conflicts';
import { aggregateFeatureEdges, aggregateModuleEdges, descendants, featureForPath, featureOf, functionOf, moduleOf, type GraphIndex } from './model';

export type Scope =
  | { level: 'application' }
  | { level: 'feature'; featureId: string }
  | { level: 'module'; moduleId: string }
  | { level: 'function'; moduleId: string; functionId: string };

export type ChangeKind = 'added' | 'modified' | 'removed' | 'existing';
export type Role = 'app' | 'feature' | 'module' | 'function' | 'statement' | 'frame';

export interface CgNodeData extends Record<string, unknown> {
  role: Role;
  frameKind?: 'feature' | 'module' | 'function';
  refId: string;
  label: string;
  typeLabel: string;
  description?: string;
  meta?: string;
  childCount?: number;
  childNoun?: string;
  conflict: ConflictInfo | null;
  validation?: Validation;
  change?: ChangeKind;
  changeNotes: string[];
  neighbor?: string;
  selected?: boolean;
  highlighted?: boolean;
  related?: boolean;
  dimmed?: boolean;
  processing?: boolean;
  vertical?: boolean;
}

export interface CgEdgeData extends Record<string, unknown> {
  kind: 'dependency' | 'contains' | 'flow';
  kinds: string[];
  count: number;
  change?: 'added' | 'removed' | 'existing';
  highlighted?: boolean;
  related?: boolean;
}

export type CgNode = Node<CgNodeData>;
export type CgEdge = Edge<CgEdgeData>;

export interface ViewInput {
  idx: GraphIndex;
  scope: Scope;
  conflicts: Map<string, ConflictInfo>;
  showNeighbors: boolean;
  overlay: GraphChanges | null;
  highlightNodes: string[];
  highlightEdges: { fromId: string; toId: string }[];
  selectedId: string | null;
  processing: string[];
}

export const SIZES = {
  app: { w: 300, h: 104 },
  feature: { w: 240, h: 108 },
  module: { w: 236, h: 98 },
  function: { w: 220, h: 86 },
  statement: { w: 320, h: 62 },
  note: 15,
  pad: { top: 44, side: 22, bottom: 22 },
};

interface VNode {
  id: string;
  parent?: string;
  w: number;
  h: number;
  data: CgNodeData;
}

interface VEdge {
  id: string;
  source: string;
  target: string;
  data: CgEdgeData;
  flowKind?: string;
}

const SYMBOL: Record<ChangeKind, string> = { added: '+', modified: '~', removed: '−', existing: '·' };
const fid = (id: string) => `frame:${id}`;
const key = (a: string, b: string) => `${a}->${b}`;
const plural = (n: number, w: string) => `${n} ${w}${n === 1 ? '' : 's'}`;

/** Resolves backend ids and proposal-local ids (`new:…`) to their module / function / feature. */
class Resolver {
  readonly ov = new Map<string, GraphChangeNode>();
  constructor(private idx: GraphIndex, overlay: GraphChanges | null) {
    for (const n of overlay?.nodes ?? []) this.ov.set(n.id, n);
  }
  module(id: string, depth = 0): string | null {
    if (depth > 8) return null;
    if (this.idx.byId.has(id)) return moduleOf(this.idx, id);
    const n = this.ov.get(id);
    if (!n) return null;
    if (n.kind === 'module') return n.id;
    return n.parentId ? this.module(n.parentId, depth + 1) : null;
  }
  fn(id: string): string | null {
    if (this.idx.byId.has(id)) return functionOf(this.idx, id);
    const n = this.ov.get(id);
    return n?.kind === 'function' ? n.id : null;
  }
  feature(id: string): string | null {
    if (this.idx.byId.has(id)) return featureOf(this.idx, id);
    const m = this.module(id);
    if (m && this.idx.byId.has(m)) return featureOf(this.idx, m);
    const n = m ? this.ov.get(m) : this.ov.get(id);
    if (n?.parentId && this.idx.byId.get(n.parentId)?.kind === 'feature') return n.parentId;
    return featureForPath(this.idx, n?.path ?? (m ?? id).replace(/^(new|module):/, '').split('#')[0]);
  }
}

function base(input: ViewInput, id: string, role: Role, extra: Partial<CgNodeData> = {}): CgNodeData {
  const { idx } = input;
  const n = idx.byId.get(id);
  const conflict = input.conflicts.get(id) ?? null;
  const typeLabel = { app: 'Application', feature: 'Feature', module: 'Module', function: 'Function', statement: 'Statement', frame: '' }[role];
  return {
    role,
    refId: id,
    label: n?.label ?? id,
    typeLabel,
    description: n?.detail?.description ?? (role === 'function' ? n?.detail?.signature : undefined),
    meta: role === 'module' ? (n?.detail?.path ?? n?.span?.path) : n?.span ? `${n.span.path}:${n.span.startLine}` : undefined,
    conflict: conflict?.kind ? conflict : null,
    validation: conflict?.validation,
    changeNotes: [],
    ...extra,
  };
}

function moduleVNode(input: ViewInput, id: string, parent?: string, extra: Partial<CgNodeData> = {}): VNode {
  const fns = (input.idx.children.get(id) ?? []).filter((c) => c.kind === 'function').length;
  return { id, parent, w: SIZES.module.w, h: SIZES.module.h, data: base(input, id, 'module', { childCount: fns, childNoun: 'function', ...extra }) };
}

function overlayModuleVNode(c: GraphChangeNode, parent?: string, neighbor?: string): VNode {
  return {
    id: c.id,
    parent,
    w: SIZES.module.w,
    h: SIZES.module.h,
    data: { role: 'module', refId: c.id, label: c.label, typeLabel: 'Module', meta: c.path, conflict: null, change: c.change, changeNotes: [], neighbor },
  };
}

function addNote(n: VNode | undefined, c: GraphChangeNode) {
  if (!n || c.change === 'existing') return;
  n.data.changeNotes.push(`${SYMBOL[c.change]} ${c.label}`);
  n.h += SIZES.note;
  if (!n.data.change) n.data.change = 'modified';
}

function mergeEdge(edges: Map<string, VEdge>, a: string, b: string, kind: EdgeKind, change: 'added' | 'removed' | 'existing' | undefined, kindOf: CgEdgeData['kind'] = 'dependency') {
  const k = key(a, b);
  const cur = edges.get(k);
  if (cur) {
    if (!cur.data.kinds.includes(kind)) cur.data.kinds.push(kind);
    cur.data.count += 1;
    if (change && change !== 'existing' && cur.data.change !== 'added') cur.data.change = change;
    return;
  }
  edges.set(k, { id: k, source: a, target: b, data: { kind: kindOf, kinds: [kind], count: 1, change } });
}

function buildApplication(input: ViewInput, r: Resolver) {
  const { idx, overlay } = input;
  const nodes = new Map<string, VNode>();
  const edges = new Map<string, VEdge>();
  const app = idx.byId.get('app');
  nodes.set('app', { id: 'app', w: SIZES.app.w, h: SIZES.app.h, data: base(input, 'app', 'app', { label: app?.label ?? idx.snap.displayName, description: `${plural(idx.features.length, 'feature')} · ${plural(idx.modules.length, 'module')}`, childCount: idx.features.length, childNoun: 'feature' }) });
  for (const f of idx.features) {
    const mods = idx.modules.filter((m) => featureOf(idx, m.id) === f.id).length;
    nodes.set(f.id, { id: f.id, w: SIZES.feature.w, h: SIZES.feature.h, data: base(input, f.id, 'feature', { childCount: mods, childNoun: 'module' }) });
    edges.set(key('app', f.id), { id: key('app', f.id), source: 'app', target: f.id, data: { kind: 'contains', kinds: [], count: 1 } });
  }
  for (const m of idx.modules) {
    if (featureOf(idx, m.id)) continue;
    nodes.set(m.id, moduleVNode(input, m.id));
    edges.set(key('app', m.id), { id: key('app', m.id), source: 'app', target: m.id, data: { kind: 'contains', kinds: [], count: 1 } });
  }
  for (const e of aggregateFeatureEdges(idx)) edges.set(e.key, { id: e.key, source: e.fromId, target: e.toId, data: { kind: 'dependency', kinds: e.kinds, count: e.count } });
  for (const m of aggregateModuleEdges(idx)) {
    // Dependencies of modules that are not in a feature.
    const a = featureOf(idx, m.fromId) ?? m.fromId;
    const b = featureOf(idx, m.toId) ?? m.toId;
    if (a === b || (featureOf(idx, m.fromId) && featureOf(idx, m.toId))) continue;
    for (const k of m.kinds) mergeEdge(edges, a, b, k, undefined);
  }
  for (const c of overlay?.nodes ?? []) {
    const f = r.feature(c.id);
    if (f && nodes.has(f)) addNote(nodes.get(f), { ...c, label: `${c.label} (${c.kind})` });
  }
  for (const e of overlay?.edges ?? []) {
    const a = r.feature(e.fromId) ?? r.module(e.fromId);
    const b = r.feature(e.toId) ?? r.module(e.toId);
    if (!a || !b || a === b || !nodes.has(a) || !nodes.has(b)) continue;
    mergeEdge(edges, a, b, e.kind, e.change);
  }
  const mapId = (id: string) => {
    if (nodes.has(id)) return id;
    const f = r.feature(id);
    if (f && nodes.has(f)) return f;
    const m = r.module(id);
    return m && nodes.has(m) ? m : null;
  };
  return { nodes: [...nodes.values()], edges: [...edges.values()], mapId, vertical: true, app: true };
}

function buildFeature(input: ViewInput, r: Resolver, featureId: string) {
  const { idx, overlay } = input;
  const frame: VNode = { id: fid(featureId), w: 0, h: 0, data: { ...base(input, featureId, 'frame'), frameKind: 'feature', typeLabel: 'Feature' } };
  const nodes = new Map<string, VNode>();
  for (const m of idx.modules) if (featureOf(idx, m.id) === featureId) nodes.set(m.id, moduleVNode(input, m.id, frame.id));
  const neighbors = new Map<string, VNode>();
  const visible = (id: string): string | null => {
    const m = r.module(id);
    if (!m) return null;
    if (nodes.has(m)) return m;
    if (!input.showNeighbors && !overlay && !input.highlightEdges.length) return null;
    if (!neighbors.has(m)) {
      const f = r.feature(m);
      const fLabel = f ? (idx.byId.get(f)?.label ?? '') : '';
      const c = r.ov.get(m);
      if (idx.byId.has(m)) neighbors.set(m, moduleVNode(input, m, undefined, { neighbor: fLabel || 'Outside' }));
      else if (c) {
        if (f === featureId) {
          nodes.set(m, overlayModuleVNode(c, frame.id));
          return m;
        }
        neighbors.set(m, overlayModuleVNode(c, undefined, fLabel || 'Outside'));
      } else return null;
    }
    return m;
  };
  const edges = new Map<string, VEdge>();
  for (const e of aggregateModuleEdges(idx)) {
    const inside = nodes.has(e.fromId) || nodes.has(e.toId);
    if (!inside) continue;
    const a = visible(e.fromId);
    const b = visible(e.toId);
    if (!a || !b || a === b) continue;
    for (const k of e.kinds) mergeEdge(edges, a, b, k, undefined);
    edges.get(key(a, b))!.data.count = e.count;
  }
  for (const c of overlay?.nodes ?? []) {
    if (c.kind !== 'module') continue;
    if (r.feature(c.id) === featureId || nodes.has(c.id)) {
      const v = nodes.get(c.id);
      if (v) v.data.change = c.change;
      else nodes.set(c.id, overlayModuleVNode(c, frame.id));
    }
  }
  for (const c of overlay?.nodes ?? []) if (c.kind === 'function') addNote(nodes.get(r.module(c.id) ?? '') ?? neighbors.get(r.module(c.id) ?? ''), c);
  for (const e of overlay?.edges ?? []) {
    const a = visible(e.fromId);
    const b = visible(e.toId);
    if (!a || !b || a === b || (!nodes.has(a) && !nodes.has(b))) continue;
    mergeEdge(edges, a, b, e.kind, e.change);
  }
  return { nodes: [frame, ...nodes.values(), ...neighbors.values()], edges: [...edges.values()], mapId: visible, vertical: false, app: false };
}

function buildModule(input: ViewInput, r: Resolver, moduleId: string) {
  const { idx, overlay } = input;
  const frame: VNode = { id: fid(moduleId), w: 0, h: 0, data: { ...base(input, moduleId, 'frame'), frameKind: 'module', typeLabel: 'Module' } };
  const ovFrame = overlay?.nodes.find((c) => c.id === moduleId);
  if (ovFrame) frame.data.change = ovFrame.change;
  const nodes = new Map<string, VNode>();
  for (const f of idx.children.get(moduleId) ?? []) {
    if (f.kind !== 'function') continue;
    const stmts = descendants(idx, f.id, 'statement').length;
    nodes.set(f.id, { id: f.id, parent: frame.id, w: SIZES.function.w, h: SIZES.function.h, data: base(input, f.id, 'function', { childCount: stmts, childNoun: 'statement', meta: f.span ? `L${f.span.startLine}` : undefined }) });
  }
  for (const c of overlay?.nodes ?? []) {
    if (c.kind !== 'function' || r.module(c.id) !== moduleId) continue;
    const v = nodes.get(c.id);
    if (v) v.data.change = c.change;
    else nodes.set(c.id, { id: c.id, parent: frame.id, w: SIZES.function.w, h: SIZES.function.h, data: { role: 'function', refId: c.id, label: c.label, typeLabel: 'Function', conflict: null, change: c.change, changeNotes: [] } });
  }
  const include = input.showNeighbors || !!overlay || input.highlightEdges.length > 0;
  const neighbors = new Map<string, VNode>();
  const visible = (id: string): string | null => {
    const m = r.module(id);
    if (!m) return null;
    if (m === moduleId) {
      const f = r.fn(id);
      return f && nodes.has(f) ? f : frame.id;
    }
    if (!include) return null;
    if (!neighbors.has(m)) {
      const f = r.feature(m);
      const fl = f ? (idx.byId.get(f)?.label ?? 'Outside') : 'Outside';
      const c = r.ov.get(m);
      if (idx.byId.has(m)) neighbors.set(m, moduleVNode(input, m, undefined, { neighbor: fl }));
      else if (c) neighbors.set(m, overlayModuleVNode(c, undefined, fl));
      else return null;
    }
    return m;
  };
  const edges = new Map<string, VEdge>();
  for (const e of idx.snap.edges) {
    if (r.module(e.fromId) !== moduleId && r.module(e.toId) !== moduleId) continue;
    const a = visible(e.fromId);
    const b = visible(e.toId);
    if (!a || !b || a === b) continue;
    if ((a === frame.id && nodes.has(b)) || (b === frame.id && nodes.has(a))) continue;
    mergeEdge(edges, a, b, e.kind, undefined);
  }
  for (const c of overlay?.nodes ?? []) {
    if (c.kind === 'module' && c.id !== moduleId) {
      visible(c.id);
      const n = neighbors.get(c.id);
      if (n) n.data.change = c.change;
    }
  }
  for (const c of overlay?.nodes ?? []) {
    if (c.kind !== 'function') continue;
    const m = r.module(c.id);
    if (m && m !== moduleId) addNote(neighbors.get(m), c);
  }
  for (const e of overlay?.edges ?? []) {
    if (r.module(e.fromId) !== moduleId && r.module(e.toId) !== moduleId) continue;
    const a = visible(e.fromId);
    const b = visible(e.toId);
    if (!a || !b || a === b) continue;
    mergeEdge(edges, a, b, e.kind, e.change);
  }
  return { nodes: [frame, ...nodes.values(), ...neighbors.values()], edges: [...edges.values()], mapId: visible, vertical: false, app: false };
}

function buildFunction(input: ViewInput, functionId: string) {
  const { idx } = input;
  const frame: VNode = { id: fid(functionId), w: 0, h: 0, data: { ...base(input, functionId, 'frame'), frameKind: 'function', typeLabel: 'Function', description: idx.byId.get(functionId)?.detail?.signature } };
  const stmts = descendants(idx, functionId, 'statement');
  const ids = new Set(stmts.map((s) => s.id));
  const nodes: VNode[] = stmts.map((s) => ({
    id: s.id,
    parent: frame.id,
    w: SIZES.statement.w,
    h: SIZES.statement.h,
    data: base(input, s.id, 'statement', {
      meta: s.span ? `L${s.span.startLine}${s.detail?.statementKind ? ` · ${s.detail.statementKind.replace(/Statement$/, '').replace(/^First$/, 'Declaration')}` : ''}` : undefined,
      description: undefined,
    }),
  }));
  const edges: VEdge[] = idx.snap.flowEdges
    .filter((e) => ids.has(e.fromId) && ids.has(e.toId))
    .map((e) => ({ id: `${key(e.fromId, e.toId)}:${e.kind}`, source: e.fromId, target: e.toId, flowKind: e.kind, data: { kind: 'flow', kinds: e.kind === 'next' ? [] : [e.kind], count: 1 } }));
  const mapId = (id: string) => (ids.has(id) ? id : id === functionId ? frame.id : null);
  return { nodes: [frame, ...nodes], edges, mapId, vertical: true, app: false };
}

export function buildView(input: ViewInput): { nodes: CgNode[]; edges: CgEdge[] } {
  const r = new Resolver(input.idx, input.overlay);
  const s = input.scope;
  const level =
    s.level === 'application' ? buildApplication(input, r) : s.level === 'feature' ? buildFeature(input, r, s.featureId) : s.level === 'module' ? buildModule(input, r, s.moduleId) : buildFunction(input, s.functionId);

  const hiNodes = new Set(input.highlightNodes.map((id) => level.mapId(id)).filter(Boolean) as string[]);
  const hiEdges = new Set<string>();
  for (const e of input.highlightEdges) {
    const a = level.mapId(e.fromId);
    const b = level.mapId(e.toId);
    if (a && b && a !== b) {
      hiEdges.add(key(a, b));
      hiNodes.add(a);
      hiNodes.add(b);
    }
  }
  const processing = new Set(input.processing.map((id) => level.mapId(id)).filter(Boolean) as string[]);
  const selected = input.selectedId ? level.mapId(input.selectedId) : null;
  const related = new Set<string>();
  for (const e of level.edges) {
    if (selected && e.data.kind !== 'contains' && (e.source === selected || e.target === selected)) {
      e.data.related = true;
      related.add(e.source === selected ? e.target : e.source);
    }
    e.data.highlighted = hiEdges.has(key(e.source, e.target));
  }
  const dim = hiNodes.size > 0;
  for (const n of level.nodes) {
    n.data.vertical = level.vertical;
    n.data.selected = n.id === selected;
    n.data.highlighted = hiNodes.has(n.id);
    n.data.related = related.has(n.id);
    n.data.processing = processing.has(n.id);
    n.data.dimmed = dim && n.data.role !== 'frame' && !n.data.highlighted && !n.data.selected && !(n.data.change && n.data.change !== 'existing');
    if (!n.data.conflict) {
      const c = input.conflicts.get(n.data.refId);
      if (c?.kind) n.data.conflict = c;
    }
  }
  return layout(level.nodes, level.edges, level.vertical, level.app);
}

function layout(vnodes: VNode[], vedges: VEdge[], vertical: boolean, appLevel: boolean): { nodes: CgNode[]; edges: CgEdge[] } {
  const g = new dagre.graphlib.Graph({ compound: true });
  g.setGraph({ rankdir: vertical ? 'TB' : 'LR', nodesep: appLevel ? 56 : vertical ? 26 : 44, ranksep: appLevel ? 110 : vertical ? 42 : 96, marginx: 24, marginy: 24 });
  g.setDefaultEdgeLabel(() => ({}));
  const frames = vnodes.filter((n) => n.data.role === 'frame');
  const leaves = vnodes.filter((n) => n.data.role !== 'frame');
  const frameIds = new Set(frames.map((n) => n.id));
  const used = new Set(leaves.map((n) => n.parent).filter(Boolean) as string[]);
  for (const f of frames) if (used.has(f.id)) g.setNode(f.id, {});
  for (const n of leaves) {
    g.setNode(n.id, { width: n.w, height: n.h });
    if (n.parent && used.has(n.parent)) g.setParent(n.id, n.parent);
  }
  for (const e of vedges) {
    if (frameIds.has(e.source) || frameIds.has(e.target)) continue;
    if (!g.hasNode(e.source) || !g.hasNode(e.target)) continue;
    // At application level only containment shapes the tree; dependencies arc between siblings.
    if (appLevel && e.data.kind !== 'contains') continue;
    g.setEdge(e.source, e.target);
  }
  dagre.layout(g);

  const abs = new Map<string, { x: number; y: number }>();
  for (const n of leaves) {
    const p = g.node(n.id) as { x: number; y: number };
    abs.set(n.id, { x: p.x - n.w / 2, y: p.y - n.h / 2 });
  }
  const box = new Map<string, { x: number; y: number; w: number; h: number }>();
  for (const f of frames) {
    const kids = leaves.filter((n) => n.parent === f.id);
    if (!kids.length) {
      box.set(f.id, { x: 0, y: 0, w: 280, h: SIZES.pad.top + 60 });
      continue;
    }
    let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
    for (const k of kids) {
      const p = abs.get(k.id)!;
      x0 = Math.min(x0, p.x);
      y0 = Math.min(y0, p.y);
      x1 = Math.max(x1, p.x + k.w);
      y1 = Math.max(y1, p.y + k.h);
    }
    const w = Math.max(x1 - x0 + 2 * SIZES.pad.side, 300);
    box.set(f.id, { x: x0 - SIZES.pad.side - (w - (x1 - x0 + 2 * SIZES.pad.side)) / 2, y: y0 - SIZES.pad.top, w, h: y1 - y0 + SIZES.pad.top + SIZES.pad.bottom });
  }

  const nodes: CgNode[] = [];
  for (const f of frames) {
    const b = box.get(f.id)!;
    nodes.push({ id: f.id, type: 'cgFrame', position: { x: b.x, y: b.y }, width: b.w, height: b.h, style: { width: b.w, height: b.h }, data: f.data, draggable: false, selectable: false, focusable: true, zIndex: 0 });
  }
  for (const n of leaves) {
    const p = abs.get(n.id)!;
    const parent = n.parent ? box.get(n.parent) : undefined;
    nodes.push({ id: n.id, type: 'cgNode', position: parent ? { x: p.x - parent.x, y: p.y - parent.y } : p, parentId: parent ? n.parent : undefined, width: n.w, height: n.h, data: n.data, draggable: false, selectable: true, focusable: true, zIndex: 1 });
  }
  const has = new Set(nodes.map((n) => n.id));
  const pos = (id: string) => {
    const n = nodes.find((x) => x.id === id);
    if (!n) return { x: 0, y: 0 };
    const parent = n.parentId ? nodes.find((x) => x.id === n.parentId) : undefined;
    return { x: n.position.x + (parent?.position.x ?? 0), y: n.position.y + (parent?.position.y ?? 0) };
  };
  const edges: CgEdge[] = vedges
    .filter((e) => has.has(e.source) && has.has(e.target))
    .map((e) => {
      const ch = e.data.change;
      const color = e.data.highlighted ? 'var(--cg-amber)' : ch === 'added' ? 'var(--cg-green)' : ch === 'removed' ? 'var(--cg-red)' : e.data.related ? 'var(--cg-selected)' : e.data.kind === 'contains' ? 'var(--cg-edge-faint)' : 'var(--cg-edge)';
      const label = e.flowKind ? (e.flowKind === 'next' ? undefined : e.flowKind) : e.data.kind === 'contains' ? undefined : [e.data.kinds.sort().join(' · ') + (e.data.count > 1 ? ` ×${e.data.count}` : ''), ch && ch !== 'existing' ? ch : ''].filter(Boolean).join(' · ');
      const sibling = appLevel && e.data.kind === 'dependency';
      let sourceHandle = vertical ? 'b-s' : 'r-s';
      let targetHandle = vertical ? 't-t' : 'l-t';
      if (sibling) {
        sourceHandle = 'b-s';
        targetHandle = 'b-t';
      }
      const sp = pos(e.source);
      const tp = pos(e.target);
      return {
        id: e.id,
        source: e.source,
        target: e.target,
        sourceHandle,
        targetHandle,
        type: sibling ? 'arc' : vertical ? 'smoothstep' : 'default',
        label,
        animated: !!e.data.highlighted,
        className: ['cg-edge', `cg-edge--${e.data.kind}`, ch ? `cg-edge--${ch}` : '', e.data.highlighted ? 'cg-edge--hi' : '', e.data.related ? 'cg-edge--related' : ''].filter(Boolean).join(' '),
        markerEnd: e.data.kind === 'contains' ? undefined : { type: MarkerType.ArrowClosed, width: 15, height: 15, color },
        style: { stroke: color, strokeWidth: e.data.highlighted || e.data.related || (ch && ch !== 'existing') ? 2.2 : e.data.kind === 'contains' ? 1.2 : 1.4, strokeDasharray: ch === 'added' ? '6 4' : ch === 'removed' ? '3 4' : e.data.kind === 'contains' ? '2 4' : undefined },
        labelStyle: { fontSize: 10.5, fill: 'var(--cg-text-2)' },
        labelBgStyle: { fill: 'var(--cg-bg-1)' },
        labelBgPadding: [4, 2] as [number, number],
        data: { ...e.data, dx: tp.x - sp.x },
        zIndex: 2,
      } satisfies CgEdge;
    });
  return { nodes, edges };
}

export const HANDLE_POS = { t: Position.Top, b: Position.Bottom, l: Position.Left, r: Position.Right };
