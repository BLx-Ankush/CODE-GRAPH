// One visible level of the architecture, separated into structure (which
// components and relationships are shown) and positions (where they sit).
// Structure: application → features; feature → its modules, grouped by real
// sub-folders when there are many; module → functions; function → statements.
// Large levels are disclosed progressively instead of shrinking every node.
// Positions: automatic layout per level (graph/pack.ts), incremental placement
// for nodes that appear later, and manual positions owned by the user.
import { MarkerType, type Edge, type Node } from '@xyflow/react';
import type { GraphChangeNode, GraphChanges, GraphNode } from '@/api/types';
import type { ConflictInfo, ConflictKind, Validation } from './conflicts';
import { aggregateModuleEdges, descendants, featureForPath, featureOf, functionOf, moduleOf, type GraphIndex } from './model';
import { typeLabelOf } from './languages';
import { bounds, overlaps, pack, type Box, type P } from './pack';

export type Scope =
  | { level: 'application' }
  | { level: 'feature'; featureId: string; folder?: string }
  | { level: 'module'; moduleId: string }
  | { level: 'function'; moduleId: string; functionId: string };

export type EdgeMode = 'architecture' | 'dependencies' | 'impact';
export type ChangeKind = 'added' | 'modified' | 'removed' | 'existing';
export type Role = 'app' | 'feature' | 'folder' | 'module' | 'function' | 'statement' | 'more' | 'frame';

export interface CgNodeData extends Record<string, unknown> {
  role: Role;
  frameKind?: 'feature' | 'folder' | 'module' | 'function';
  refId: string;
  label: string;
  typeLabel: string;
  meta?: string;
  description?: string;
  childCount?: number;
  childNoun?: string;
  drill?: { kind: 'node' } | { kind: 'folder'; featureId: string; folder: string };
  conflict: ConflictInfo | null;
  validation?: Validation;
  change?: ChangeKind;
  changeNotes: string[];
  external?: 'caller' | 'callee';
  resourceType?: string;
  externalOf?: string;
  hiddenCount?: number;
  manual?: boolean;
  selected?: boolean;
  highlighted?: boolean;
  related?: boolean;
  dimmed?: boolean;
  focused?: boolean;
  processing?: boolean;
  /** Outside the Focus Mode spotlight (the selection and its direct dependencies). */
  unfocused?: boolean;
  /** Background context while a conflict chain or a Builder change is isolated. */
  context?: boolean;
}

export interface CgEdgeData extends Record<string, unknown> {
  kind: 'contains' | 'dependency' | 'flow';
  kinds: string[];
  count: number;
  change?: 'added' | 'removed' | 'existing';
  proposed?: boolean;
  external?: boolean;
  highlighted?: boolean;
  related?: boolean;
  dimmed?: boolean;
}

export type CgNode = Node<CgNodeData>;
export type CgEdge = Edge<CgEdgeData>;

export interface LevelItem {
  id: string;
  w: number;
  h: number;
  rank: number;
  data: CgNodeData;
  /** Frame (parent component) this item belongs to, if any. */
  frame?: string;
}

export interface LevelEdge {
  id: string;
  source: string;
  target: string;
  data: CgEdgeData;
  flowKind?: string;
  /** Underlying backend edges (fromId → toId), for highlight matching. */
  refs: { fromId: string; toId: string }[];
}

export interface Level {
  key: string;
  kind: 'tree' | 'pack' | 'flow';
  items: LevelItem[];
  edges: LevelEdge[];
  frame: { id: string; data: CgNodeData } | null;
  hidden: number;
  signature: string;
}

export interface LevelInput {
  idx: GraphIndex;
  scope: Scope;
  conflicts: Map<string, ConflictInfo>;
  edgeMode: EdgeMode;
  overlay: GraphChanges | null;
  overlayKind: 'proposed' | 'candidate' | null;
  /** Extra batches revealed with "Show more". */
  reveal: number;
  /** Backend ids that must stay visible (selection, impact path ends). */
  pinned: string[];
  /** Impact edges to show in Impact mode (any level; mapped onto the visible level). */
  impactEdges: { fromId: string; toId: string }[];
}

export const SIZE: Record<Exclude<Role, 'frame'>, { w: number; h: number }> = {
  app: { w: 248, h: 62 },
  feature: { w: 228, h: 62 },
  folder: { w: 212, h: 58 },
  module: { w: 212, h: 58 },
  function: { w: 204, h: 54 },
  statement: { w: 300, h: 50 },
  more: { w: 176, h: 44 },
};
export const FRAME_PAD = { top: 38, side: 18, bottom: 18 };
const NOTE_H = 14;
const LIMIT = { feature: 28, module: 32, function: 48 };
const BATCH = { feature: 24, module: 24, function: 40 };
const MAX_EXTERNAL = 12;

const RANK: Record<string, number> = { direct: 0, contains: 1, affected: 2 };
const SYMBOL: Record<ChangeKind, string> = { added: '+', modified: '~', removed: '−', existing: '·' };

export const scopeKey = (s: Scope) => (s.level === 'application' ? 'app' : s.level === 'feature' ? `f:${s.featureId}${s.folder ? `:${s.folder}` : ''}` : s.level === 'module' ? `m:${s.moduleId}` : `fn:${s.functionId}`);
export const folderId = (featureId: string, folder: string) => `folder:${featureId}:${folder}`;
const pathOf = (n: GraphNode | undefined) => n?.detail?.path ?? n?.span?.path ?? '';
const plural = (n: number, w: string) => `${n} ${w}${n === 1 ? '' : 's'}`;
const shortPath = (p: string) => {
  const s = p.split('/');
  return s.length > 2 ? `…/${s.slice(-2).join('/')}` : p;
};

export function commonDir(paths: string[]): string {
  if (!paths.length) return '';
  const split = paths.map((p) => p.split('/').slice(0, -1));
  const first = split[0];
  let n = first.length;
  for (const s of split) {
    let i = 0;
    while (i < n && i < s.length && s[i] === first[i]) i++;
    n = i;
  }
  return first.slice(0, n).join('/');
}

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
  path(moduleId: string): string {
    const n = this.idx.byId.get(moduleId);
    if (n) return pathOf(n);
    const c = this.ov.get(moduleId);
    return c?.path ?? moduleId.replace(/^(new|module):/, '').split('#')[0];
  }
  feature(id: string): string | null {
    if (this.idx.byId.has(id)) return featureOf(this.idx, id);
    const m = this.module(id);
    if (m && this.idx.byId.has(m)) return featureOf(this.idx, m);
    const n = m ? this.ov.get(m) : this.ov.get(id);
    if (n?.parentId && this.idx.byId.get(n.parentId)?.kind === 'feature') return n.parentId;
    return featureForPath(this.idx, m ? this.path(m) : undefined);
  }
}

