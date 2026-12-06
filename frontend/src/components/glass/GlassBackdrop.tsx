// Fixed, full-screen WebGL backdrop behind every screen. Panes registered with
// useGlassPane are rendered as glass by its shader. Without WebGL it falls back to a
// static CSS gradient with the same palette, so glass panels still have a ground.
import { useEffect, useRef, useState } from 'react';
import { GlassScene } from '@/lib/glass/scene';
import { useReducedMotion } from '@/lib/motion';

export function GlassBackdrop({ fps = 30 }: { fps?: number }) {
  const host = useRef<HTMLDivElement>(null);
  const scene = useRef<GlassScene | null>(null);
  const reduced = useReducedMotion();
  const [mode, setMode] = useState<'pending' | 'animated' | 'static' | 'fallback'>('pending');

  useEffect(() => {
    const el = host.current;
    if (!el) return;
    // The canvas is created per mount, so a remount (StrictMode, HMR) never reuses a lost context.
    const s = GlassScene.create(el, { reduced: window.matchMedia('(prefers-reduced-motion: reduce)').matches, fps });
    scene.current = s;
    setMode(s ? s.mode : 'fallback');
    return () => {
      s?.destroy();
      scene.current = null;
    };
  }, [fps]);

  useEffect(() => {
    const s = scene.current;
    if (!s) return;
    s.setReduced(reduced);
    setMode(s.mode);
  }, [reduced]);

  return <div ref={host} className="cg-backdrop" data-glass={mode} aria-hidden="true" />;
}
