// Live build activity above the docked chat. Each step reflects an observed
// event: a request sent, a response received, or an activity entry returned by
// the backend. Nothing here narrates private model reasoning.
import { Check, ChevronDown, ChevronUp, Circle, Loader2, Minus, X } from 'lucide-react';
import { AnimatePresence, motion } from 'motion/react';
import { CheckBoxItem } from '@openuidev/react-ui';
import type { BuilderOption } from '@/api/types';
import { EASE_OUT, staggerItem, staggerList, useAutoScroll } from '@/components/motion';
import { labelOf, type GraphIndex } from '@/graph/model';
import { cls } from '@/lib/motion';
import { STEP_TEXT, useActiveBuild, useStore, type BuildSession, type StepStatus } from '@/state/store';
import { JobIndicator } from '../JobStatus';
import { OriginTag, StatusDot } from './ui';

const ICON: Record<StepStatus, typeof Check> = { done: Check, running: Loader2, pending: Circle, failed: X, skipped: Minus };

function changeCounts(o: BuilderOption) {
  const g = o.graphChanges;
  const n = (c: string, k?: string) => g.nodes.filter((x) => x.change === c && (!k || x.kind === k)).length;
  return [n('added', 'module') && `+${n('added', 'module')} module`, n('added', 'function') && `+${n('added', 'function')} function`, n('modified') && `~${n('modified')} modified`, g.edges.filter((e) => e.change === 'added').length && `+${g.edges.filter((e) => e.change === 'added').length} edges`].filter(Boolean).join(' · ');
}

function Options({ b }: { b: BuildSession }) {
  const choose = useStore((s) => s.chooseOption);
  const preview = useStore((s) => s.previewOption);
  const caps = useStore((s) => s.snapshot?.capabilities);
  if (b.status !== 'choosing' || !b.options.length) return null;
  return (
    <motion.div className="cg-options" data-testid="build-options" variants={staggerList} initial="hidden" animate="show">
      <p className="cg-eyebrow">Choose an approach · shown on the graph as Proposed</p>
      {b.options.map((o, i) => (
        <motion.div key={o.optionId} className={cls('cg-option', b.selectedOptionId === o.optionId && 'is-on')} data-testid="option-card" variants={staggerItem}>
          <button type="button" className="cg-option__pick" aria-pressed={b.selectedOptionId === o.optionId} onClick={() => choose(o.optionId)}>
            <span className="cg-option__n">{i + 1}</span>
            <span>
              <strong>{o.summary}</strong>
              <span className="cg-muted cg-small">{changeCounts(o)}</span>
            </span>
          </button>
          <p className="cg-small">{o.rationale}</p>
          <p className="cg-small">
            <span className="cg-muted">Trade-off:</span> {o.tradeoff}
          </p>
          <p className="cg-small cg-muted">Files: {o.affectedPaths.join(', ')}</p>
          <button type="button" className="cg-btn is-primary" disabled={!caps?.preview} onClick={() => void preview(o.optionId)} data-testid="preview-option">
            Generate and validate
          </button>
        </motion.div>
      ))}
    </motion.div>
  );
}

function Prediction({ b, idx }: { b: BuildSession; idx: GraphIndex }) {
  const setPredicted = useStore((s) => s.setPredicted);
  const submit = useStore((s) => s.submitPrediction);
  const guided = useStore((s) => s.interaction === 'guided');
  const busy = useStore((s) => s.jobs.predict?.status === 'running');
  const p = b.preview;
  if (!p?.prediction || !guided) return null;
  if (b.prediction) {
    const r = b.prediction;
    const names = (ids: string[]) => (ids.length ? ids.map((id) => labelOf(idx, id)).join(', ') : 'none');
    return (
      <div className="cg-predict is-done" data-testid="prediction-result">
        <strong>Your prediction: {Math.round(r.score * 100)}% match</strong>
        <span>Correct: {names(r.correct)}</span>
        <span>Missed: {names(r.missed)}</span>
        <span>Not reached: {names(r.extra)}</span>
        <span className="cg-muted">The graph now traces each measured path to the new module.</span>
      </div>
    );
  }
  return (
    <div className="cg-predict" data-testid="prediction">
      <strong>{p.prediction.question}</strong>
      <span className="cg-muted cg-small">Predict first. The measured graph stays hidden until you submit.</span>
      {p.prediction.candidateModuleIds.map((id) => (
        <CheckBoxItem key={id} label={labelOf(idx, id)} checked={b.predicted.includes(id)} onChange={(on) => setPredicted(on ? [...b.predicted, id] : b.predicted.filter((x) => x !== id))} />
      ))}
      <button type="button" className="cg-btn is-primary" disabled={busy} onClick={() => void submit()} data-testid="submit-prediction">
        Submit prediction
      </button>
    </div>
  );
}