function mergeConflicts(list: (ConflictInfo | undefined)[]): ConflictInfo | null {
  const xs = list.filter(Boolean) as ConflictInfo[];
  if (!xs.length) return null;
  const has = (k: ConflictKind) => xs.some((c) => c.kind === k);
  const kind: ConflictKind | null = has('direct') || has('contains') ? 'contains' : has('affected') ? 'affected' : null;
  const uniq = <T,>(a: T[]) => [...new Set(a)];
  const checks = uniq(xs.flatMap((c) => c.checks));
  const val = xs.map((c) => c.validation);
  return {
    kind,
    severity: xs.some((c) => c.severity === 'error') ? 'error' : xs.some((c) => c.severity === 'warning') ? 'warning' : null,
    suspected: xs.some((c) => c.suspected),
    own: [],
    diagnostics: uniq(xs.flatMap((c) => c.diagnostics)),
    affectedBy: uniq(xs.flatMap((c) => c.affectedBy)),
    coverage: uniq(xs.flatMap((c) => c.coverage)),
    checks,
    validation: val.includes('failed') ? 'failed' : val.includes('skipped') ? 'skipped' : val.every((v) => v === 'passed') ? 'passed' : val.includes('passed') ? 'skipped' : 'unchecked',
  };
}

const rankOf = (c: ConflictInfo | null | undefined, degree: number) => (c?.kind ? RANK[c.kind] * 1000 + (c.severity === 'error' ? 0 : 500) : 3000) - Math.min(degree, 499);

/** Labels for nodes the snapshot does not hold (proposed components); real nodes use their language's terms. */
const ROLE_LABEL: Record<string, string> = { app: 'Application', feature: 'Feature', module: 'Module', function: 'Function', statement: 'Statement' };

function nodeData(input: LevelInput, id: string, role: Exclude<Role, 'frame'>, extra: Partial<CgNodeData> = {}): CgNodeData {
  const n = input.idx.byId.get(id);
  const c = input.conflicts.get(id);
  return {
    role,
    refId: id,
    label: n?.label ?? id,
    typeLabel: role === 'folder' ? 'Folder' : role === 'more' ? '' : typeLabelOf(input.idx, id, ROLE_LABEL[role]),
    description: n?.detail?.description,
    conflict: c?.kind ? c : null,
    validation: c?.validation,
    changeNotes: [],
    ...extra,
  };
}

interface Draft {
  items: Map<string, LevelItem>;
  edges: Map<string, LevelEdge>;
  frame: Level['frame'];
  hidden: number;
  kind: Level['kind'];
}

function addEdge(d: Draft, a: string, b: string, kind: CgEdgeData['kind'], ek: string, ref: { fromId: string; toId: string } | null, extra: Partial<CgEdgeData> = {}) {
  const key = `${a}->${b}`;
  const cur = d.edges.get(key);
  if (cur) {
    if (ek && !cur.data.kinds.includes(ek)) cur.data.kinds.push(ek);
    cur.data.count += 1;
    if (ref) cur.refs.push(ref);
    if (extra.change && extra.change !== 'existing' && cur.data.change !== 'added') cur.data.change = extra.change;
    if (extra.proposed) cur.data.proposed = true;
    return;
  }
  d.edges.set(key, { id: key, source: a, target: b, refs: ref ? [ref] : [], data: { kind, kinds: ek ? [ek] : [], count: 1, ...extra } });
}

function noteOn(item: LevelItem | undefined, c: GraphChangeNode) {
  if (!item || c.change === 'existing') return;
  item.data.changeNotes.push(`${SYMBOL[c.change]} ${c.label}`);
  item.h = (SIZE[item.data.role as Exclude<Role, 'frame'>]?.h ?? item.h) + item.data.changeNotes.length * NOTE_H;
  if (!item.data.change) item.data.change = 'modified';
}

/** Progressive disclosure: the most relevant `limit` items (conflicts first, then connectivity), plus pinned ones. */
function disclose<T extends { id: string; rank: number; label: string }>(all: T[], limit: number, batch: number, reveal: number, pinned: Set<string>): { shown: T[]; hidden: number } {
  if (all.length <= limit) return { shown: all, hidden: 0 };
  const sorted = [...all].sort((a, b) => a.rank - b.rank || a.label.localeCompare(b.label));
  const n = Math.min(all.length, batch * (1 + reveal));
  const shown = sorted.slice(0, n);
  for (const x of sorted.slice(n)) if (pinned.has(x.id)) shown.push(x);
  return { shown, hidden: all.length - shown.length };
}

/** A module card, or a resource card (no source path or functions to drill into: its type and what it is). */
const moduleExtra = (m: GraphNode, fns: number): Partial<CgNodeData> =>
  m.kind === 'resource'
    ? { meta: m.detail?.description ?? m.detail?.resourceType, resourceType: m.detail?.resourceType ?? 'service' }
    : { meta: shortPath(pathOf(m)), childCount: fns, childNoun: 'function', drill: fns ? { kind: 'node' } : undefined };

