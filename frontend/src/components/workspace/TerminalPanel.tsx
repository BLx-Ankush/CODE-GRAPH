// Terminal, Output, Problems and Tests. Everything shown is real: the request
// log of operations this client actually ran, compiler and validation output
// returned by the backend, diagnostics and check results. The backend has no
// shell or run endpoint, so nothing here executes arbitrary commands.
import { useMemo } from 'react';
import { SegmentedBar } from '@openuidev/react-ui';
import { ChevronDown, ChevronUp, Eraser, Square } from 'lucide-react';
import type { Check } from '@/api/types';
import { evidenceSource, labelOf, spanText } from '@/graph/model';
import { cls } from '@/lib/motion';
import { useActiveBuild, useStore, type TerminalTab } from '@/state/store';
import { StatusDot, roveKeys } from './ui';

const time = (t: number) => new Date(t).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit', hour12: false });

function TerminalLog() {
  const lines = useStore((s) => s.terminal);
  const stop = useStore((s) => s.stopRequest);
  if (!lines.length) return <p className="cg-term__empty">No operations yet. Every request this workspace sends to the CodeGraph service appears here with its result.</p>;
  return (
    <ol className="cg-term__lines" data-testid="terminal-lines">
      {lines.map((l) => (
        <li key={l.id} className={`is-${l.status}`}>
          <span className="cg-term__time">{time(l.at)}</span>
          <span className="cg-term__cmd">$ {l.route}</span>
          <span className="cg-term__res">
            {l.status === 'running' ? (
              <>
                <StatusDot tone="warning" pulse /> running
                {l.abortable && (
                  <button type="button" className="cg-term__stop" onClick={() => stop(l.id)} data-testid="stop-request">
                    <Square size={10} /> Stop
                  </button>
                )}
              </>
            ) : (
              <>
                {l.status === 'ok' ? '✓' : l.status === 'aborted' ? '■' : '✕'} {l.ms !== undefined ? `${l.ms} ms` : ''} {l.summary}
              </>
            )}
          </span>
        </li>
      ))}
    </ol>
  );
}

function Output() {
  const snap = useStore((s) => s.snapshot);
  const b = useActiveBuild();
  if (!snap) return null;
  const compile = snap.checks.find((c) => c.kind === 'compile');
  const tsc = snap.diagnostics.flatMap((d) => d.evidence.filter((e) => e.check === 'tsc').map((e) => `${d.span ? `${d.span.path}(${d.span.startLine},${d.span.startColumn ?? 1})` : 'project'}: ${d.severity} ${e.code ?? ''}: ${e.message}`));
  const p = b?.applied ? null : b?.preview;
  return (
    <div className="cg-term__out" data-testid="output">
      <pre>
        <span className="cg-term__h"># Analysis of {snap.displayName} {snap.revision} ({snap.projectKind}) · published {new Date(snap.publishedAt).toLocaleString()}</span>
        {'\n'}
        {compile ? `${compile.name}: ${compile.status} · ${compile.detail}` : 'No compile check recorded.'}
        {'\n'}
        {tsc.length ? tsc.join('\n') : 'tsc: no diagnostics'}
        {'\n'}
        {`coverage: ${snap.coverage.status}${snap.coverage.reasons.length ? ` · ${snap.coverage.reasons.join('; ')}` : ''}`}
        {snap.coverage.notes.map((n) => `\nnote: ${n}`).join('')}
        {'\n'}
        {`build: ${snap.buildStatus} · ${snap.checks.filter((c) => c.kind === 'behavior' && c.status === 'passed').length} behavior checks passed, ${snap.checks.filter((c) => c.status === 'failed').length} failed, ${snap.checks.filter((c) => c.status === 'skipped').length} skipped`}
        {p && (
          <>
            {'\n\n'}
            <span className="cg-term__h"># Candidate {p.proposalId} validation (disposable copy, base {p.baseRevision}) · not integrated</span>
            {p.activity
              .filter((a) => a.stage === 'validate' || a.stage === 'analyze' || a.stage === 'generate')
              .map((a) => `\n[${a.stage}] ${a.status}: ${a.summary}`)
              .join('')}
            {`\ncanApply: ${p.canApply}${p.blockedReasons.length ? ` · ${p.blockedReasons.join(' ')}` : ''}`}
          </>
        )}
      </pre>
    </div>
  );
}

