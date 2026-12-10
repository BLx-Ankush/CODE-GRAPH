// Anchored diagnostic panel for a "?" marker: intended, observed, why, where,
// what else is affected, evidence, and actions. Content is composed from the
// snapshot (graph/explain.ts); unsupported intentions are never invented.
import { useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode, type RefObject } from 'react';
import { useOnViewportChange } from '@xyflow/react';
import { AnimatePresence, motion, useIsPresent } from 'motion/react';
import { Bot, Crosshair, FileSearch, Route, Wrench, X } from 'lucide-react';
import { panelPresence } from '@/components/motion';
import { explainNode, type Sourced } from '@/graph/explain';
import { spanText } from '@/graph/model';
import { useStore } from '@/state/store';
import { cls } from '@/lib/motion';

// Compiler codes (TS2304) and file:line spans (src/auth/auth.ts:46) read as code.
const CODE = /(\bTS\d{3,5}\b|[\w@.-]+(?:\/[\w@.-]+)*\.(?:tsx?|mts|cts|jsx?|mjs|cjs|json|md):\d+(?:[-–]\d+)?)/g;

/** Wraps compiler codes and source locations inside `text` in code pills; the text itself is unchanged. */
export function CodePills({ text }: { text: string }): ReactNode {
  const parts = text.split(CODE);
  if (parts.length === 1) return text;
  return parts.map((p, i) =>
    i % 2 ? (
      <span key={i} className="code-pill">
        {p}
      </span>
    ) : (
      p
    ),
  );
}

function Lines({ items, empty }: { items: Sourced[]; empty: string }) {
  if (!items.length) return <p className="cg-pop__empty">{empty}</p>;
  return (
    <ul className="cg-pop__lines">
      {items.map((x, i) => (
        <li key={i} className={cls(x.tone && `tone-${x.tone}`)}>
          <span className="cg-pop__text">
            <CodePills text={x.text} />
          </span>
          <span className="cg-pop__src">
            <CodePills text={x.source} />
          </span>
        </li>
      ))}
    </ul>
  );
}

const TITLE = { direct: 'Conflict detected', contains: 'Conflict inside', affected: 'Potentially affected' } as const;

type Props = { containerRef: RefObject<HTMLDivElement | null>; anchor?: unknown };

/**
 * Enters with a short rise from its node and leaves faster (motion presence, one panel at a
 * time). While it leaves it ignores the pointer, so a click lands on what is behind it.
 */
export function ConflictDetailsPopover(props: Props) {
  const target = useStore((s) => s.conflictTarget);
  return <AnimatePresence mode="wait">{target && <ConflictPanel key={target} target={target} {...props} />}</AnimatePresence>;
}