function buildApplication(input: LevelInput, r: Resolver, d: Draft) {
  const { idx } = input;
  d.kind = 'tree';
  const loose = idx.modules.filter((m) => !featureOf(idx, m.id));
  d.items.set('app', {
    id: 'app',
    ...SIZE.app,
    rank: -1,
    data: nodeData(input, 'app', 'app', { label: idx.byId.get('app')?.label ?? idx.snap.displayName, meta: `${plural(idx.features.length, 'feature')} · ${plural(idx.modules.length, 'module')}` }),
  });
  for (const f of idx.features) {
    const n = idx.modules.filter((m) => featureOf(idx, m.id) === f.id).length;
    const c = input.conflicts.get(f.id);
    d.items.set(f.id, { id: f.id, ...SIZE.feature, rank: rankOf(c, 0), data: nodeData(input, f.id, 'feature', { meta: plural(n, 'module'), childCount: n, childNoun: 'module', drill: { kind: 'node' } }) });
    addEdge(d, 'app', f.id, 'contains', '', null);
  }
  for (const m of loose) {
    const fns = (idx.children.get(m.id) ?? []).filter((c) => c.kind === 'function').length;
    d.items.set(m.id, { id: m.id, ...SIZE.module, rank: rankOf(input.conflicts.get(m.id), 0), data: nodeData(input, m.id, 'module', moduleExtra(m, fns)) });
    addEdge(d, 'app', m.id, 'contains', '', null);
  }
  const rep = (id: string) => {
    const f = r.feature(id);
    if (f && d.items.has(f)) return f;
    const m = r.module(id);
    return m && d.items.has(m) ? m : null;
  };
  for (const e of aggregateModuleEdges(idx)) {
    const a = rep(e.fromId);
    const b = rep(e.toId);
    if (!a || !b || a === b) continue;
    for (const ed of e.edges) addEdge(d, a, b, 'dependency', ed.kind, { fromId: ed.fromId, toId: ed.toId });
  }
  for (const c of input.overlay?.nodes ?? []) {
    const f = r.feature(c.id);
    if (f) noteOn(d.items.get(f), { ...c, label: `${c.label} (${c.kind})` });
  }
  for (const e of input.overlay?.edges ?? []) {
    const a = rep(e.fromId);
    const b = rep(e.toId);
    if (a && b && a !== b) addEdge(d, a, b, 'dependency', e.kind, e, { change: e.change, proposed: input.overlayKind === 'proposed' });
  }
}

