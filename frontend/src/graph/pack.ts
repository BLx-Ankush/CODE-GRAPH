// Layout primitives. Dagre lays out each connected component (it handles
// cycles and minimizes crossings within a component); disconnected components
// and isolated nodes are packed into rows so a level never collapses into a
// single long column.
import dagre from '@dagrejs/dagre';

export interface P {
  x: number;
  y: number;
}

export interface Item {
  id: string;
  w: number;
  h: number;
  /** Lower comes first when isolated items are arranged in a grid. */
  rank: number;
  label: string;
}

export interface PackOptions {
  rankdir: 'LR' | 'TB';
  nodesep: number;
  ranksep: number;
  gap: number;
  /** Target width / height of the packed result. */
  aspect: number;
}

export const DEFAULT_PACK: PackOptions = { rankdir: 'LR', nodesep: 26, ranksep: 72, gap: 44, aspect: 1.7 };

interface Block {
  ids: string[];
  pos: Record<string, P>;
  w: number;
  h: number;
  size: number;
}

/** Connected components of an undirected view of the edges. */
export function components(ids: string[], edges: [string, string][]): string[][] {
  const parent = new Map(ids.map((id) => [id, id]));
  const find = (x: string): string => {
    let r = x;
    while (parent.get(r) !== r) r = parent.get(r)!;
    let c = x;
    while (parent.get(c) !== r) {
      const n = parent.get(c)!;
      parent.set(c, r);
      c = n;
    }
    return r;
  };
  for (const [a, b] of edges) {
    if (!parent.has(a) || !parent.has(b)) continue;
    const ra = find(a);
    const rb = find(b);
    if (ra !== rb) parent.set(ra, rb);
  }
  const groups = new Map<string, string[]>();
  for (const id of ids) {
    const r = find(id);
    const g = groups.get(r) ?? [];
    g.push(id);
    groups.set(r, g);
  }
  return [...groups.values()];
}

/**
 * One connected group. A long dependency chain laid out along one axis turns into a strip
 * (main → App → pages → components → services → utils), so when the result is far from the
 * target shape the other direction is tried and the better-proportioned one is kept.
 */
function dagreBlock(items: Item[], edges: [string, string][], o: PackOptions): Block {
  const skew = (b: Block) => Math.abs(Math.log(Math.max(b.w, 1) / Math.max(b.h, 1) / o.aspect));
  const first = dagreOnce(items, edges, o);
  if (skew(first) < Math.log(3)) return first;
  const other = dagreOnce(items, edges, { ...o, rankdir: o.rankdir === 'LR' ? 'TB' : 'LR' });
  return skew(other) < skew(first) ? other : first;
}

function dagreOnce(items: Item[], edges: [string, string][], o: PackOptions): Block {
  const g = new dagre.graphlib.Graph({ multigraph: false });
  g.setGraph({ rankdir: o.rankdir, nodesep: o.nodesep, ranksep: o.ranksep, marginx: 0, marginy: 0, ranker: 'network-simplex' });
  g.setDefaultEdgeLabel(() => ({}));
  const ids = new Set(items.map((i) => i.id));
  for (const i of items) g.setNode(i.id, { width: i.w, height: i.h });
  const seen = new Set<string>();
  for (const [a, b] of edges) {
    if (a === b || !ids.has(a) || !ids.has(b)) continue;
    const k = a < b ? `${a}\u0000${b}` : `${b}\u0000${a}`;
    if (seen.has(k)) continue;
    seen.add(k);
    g.setEdge(a, b);
  }
  dagre.layout(g);
  const pos: Record<string, P> = {};
  let x0 = Infinity;
  let y0 = Infinity;
  let x1 = -Infinity;
  let y1 = -Infinity;
  for (const i of items) {
    const n = g.node(i.id) as { x: number; y: number };
    const p = { x: n.x - i.w / 2, y: n.y - i.h / 2 };
    pos[i.id] = p;
    x0 = Math.min(x0, p.x);
    y0 = Math.min(y0, p.y);
    x1 = Math.max(x1, p.x + i.w);
    y1 = Math.max(y1, p.y + i.h);
  }
  for (const id of Object.keys(pos)) pos[id] = { x: pos[id].x - x0, y: pos[id].y - y0 };
  return { ids: items.map((i) => i.id), pos, w: x1 - x0, h: y1 - y0, size: items.length };
}

