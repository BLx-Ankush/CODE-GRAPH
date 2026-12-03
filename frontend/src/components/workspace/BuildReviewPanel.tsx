// Review of a validated candidate: generated modules, modified files with
// diffs, affected dependencies, validation results and potential conflicts.
// Accept, Reject and Retry act on the exact candidate the backend validated.
import { X } from 'lucide-react';
import type { GraphChanges, Preview } from '@/api/types';
import { labelOf, type GraphIndex } from '@/graph/model';
import { cls } from '@/lib/motion';
import { useActiveBuild, useStore } from '@/state/store';
import { OriginTag, ToneTag, statusTone } from './ui';

function DiffBlock({ patch }: { patch: string }) {
  return (
    <pre className="cg-diff">
      {patch.split('\n').map((l, i) => {
        const k = l.startsWith('+++') || l.startsWith('---') || l.startsWith('====') ? 'file' : l.startsWith('@@') ? 'hunk' : l.startsWith('+') ? 'add' : l.startsWith('-') ? 'del' : 'ctx';
        return (
          <span key={i} className={`cg-diff__${k}`}>
            {l || ' '}
            {'\n'}
          </span>
        );
      })}
    </pre>
  );
}

const nameOf = (idx: GraphIndex, g: GraphChanges, id: string) => g.nodes.find((n) => n.id === id)?.label ?? labelOf(idx, id);

function Changes({ p, idx }: { p: Preview; idx: GraphIndex }) {
  const g = p.actualGraphChanges;
  const added = g.nodes.filter((n) => n.change === 'added');
  const modified = g.nodes.filter((n) => n.change === 'modified');
  const removed = g.nodes.filter((n) => n.change === 'removed');
  return (
    <div className="cg-review__cols">
      <section>
        <h4>Newly generated ({added.length})</h4>
        <ul className="cg-review__list">
          {added.map((n) => (
            <li key={n.id}>
              <span className="cg-change cg-change--added">New {n.kind}</span> {n.label} <span className="cg-muted">{n.path ?? ''}</span>
            </li>
          ))}
          {!added.length && <li className="cg-muted">No new modules or functions.</li>}
        </ul>
      </section>
      <section>
        <h4>Modified ({modified.length})</h4>
        <ul className="cg-review__list">
          {modified.map((n) => (
            <li key={n.id}>
              <span className="cg-change cg-change--modified">Modified {n.kind}</span> {n.label}
            </li>
          ))}
          {removed.map((n) => (
            <li key={n.id}>
              <span className="cg-change cg-change--removed">Removed {n.kind}</span> {n.label}
            </li>
          ))}
          {!modified.length && !removed.length && <li className="cg-muted">Nothing modified.</li>}
        </ul>
      </section>
      <section>
        <h4>Affected dependencies ({g.edges.filter((e) => e.change !== 'existing').length})</h4>
        <ul className="cg-review__list">
          {g.edges
            .filter((e) => e.change !== 'existing')
            .map((e, i) => (
              <li key={i}>
                <span className={`cg-change cg-change--${e.change}`}>{e.change === 'added' ? 'New' : 'Removed'}</span> {nameOf(idx, g, e.fromId)} —{e.kind}→ {nameOf(idx, g, e.toId)}
              </li>
            ))}
        </ul>
      </section>
    </div>
  );
}