function buildFeature(input: LevelInput, r: Resolver, d: Draft, featureId: string, folder: string | undefined, pinned: Set<string>) {
  const { idx } = input;
  d.kind = 'pack';
  const f = idx.byId.get(featureId);
  const featureMods = idx.modules.filter((m) => featureOf(idx, m.id) === featureId);
  const overlayMods = (input.overlay?.nodes ?? []).filter((c) => c.kind === 'module' && !idx.byId.has(c.id) && r.feature(c.id) === featureId);
  const base = folder ?? commonDir(featureMods.map(pathOf));
  const inFolder = (p: string) => !folder || p.startsWith(`${folder}/`);
  const scoped = featureMods.filter((m) => inFolder(pathOf(m)));
  const degree = new Map<string, number>();
  for (const e of aggregateModuleEdges(idx)) {
    degree.set(e.fromId, (degree.get(e.fromId) ?? 0) + e.count);
    degree.set(e.toId, (degree.get(e.toId) ?? 0) + e.count);
  }
  d.frame = {
    id: `frame:${featureId}`,
    data: {
      ...nodeData(input, featureId, 'feature'),
      role: 'frame',
      frameKind: folder ? 'folder' : 'feature',
      label: folder ? folder.split('/').pop() || f?.label || featureId : (f?.label ?? featureId),
      typeLabel: folder ? 'Folder' : 'Feature',
      meta: folder ? folder : base || undefined,
      conflict: folder ? mergeConflicts(scoped.map((m) => input.conflicts.get(m.id))) : (input.conflicts.get(featureId)?.kind ? input.conflicts.get(featureId)! : null),
    },
  };

  // Real sub-folders become groups when the level is too large to read at once.
  type Cand = { id: string; rank: number; label: string; folder?: string; members?: GraphNode[] };
  let cands: Cand[] = scoped.map((m) => ({ id: m.id, rank: rankOf(input.conflicts.get(m.id), degree.get(m.id) ?? 0), label: m.label }));
  const memberOf = new Map<string, string>();
  if (scoped.length > LIMIT.feature) {
    const groups = new Map<string, GraphNode[]>();
    const direct: GraphNode[] = [];
    for (const m of scoped) {
      const rel = base ? pathOf(m).slice(base.length + 1) : pathOf(m);
      const segs = rel.split('/');
      if (segs.length > 1) {
        const g = groups.get(segs[0]) ?? [];
        g.push(m);
        groups.set(segs[0], g);
      } else direct.push(m);
    }
    const multi = [...groups.entries()].filter(([, ms]) => ms.length > 1);
    const singles = [...groups.values()].filter((ms) => ms.length === 1).flat();
    if (multi.length >= 2 && multi.length + singles.length + direct.length <= LIMIT.feature * 1.5) {
      cands = [];
      for (const [seg, ms] of multi) {
        const path = base ? `${base}/${seg}` : seg;
        const id = folderId(featureId, path);
        const c = mergeConflicts(ms.map((m) => input.conflicts.get(m.id)));
        for (const m of ms) memberOf.set(m.id, id);
        cands.push({ id, rank: rankOf(c, ms.reduce((s, m) => s + (degree.get(m.id) ?? 0), 0)), label: seg, folder: path, members: ms });
      }
      for (const m of [...singles, ...direct]) cands.push({ id: m.id, rank: rankOf(input.conflicts.get(m.id), degree.get(m.id) ?? 0), label: m.label });
    }
  }
  const pinnedHere = new Set<string>();
  for (const p of pinned) {
    const m = r.module(p);
    if (m) pinnedHere.add(memberOf.get(m) ?? m);
  }
  const { shown, hidden } = disclose(cands, LIMIT.feature, BATCH.feature, input.reveal, pinnedHere);
  d.hidden = hidden;
  for (const c of shown) {
    if (c.folder) {
      const conflict = mergeConflicts(c.members!.map((m) => input.conflicts.get(m.id)));
      d.items.set(c.id, {
        id: c.id,
        ...SIZE.folder,
        rank: c.rank,
        frame: d.frame.id,
        data: { role: 'folder', refId: c.id, label: c.label, typeLabel: 'Folder', meta: plural(c.members!.length, 'module'), childCount: c.members!.length, childNoun: 'module', drill: { kind: 'folder', featureId, folder: c.folder }, conflict: conflict?.kind ? conflict : null, validation: conflict?.validation, changeNotes: [] },
      });
    } else {
      const m = idx.byId.get(c.id)!;
      const fns = (idx.children.get(m.id) ?? []).filter((x) => x.kind === 'function').length;
      d.items.set(c.id, { id: c.id, ...SIZE.module, rank: c.rank, frame: d.frame.id, data: nodeData(input, c.id, 'module', moduleExtra(m, fns)) });
    }
  }
  for (const c of overlayMods) {
    if (!inFolder(r.path(c.id))) continue;
    d.items.set(c.id, { id: c.id, ...SIZE.module, rank: -1, frame: d.frame.id, data: { role: 'module', refId: c.id, label: c.label, typeLabel: 'Module', meta: c.path ? shortPath(c.path) : undefined, conflict: input.conflicts.get(c.id)?.kind ? input.conflicts.get(c.id)! : null, change: c.change, changeNotes: [] } });
  }
  if (hidden > 0) {
    const n = Math.min(BATCH.feature, hidden);
    d.items.set(`more:${featureId}`, { id: `more:${featureId}`, ...SIZE.more, rank: 1e9, frame: d.frame.id, data: { role: 'more', refId: `more:${featureId}`, label: `Show ${n} more`, typeLabel: '', meta: `${hidden} not shown`, hiddenCount: hidden, conflict: null, changeNotes: [] } });
  }
  for (const c of input.overlay?.nodes ?? []) {
    if (c.kind === 'module' && d.items.has(c.id)) d.items.get(c.id)!.data.change = c.change;
  }

  // Representatives: internal items, or (Dependencies/Impact) one external node per sibling folder or feature.
  const external = new Map<string, LevelItem>();
  const topFolder = (p: string) => {
    const fb = commonDir(featureMods.map(pathOf));
    const rel = fb ? p.slice(fb.length + 1) : p;
    const seg = rel.split('/');
    return seg.length > 1 ? (fb ? `${fb}/${seg[0]}` : seg[0]) : null;
  };
  const internal = (id: string): string | null => {
    const m = r.module(id);
    if (!m) return null;
    if (d.items.has(m)) return m;
    const g = memberOf.get(m);
    if (g && d.items.has(g)) return g;
    return null;
  };
  const outside = (id: string): string | null => {
    const m = r.module(id);
    if (!m) return null;
    if (scoped.some((x) => x.id === m) || overlayMods.some((x) => x.id === m)) return null;
    const fe = r.feature(m);
    if (fe === featureId) {
      const tf = topFolder(r.path(m));
      if (tf && (!folder || !folder.startsWith(tf))) return folderId(featureId, tf);
      return m;
    }
    return fe ?? m;
  };
  const ensureExternal = (rid: string, dir: 'caller' | 'callee') => {
    if (d.items.has(rid)) return rid;
    const cur = external.get(rid);
    if (cur) {
      if (cur.data.external !== dir) cur.data.external = 'caller';
      return rid;
    }
    if (rid.startsWith('folder:')) {
      const p = rid.slice(`folder:${featureId}:`.length);
      const ms = featureMods.filter((m) => pathOf(m).startsWith(`${p}/`));
      const c = mergeConflicts(ms.map((m) => input.conflicts.get(m.id)));
      external.set(rid, { id: rid, ...SIZE.folder, rank: 0, data: { role: 'folder', refId: rid, label: p.split('/').pop() ?? p, typeLabel: 'Folder', meta: plural(ms.length, 'module'), childCount: ms.length, childNoun: 'module', drill: { kind: 'folder', featureId, folder: p }, conflict: c?.kind ? c : null, changeNotes: [], external: dir, externalOf: f?.label } });
    } else {
      const n = idx.byId.get(rid);
      const role = n?.kind === 'feature' ? 'feature' : 'module';
      const c = r.ov.get(rid);
      external.set(rid, {
        id: rid,
        ...SIZE[role],
        rank: 0,
        data: n
          ? nodeData(input, rid, role, { meta: role === 'module' ? shortPath(pathOf(n)) : undefined, external: dir, externalOf: role === 'module' ? idx.byId.get(featureOf(idx, rid) ?? '')?.label : undefined, drill: { kind: 'node' } })
          : { role: 'module', refId: rid, label: c?.label ?? rid, typeLabel: 'Module', meta: c?.path, conflict: null, change: c?.change, changeNotes: [], external: dir },
      });
    }
    return rid;
  };
  const impactSet = new Set(input.impactEdges.map((e) => `${e.fromId}->${e.toId}`));
  const wantExternal = input.edgeMode === 'dependencies';
  for (const e of aggregateModuleEdges(idx)) {
    const a = internal(e.fromId);
    const b = internal(e.toId);
    for (const ed of e.edges) {
      const ref = { fromId: ed.fromId, toId: ed.toId };
      if (a && b) {
        if (a !== b) addEdge(d, a, b, 'dependency', ed.kind, ref);
      } else if (a || b) {
        const onPath = impactSet.has(`${ed.fromId}->${ed.toId}`);
        if (!wantExternal && !(input.edgeMode === 'impact' && onPath)) continue;
        const o = a ? outside(ed.toId) : outside(ed.fromId);
        if (!o) continue;
        const rid = ensureExternal(o, a ? 'callee' : 'caller');
        if (a) addEdge(d, a, rid, 'dependency', ed.kind, ref, { external: true });
        else addEdge(d, rid, b!, 'dependency', ed.kind, ref, { external: true });
      }
    }
  }
  for (const c of input.overlay?.nodes ?? []) if (c.kind === 'function') noteOn(d.items.get(internal(c.id) ?? '') ?? external.get(outside(c.id) ?? ''), c);
  for (const e of input.overlay?.edges ?? []) {
    const a = internal(e.fromId) ?? (e.change !== 'existing' ? outside(e.fromId) : null);
    const b = internal(e.toId) ?? (e.change !== 'existing' ? outside(e.toId) : null);
    if (!a || !b || a === b || (!d.items.has(a) && !d.items.has(b))) continue;
    const ra = d.items.has(a) ? a : ensureExternal(a, 'caller');
    const rb = d.items.has(b) ? b : ensureExternal(b, 'callee');
    addEdge(d, ra, rb, 'dependency', e.kind, e, { change: e.change, proposed: input.overlayKind === 'proposed', external: !d.items.has(a) || !d.items.has(b) });
  }
  capExternal(d, external);
}

function capExternal(d: Draft, external: Map<string, LevelItem>) {
  const list = [...external.values()];
  const weight = (id: string) => [...d.edges.values()].filter((e) => e.source === id || e.target === id).reduce((s, e) => s + e.data.count, 0);
  list.sort((a, b) => weight(b.id) - weight(a.id));
  for (const x of list.slice(0, MAX_EXTERNAL)) d.items.set(x.id, x);
  for (const x of list.slice(MAX_EXTERNAL)) for (const [k, e] of d.edges) if (e.source === x.id || e.target === x.id) d.edges.delete(k);
}

