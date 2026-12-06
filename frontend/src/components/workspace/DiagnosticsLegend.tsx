// One compact diagnostics control in the canvas corner. The legend, real
// counts and focus filters live in its popover, so they never occupy canvas
// space until asked for. Node-level "?" markers are unaffected.
import { useEffect, useMemo, useRef, useState } from 'react';
import { CircleAlert, X } from 'lucide-react';
import type { Level } from '@/graph/layout';
import { cls } from '@/lib/motion';
import { useStore, type LegendFocus } from '@/state/store';

interface Row {
  id: LegendFocus;
  label: string;
  hint: string;
  marker: React.ReactNode;
  count: number;
}

export function DiagnosticsLegend({ level }: { level: Level }) {
  const [open, setOpen] = useState(false);
  const focus = useStore((s) => s.legendFocus);
  const setFocus = useStore((s) => s.setLegendFocus);
  const snap = useStore((s) => s.snapshot);
  const ref = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!open) return;
    // Capture phase: the canvas pane (d3-zoom) stops mousedown from bubbling.
    const off = (e: PointerEvent) => !ref.current?.contains(e.target as Node) && setOpen(false);
    const esc = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        setOpen(false);
        ref.current?.querySelector<HTMLButtonElement>('.cg-diag__btn')?.focus();
      }
    };
    window.addEventListener('pointerdown', off, true);
    window.addEventListener('keydown', esc, true);
    return () => {
      window.removeEventListener('pointerdown', off, true);
      window.removeEventListener('keydown', esc, true);
    };
  }, [open]);

  const rows = useMemo<Row[]>(() => {
    const items = level.items.filter((i) => i.data.role !== 'more');
    const n = (f: (d: (typeof items)[number]['data']) => boolean) => items.filter((i) => f(i.data)).length;
    return [
      { id: 'direct', label: 'Detected here', hint: 'A finding sits in this component itself.', marker: <span className="cg-q cg-q--sm cg-q--direct cg-q--error cg-q--static">?</span>, count: n((d) => d.conflict?.kind === 'direct') },
      { id: 'contains', label: 'Inside', hint: 'A child component holds the finding. Follow the markers inward.', marker: <span className="cg-q cg-q--sm cg-q--contains cg-q--error cg-q--static">?</span>, count: n((d) => d.conflict?.kind === 'contains') },
      { id: 'affected', label: 'Potentially affected', hint: 'Reaches a finding through resolved calls or imports.', marker: <span className="cg-q cg-q--sm cg-q--affected cg-q--warning cg-q--static">?</span>, count: n((d) => d.conflict?.kind === 'affected') },
      { id: 'suspected', label: 'Suspected cause', hint: 'The evidence shows the symptom but has not established the cause.', marker: <span className="cg-q cg-q--sm cg-q--direct is-suspected cg-q--static">?</span>, count: n((d) => !!d.conflict?.suspected) },
      { id: 'failed', label: 'Test failed', hint: 'A behavior check covering this component failed.', marker: <span className="cg-diag__sw is-failed" />, count: n((d) => d.validation === 'failed') },
      { id: 'unchecked', label: 'Unchecked', hint: 'No behavior check covers it; no finding does not mean proven correct.', marker: <span className="cg-diag__sw is-unchecked" />, count: n((d) => d.validation === 'unchecked' && d.role !== 'statement') },
    ];
  }, [level]);

  const totals = useMemo(() => {
    const ds = snap?.diagnostics ?? [];
    return { errors: ds.filter((d) => !d.coverageLimit && d.severity === 'error').length, warnings: ds.filter((d) => !d.coverageLimit && d.severity === 'warning').length, coverage: ds.filter((d) => d.coverageLimit).length };
  }, [snap]);
  const flagged = rows[0].count + rows[1].count;

  return (
    <div className="cg-diag" ref={ref}>
      <button
        type="button"
        className={cls('cg-diag__btn glass-hud', open && 'is-open', focus && 'is-focused')}
        onClick={() => setOpen(!open)}
        aria-expanded={open}
        aria-label={`Diagnostics and graph legend${flagged ? `: ${flagged} flagged at this level` : ''}`}
        title="Diagnostics and graph legend"
        data-testid="diagnostics-button"
      >
        <CircleAlert size={15} />
        {focus && <span className="cg-diag__dot" aria-hidden="true" />}
      </button>
      {open && (
        <div className="cg-diag__pop glass-popover" role="dialog" aria-label="Diagnostics and graph legend" data-testid="diagnostics-popover">
          <header>
            <strong>Diagnostics</strong>
            <span className="cg-muted">this level</span>
            <button type="button" className="cg-icon-btn" aria-label="Close" onClick={() => setOpen(false)}>
              <X size={14} />
            </button>
          </header>
          <ul>
            {rows.map((r) => (
              <li key={r.id}>
                <button
                  type="button"
                  className={cls('cg-diag__row', focus === r.id && 'is-on')}
                  aria-pressed={focus === r.id}
                  disabled={r.count === 0 && focus !== r.id}
                  onClick={() => setFocus(focus === r.id ? null : r.id)}
                  title={r.count ? `Focus the ${r.count} component${r.count === 1 ? '' : 's'} at this level` : 'None at this level'}
                  data-testid={`legend-${r.id}`}
                >
                  <span className="cg-diag__marker">{r.marker}</span>
                  <span className="cg-diag__text">
                    <span>{r.label}</span>
                    <span className="cg-diag__hint">{r.hint}</span>
                  </span>
                  <span className="cg-diag__count">{r.count}</span>
                </button>
              </li>
            ))}
          </ul>
          <footer>
            <span>
              Project: {totals.errors} error{totals.errors === 1 ? '' : 's'}, {totals.warnings} warning{totals.warnings === 1 ? '' : 's'}
              {totals.coverage ? `, ${totals.coverage} coverage note${totals.coverage === 1 ? '' : 's'}` : ''}
            </span>
            {focus && (
              <button type="button" className="cg-linkish" onClick={() => setFocus(null)} data-testid="legend-clear">
                Clear focus
              </button>
            )}
          </footer>
        </div>
      )}
    </div>
  );
}
