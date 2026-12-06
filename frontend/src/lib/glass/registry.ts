// Elements that the WebGL backdrop renders as glass. A pane is a DOM element with a
// translucent background; the shader draws refraction, frost, an edge light and a soft
// contact shadow under its rectangle, so the DOM paints content and a crisp 1px rim on top.
import { useEffect, type RefObject } from 'react';

export interface PaneOptions {
  /** Corner radius in CSS px; should match the element's border-radius. */
  radius: number;
  /** 0..1: how strongly the glass bends and lights the backdrop. */
  strength?: number;
}

export interface Pane {
  el: HTMLElement;
  radius: number;
  strength: number;
}

type Listener = () => void;

const panes = new Set<Pane>();
const listeners = new Set<Listener>();
const emit = () => listeners.forEach((l) => l());

export const glassRegistry = {
  list: (): Pane[] => [...panes],
  add(el: HTMLElement, opts: PaneOptions): () => void {
    const pane: Pane = { el, radius: opts.radius, strength: opts.strength ?? 1 };
    panes.add(pane);
    emit();
    return () => {
      panes.delete(pane);
      emit();
    };
  },
  subscribe(l: Listener): () => void {
    listeners.add(l);
    return () => listeners.delete(l);
  },
};

/**
 * Registers the element behind `ref` as a glass pane while it is mounted. `closest` picks an
 * ancestor instead (for a surface owned by a library component, such as the sidebar's inner panel).
 */
export function useGlassPane(ref: RefObject<HTMLElement | null>, opts: PaneOptions & { closest?: string }, enabled = true) {
  const { radius, strength, closest } = opts;
  useEffect(() => {
    const own = ref.current;
    const el = closest ? own?.closest<HTMLElement>(closest) : own;
    if (!el || !enabled) return;
    return glassRegistry.add(el, { radius, strength });
  }, [ref, radius, strength, closest, enabled]);
}