function Problems() {
  const snap = useStore((s) => s.snapshot);
  const idx = useStore((s) => s.idx);
  const selectIssue = useStore((s) => s.selectIssue);
  const selected = useStore((s) => s.selection.issueId);
  if (!snap || !idx) return null;
  if (!snap.diagnostics.length) return <p className="cg-term__empty">No problems detected in {snap.revision}. That covers the analyzed scope only; unchecked modules have no tests.</p>;
  return (
    <ul className="cg-term__problems" data-rove-group data-testid="problems">
      {snap.diagnostics.map((d) => (
        <li key={d.id}>
          <button type="button" data-rove onKeyDown={roveKeys} className={cls('cg-term__problem', selected === d.id && 'is-on')} onClick={() => selectIssue(d.id)} data-testid="problem-row">
            <span className={cls('cg-term__sev', d.severity === 'error' ? 'is-error' : 'is-warning')}>{d.severity === 'error' ? '✕' : '!'}</span>
            <span className="cg-term__msg">{d.message}</span>
            <span className="cg-term__where">
              {d.moduleId ? labelOf(idx, d.moduleId) : 'project'} · {spanText(d.span)}
            </span>
            <span className="cg-term__src">
              {evidenceSource(d)} · {d.rule}
              {d.coverageLimit ? ' · coverage limit' : ''}
              {d.causeStatus !== 'confirmed' ? ` · ${d.causeStatus}` : ''}
            </span>
          </button>
        </li>
      ))}
    </ul>
  );
}

function TestRows({ checks, title }: { checks: Check[]; title: string }) {
  const idx = useStore((s) => s.idx);
  const goTo = useStore((s) => s.goTo);
  const summary = useMemo(() => {
    const n = (st: string) => checks.filter((c) => c.status === st).length;
    return [
      { status: 'Passed', count: n('passed') },
      { status: 'Failed', count: n('failed') },
      { status: 'Skipped', count: n('skipped') + n('pending') },
    ].filter((r) => r.count > 0);
  }, [checks]);
  if (!idx) return null;
  return (
    <div className="cg-term__tests">
      <p className="cg-term__h">{title}</p>
      {summary.length > 0 && (
        <div className="cg-term__chart" aria-label={summary.map((r) => `${r.count} ${r.status.toLowerCase()}`).join(', ')}>
          <SegmentedBar data={summary} categoryKey="status" dataKey="count" legend legendVariant="default" customPalette={summary.map((r) => (r.status === 'Passed' ? '#22C55E' : r.status === 'Failed' ? '#EF4444' : '#F59E0B'))} />
        </div>
      )}
      <ul data-rove-group>
        {checks.map((c) => {
          const target = c.nodeIds.at(-1) ?? null;
          return (
            <li key={c.id} className={`is-${c.status}`} data-status={c.status}>
              <button type="button" data-rove onKeyDown={roveKeys} disabled={!target || !idx.byId.has(target)} onClick={() => target && goTo(target)} data-testid="test-row">
                <span className="cg-term__state">{c.status === 'passed' ? '✓' : c.status === 'failed' ? '✕' : c.status === 'skipped' ? '○' : '…'}</span>
                <span>{c.name}</span>
                <span className="cg-muted">
                  {c.kind === 'compile' ? 'compiler' : c.file ?? c.id.split('#')[0].replace(/^check:/, '')}
                  {target && idx.byId.has(target) ? ` · ${labelOf(idx, target)}` : ''}
                </span>
                {(c.expected !== undefined || c.actual !== undefined) && (
                  <span className="cg-term__ea">
                    expected {JSON.stringify(c.expected)}, actual {JSON.stringify(c.actual)}
                  </span>
                )}
                {c.status !== 'passed' && c.detail && c.expected === undefined && <span className="cg-term__ea">{c.detail}</span>}
              </button>
            </li>
          );
        })}
      </ul>
    </div>
  );
}

