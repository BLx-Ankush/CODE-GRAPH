// Positions for the workflow chart: where input comes from, the inputs, the process top to bottom (branches side
// by side), the outputs and where they go, as columns left to right.
import type { WfNode, WfShape, WorkflowModel } from './workflow';

export const SHAPE_SIZE: Record<WfShape, { w: number; h: number }> = {
  start: { w: 150, h: 44 },
  end: { w: 150, h: 44 },
  error: { w: 180, h: 44 },
  process: { w: 220, h: 58 },
  decision: { w: 220, h: 96 },
  loop: { w: 224, h: 60 },
  io: { w: 224, h: 60 },
  subroutine: { w: 236, h: 62 },
  store: { w: 190, h: 72 },
  more: { w: 200, h: 50 },
};
export const IO_SIZE = { w: 236, h: 64 };
export const PARTY_SIZE = { w: 204, h: 56 };
const GAP = { row: 46, col: 36, band: 72, io: 14 };
/** Wider ranks wrap, so a module with many entry points stays readable when fitted. */
const PER_ROW = 3;
const CALL_ROW = 22;

export interface Box {
  x: number;
  y: number;
  w: number;
  h: number;
}

export interface WfLayout {
  pos: Record<string, Box>;
  bands: { id: 'src' | 'in' | 'proc' | 'out' | 'dst'; label: string; x: number; w: number }[];
  /** Process edges drawn as loops back up (their target is above their source). */
  back: Set<string>;
  top: number;
  width: number;
  height: number;
}

export const nodeSize = (n: WfNode) => {
  const s = SHAPE_SIZE[n.shape];
  const rows = n.shape === 'subroutine' ? Math.min(n.calls.length, 3) : 0;
  return { w: s.w, h: s.h + rows * CALL_ROW };
};

export const srcId = (party: string) => `src:${party}`;
export const dstId = (party: string) => `dst:${party}`;