export function BuildActivityPanel() {
  const b = useActiveBuild();
  const idx = useStore((s) => s.idx);
  const collapsed = useStore((s) => s.buildPanelCollapsed);
  const setCollapsed = useStore((s) => s.setBuildPanelCollapsed);
  const closeBuild = useStore((s) => s.closeBuild);
  const setReviewOpen = useStore((s) => s.setReviewOpen);
  const apply = useStore((s) => s.apply);
  const discard = useStore((s) => s.discard);
  const preview = useStore((s) => s.previewOption);
  const snap = useStore((s) => s.snapshot);
  const applying = useStore((s) => s.jobs.apply?.status === 'running');
  const optionsJob = useStore((s) => s.jobs.options);
  const previewJob = useStore((s) => s.jobs.preview);
  const guided = useStore((s) => s.interaction === 'guided');
  // New timeline steps, options and results scroll into view as they arrive.
  const bodyRef = useAutoScroll(b ? `${b.steps.map((x) => x.status).join()}|${b.status}|${b.options.length}|${!!b.preview}` : '');
  if (!b || !idx || !snap) return null;
  const p = b.preview;
  const stale = p && !b.applied ? p.baseRevision !== snap.revision : false;
  const predictionPending = guided && !!p?.prediction && !b.prediction;
  const blocked = !p ? 'No candidate yet' : b.applied ? `Integrated as ${b.applied.committedRevision}` : !p.canApply ? `Apply blocked: ${p.blockedReasons.join(' ')}` : stale ? `Validated against ${p.baseRevision}; the project is at ${snap.revision}` : !snap.capabilities.apply ? 'The backend reports Apply unavailable' : predictionPending ? 'Submit your prediction first' : null;
  const done = b.status === 'integrated' || b.status === 'rejected' || b.status === 'failed';
  const statusText = { planning: 'Planning', choosing: 'Choose an option', generating: 'Generating and validating', review: p?.canApply ? 'Ready for review' : 'Blocked', applying: 'Integrating', integrated: 'Integrated', rejected: 'Rejected', failed: 'Stopped' }[b.status];
  const statusTone = b.status === 'integrated' ? 'success' : b.status === 'failed' || (b.status === 'review' && !p?.canApply) ? 'danger' : b.status === 'rejected' ? 'neutral' : 'warning';
  const visible = b.steps.filter((x) => x.status !== 'pending' || b.status !== 'integrated');
  return (
    <section className={cls('cg-activity', collapsed && 'is-collapsed')} aria-label="Build activity" data-testid="build-activity">
      <header className="cg-activity__head">
        <div className="cg-activity__title">
          <span className="cg-eyebrow">Build activity</span>
          <strong>
            {b.intent === 'repair' ? 'Repair' : 'New module'} · {labelOf(idx, b.moduleId)}
          </strong>
          <span className="cg-activity__status" data-testid="build-status">
            <StatusDot tone={statusTone} pulse={statusTone === 'warning' && !done} /> {statusText} <OriginTag origin={b.meta?.origin} />
          </span>
        </div>
        <div className="cg-activity__tools">
          <button type="button" className="cg-icon-btn" aria-label={collapsed ? 'Expand build activity' : 'Collapse build activity'} onClick={() => setCollapsed(!collapsed)} data-testid="collapse-activity">
            {collapsed ? <ChevronDown size={15} /> : <ChevronUp size={15} />}
          </button>
          <button type="button" className="cg-icon-btn" aria-label="Close build activity and restore the chat" title="Restore chat layout" onClick={closeBuild} data-testid="close-activity">
            <X size={15} />
          </button>
        </div>
      </header>
      {!collapsed && (
        <div className="cg-activity__body cg-scroll-fade" ref={bodyRef}>
          <p className="cg-activity__brief">“{b.brief}”</p>
          {b.meta?.origin === 'recorded' && (
            <p className="cg-recorded cg-small">
              Recorded example{b.meta.recordedBrief ? ` for “${b.meta.recordedBrief}”` : ''}. {b.meta.fallbackReason}
            </p>
          )}
          <motion.ol className="cg-timeline" data-testid="timeline" variants={staggerList} initial="hidden" animate="show">
            {visible.map((x) => {
              const Icon = ICON[x.status];
              return (
                <motion.li key={x.id} className={`is-${x.status}`} data-step={x.id} data-status={x.status} variants={staggerItem}>
                  <span className="cg-timeline__icon">
                    <Icon size={12} className={x.status === 'running' ? 'cg-spin' : undefined} />
                  </span>
                  <span className="cg-timeline__text">
                    <span className="cg-timeline__name">{STEP_TEXT[x.id]}</span>
                    {x.detail && <span className="cg-timeline__detail">{x.detail}</span>}
                  </span>
                </motion.li>
              );
            })}
          </motion.ol>
          {/* The live wait (Dots Engine loader and stage text) opens and closes in place, so the panel never jumps. */}
          <AnimatePresence initial={false}>
            {[optionsJob, previewJob].map((job) =>
              job?.status === 'running' ? (
                <motion.div key={job.kind} className="cg-activity__wait" initial={{ height: 0, opacity: 0 }} animate={{ height: 'auto', opacity: 1 }} exit={{ height: 0, opacity: 0 }} transition={{ duration: 0.2, ease: EASE_OUT }}>
                  <JobIndicator job={job} compact />
                </motion.div>
              ) : null,
            )}
          </AnimatePresence>
          <Options b={b} />
          <Prediction b={b} idx={idx} />
          {b.error && b.status !== 'integrated' && (
            <p className="cg-activity__error" role="alert" data-testid="build-error">
              {b.error.code}: {b.error.message}
            </p>
          )}
          {p && (
            <div className="cg-activity__review" data-testid="build-review-summary">
              <div className={cls('cg-verdict', p.canApply ? 'is-pass' : 'is-fail')}>
                {p.canApply ? 'Validation passed' : 'Validation blocked Apply'} · {p.checks.length} checks, {p.checks.filter((c) => c.status === 'failed').length} failed · {p.files.length} files
              </div>
              {b.applied && (
                <p className="cg-small" data-testid="integrated-summary">
                  Integrated as <strong>{b.applied.committedRevision}</strong>. Reanalysis: build {b.applied.buildAfter}, {b.applied.findingsAfter} finding{b.applied.findingsAfter === 1 ? '' : 's'}
                  {b.applied.clearedIssue ? '; the conflict indicator is gone.' : '.'}
                </p>
              )}
              <div className="cg-activity__actions">
                <button type="button" className="cg-btn" onClick={() => setReviewOpen(true)} data-testid="inspect-changes">
                  Inspect changes
                </button>
                {!b.applied && b.status !== 'rejected' && (
                  <>
                    <button type="button" className="cg-btn is-primary" disabled={!!blocked || applying} onClick={() => void apply()} title={blocked ?? undefined} data-testid="accept-integrate">
                      {applying ? 'Integrating…' : b.applyRequestId ? 'Retry integration' : 'Accept and integrate'}
                    </button>
                    <button type="button" className="cg-btn" disabled={applying} onClick={() => void discard()} data-testid="reject">
                      Reject
                    </button>
                    {b.selectedOptionId && b.options.length > 0 && (
                      <button type="button" className="cg-btn" disabled={applying || stale} onClick={() => void preview(b.selectedOptionId!)} data-testid="retry">
                        Retry
                      </button>
                    )}
                  </>
                )}
              </div>
              {blocked && !b.applied && <p className="cg-muted cg-small" data-testid="apply-reason">{blocked}</p>}
            </div>
          )}
          {done && (
            <button type="button" className="cg-linkish cg-small" onClick={closeBuild}>
              Restore the chat layout
            </button>
          )}
        </div>
      )}
    </section>
  );
}