function Tests() {
  const snap = useStore((s) => s.snapshot);
  const b = useActiveBuild();
  if (!snap) return null;
  return (
    <div data-testid="tests">
      {b?.preview && !b.applied && <TestRows checks={b.preview.checks} title={`Candidate ${b.preview.proposalId} · ${b.preview.checks.filter((c) => c.status === 'passed').length}/${b.preview.checks.length} passed · not integrated`} />}
      <TestRows checks={snap.checks} title={`Committed ${snap.revision} · ${snap.checks.filter((c) => c.status === 'passed').length}/${snap.checks.length} passed`} />
      {snap.projectKind === 'imported' && <p className="cg-term__empty">Imported projects are analyzed statically. Their own scripts and tests are never executed, so only the type check appears.</p>}
    </div>
  );
}

export function TerminalPanel() {
  const tab = useStore((s) => s.terminalTab);
  const open = useStore((s) => s.terminalOpen);
  const setTerminal = useStore((s) => s.setTerminal);
  const clear = useStore((s) => s.clearTerminal);
  const running = useStore((s) => s.terminal.filter((l) => l.status === 'running' && l.abortable));
  const stop = useStore((s) => s.stopRequest);
  const snap = useStore((s) => s.snapshot);
  const b = useActiveBuild();
  const counts = useMemo(() => {
    const checks = [...(snap?.checks ?? []), ...(b?.preview?.checks ?? [])];
    return { problems: snap?.diagnostics.length ?? 0, failed: checks.filter((c) => c.status === 'failed').length, tests: checks.length };
  }, [snap, b]);
  const tabs: { id: TerminalTab; label: string; badge?: string; tone?: string }[] = [
    { id: 'terminal', label: 'Terminal' },
    { id: 'output', label: 'Output' },
    { id: 'problems', label: 'Problems', badge: String(counts.problems), tone: counts.problems ? 'danger' : undefined },
    { id: 'tests', label: 'Tests', badge: counts.failed ? `${counts.failed} failed` : String(counts.tests), tone: counts.failed ? 'danger' : undefined },
  ];
  return (
    <section className={cls('cg-term', !open && 'is-collapsed')} aria-label="Terminal and output" data-testid="terminal">
      <header className="cg-term__bar">
        <div role="tablist" aria-label="Output panels" className="cg-term__tabs">
          {tabs.map((t) => (
            <button
              key={t.id}
              type="button"
              role="tab"
              aria-selected={tab === t.id}
              className={cls('cg-term__tab', tab === t.id && 'is-on')}
              onClick={() => setTerminal({ terminalTab: t.id, terminalOpen: true })}
              data-testid={`tab-${t.id}`}
            >
              {t.label}
              {t.badge && <span className={cls('cg-term__badge', t.tone && `tone-${t.tone}`)}>{t.badge}</span>}
            </button>
          ))}
        </div>
        <div className="cg-term__tools">
          {running.length > 0 && (
            <button type="button" className="cg-icon-btn" title="Stop the running request" aria-label="Stop the running request" onClick={() => running.forEach((l) => stop(l.id))}>
              <Square size={13} />
            </button>
          )}
          {tab === 'terminal' && (
            <button type="button" className="cg-icon-btn" title="Clear" aria-label="Clear terminal" onClick={clear}>
              <Eraser size={14} />
            </button>
          )}
          <button type="button" className="cg-icon-btn" title={open ? 'Collapse' : 'Expand'} aria-label={open ? 'Collapse panel' : 'Expand panel'} onClick={() => setTerminal({ terminalOpen: !open })} data-testid="toggle-terminal">
            {open ? <ChevronDown size={15} /> : <ChevronUp size={15} />}
          </button>
        </div>
      </header>
      {open && (
        <div className="cg-term__body" role="tabpanel">
          {tab === 'terminal' && <TerminalLog />}
          {tab === 'output' && <Output />}
          {tab === 'problems' && <Problems />}
          {tab === 'tests' && <Tests />}
        </div>
      )}
    </section>
  );
}