export function layoutWorkflow(m: WorkflowModel): WfLayout {
  const pos: Record<string, Box> = {};
  const size = new Map(m.nodes.map((n) => [n.id, nodeSize(n)]));
  const outs = new Map<string, string[]>();
  const edgeOut = new Map<string, { id: string; to: string }[]>();
  for (const e of m.edges) {
    (outs.get(e.from) ?? outs.set(e.from, []).get(e.from)!).push(e.to);
    (edgeOut.get(e.from) ?? edgeOut.set(e.from, []).get(e.from)!).push({ id: e.id, to: e.to });
  }

  // Back edges: those that return to a node still open on the depth-first walk from the start.
  const back = new Set<string>();
  const state = new Map<string, 1 | 2>();
  const root = m.startId ?? m.nodes[0]?.id;
  const dfs = (id: string) => {
    state.set(id, 1);
    for (const e of edgeOut.get(id) ?? []) {
      const s = state.get(e.to);
      if (s === 1) back.add(e.id);
      else if (!s) dfs(e.to);
    }
    state.set(id, 2);
  };
  if (root) dfs(root);
  for (const n of m.nodes) if (!state.has(n.id)) dfs(n.id);

  // Longest-path ranks over the forward edges.
  const rank = new Map<string, number>();
  const indeg = new Map<string, number>(m.nodes.map((n) => [n.id, 0]));
  for (const e of m.edges) if (!back.has(e.id)) indeg.set(e.to, (indeg.get(e.to) ?? 0) + 1);
  const queue = m.nodes.filter((n) => !indeg.get(n.id)).map((n) => n.id);
  for (const q of queue) rank.set(q, m.startId && q !== m.startId ? 1 : 0);
  while (queue.length) {
    const id = queue.shift()!;
    for (const e of edgeOut.get(id) ?? []) {
      if (back.has(e.id)) continue;
      rank.set(e.to, Math.max(rank.get(e.to) ?? 0, (rank.get(id) ?? 0) + 1));
      indeg.set(e.to, (indeg.get(e.to) ?? 1) - 1);
      if (!indeg.get(e.to)) queue.push(e.to);
    }
  }
  if (m.endId && rank.has(m.endId)) rank.set(m.endId, Math.max(...rank.values()));
  if (m.errorId && rank.has(m.errorId)) rank.set(m.errorId, Math.max(...rank.values()));
  const rows: string[][] = [];
  for (const n of m.nodes) (rows[rank.get(n.id) ?? 0] ??= []).push(n.id);
  const order = new Map<string, number>();
  const preds = new Map<string, string[]>();
  for (const e of m.edges) if (!back.has(e.id)) (preds.get(e.to) ?? preds.set(e.to, []).get(e.to)!).push(e.from);
  for (let pass = 0; pass < 3; pass++) {
    for (const row of rows) {
      if (!row) continue;
      row.forEach((id, i) => order.set(id, i));
      const score = (id: string) => {
        const ps = (preds.get(id) ?? []).map((p) => order.get(p)).filter((v): v is number => v !== undefined);
        return ps.length ? ps.reduce((a, b) => a + b, 0) / ps.length : (order.get(id) ?? 0);
      };
      row.sort((a, b) => score(a) - score(b));
      row.forEach((id, i) => order.set(id, i));
    }
  }
  const ranked = rows;
  const wrapped: string[][] = [];
  for (const row of ranked) if (row) for (let i = 0; i < row.length; i += PER_ROW) wrapped.push(row.slice(i, i + PER_ROW));
  rows.length = 0;
  rows.push(...wrapped);
  const rowW = rows.map((r) => (r ?? []).reduce((w, id) => w + size.get(id)!.w, 0) + Math.max(0, (r ?? []).length - 1) * GAP.col);
  const procW = Math.max(SHAPE_SIZE.process.w, ...rowW);

  const srcParties = [...new Set(m.inputs.flatMap((i) => i.parties))];
  const dstParties = [...new Set(m.outputs.flatMap((o) => o.parties))];
  let x = 0;
  const bands: WfLayout['bands'] = [];
  const srcX = x;
  if (srcParties.length) {
    bands.push({ id: 'src', label: 'Where input comes from', x, w: PARTY_SIZE.w });
    x += PARTY_SIZE.w + GAP.band;
  }
  const inX = x;
  if (m.inputs.length) {
    bands.push({ id: 'in', label: `Inputs · ${m.inputs.length}`, x, w: IO_SIZE.w });
    x += IO_SIZE.w + GAP.band;
  }
  const procX = x;
  bands.push({ id: 'proc', label: 'Process', x, w: procW });
  x += procW + GAP.band;
  const outX = x;
  if (m.outputs.length) {
    bands.push({ id: 'out', label: `Outputs · ${m.outputs.length}`, x, w: IO_SIZE.w });
    x += IO_SIZE.w + GAP.band;
  }
  const dstX = x;
  if (dstParties.length) {
    bands.push({ id: 'dst', label: 'Where output goes', x, w: PARTY_SIZE.w });
    x += PARTY_SIZE.w;
  } else x -= GAP.band;

  let y = 0;
  rows.forEach((row, r) => {
    if (!row) return;
    const h = Math.max(...row.map((id) => size.get(id)!.h));
    let cx = procX + (procW - rowW[r]) / 2;
    for (const id of row) {
      const s = size.get(id)!;
      pos[id] = { x: cx, y: y + (h - s.h) / 2, w: s.w, h: s.h };
      cx += s.w + GAP.col;
    }
    y += h + GAP.row;
  });
  const procH = Math.max(0, y - GAP.row);

  const stack = (n: number, h: number) => n * h + Math.max(0, n - 1) * GAP.io;
  const anchorTop = m.startId && pos[m.startId] ? pos[m.startId].y : procH / 2 - stack(m.inputs.length, IO_SIZE.h) / 2;
  m.inputs.forEach((io, i) => {
    pos[io.id] = { x: inX, y: anchorTop + i * (IO_SIZE.h + GAP.io), w: IO_SIZE.w, h: IO_SIZE.h };
  });
  const endBox = m.endId ? pos[m.endId] : undefined;
  const outH = stack(m.outputs.length, IO_SIZE.h);
  const outTop = endBox ? Math.max(0, endBox.y + endBox.h - outH) : procH / 2 - outH / 2;
  m.outputs.forEach((io, i) => {
    pos[io.id] = { x: outX, y: outTop + i * (IO_SIZE.h + GAP.io), w: IO_SIZE.w, h: IO_SIZE.h };
  });

  const placeParties = (ids: string[], links: { party: string; io: string }[], px: number, key: (p: string) => string) => {
    const anchor = (p: string) => {
      const ys = links.filter((l) => l.party === p).map((l) => pos[l.io].y + pos[l.io].h / 2);
      return ys.reduce((a, b) => a + b, 0) / Math.max(1, ys.length);
    };
    let bottom = -Infinity;
    for (const p of [...ids].sort((a, b) => anchor(a) - anchor(b))) {
      const top = Math.max(anchor(p) - PARTY_SIZE.h / 2, bottom + GAP.io);
      pos[key(p)] = { x: px, y: top, w: PARTY_SIZE.w, h: PARTY_SIZE.h };
      bottom = top + PARTY_SIZE.h;
    }
  };
  placeParties(srcParties, m.inputs.flatMap((i) => i.parties.map((p) => ({ party: p, io: i.id }))), srcX, srcId);
  placeParties(dstParties, m.outputs.flatMap((o) => o.parties.map((p) => ({ party: p, io: o.id }))), dstX, dstId);

  const boxes = Object.values(pos);
  const top = Math.min(0, ...boxes.map((b) => b.y));
  const height = Math.max(...boxes.map((b) => b.y + b.h)) - top;
  return { pos, bands, back, top, width: x, height };
}
