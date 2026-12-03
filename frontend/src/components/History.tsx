import { useEffect, useRef, useState } from 'react';
import Markdown from 'react-markdown';
import remarkGfm from 'remark-gfm';
import { Button, Callout, TextArea } from '@openuidev/react-ui';
import { useStore } from '@/state/store';
import { JobStatus } from './JobStatus';
import { ToneTag } from './workspace/ui';

/** Project context: the revision-matched brain/history.md plus requirements and accepted changes. */
export function HistoryPanel() {
  const open = useStore((s) => s.historyOpen);
  const snap = useStore((s) => s.snapshot);
  const history = useStore((s) => s.history);
  const close = useStore((s) => s.closeHistory);
  const addRequirement = useStore((s) => s.addRequirement);
  const reqJob = useStore((s) => s.jobs.requirement);
  const [text, setText] = useState('');
  const [kind, setKind] = useState<'requirement' | 'decision'>('requirement');
  const ref = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (open) ref.current?.focus();
  }, [open]);

  if (!open || !snap) return null;
  const data = history.data;
  const matches = data?.revision === snap.revision;
  return (
    <div className="cg-drawer-wrap" onClick={(e) => e.target === e.currentTarget && close()}>
      <div className="cg-drawer" role="dialog" aria-modal="true" aria-labelledby="history-title" tabIndex={-1} ref={ref} data-testid="history" onKeyDown={(e) => e.key === 'Escape' && (e.stopPropagation(), close())}>
        <header className="cg-drawer__head">
          <div>
            <h2 id="history-title">Project context</h2>
            <p className="cg-muted cg-small">
              {data?.path ?? snap.historyPath} · revision {data?.revision ?? snap.revision}{' '}
              {data && <ToneTag tone={matches ? 'success' : 'warning'} text={matches ? `Matches ${snap.revision} on screen` : `Differs from ${snap.revision} on screen`} />}
            </p>
          </div>
          <Button size="small" variant="tertiary" onClick={close}>
            Close
          </Button>
        </header>
        <JobStatus kinds={['history']} compact />
        {history.error && <Callout variant="warning" title="History unavailable" description={history.error} />}
        {data && (
          <div className="cg-drawer__body">
            <section className="cg-stack-sm">
              <h3 className="cg-subhead">Requirements and decisions ({data.requirements.length})</h3>
              <ul className="cg-list cg-list--compact" data-testid="requirements">
                {data.requirements.map((r) => (
                  <li key={r.id} className="cg-check">
                    <ToneTag tone={r.kind === 'decision' ? 'info' : 'neutral'} text={r.kind} />
                    <span>
                      {r.text} <span className="cg-muted cg-small">· {r.origin} · {r.revision}</span>
                    </span>
                  </li>
                ))}
              </ul>
              <form
                className="cg-stack-sm"
                onSubmit={async (e) => {
                  e.preventDefault();
                  if (text.trim().length < 3) return;
                  if (await addRequirement(text.trim(), kind)) setText('');
                }}
              >
                <label className="cg-label" htmlFor="req-text">
                  Add a requirement or decision (publishes a new revision)
                </label>
                <TextArea id="req-text" rows={2} value={text} onChange={(e) => setText(e.target.value)} placeholder="Sessions expire after 30 minutes of inactivity." />
                <div className="cg-inline">
                  <div className="cg-seg" role="group" aria-label="Kind">
                    <button type="button" aria-pressed={kind === 'requirement'} onClick={() => setKind('requirement')}>
                      Requirement
                    </button>
                    <button type="button" aria-pressed={kind === 'decision'} onClick={() => setKind('decision')}>
                      Decision
                    </button>
                  </div>
                  <Button size="small" variant="primary" type="submit" disabled={reqJob?.status === 'running' || text.trim().length < 3}>
                    Add
                  </Button>
                </div>
                {reqJob?.status === 'failed' && <p className="cg-small cg-error">{reqJob.message}</p>}
              </form>
            </section>
            <section>
              <h3 className="cg-subhead">Accepted history ({data.entries.length})</h3>
              <ol className="cg-list cg-list--compact" data-testid="history-entries">
                {data.entries.map((e, i) => (
                  <li key={i} className="cg-card-row">
                    <span className="cg-inline">
                      <ToneTag tone="neutral" text={e.kind} />
                      <strong>
                        {e.fromRevision ?? '—'} → {e.toRevision}
                      </strong>
                      <span className="cg-muted cg-small">{new Date(e.at).toLocaleString()}</span>
                    </span>
                    <span>{e.summary}</span>
                    {e.optionSummary && <span className="cg-small">Option: {e.optionSummary}</span>}
                    {e.checks.length > 0 && (
                      <span className="cg-small cg-muted">
                        Checks: {e.checks.filter((c) => c.status === 'passed').length} passed, {e.checks.filter((c) => c.status === 'failed').length} failed, {e.checks.filter((c) => c.status === 'skipped').length} skipped
                      </span>
                    )}
                  </li>
                ))}
              </ol>
            </section>
            <section className="cg-markdown" data-testid="history-markdown">
              <Markdown remarkPlugins={[remarkGfm]}>{data.markdown}</Markdown>
            </section>
          </div>
        )}
      </div>
    </div>
  );
}