function buildModule(input: LevelInput, r: Resolver, d: Draft, moduleId: string, pinned: Set<string>) {
  const { idx } = input;
  d.kind = 'pack';
  const m = idx.byId.get(moduleId);
  d.frame = { id: `frame:${moduleId}`, data: { ...nodeData(input, moduleId, 'module'), role: 'frame', frameKind: 'module', typeLabel: 'Module', meta: pathOf(m) } };
  const fns = (idx.children.get(moduleId) ?? []).filter((x) => x.kind === 'function');
  const deg = new Map<string, number>();
  for (const e of idx.snap.edges) {
    const a = r.fn(e.fromId);
    const b = r.fn(e.toId);
    if (a) deg.set(a, (deg.get(a) ?? 0) + 1);
    if (b) deg.set(b, (deg.get(b) ?? 0) + 1);
  }
  const pinnedHere = new Set([...pinned].map((p) => r.fn(p)).filter(Boolean) as string[]);
  const { shown, hidden } = disclose(
    fns.map((f) => ({ id: f.id, rank: rankOf(input.conflicts.get(f.id), deg.get(f.id) ?? 0), label: f.label })),
    LIMIT.module,
    BATCH.module,
    input.reveal,
    pinnedHere,
  );
  d.hidden = hidden;
  for (const s of shown) {
    const f = idx.byId.get(s.id)!;
    const stmts = descendants(idx, f.id, 'statement').length;
    d.items.set(f.id, { id: f.id, ...SIZE.function, rank: s.rank, frame: d.frame.id, data: nodeData(input, f.id, 'function', { meta: `${f.span ? `L${f.span.startLine} · ` : ''}${plural(stmts, 'statement')}`, childCount: stmts, childNoun: 'statement', drill: stmts ? { kind: 'node' } : undefined, description: f.detail?.signature }) });
  }
  for (const c of input.overlay?.nodes ?? []) {
    if (c.kind !== 'function' || r.module(c.id) !== moduleId) continue;
    const cur = d.items.get(c.id);
    if (cur) cur.data.change = c.change;
    else d.items.set(c.id, { id: c.id, ...SIZE.function, rank: -1, frame: d.frame.id, data: { role: 'function', refId: c.id, label: c.label, typeLabel: 'Function', conflict: null, change: c.change, changeNotes: [] } });
  }
  const ovFrame = input.overlay?.nodes.find((c) => c.id === moduleId);
  if (ovFrame) d.frame.data.change = ovFrame.change;
  if (hidden > 0) d.items.set(`more:${moduleId}`, { id: `more:${moduleId}`, ...SIZE.more, rank: 1e9, frame: d.frame.id, data: { role: 'more', refId: `more:${moduleId}`, label: `Show ${Math.min(BATCH.module, hidden)} more`, typeLabel: '', meta: `${hidden} not shown`, hiddenCount: hidden, conflict: null, changeNotes: [] } });

  const external = new Map<string, LevelItem>();
  const internal = (id: string) => {
    if (r.module(id) !== moduleId) return null;
    const f = r.fn(id);
    return f && d.items.has(f) ? f : null;
  };
  const ensureExternal = (mid: string, dir: 'caller' | 'callee') => {
    const cur = external.get(mid);
    if (cur) {
      if (cur.data.external !== dir) cur.data.external = 'caller';
      return mid;
    }
    const n = idx.byId.get(mid);
    const c = r.ov.get(mid);
    external.set(mid, {
      id: mid,
      ...SIZE.module,
      rank: 0,
      data: n
        ? nodeData(input, mid, 'module', { meta: shortPath(pathOf(n)), external: dir, externalOf: idx.byId.get(featureOf(idx, mid) ?? '')?.label, drill: { kind: 'node' }, childCount: (idx.children.get(mid) ?? []).filter((x) => x.kind === 'function').length, childNoun: 'function' })
        : { role: 'module', refId: mid, label: c?.label ?? mid, typeLabel: 'Module', meta: c?.path, conflict: null, change: c?.change, changeNotes: [], external: dir, externalOf: idx.byId.get(r.feature(mid) ?? '')?.label },
    });
    return mid;
  };
  const impactSet = new Set(input.impactEdges.map((e) => `${e.fromId}->${e.toId}`));
  for (const e of idx.snap.edges) {
    const a = internal(e.fromId);
    const b = internal(e.toId);
    const ref = { fromId: e.fromId, toId: e.toId };
    if (a && b) {
      if (a !== b) addEdge(d, a, b, 'dependency', e.kind, ref);
      continue;
    }
    if (!a && !b) continue;
    const onPath = impactSet.has(`${e.fromId}->${e.toId}`);
    if (input.edgeMode !== 'dependencies' && !(input.edgeMode === 'impact' && onPath)) continue;
    const other = a ? r.module(e.toId) : r.module(e.fromId);
    if (!other || other === moduleId) continue;
    const rid = ensureExternal(other, a ? 'callee' : 'caller');
    if (a) addEdge(d, a, rid, 'dependency', e.kind, ref, { external: true });
    else addEdge(d, rid, b!, 'dependency', e.kind, ref, { external: true });
  }
  for (const c of input.overlay?.nodes ?? []) {
    if (c.kind === 'module' && c.id !== moduleId && c.change !== 'existing') ensureExternal(c.id, 'callee');
    if (c.kind === 'module' && external.has(c.id)) external.get(c.id)!.data.change = c.change;
  }
  for (const c of input.overlay?.nodes ?? []) {
    if (c.kind !== 'function') continue;
    const om = r.module(c.id);
    if (om && om !== moduleId) noteOn(external.get(om), c);
  }
  for (const e of input.overlay?.edges ?? []) {
    const a = internal(e.fromId) ?? (r.module(e.fromId) && r.module(e.fromId) !== moduleId && e.change !== 'existing' ? ensureExternal(r.module(e.fromId)!, 'caller') : null);
    const b = internal(e.toId) ?? (r.module(e.toId) && r.module(e.toId) !== moduleId && e.change !== 'existing' ? ensureExternal(r.module(e.toId)!, 'callee') : null);
    if (!a || !b || a === b) continue;
    addEdge(d, a, b, 'dependency', e.kind, e, { change: e.change, proposed: input.overlayKind === 'proposed', external: !d.items.has(a) || !d.items.has(b) });
  }
  capExternal(d, external);
}

