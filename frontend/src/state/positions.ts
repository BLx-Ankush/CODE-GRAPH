// Node positions per project and architectural view, kept apart from the
// graph data so nothing but an explicit user action moves a node:
//  - `auto`: where the layout placed a node the first time it appeared;
//  - `manual`: where the user dragged it.
// Display position = manual ?? auto. New nodes are placed incrementally around
// the existing ones; Auto-arrange and Reset are the only ways to recompute.
// Persisted in localStorage per project, keyed by stable backend node ids.
import { create } from 'zustand';
import { autoLayout, placeNew, type Level } from '@/graph/layout';
import type { P } from '@/graph/pack';

export interface ViewPositions {
  auto: Record<string, P>;
  manual: Record<string, P>;
}

interface LayoutState {
  projectId: string | null;
  views: Record<string, ViewPositions>;
  /** Bumps only when a position the user can see changes (drag, arrange, reset, load). */
  version: number;
  load(projectId: string): void;
  commitAuto(viewKey: string, added: Record<string, P>): void;
  setManual(viewKey: string, moves: Record<string, P>): void;
  autoArrange(level: Level): void;
  resetManual(viewKey: string): void;
}

const KEY = (projectId: string) => `codegraph.layout.v1:${projectId}`;
const round = (p: P): P => ({ x: Math.round(p.x), y: Math.round(p.y) });
const empty = (): ViewPositions => ({ auto: {}, manual: {} });

function read(projectId: string): Record<string, ViewPositions> {
  try {
    const raw = JSON.parse(localStorage.getItem(KEY(projectId)) ?? '{}');
    return raw && typeof raw === 'object' ? raw : {};
  } catch {
    return {};
  }
}

// Writes are debounced while dragging and flushed before switching projects or leaving the page.
let saveTimer: ReturnType<typeof setTimeout> | null = null;
let pending: (() => void) | null = null;
function persist(projectId: string | null, views: Record<string, ViewPositions>) {
  if (!projectId) return;
  if (saveTimer) clearTimeout(saveTimer);
  pending = () => {
    pending = null;
    saveTimer = null;
    try {
      localStorage.setItem(KEY(projectId), JSON.stringify(views));
    } catch {
      /* storage full or unavailable: positions stay in memory for this session */
    }
  };
  saveTimer = setTimeout(pending, 150);
}
function flush() {
  if (saveTimer) clearTimeout(saveTimer);
  pending?.();
}
if (typeof window !== 'undefined') window.addEventListener('pagehide', flush);

/**
 * Pure: positions for every item of the level, plus automatic positions for
 * items never placed before (to be committed with commitAuto).
 */
export function computePositions(level: Level, view: ViewPositions | undefined): { pos: Record<string, P>; added: Record<string, P> } {
  const v = view ?? empty();
  const known: Record<string, P> = { ...v.auto, ...v.manual };
  const added: Record<string, P> = {};
  let base = known;
  if (level.items.some((i) => !known[i.id])) {
    base = placeNew(level, known);
    for (const i of level.items) if (!known[i.id] && base[i.id]) added[i.id] = round(base[i.id]);
  }
  const pos: Record<string, P> = {};
  for (const i of level.items) pos[i.id] = v.manual[i.id] ?? v.auto[i.id] ?? added[i.id] ?? base[i.id];
  return { pos, added };
}

export const useLayout = create<LayoutState>()((set, get) => ({
  projectId: null,
  views: {},
  version: 0,

  load(projectId) {
    if (get().projectId === projectId) return;
    flush();
    set({ projectId, views: read(projectId), version: get().version + 1 });
  },

  commitAuto(viewKey, added) {
    if (!Object.keys(added).length) return;
    const s = get();
    const view = s.views[viewKey] ?? empty();
    const views = { ...s.views, [viewKey]: { auto: { ...view.auto, ...added }, manual: view.manual } };
    set({ views });
    persist(s.projectId, views);
  },

  setManual(viewKey, moves) {
    const s = get();
    const view = s.views[viewKey] ?? empty();
    const manual = { ...view.manual };
    for (const [id, p] of Object.entries(moves)) manual[id] = round(p);
    const views = { ...s.views, [viewKey]: { auto: view.auto, manual } };
    set({ views, version: s.version + 1 });
    persist(s.projectId, views);
  },

  autoArrange(level) {
    const s = get();
    const auto: Record<string, P> = {};
    for (const [id, p] of Object.entries(autoLayout(level))) auto[id] = round(p);
    const views = { ...s.views, [level.key]: { auto, manual: {} } };
    set({ views, version: s.version + 1 });
    persist(s.projectId, views);
  },

  resetManual(viewKey) {
    const s = get();
    const view = s.views[viewKey];
    if (!view || !Object.keys(view.manual).length) return;
    const views = { ...s.views, [viewKey]: { auto: view.auto, manual: {} } };
    set({ views, version: s.version + 1 });
    persist(s.projectId, views);
  },
}));

/** Drops the saved positions of a project that was removed from the service. */
export function forgetLayout(projectId: string) {
  if (useLayout.getState().projectId === projectId) {
    // A debounced write for this project must not bring the key back.
    if (saveTimer) clearTimeout(saveTimer);
    saveTimer = null;
    pending = null;
    useLayout.setState((s) => ({ projectId: null, views: {}, version: s.version + 1 }));
  }
  try {
    localStorage.removeItem(KEY(projectId));
  } catch {
    /* storage unavailable: nothing was saved */
  }
}

// Dev-only handle for the end-to-end checks (positions are not otherwise observable from outside).
if (import.meta.env.DEV && typeof window !== 'undefined') (window as unknown as { __cgLayout: typeof useLayout }).__cgLayout = useLayout;
