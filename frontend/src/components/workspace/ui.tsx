import { useCallback, useRef, type KeyboardEvent, type PointerEvent, type ReactNode } from 'react';
import { Tag } from '@openuidev/react-ui';
import type { Origin } from '@/api/types';
import type { ConflictInfo } from '@/graph/conflicts';
import { conflictLabel } from '@/graph/conflicts';
import { cls } from '@/lib/motion';

export type Tone = 'danger' | 'warning' | 'success' | 'neutral' | 'info';

export function StatusDot({ tone, pulse }: { tone: Tone | 'selected' | 'proposed'; pulse?: boolean }) {
  return <span className={cls('cg-dot', `cg-dot--${tone}`, pulse && 'is-pulse')} aria-hidden="true" />;
}

export function ToneTag({ tone, text }: { tone: Tone; text: ReactNode }) {
  return <Tag size="sm" variant={tone} text={text} />;
}

export function OriginTag({ origin }: { origin: Origin | undefined }) {
  if (origin !== 'recorded') return null;
  return <span className="cg-recorded-tag">Recorded example</span>;
}

export const statusTone = (s: string): Tone => (s === 'passed' || s === 'done' || s === 'completed' ? 'success' : s === 'failed' ? 'danger' : s === 'skipped' ? 'neutral' : 'info');

/**
 * The product's "?" marker. Filled: a finding is detected here. Ring: a child
 * component holds the finding. Dashed hollow: potentially affected through a
 * dependency. Red for errors, amber for warnings and impact.
 */
export function ConflictIndicator({ conflict, onOpen, size = 'md', testId }: { conflict: ConflictInfo; onOpen?: () => void; size?: 'sm' | 'md'; testId?: string }) {
  if (!conflict.kind) return null;
  const sev = conflict.kind === 'affected' ? 'warning' : conflict.severity === 'error' ? 'error' : 'warning';
  const count = conflict.kind === 'affected' ? conflict.affectedBy.length : conflict.diagnostics.length;
  const label = conflictLabel(conflict);
  return (
    <button
      type="button"
      className={cls('cg-q', `cg-q--${conflict.kind}`, `cg-q--${sev}`, conflict.suspected && 'is-suspected', `cg-q--${size}`)}
      aria-label={`${label}. Open details`}
      title={label}
      data-testid={testId ?? 'conflict-indicator'}
      data-kind={conflict.kind}
      onClick={(e) => {
        e.stopPropagation();
        onOpen?.();
      }}
      onDoubleClick={(e) => e.stopPropagation()}
      onKeyDown={(e) => e.key !== 'Escape' && e.stopPropagation()}
    >
      ?{count > 1 && <span className="cg-q__n">{count}</span>}
    </button>
  );
}

/** Arrow-key movement between [data-rove] items inside the nearest [data-rove-group]. */
export function roveKeys(e: KeyboardEvent<HTMLElement>) {
  if (!['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(e.key)) return;
  const group = (e.target as HTMLElement).closest('[data-rove-group]');
  if (!group) return;
  const items = Array.from(group.querySelectorAll<HTMLElement>('[data-rove]')).filter((x) => x.offsetParent !== null);
  const i = items.indexOf(document.activeElement as HTMLElement);
  if (i < 0) return;
  e.preventDefault();
  const next = e.key === 'Home' ? 0 : e.key === 'End' ? items.length - 1 : e.key === 'ArrowDown' ? Math.min(i + 1, items.length - 1) : Math.max(i - 1, 0);
  items[next]?.focus();
}

/**
 * A draggable divider. `axis="x"` resizes widths (vertical bar), `axis="y"` heights.
 * Reports the pointer position as a fraction of the container; arrow keys step by 2%.
 */
export function Splitter({ axis, value, onChange, min, max, label, invert }: { axis: 'x' | 'y'; value: number; onChange: (v: number) => void; min: number; max: number; label: string; invert?: boolean }) {
  const ref = useRef<HTMLDivElement>(null);
  const clamp = (v: number) => Math.min(max, Math.max(min, v));
  const onPointerDown = useCallback(
    (e: PointerEvent<HTMLDivElement>) => {
      const box = ref.current?.parentElement?.getBoundingClientRect();
      if (!box) return;
      e.currentTarget.setPointerCapture(e.pointerId);
      const move = (ev: globalThis.PointerEvent) => {
        const f = axis === 'x' ? (ev.clientX - box.left) / box.width : (ev.clientY - box.top) / box.height;
        onChange(clamp(invert ? 1 - f : f));
      };
      const up = () => {
        window.removeEventListener('pointermove', move);
        window.removeEventListener('pointerup', up);
        document.body.classList.remove('is-resizing');
      };
      document.body.classList.add('is-resizing');
      window.addEventListener('pointermove', move);
      window.addEventListener('pointerup', up);
    },
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [axis, invert, onChange, min, max],
  );
  return (
    <div
      ref={ref}
      className={cls('cg-split', `cg-split--${axis}`)}
      role="separator"
      aria-orientation={axis === 'x' ? 'vertical' : 'horizontal'}
      aria-label={label}
      aria-valuemin={Math.round(min * 100)}
      aria-valuemax={Math.round(max * 100)}
      aria-valuenow={Math.round(value * 100)}
      tabIndex={0}
      onPointerDown={onPointerDown}
      onKeyDown={(e) => {
        const dec = axis === 'x' ? 'ArrowLeft' : 'ArrowUp';
        const inc = axis === 'x' ? 'ArrowRight' : 'ArrowDown';
        if (e.key !== dec && e.key !== inc) return;
        e.preventDefault();
        const d = (e.key === inc ? 0.02 : -0.02) * (invert ? -1 : 1);
        onChange(clamp(value + d));
      }}
    />
  );
}

export function Kbd({ children }: { children: ReactNode }) {
  return <kbd className="cg-kbd">{children}</kbd>;
}