function buildFunction(input: LevelInput, d: Draft, functionId: string) {
  const { idx } = input;
  d.kind = 'flow';
  const f = idx.byId.get(functionId);
  d.frame = { id: `frame:${functionId}`, data: { ...nodeData(input, functionId, 'function'), role: 'frame', frameKind: 'function', typeLabel: 'Function', meta: f?.detail?.signature } };
  const stmts = descendants(idx, functionId, 'statement').sort((a, b) => (a.span?.startLine ?? 0) - (b.span?.startLine ?? 0) || (a.span?.startColumn ?? 0) - (b.span?.startColumn ?? 0));
  const limit = LIMIT.function + BATCH.function * input.reveal;
  const shown = stmts.length > LIMIT.function ? stmts.slice(0, limit) : stmts;
  for (const p of input.pinned) if (!shown.some((s) => s.id === p) && stmts.some((s) => s.id === p)) shown.push(stmts.find((s) => s.id === p)!);
  d.hidden = stmts.length - shown.length;
  shown.forEach((s, i) => {
    d.items.set(s.id, {
      id: s.id,
      ...SIZE.statement,
      rank: i,
      frame: d.frame!.id,
      data: nodeData(input, s.id, 'statement', { meta: s.span ? `L${s.span.startLine}${s.detail?.statementKind ? ` · ${s.detail.statementKind.replace(/Statement$/, '').replace(/^First$/, 'Declaration')}` : ''}` : undefined, description: undefined }),
    });
  });
  if (d.hidden > 0) d.items.set(`more:${functionId}`, { id: `more:${functionId}`, ...SIZE.more, rank: 1e9, frame: d.frame.id, data: { role: 'more', refId: `more:${functionId}`, label: `Show ${Math.min(BATCH.function, d.hidden)} more`, typeLabel: '', meta: `${d.hidden} not shown`, hiddenCount: d.hidden, conflict: null, changeNotes: [] } });
  for (const e of idx.snap.flowEdges) {
    if (!d.items.has(e.fromId) || !d.items.has(e.toId)) continue;
    const key = `${e.fromId}->${e.toId}:${e.kind}`;
    d.edges.set(key, { id: key, source: e.fromId, target: e.toId, flowKind: e.kind, refs: [], data: { kind: 'flow', kinds: e.kind === 'next' ? [] : [e.kind], count: 1 } });
  }
}

export function buildLevel(input: LevelInput): Level {
  const r = new Resolver(input.idx, input.overlay);
  const d: Draft = { items: new Map(), edges: new Map(), frame: null, hidden: 0, kind: 'pack' };
  const pinned = new Set(input.pinned);
  const s = input.scope;
  if (s.level === 'application') buildApplication(input, r, d);
  else if (s.level === 'feature') buildFeature(input, r, d, s.featureId, s.folder, pinned);
  else if (s.level === 'module') buildModule(input, r, d, s.moduleId, pinned);
  else buildFunction(input, d, s.functionId);

  // Impact mode keeps only relationships on the investigated paths (plus containment).
  if (input.edgeMode === 'impact') {
    const want = new Set(input.impactEdges.map((e) => `${e.fromId}->${e.toId}`));
    for (const [k, e] of d.edges) if (e.data.kind === 'dependency' && !e.data.change && !e.refs.some((x) => want.has(`${x.fromId}->${x.toId}`))) d.edges.delete(k);
  }
  const items = [...d.items.values()];
  return { key: scopeKey(s), kind: d.kind, items, edges: [...d.edges.values()], frame: d.frame, hidden: d.hidden, signature: items.map((i) => i.id).sort().join('|') };
}

/**
 * The folder group a module belongs to when its feature is too large to show flat
 * (the same rule buildFeature uses), so Back and breadcrumbs return to it.
 */
export function folderFor(idx: GraphIndex, moduleId: string): { featureId: string; folder: string } | null {
  const featureId = featureOf(idx, moduleId);
  if (!featureId) return null;
  const mods = idx.modules.filter((m) => featureOf(idx, m.id) === featureId);
  if (mods.length <= LIMIT.feature) return null;
  const base = commonDir(mods.map(pathOf));
  const rel = base ? pathOf(idx.byId.get(moduleId)).slice(base.length + 1) : pathOf(idx.byId.get(moduleId));
  const seg = rel.split('/');
  if (seg.length < 2) return null;
  const folder = base ? `${base}/${seg[0]}` : seg[0];
  const siblings = mods.filter((m) => pathOf(m).startsWith(`${folder}/`)).length;
  return siblings > 1 ? { featureId, folder } : null;
}

/** Maps any backend id onto the item that represents it at this level. */
export function representative(level: Level, idx: GraphIndex, id: string): string | null {
  const ids = new Set(level.items.map((i) => i.id));
  if (ids.has(id)) return id;
  let cur = idx.byId.get(id);
  while (cur) {
    if (ids.has(cur.id)) return cur.id;
    if (cur.kind === 'module') {
      const p = pathOf(cur);
      const folder = level.items.find((i) => i.data.role === 'folder' && i.data.drill?.kind === 'folder' && p.startsWith(`${i.data.drill.folder}/`));
      if (folder) return folder.id;
    }
    cur = cur.parentId ? idx.byId.get(cur.parentId) : undefined;
  }
  return null;
}

// ---------------------------------------------------------------- positions