function gridBlock(items: Item[], o: PackOptions): Block {
  const sorted = [...items].sort((a, b) => a.rank - b.rank || a.label.localeCompare(b.label));
  const cw = Math.max(...sorted.map((i) => i.w));
  const ch = Math.max(...sorted.map((i) => i.h));
  const gx = Math.round(o.nodesep * 0.8);
  const gy = Math.round(o.nodesep * 0.7);
  const cols = Math.max(1, Math.min(6, Math.ceil(Math.sqrt((sorted.length * o.aspect * ch) / cw))));
  const pos: Record<string, P> = {};
  sorted.forEach((i, k) => {
    pos[i.id] = { x: (k % cols) * (cw + gx), y: Math.floor(k / cols) * (ch + gy) };
  });
  const rows = Math.ceil(sorted.length / cols);
  return { ids: sorted.map((i) => i.id), pos, w: Math.min(cols, sorted.length) * (cw + gx) - gx, h: rows * (ch + gy) - gy, size: 0 };
}

/**
 * Positions items (top-left corners, origin 0,0). Connected components are
 * laid out with Dagre, isolated items form a grid, and the blocks are packed
 * into rows toward the target aspect ratio.
 */
export function pack(items: Item[], edges: [string, string][], o: PackOptions = DEFAULT_PACK): { pos: Record<string, P>; w: number; h: number } {
  if (!items.length) return { pos: {}, w: 0, h: 0 };
  const byId = new Map(items.map((i) => [i.id, i]));
  const comps = components(
    items.map((i) => i.id),
    edges,
  );
  const blocks: Block[] = [];
  const singles: Item[] = [];
  for (const c of comps) {
    if (c.length === 1) singles.push(byId.get(c[0])!);
    else blocks.push(dagreBlock(c.map((id) => byId.get(id)!), edges, o));
  }
  blocks.sort((a, b) => b.size - a.size);
  if (singles.length) blocks.push(gridBlock(singles, o));
  const area = blocks.reduce((s, b) => s + (b.w + o.gap) * (b.h + o.gap), 0);
  const target = Math.max(Math.max(...blocks.map((b) => b.w)), Math.sqrt(area * o.aspect));
  const pos: Record<string, P> = {};
  let x = 0;
  let y = 0;
  let rowH = 0;
  let w = 0;
  for (const b of blocks) {
    if (x > 0 && x + b.w > target) {
      x = 0;
      y += rowH + o.gap;
      rowH = 0;
    }
    for (const id of b.ids) pos[id] = { x: b.pos[id].x + x, y: b.pos[id].y + y };
    x += b.w + o.gap;
    rowH = Math.max(rowH, b.h);
    w = Math.max(w, x - o.gap);
  }
  return { pos, w, h: y + rowH };
}

export interface Box {
  x: number;
  y: number;
  w: number;
  h: number;
}

export const overlaps = (a: Box, b: Box, margin = 0) => a.x < b.x + b.w + margin && a.x + a.w + margin > b.x && a.y < b.y + b.h + margin && a.y + a.h + margin > b.y;

export function bounds(boxes: Box[]): Box {
  if (!boxes.length) return { x: 0, y: 0, w: 0, h: 0 };
  let x0 = Infinity;
  let y0 = Infinity;
  let x1 = -Infinity;
  let y1 = -Infinity;
  for (const b of boxes) {
    x0 = Math.min(x0, b.x);
    y0 = Math.min(y0, b.y);
    x1 = Math.max(x1, b.x + b.w);
    y1 = Math.max(y1, b.y + b.h);
  }
  return { x: x0, y: y0, w: x1 - x0, h: y1 - y0 };
}
