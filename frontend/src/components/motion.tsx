// Shared motion vocabulary. Two curves (UI arrival and on-screen travel), one spring for
// sliding selection pills, one presence pair for anchored panels and one list stagger.
// <MotionConfig reducedMotion="user"> at the root removes transform and layout motion for
// people who ask for reduced motion; opacity fades stay so state changes remain legible.
import { useEffect, useRef, useState } from 'react';
import { cubicBezier, motion, type Transition, type Variants } from 'motion/react';
import { useReducedMotion } from '@/lib/motion';

/** Strong ease-out for things that arrive (popovers, sheets, list items). */
export const EASE_OUT = [0.16, 1, 0.3, 1] as const;
/** On-screen travel (camera glides): soft start, long deceleration. */
export const travel = cubicBezier(0.45, 0, 0.1, 1);

export const PILL_SPRING: Transition = { type: 'spring', stiffness: 450, damping: 34 };
export const NODE_SPRING: Transition = { type: 'spring', stiffness: 420, damping: 32 };
export const PROPOSED_SPRING: Transition = { type: 'spring', stiffness: 360, damping: 26 };

/** Anchored panels: a short rise in, a faster settle out. */
export const panelPresence = {
  initial: { opacity: 0, y: 6, scale: 0.97 },
  animate: { opacity: 1, y: 0, scale: 1, transition: { duration: 0.18, ease: EASE_OUT } },
  exit: { opacity: 0, y: 4, scale: 0.98, transition: { duration: 0.12, ease: EASE_OUT } },
} as const;

/** A docked side drawer springs in from the side it docks to. */
export const DRAWER_SPRING: Transition = { type: 'spring', stiffness: 420, damping: 34 };
export const drawerPresence = {
  initial: { opacity: 0, x: 24 },
  animate: { opacity: 1, x: 0, transition: DRAWER_SPRING },
  exit: { opacity: 0, x: 20, transition: DRAWER_SPRING },
} as const;
/** The active source line glides to the next selection. */
export const LINE_SPRING: Transition = { type: 'spring', stiffness: 460, damping: 36 };

export const staggerList: Variants = { hidden: {}, show: { transition: { staggerChildren: 0.025 } } };
export const staggerItem: Variants = {
  hidden: { opacity: 0, x: -6 },
  show: { opacity: 1, x: 0, transition: { duration: 0.2, ease: EASE_OUT } },
};

/**
 * The active background of a segmented control or tab list. Rendered inside the active
 * button only; motion's shared layout slides it to the next active button. `group` must be
 * unique per control.
 */
export function SegPill({ group, active }: { group: string; active: boolean }) {
  if (!active) return null;
  return <motion.span layoutId={`pill-${group}`} className="cg-seg__pill" transition={PILL_SPRING} aria-hidden="true" />;
}

/** The latest non-null value, so a panel can keep rendering its content while it exits. */
export function useLatest<T>(value: T | null | undefined): T | null {
  const ref = useRef<T | null>(value ?? null);
  if (value != null) ref.current = value;
  return ref.current;
}

/**
 * Keeps a scroll container pinned to its newest content when `dep` changes, unless the
 * reader has scrolled up. Smooth, or instant under reduced motion. Returns a callback ref.
 */
export function useAutoScroll(dep: unknown, enabled = true) {
  const [el, setEl] = useState<HTMLElement | null>(null);
  const stick = useRef(true);
  const reduced = useReducedMotion();
  useEffect(() => {
    if (!el) return;
    const onScroll = () => {
      stick.current = el.scrollHeight - el.scrollTop - el.clientHeight < 48;
    };
    el.addEventListener('scroll', onScroll, { passive: true });
    return () => el.removeEventListener('scroll', onScroll);
  }, [el]);
  useEffect(() => {
    if (!el || !enabled || !stick.current) return;
    el.scrollTo({ top: el.scrollHeight, behavior: reduced ? 'auto' : 'smooth' });
  }, [el, dep, enabled, reduced]);
  return setEl;
}