export function autoLayout(level: Level): Record<string, P> {
  const items = level.items;
  const internal = items.filter((i) => !i.data.external);
  const ext = items.filter((i) => i.data.external);
  const pos: Record<string, P> = {};
  if (level.kind === 'tree') {
    const app = internal.find((i) => i.data.role === 'app');
    const kids = internal.filter((i) => i !== app).sort((a, b) => a.rank - b.rank || a.data.label.localeCompare(b.data.label));
    const cols = Math.max(1, Math.min(kids.length, kids.length <= 5 ? kids.length : Math.ceil(Math.sqrt(kids.length * 1.8))));
    const gx = 40;
    const gy = 48;
    const cw = Math.max(...kids.map((k) => k.w), SIZE.feature.w);
    const rowW = cols * cw + (cols - 1) * gx;
    kids.forEach((k, i) => {
      const row = Math.floor(i / cols);
      const inRow = Math.min(cols, kids.length - row * cols);
      const offset = (rowW - (inRow * cw + (inRow - 1) * gx)) / 2;
      pos[k.id] = { x: offset + (i % cols) * (cw + gx) + (cw - k.w) / 2, y: (app ? app.h + 96 : 0) + row * (SIZE.feature.h + gy + 24) };
    });
    if (app) pos[app.id] = { x: (rowW - app.w) / 2, y: 0 };
    return pos;
  }
  const edges: [string, string][] = level.edges.filter((e) => !e.data.external).map((e) => [e.source, e.target]);
  const opts = level.kind === 'flow' ? { rankdir: 'TB' as const, nodesep: 22, ranksep: 34, gap: 40, aspect: 1.2 } : { rankdir: 'LR' as const, nodesep: 22, ranksep: 70, gap: 44, aspect: 1.75 };
  const more = internal.filter((i) => i.data.role === 'more');
  const core = internal.filter((i) => i.data.role !== 'more');
  const packed = pack(
    core.map((i) => ({ id: i.id, w: i.w, h: i.h, rank: i.rank, label: i.data.label })),
    edges,
    opts,
  );
  Object.assign(pos, packed.pos);
  more.forEach((m, k) => (pos[m.id] = { x: 0 + k * (m.w + 16), y: packed.h + 28 }));
  const b = bounds(internal.map((i) => ({ ...pos[i.id], w: i.w, h: i.h })));
  const column = (list: LevelItem[], x: number) => {
    const total = list.reduce((s, i) => s + i.h, 0) + (list.length - 1) * 18;
    let y = b.y + (b.h - total) / 2;
    for (const i of list) {
      pos[i.id] = { x, y };
      y += i.h + 18;
    }
  };
  const callers = ext.filter((i) => i.data.external === 'caller');
  const callees = ext.filter((i) => i.data.external === 'callee');
  column(callers, b.x - FRAME_PAD.side - 120 - SIZE.module.w);
  column(callees, b.x + b.w + FRAME_PAD.side + 120);
  return pos;
}

const boxOf = (i: LevelItem, p: P): Box => ({ x: p.x, y: p.y, w: i.w, h: i.h });

/**
 * Keeps every known position and places only new items: each goes where a
 * fresh layout would put it, shifted by how its neighbors (or the nearest
 * known item) moved, then nudged until it overlaps nothing.
 */
export function placeNew(level: Level, keep: Record<string, P>): Record<string, P> {
  const out: Record<string, P> = {};
  for (const i of level.items) if (keep[i.id]) out[i.id] = keep[i.id];
  const missing = level.items.filter((i) => !out[i.id]);
  if (!missing.length) return out;
  const fresh = autoLayout(level);
  if (!Object.keys(out).length) return fresh;
  const known = level.items.filter((i) => out[i.id] && fresh[i.id]);
  const shift = (id: string) => ({ x: out[id].x - fresh[id].x, y: out[id].y - fresh[id].y });
  const neighbors = new Map<string, string[]>();
  for (const e of level.edges) {
    neighbors.set(e.source, [...(neighbors.get(e.source) ?? []), e.target]);
    neighbors.set(e.target, [...(neighbors.get(e.target) ?? []), e.source]);
  }
  const placed = level.items.filter((i) => out[i.id]).map((i) => boxOf(i, out[i.id]));
  for (const m of missing) {
    const fp = fresh[m.id] ?? { x: 0, y: 0 };
    const ns = (neighbors.get(m.id) ?? []).filter((n) => out[n] && fresh[n]);
    let d = { x: 0, y: 0 };
    if (ns.length) {
      for (const n of ns) {
        const s = shift(n);
        d.x += s.x / ns.length;
        d.y += s.y / ns.length;
      }
    } else if (known.length) {
      const near = known.reduce((best, k) => (Math.hypot(fresh[k.id].x - fp.x, fresh[k.id].y - fp.y) < Math.hypot(fresh[best.id].x - fp.x, fresh[best.id].y - fp.y) ? k : best), known[0]);
      d = shift(near.id);
    }
    let p = { x: fp.x + d.x, y: fp.y + d.y };
    for (let tries = 0; tries < 60 && placed.some((b) => overlaps(boxOf(m, p), b, 14)); tries++) p = tries % 2 ? { x: p.x + m.w * 0.5, y: p.y } : { x: p.x, y: p.y + m.h + 14 };
    out[m.id] = p;
    placed.push(boxOf(m, p));
  }
  return out;
}

export function frameBox(level: Level, pos: Record<string, P>): Box | null {
  if (!level.frame) return null;
  const members = level.items.filter((i) => i.frame === level.frame!.id && pos[i.id]);
  if (!members.length) return null;
  const b = bounds(members.map((i) => boxOf(i, pos[i.id])));
  const w = Math.max(b.w + 2 * FRAME_PAD.side, 260);
  return { x: b.x - FRAME_PAD.side - (w - b.w - 2 * FRAME_PAD.side) / 2, y: b.y - FRAME_PAD.top, w, h: b.h + FRAME_PAD.top + FRAME_PAD.bottom };
}

// --------------------------------------------------------------- rendering

export interface Decorations {
  selected: string | null;
  highlightNodes: Set<string>;
  highlightEdges: Set<string>;
  processing: Set<string>;
  manual: Set<string>;
  focus: ((d: CgNodeData) => boolean) | null;
  /** Focus Mode: the nodes kept crisp; null shows everything. Never changes positions. */
  spotlight?: Set<string> | null;
  /** Isolation: the nodes in the foreground (a conflict's causal chain, a Builder change); null for none. */
  context?: Set<string> | null;
}

type Side = 'l' | 'r' | 't' | 'b';

const anchor = (b: Box, s: Side): P => (s === 'r' ? { x: b.x + b.w, y: b.y + b.h / 2 } : s === 'l' ? { x: b.x, y: b.y + b.h / 2 } : s === 't' ? { x: b.x + b.w / 2, y: b.y } : { x: b.x + b.w / 2, y: b.y + b.h });
/** Rough rendered width of an edge label at 10.5px, plus its background padding. */
const labelWidth = (text: string) => text.length * 6 + 12;