export function BuildReviewPanel() {
  const open = useStore((s) => s.reviewOpen);
  const b = useActiveBuild();
  const idx = useStore((s) => s.idx);
  const snap = useStore((s) => s.snapshot);
  const guided = useStore((s) => s.interaction === 'guided');
  const setOpen = useStore((s) => s.setReviewOpen);
  const apply = useStore((s) => s.apply);
  const discard = useStore((s) => s.discard);
  const preview = useStore((s) => s.previewOption);
  const applying = useStore((s) => s.jobs.apply?.status === 'running');
  if (!open || !b?.preview || !idx || !snap) return null;
  const p = b.preview;
  const stale = !b.applied && p.baseRevision !== snap.revision;
  const predictionPending = guided && !!p.prediction && !b.prediction;
  const blocked = b.applied ? `Integrated as ${b.applied.committedRevision}` : !p.canApply ? `Apply blocked: ${p.blockedReasons.join(' ')}` : stale ? `Validated against ${p.baseRevision}; the project is at ${snap.revision}` : predictionPending ? 'Submit your prediction in the build activity first' : null;
  const option = b.options.find((o) => o.optionId === p.optionId);
  const plan = p.activity.filter((a) => a.stage === 'plan');
  const failed = p.checks.filter((c) => c.status === 'failed');
  return (
    <div className="cg-review" role="dialog" aria-modal="false" aria-labelledby="review-title" data-testid="build-review" onKeyDown={(e) => e.key === 'Escape' && (e.stopPropagation(), setOpen(false))}>
      <header className="cg-review__head">
        <div>
          <p className="cg-eyebrow">
            Candidate {p.proposalId} · base {p.baseRevision} · {b.applied ? 'integrated' : 'not integrated'}
          </p>
          <h3 id="review-title">{option?.summary ?? b.brief}</h3>
          <div className="cg-inline">
            <ToneTag tone={p.canApply ? 'success' : 'danger'} text={p.canApply ? 'Validation passed' : 'Validation blocked Apply'} />
            <OriginTag origin={p.origin} />
            {stale && <ToneTag tone="warning" text={`Stale: project at ${snap.revision}`} />}
          </div>
        </div>
        <button type="button" className="cg-icon-btn" aria-label="Close review" onClick={() => setOpen(false)}>
          <X size={16} />
        </button>
      </header>
      <div className="cg-review__body">
        {guided && plan.length > 0 && (
          <section className="cg-plain" data-testid="review-plain">
            <h4>What Builder planned and did</h4>
            <ul>
              {plan.map((a, i) => (
                <li key={i}>{a.summary}</li>
              ))}
            </ul>
            {option?.rationale && <p>Why this approach: {option.rationale}</p>}
            <p>
              The checks below are how the project verifies behavior: {p.checks.filter((c) => c.origin === 'sample-suite').length} existing checks must keep passing, and {p.checks.filter((c) => c.origin === 'generated').length} new checks test the change.
            </p>
          </section>
        )}
        <Changes p={p} idx={idx} />
        {(p.candidateDiagnostics.length > 0 || p.discrepancies.length > 0) && (
          <section className="cg-review__warn">
            <h4>Potential conflicts</h4>
            <ul className="cg-review__list">
              {p.discrepancies.map((d) => (
                <li key={d}>Plan vs generated code: {d}</li>
              ))}
              {p.candidateDiagnostics.map((d) => (
                <li key={d.id}>
                  <ToneTag tone={d.severity === 'error' ? 'danger' : 'warning'} text={d.severity} /> {d.message} {d.span && <code>{d.span.path}:{d.span.startLine}</code>}
                </li>
              ))}
            </ul>
          </section>
        )}
        <section>
          <h4>
            Validation results · {p.checks.length} checks{failed.length ? `, ${failed.length} failed` : ''}
          </h4>
          <ul className="cg-review__checks" data-testid="review-checks">
            {p.checks.map((c) => (
              <li key={c.id} className={cls(c.status === 'failed' && 'is-failed')} data-status={c.status}>
                <ToneTag tone={statusTone(c.status)} text={c.status} />
                <span>
                  {c.name} <span className="cg-muted">· {c.origin === 'generated' ? 'new check' : c.origin === 'compiler' ? 'compiler' : 'existing check'}</span>
                  {(c.expected !== undefined || c.actual !== undefined) && (
                    <span className="cg-review__ea" data-testid="expected-actual">
                      Expected <code>{JSON.stringify(c.expected)}</code>, actual <code>{JSON.stringify(c.actual)}</code>
                    </span>
                  )}
                  {c.status === 'failed' && <span className="cg-review__ea">{c.detail}</span>}
                </span>
              </li>
            ))}
          </ul>
        </section>
        <section>
          <h4>Source-code differences · {p.files.length} files</h4>
          {p.files.map((f) => (
            <details key={f.path} open className="cg-review__file" data-diff-file={f.path}>
              <summary>
                <ToneTag tone={f.status === 'added' ? 'success' : f.status === 'deleted' ? 'danger' : 'info'} text={f.status} /> <code>{f.path}</code>
              </summary>
              <DiffBlock patch={f.patch} />
            </details>
          ))}
        </section>
        {p.tests.length > 0 && (
          <details className="cg-review__file">
            <summary>Generated check files ({p.tests.length}, read-only)</summary>
            {p.tests.map((t) => (
              <div key={t.path}>
                <code>{t.path}</code>
                <pre className="cg-output">{t.content}</pre>
              </div>
            ))}
          </details>
        )}
      </div>
      <footer className="cg-review__foot">
        {!b.applied && b.status !== 'rejected' ? (
          <>
            <button type="button" className="cg-btn is-primary" disabled={!!blocked || applying} onClick={() => void apply()} data-testid="review-accept">
              {applying ? 'Integrating…' : 'Accept and integrate'}
            </button>
            <button type="button" className="cg-btn" disabled={applying} onClick={() => void discard()} data-testid="review-reject">
              Reject changes
            </button>
            {b.options.length > 0 && (
              <button type="button" className="cg-btn" disabled={applying || stale} onClick={() => void preview(p.optionId)}>
                Retry
              </button>
            )}
          </>
        ) : (
          <button type="button" className="cg-btn" onClick={() => setOpen(false)}>
            Close
          </button>
        )}
        <span className="cg-muted cg-small">{blocked ?? 'Integration writes this exact tested candidate to the app-managed copy, reanalyzes it and publishes a new revision.'}</span>
      </footer>
    </div>
  );
}