/** `anchor` changes whenever node positions change (a drag), so the panel follows its node. */
function ConflictPanel({ containerRef, anchor, target }: Props & { target: string }) {
  const present = useIsPresent();
  const idx = useStore((s) => s.idx);
  const conflicts = useStore((s) => s.conflicts);
  const history = useStore((s) => s.history.data);
  const learning = useStore((s) => s.interaction === 'guided');
  const caps = useStore((s) => s.snapshot?.capabilities);
  const busy = useStore((s) => s.jobs.options?.status === 'running' || s.jobs.preview?.status === 'running');
  const a = useStore.getState();
  const ref = useRef<HTMLDivElement>(null);
  const [pos, setPos] = useState<{ left: number; top: number; side: 'left' | 'right' } | null>(null);

  const ex = useMemo(() => (idx && target ? explainNode(idx, target, conflicts.get(target), history?.requirements ?? []) : null), [idx, target, conflicts, history]);

  const place = () => {
    const box = containerRef.current?.getBoundingClientRect();
    const el = target ? containerRef.current?.querySelector<HTMLElement>(`[data-node="${CSS.escape(target)}"]`) : null;
    const pop = ref.current;
    if (!box || !el || !pop) return;
    const r = el.getBoundingClientRect();
    const w = pop.offsetWidth;
    const h = pop.offsetHeight;
    const right = r.right - box.left + 12;
    const side = right + w <= box.width - 8 ? 'right' : 'left';
    const left = side === 'right' ? right : Math.max(8, r.left - box.left - w - 12);
    const top = Math.min(Math.max(8, r.top - box.top - 8), Math.max(8, box.height - h - 8));
    setPos({ left, top, side });
  };
  // eslint-disable-next-line react-hooks/exhaustive-deps
  useLayoutEffect(place, [target, ex, anchor]);
  useOnViewportChange({ onChange: place });
  // Focus moves in once the panel is placed (it stays hidden until then), so Escape and Tab work from the first frame.
  const focused = useRef<string | null>(null);
  useEffect(() => {
    if (!pos || focused.current === target) return;
    focused.current = target;
    ref.current?.querySelector<HTMLElement>('button')?.focus({ preventScroll: true });
  }, [pos, target]);

  if (!ex || !target) return null;
  const kind = ex.kind;
  const hasFix = ex.rootCauses.some((d) => d.moduleId && !d.coverageLimit) && caps?.suggest && caps.preview;
  const severity = conflicts.get(target)?.severity;
  return (
    // The anchor is a plain element, so its position lands in the same commit (motion batches its style writes). Until it is placed it is
    // transparent rather than visibility:hidden, which would refuse focus (reduced motion gives every property a tiny transition).
    <div ref={ref} className={cls('cg-pop-anchor', !present && 'is-exiting')} style={pos ? { left: pos.left, top: pos.top } : { opacity: 0 }}>
      <motion.div
        className={cls('cg-pop glass-popover', kind && `cg-pop--${kind}`, severity === 'error' && kind !== 'affected' && 'is-error', !present && 'is-exiting')}
        style={{ transformOrigin: pos?.side === 'left' ? 'right top' : 'left top' }}
        {...panelPresence}
        role="dialog"
        aria-modal="false"
        aria-labelledby="cg-pop-title"
        data-testid="conflict-popover"
        onKeyDown={(e) => {
          if (e.key === 'Escape') {
            e.stopPropagation();
            a.openConflict(null);
            containerRef.current?.querySelector<HTMLElement>(`.react-flow__node[data-id="${CSS.escape(target)}"]`)?.focus();
          }
        }}
      >
        <header className="cg-pop__head">
          <div>
            <p className="cg-pop__eyebrow">{kind ? TITLE[kind] : 'No detected issue'}</p>
            <h3 id="cg-pop-title">
              {ex.typeLabel}: {ex.title}
            </h3>
          </div>
          <button type="button" className="cg-icon-btn" aria-label="Close" onClick={() => a.openConflict(null)}>
            <X size={15} />
          </button>
        </header>
        <div className="cg-pop__body">
          {learning && ex.plain.length > 0 && (
            <section className="cg-pop__plain" data-testid="plain-explanation">
              {ex.plain.map((p) => (
                <p key={p}>{p}</p>
              ))}
            </section>
          )}
          <section>
            <h4>What is intended?</h4>
            <Lines items={ex.intended} empty="No requirement, test, contract or declared responsibility states the intended behavior of this component." />
          </section>
          <section>
            <h4>What is happening instead?</h4>
            <Lines items={ex.observed} empty="No observed problem recorded for this component." />
          </section>
          <section>
            <h4>Why is this a problem?</h4>
            <Lines items={ex.why} empty="The snapshot records no consequence beyond the finding itself." />
          </section>
          <section>
            <h4>Where is it happening?</h4>
            {ex.where.length ? (
              <ul className="cg-pop__where">
                {ex.where.map((w) => (
                  <li key={w.diagnostic.id}>
                    <button type="button" className="cg-linkish" onClick={() => a.selectIssue(w.diagnostic.id)} data-testid="pop-location">
                      <code className="code-pill is-link">{w.text}</code>
                    </button>
                    <span>
                      {w.fn ? `${w.fn}()` : 'module level'}
                      {w.statement ? ` · ${w.statement}` : ''}
                    </span>
                  </li>
                ))}
              </ul>
            ) : (
              <p className="cg-pop__empty">{kind === 'affected' ? 'Not in this component: see what it depends on below.' : 'No source location.'}</p>
            )}
          </section>
          <section>
            <h4>{kind === 'affected' ? 'Where the finding is' : 'What else is affected?'}</h4>
            {ex.affected.length ? (
              <ul className="cg-pop__affected">
                {ex.affected.map((x) => (
                  <li key={x.moduleId}>
                    <button type="button" className="cg-linkish" onClick={() => a.goTo(x.moduleId)}>
                      {x.label}
                    </button>
                    <span>
                      {x.feature ? `${x.feature} · ` : ''}
                      {x.via.length ? `via ${x.via.join(', ')}` : 'module'}
                    </span>
                  </li>
                ))}
              </ul>
            ) : (
              <p className="cg-pop__empty">No other component reaches this through resolved calls or imports.</p>
            )}
          </section>
          <section>
            <h4>What evidence supports this finding?</h4>
            <Lines items={ex.evidence} empty="No evidence recorded." />
          </section>
          {ex.where[0]?.diagnostic && <p className="cg-pop__foot">Finding {ex.where[0].diagnostic.id} · cause {ex.where[0].diagnostic.causeStatus} · {spanText(ex.where[0].diagnostic.span)}</p>}
        </div>
        <footer className="cg-pop__actions" aria-label="Available actions">
          <button type="button" onClick={() => a.inspectSource(target)} data-testid="pop-inspect">
            <FileSearch size={14} /> Inspect source
          </button>
          <button type="button" onClick={() => a.traceConflict(target)} disabled={!kind} data-testid="pop-trace">
            <Route size={14} /> Trace conflict
          </button>
          <button type="button" onClick={() => a.explainWithAI(target)} disabled={!caps?.explore} title={caps?.explore ? undefined : 'Explorer needs model access or a recorded example for this source'} data-testid="pop-explain">
            <Bot size={14} /> Explain with AI
          </button>
          <button type="button" onClick={() => a.investigateRootCause(target)} disabled={!ex.rootCauses.length} data-testid="pop-root">
            <Crosshair size={14} /> Investigate root cause
          </button>
          <button type="button" className="is-primary" onClick={() => a.fixWithAI(target)} disabled={!hasFix || busy} title={hasFix ? undefined : 'Builder needs model access or a recorded example, and a finding with a module'} data-testid="pop-fix">
            <Wrench size={14} /> Fix with AI
          </button>
        </footer>
      </motion.div>
    </div>
  );
}