function sides(a: Box, b: Box, vertical: boolean): [Side, Side] {
  const ax = a.x + a.w / 2;
  const ay = a.y + a.h / 2;
  const bx = b.x + b.w / 2;
  const by = b.y + b.h / 2;
  const dx = bx - ax;
  const dy = by - ay;
  if (vertical ? Math.abs(dy) * 1.4 >= Math.abs(dx) : Math.abs(dy) > Math.abs(dx) * 1.6 && Math.abs(dx) < (a.w + b.w) / 2) return dy >= 0 ? ['b', 't'] : ['t', 'b'];
  return dx >= 0 ? ['r', 'l'] : ['l', 'r'];
}

export function toFlow(level: Level, pos: Record<string, P>, deco: Decorations): { nodes: CgNode[]; edges: CgEdge[] } {
  const nodes: CgNode[] = [];
  const fb = frameBox(level, pos);
  if (level.frame && fb) {
    nodes.push({
      id: level.frame.id,
      type: 'cgFrame',
      position: { x: fb.x, y: fb.y },
      width: fb.w,
      height: fb.h,
      style: { width: fb.w, height: fb.h },
      data: level.frame.data,
      draggable: true,
      dragHandle: '.cg-frame__head',
      selectable: false,
      focusable: true,
      zIndex: 0,
      className: 'cg-rf-frame',
    });
  }
  const anySelected = !!deco.selected;
  const related = new Set<string>();
  if (deco.selected) for (const e of level.edges) if (e.data.kind !== 'contains' && (e.source === deco.selected || e.target === deco.selected)) related.add(e.source === deco.selected ? e.target : e.source);
  const hiActive = deco.highlightNodes.size > 0;
  for (const i of level.items) {
    const p = pos[i.id];
    if (!p) continue;
    const focusMiss = deco.focus ? !deco.focus(i.data) : false;
    const data: CgNodeData = {
      ...i.data,
      selected: i.id === deco.selected,
      related: related.has(i.id),
      highlighted: deco.highlightNodes.has(i.id),
      processing: deco.processing.has(i.id),
      manual: deco.manual.has(i.id),
      focused: !!deco.focus && !focusMiss,
      dimmed: (hiActive && !deco.highlightNodes.has(i.id) && i.id !== deco.selected && !(i.data.change && i.data.change !== 'existing')) || focusMiss,
      unfocused: !!deco.spotlight && !deco.spotlight.has(i.id),
      context: !!deco.context && !deco.context.has(i.id),
    };
    nodes.push({ id: i.id, type: 'cgNode', position: p, width: i.w, height: i.h, data, draggable: true, selectable: true, focusable: true, zIndex: i.id === deco.selected ? 3 : 2 });
  }
  const boxes = new Map(level.items.filter((i) => pos[i.id]).map((i) => [i.id, boxOf(i, pos[i.id])]));
  const vertical = level.kind !== 'pack';
  const edges: CgEdge[] = [];
  for (const e of level.edges) {
    const a = boxes.get(e.source);
    const b = boxes.get(e.target);
    if (!a || !b) continue;
    const hi = deco.highlightEdges.has(`${e.source}->${e.target}`);
    const rel = anySelected && (e.source === deco.selected || e.target === deco.selected) && e.data.kind !== 'contains';
    const dim = (anySelected && !rel && e.data.kind === 'dependency' && !hi) || (hiActive && !hi && e.data.kind === 'dependency');
    let [s, t] = sides(a, b, vertical);
    let type = e.data.kind === 'dependency' ? 'default' : 'smoothstep';
    // Same-row siblings at application level arc underneath instead of crossing their neighbors.
    if (level.kind === 'tree' && e.data.kind === 'dependency' && Math.abs(a.y - b.y) < 8) {
      s = 'b';
      t = 'b';
      type = 'arc';
    }
    const ch = e.data.change;
    const color = hi ? 'var(--cg-warning)' : ch === 'added' ? (e.data.proposed ? 'var(--cg-accent)' : 'var(--cg-success)') : ch === 'removed' ? 'var(--cg-error)' : rel ? 'var(--cg-accent)' : e.data.kind === 'contains' ? 'var(--cg-edge-faint)' : 'var(--cg-edge)';
    const showLabel = (rel || hi || (ch && ch !== 'existing')) && e.data.kind !== 'contains';
    let label = e.flowKind ? (e.flowKind === 'next' ? undefined : e.flowKind) : showLabel ? `${[...e.data.kinds].sort().join(' · ')}${e.data.count > 1 ? ` ×${e.data.count}` : ''}${ch && ch !== 'existing' ? ` · ${e.data.proposed ? 'proposed' : ch}` : ''}` : undefined;
    // A label wider than the gap would sit under the nodes; arcs carry theirs below the row.
    if (label && type !== 'arc') {
      const p = anchor(a, s);
      const q = anchor(b, t);
      if (Math.hypot(q.x - p.x, q.y - p.y) < labelWidth(label) + 24) label = undefined;
    }
    edges.push({
      id: e.id,
      source: e.source,
      target: e.target,
      sourceHandle: `s-${s}`,
      targetHandle: `t-${t}`,
      type,
      label,
      className: [
        'cg-edge',
        `cg-edge--${e.data.kind}`,
        hi && 'is-hi',
        rel && 'is-related',
        dim && 'is-dim',
        ch && ch !== 'existing' && `is-${ch}`,
        e.data.external && 'is-external',
        deco.spotlight && e.source !== deco.selected && e.target !== deco.selected && 'is-unfocused',
        deco.context && !(deco.context.has(e.source) && deco.context.has(e.target)) && 'is-context',
      ]
        .filter(Boolean)
        .join(' '),
      markerEnd: e.data.kind === 'contains' ? undefined : { type: MarkerType.ArrowClosed, width: 12, height: 12, color },
      style: {
        stroke: color,
        strokeWidth: hi || rel || (ch && ch !== 'existing') ? 1.8 : e.data.kind === 'contains' ? 1 : 1.15,
        strokeDasharray: e.data.proposed || ch === 'removed' ? '5 4' : e.data.kind === 'contains' ? '2 4' : undefined,
        opacity: dim ? 0.18 : e.data.external && !rel && !hi ? 0.6 : 1,
      },
      labelStyle: { fontSize: 10.5, fill: 'var(--cg-text-2)' },
      labelBgStyle: { fill: 'var(--cg-panel)' },
      labelBgPadding: [4, 2] as [number, number],
      data: { ...e.data, highlighted: hi, related: rel, dimmed: dim },
      zIndex: rel || hi ? 2 : 1,
    });
  }
  return { nodes, edges };
}
