// Terminal, Output, Problems and Tests. Everything shown is real: the request
// log of operations this client actually ran, compiler and validation output
// returned by the backend, diagnostics and check results. The backend has no
// shell or run endpoint, so nothing here executes arbitrary commands.
//
// Problems are grouped (by file, coverage notes by rule) and collapsible, so a
// project with thousands of findings stays navigable. Counts are the backend's
// own: every diagnostic has a distinct id and location, so nothing is merged.
import { useEffect, useMemo, useState } from 'react';
import { SegmentedBar } from '@openuidev/react-ui';
import { ChevronDown, ChevronRight, ChevronUp, Eraser, Square } from 'lucide-react';
import type { Check, CrossLink, Diagnostic } from '@/api/types';
import { buildText, evidenceSource, labelOf, qualifiedLabel, spanText } from '@/graph/model';
import { linkKindLabel } from '@/graph/evidence';
import { LayoutGroup } from 'motion/react';
import { SegPill, useAutoScroll } from '@/components/motion';
import { resolveTerminal } from '@/state/focusPolicy';
import { cls } from '@/lib/motion';
import { useActiveBuild, useStore, type TerminalTab } from '@/state/store';
import { securityIndex } from '@/graph/security';
import { SecurityPanel } from './SecurityPanel';
import { StatusDot, roveKeys } from './ui';

const time = (t: number) => new Date(t).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit', hour12: false });
const plural = (n: number, w: string) => `${n} ${w}${n === 1 ? '' : 's'}`;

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

const OUTPUT_LINES = 200;

function Output() {
  const snap = useStore((s) => s.snapshot);
  const b = useActiveBuild();
  const [all, setAll] = useState(false);
  const tsc = useMemo(
    () => (snap ? snap.diagnostics.flatMap((d) => d.evidence.filter((e) => e.check === 'tsc').map((e) => `${d.span ? `${d.span.path}(${d.span.startLine},${d.span.startColumn ?? 1})` : 'project'}: ${d.severity} ${e.code ?? ''}: ${e.message}`)) : []),
    [snap],
  );
  if (!snap) return null;
  const compile = snap.checks.find((c) => c.kind === 'compile');
  const shown = all ? tsc : tsc.slice(0, OUTPUT_LINES);
  const p = b?.applied ? null : b?.preview;
  return (
    <div className="cg-term__out" data-testid="output">
      <pre>
        <span className="cg-term__h"># Analysis of {snap.displayName} {snap.revision} ({snap.projectKind}) · published {new Date(snap.publishedAt).toLocaleString()}</span>
        {'\n'}
        {compile ? `${compile.name}: ${compile.status} · ${compile.detail}` : 'No compile check recorded.'}
        {'\n'}
        {tsc.length ? shown.join('\n') : 'tsc: no diagnostics'}
      </pre>
      {tsc.length > OUTPUT_LINES && (
        <p className="cg-term__cap">
          {all ? `All ${tsc.length} compiler lines shown.` : `Showing the first ${OUTPUT_LINES} of ${tsc.length} compiler lines. Problems groups all of them by file.`}{' '}
          <button type="button" className="cg-linkish" onClick={() => setAll(!all)} data-testid="output-all">
            {all ? 'Show fewer' : `Show all ${tsc.length}`}
          </button>
        </p>
      )}
      <pre>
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

type ProblemFilter = 'issues' | 'coverage' | 'all';
interface Group {
  key: string;
  title: string;
  sub: string;
  items: Diagnostic[];
  errors: number;
  warnings: number;
  notes: number;
  files: number;
}
const PAGE = 50;
/** Small result sets open fully; large ones start collapsed. */
const OPEN_ALL_UNDER = 40;
/** The Problems view survives switching tabs (it unmounts) within one revision. */
const memory: { key: string; filter?: ProblemFilter; open: Record<string, boolean>; pages: Record<string, number> } = { key: '', open: {}, pages: {} };

const inFilter = (f: ProblemFilter) => (d: Diagnostic) => (f === 'all' ? true : f === 'coverage' ? d.coverageLimit : !d.coverageLimit);
const groupKey = (f: ProblemFilter, d: Diagnostic) => (f === 'coverage' ? `rule:${d.rule}` : `file:${d.span?.path ?? d.moduleId ?? 'project'}`);

function groupsFor(list: Diagnostic[], f: ProblemFilter): Group[] {
  const map = new Map<string, Group>();
  for (const d of list) {
    const key = groupKey(f, d);
    let g = map.get(key);
    if (!g) {
      const path = d.span?.path ?? '';
      const slash = path.lastIndexOf('/');
      g =
        f === 'coverage'
          ? { key, title: d.rule, sub: d.message.split('\n')[0].replace(/'[^']*'/g, '…'), items: [], errors: 0, warnings: 0, notes: 0, files: 0 }
          : { key, title: path ? path.slice(slash + 1) : 'Project', sub: path && slash > 0 ? path.slice(0, slash) : '', items: [], errors: 0, warnings: 0, notes: 0, files: 0 };
      map.set(key, g);
    }
    g.items.push(d);
    if (d.coverageLimit) g.notes++;
    else if (d.severity === 'error') g.errors++;
    else g.warnings++;
  }
  const out = [...map.values()];
  for (const g of out) {
    g.items.sort((a, b) => (a.span?.path ?? '').localeCompare(b.span?.path ?? '') || (a.span?.startLine ?? 0) - (b.span?.startLine ?? 0) || (a.span?.startColumn ?? 0) - (b.span?.startColumn ?? 0));
    g.files = new Set(g.items.map((d) => d.span?.path ?? '')).size;
  }
  return out.sort((a, b) => b.errors - a.errors || b.warnings - a.warnings || b.items.length - a.items.length || a.key.localeCompare(b.key));
}

function Problems() {
  const snap = useStore((s) => s.snapshot);
  const idx = useStore((s) => s.idx);
  const selectIssue = useStore((s) => s.selectIssue);
  const selected = useStore((s) => s.selection.issueId);
  const all = snap?.diagnostics ?? [];
  const memKey = `${snap?.projectId}:${snap?.revision}`;
  const totals = useMemo(() => {
    const issues = all.filter((d) => !d.coverageLimit);
    return { issues: issues.length, errors: issues.filter((d) => d.severity === 'error').length, warnings: issues.filter((d) => d.severity === 'warning').length, notes: all.length - issues.length, files: new Set(all.map((d) => d.span?.path ?? d.moduleId ?? '')).size };
  }, [all]);
  const [filter, setFilterState] = useState<ProblemFilter>(() => (memory.key === memKey && memory.filter ? memory.filter : totals.issues ? 'issues' : 'all'));
  const [open, setOpen] = useState<Record<string, boolean>>(() => (memory.key === memKey ? memory.open : {}));
  const [pages, setPages] = useState<Record<string, number>>(() => (memory.key === memKey ? memory.pages : {}));
  // A new revision starts from the default view; switching tabs keeps the current one.
  const [seen, setSeen] = useState(memKey);
  if (seen !== memKey) {
    setSeen(memKey);
    setFilterState(totals.issues ? 'issues' : 'all');
    setOpen({});
    setPages({});
  }
  useEffect(() => {
    Object.assign(memory, { key: memKey, filter, open, pages });
  }, [memKey, filter, open, pages]);
  const setFilter = (f: ProblemFilter) => {
    setFilterState(f);
    setOpen({});
    setPages({});
  };
  const groups = useMemo(() => groupsFor(all.filter(inFilter(filter)), filter), [all, filter]);
  const shownTotal = groups.reduce((n, g) => n + g.items.length, 0);
  const openAll = shownTotal <= OPEN_ALL_UNDER;

  // A finding selected elsewhere (graph, popover, chat) is revealed here: its filter, its group, its page.
  useEffect(() => {
    const d = selected ? idx?.diagById.get(selected) : null;
    if (!d) return;
    const f = inFilter(filter)(d) ? filter : d.coverageLimit ? 'coverage' : 'issues';
    if (f !== filter) setFilterState(f);
    const key = groupKey(f, d);
    setOpen((o) => ({ ...o, [key]: true }));
    const g = groupsFor(all.filter(inFilter(f)), f).find((x) => x.key === key);
    const at = g ? g.items.findIndex((x) => x.id === d.id) : -1;
    if (at >= PAGE) setPages((p) => ({ ...p, [key]: Math.ceil((at + 1) / PAGE) }));
    const t = setTimeout(() => document.querySelector(`[data-diag="${CSS.escape(d.id)}"]`)?.scrollIntoView({ block: 'nearest' }), 60);
    return () => clearTimeout(t);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [selected]);

  if (!snap || !idx) return null;
  if (!all.length) return <p className="cg-term__empty">No problems detected in {snap.revision}. That covers the analyzed scope only; unchecked modules have no tests.</p>;
  const isOpen = (g: Group) => open[g.key] ?? openAll;
  const anyClosed = groups.some((g) => !isOpen(g));
  const filters: { id: ProblemFilter; label: string; count: number; title: string }[] = [
    { id: 'issues', label: 'Errors and warnings', count: totals.issues, title: 'Findings in the code. These drive the ? markers on the graph.' },
    { id: 'coverage', label: 'Coverage notes', count: totals.notes, title: 'Limits of the analysis, such as missing type declarations. Not defects, and never shown as ? markers.' },
    { id: 'all', label: 'All', count: all.length, title: 'Every diagnostic the backend reported for this revision' },
  ];
  return (
    <div className="cg-probs" data-testid="problems">
      <div className="cg-probs__bar">
        <div className="cg-seg cg-seg--sm" role="group" aria-label="Show problems">
          {filters.map((f) => (
            <button key={f.id} type="button" aria-pressed={filter === f.id} disabled={!f.count && filter !== f.id} onClick={() => setFilter(f.id)} title={f.title} data-testid={`problems-${f.id}`}>
              {f.label} <span className="cg-probs__n">{f.count}</span>
            </button>
          ))}
        </div>
        <span className="cg-probs__sum" data-testid="problems-summary">
          {plural(totals.errors, 'error')} · {plural(totals.warnings, 'warning')}
          {totals.notes ? ` · ${plural(totals.notes, 'coverage note')}` : ''} · {plural(totals.files, 'file')}
        </span>
        {groups.length > 1 && (
          <button type="button" className="cg-linkish cg-probs__toggle" onClick={() => setOpen(Object.fromEntries(groups.map((g) => [g.key, anyClosed])))}>
            {anyClosed ? 'Expand all' : 'Collapse all'}
          </button>
        )}
      </div>
      {filter === 'coverage' && <p className="cg-probs__note">Coverage notes mark code the analysis could not fully check, usually because type declarations for external packages are missing. They are listed per rule; each entry is a distinct location.</p>}
      <ul className="cg-probs__groups" data-rove-group>
        {groups.map((g) => {
          const expanded = isOpen(g);
          const limit = (pages[g.key] ?? 1) * PAGE;
          const rest = g.items.length - limit;
          return (
            <li key={g.key} className={cls('cg-probs__group', expanded && 'is-open')}>
              <button type="button" data-rove onKeyDown={roveKeys} className="cg-probs__head" aria-expanded={expanded} onClick={() => setOpen((o) => ({ ...o, [g.key]: !expanded }))} title={g.sub ? `${g.sub}/${g.title}` : g.title} data-testid="problem-group">
                <ChevronRight size={13} className="cg-probs__chev" aria-hidden="true" />
                <span className="cg-probs__title">{g.title}</span>
                <span className="cg-probs__sub">{filter === 'coverage' ? `${g.sub} · ${plural(g.files, 'file')}` : g.sub}</span>
                <span className="cg-probs__counts">
                  {g.errors > 0 && <span className="is-error">✕ {g.errors}</span>}
                  {g.warnings > 0 && <span className="is-warning">! {g.warnings}</span>}
                  {g.notes > 0 && <span className="is-note">○ {g.notes}</span>}
                </span>
              </button>
              {expanded && (
                <ul className="cg-term__problems">
                  {g.items.slice(0, limit).map((d) => (
                    <li key={d.id}>
                      <button type="button" data-rove onKeyDown={roveKeys} className={cls('cg-term__problem', selected === d.id && 'is-on', d.coverageLimit && 'is-note')} onClick={() => selectIssue(d.id)} title={d.message} data-diag={d.id} data-testid="problem-row">
                        <span className={cls('cg-term__sev', d.coverageLimit ? 'is-note' : d.severity === 'error' ? 'is-error' : 'is-warning')}>{d.coverageLimit ? '○' : d.severity === 'error' ? '✕' : '!'}</span>
                        <span className="cg-term__msg">{d.message.split('\n')[0]}</span>
                        <span className="cg-term__where">{filter === 'coverage' ? spanText(d.span) : `${d.span ? `line ${d.span.startLine}` : 'project'}${d.moduleId ? ` · ${labelOf(idx, d.moduleId)}` : ''}`}</span>
                        <span className="cg-term__src">
                          {evidenceSource(d)} · {d.rule}
                          {d.coverageLimit ? ' · coverage limit' : ''}
                          {d.causeStatus !== 'confirmed' ? ` · ${d.causeStatus}` : ''}
                        </span>
                      </button>
                    </li>
                  ))}
                  {rest > 0 && (
                    <li>
                      <button type="button" className="cg-probs__more" onClick={() => setPages((p) => ({ ...p, [g.key]: (p[g.key] ?? 1) + 1 }))} data-testid="problems-more">
                        Show {Math.min(PAGE, rest)} more · {rest} not shown
                      </button>
                    </li>
                  )}
                </ul>
              )}
            </li>
          );
        })}
      </ul>
    </div>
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
          <SegmentedBar data={summary} categoryKey="status" dataKey="count" legend legendVariant="default" customPalette={summary.map((r) => (r.status === 'Passed' ? '#4ADE80' : r.status === 'Failed' ? '#E15C65' : '#E5B567'))} />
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

/** Every connection between languages and services, grouped by how it is made, with evidence and an Explain action. */
function Connections() {
  const idx = useStore((s) => s.idx);
  const goTo = useStore((s) => s.goTo);
  const explainLink = useStore((s) => s.explainLink);
  const groups = useMemo(() => {
    const out = new Map<CrossLink['kind'], CrossLink[]>();
    for (const l of idx?.snap.links ?? []) (out.get(l.kind) ?? out.set(l.kind, []).get(l.kind)!).push(l);
    return [...out.entries()].sort((a, b) => b[1].length - a[1].length);
  }, [idx]);
  if (!idx) return null;
  const fw = idx.snap.frameworks ?? [];
  if (!groups.length)
    return (
      <div className="cg-links" data-testid="connections">
        <p className="cg-term__empty">No connections between languages or services were found in {idx.snap.revision}. HTTP calls, shared tables, queues, topics and files, and started programs appear here when the code states them.</p>
        {fw.length > 0 && <p className="cg-term__empty">Recognized: {fw.map((f) => f.name).join(', ')}.</p>}
      </div>
    );
  const cross = (idx.snap.links ?? []).filter((l) => l.fromLanguage !== l.toLanguage).length;
  return (
    <div className="cg-links" data-testid="connections">
      <p className="cg-term__empty">
        {plural(idx.snap.links!.length, 'connection')} · {cross} across languages. Each is matched by the named rule; open either end or ask the Explorer to explain it.
      </p>
      {groups.map(([kind, list]) => (
        <section key={kind} className="cg-links__group">
          <h5>
            {linkKindLabel[kind]} · {list.length}
          </h5>
          <ul className="cg-ev">
            {list.slice(0, 200).map((l) => (
              <li key={l.id} className="cg-ev__row cg-links__row" data-testid="connection-row">
                <span className="cg-ev__verb">
                  {l.fromLanguage ?? '?'} → {l.toLanguage ?? '?'}
                </span>
                <span className="cg-ev__main">
                  <span>
                    <button type="button" className="code-pill is-link" onClick={() => goTo(l.fromId)}>
                      {qualifiedLabel(idx, l.fromId)}
                    </button>{' '}
                    →{' '}
                    <button type="button" className="code-pill is-link" onClick={() => goTo(l.toId)}>
                      {qualifiedLabel(idx, l.toId)}
                    </button>
                    {l.viaId && (
                      <>
                        {' '}
                        through{' '}
                        <button type="button" className="code-pill is-link" onClick={() => goTo(l.viaId!)}>
                          {labelOf(idx, l.viaId)}
                        </button>
                      </>
                    )}
                  </span>
                  <span className="cg-ev__via">
                    {l.rule} · {l.evidence}
                  </span>
                </span>
                <span className={cls('cg-cert', l.confidence === 'inferred' ? 'is-inferred' : 'is-exact')}>{l.confidence}</span>
                <button type="button" className="cg-ghost is-quiet cg-small" onClick={() => explainLink(l.id)}>
                  Explain
                </button>
              </li>
            ))}
            {list.length > 200 && <li className="cg-insp__more">{list.length - 200} more</li>}
          </ul>
        </section>
      ))}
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
  const logLength = useStore((s) => s.terminal.length);
  const sec = useStore((s) => (s.idx ? securityIndex(s.idx) : null));
  // The request log follows new requests (unless the reader scrolled up).
  const bodyRef = useAutoScroll(`${tab}:${logLength}`, tab === 'terminal');
  const counts = useMemo(() => {
    const checks = [...(snap?.checks ?? []), ...(b?.preview?.checks ?? [])];
    const ds = snap?.diagnostics ?? [];
    const notes = ds.filter((d) => d.coverageLimit).length;
    return { issues: ds.length - notes, errors: ds.filter((d) => !d.coverageLimit && d.severity === 'error').length, notes, failed: checks.filter((c) => c.status === 'failed').length, passed: checks.filter((c) => c.status === 'passed').length, tests: checks.length };
  }, [snap, b]);
  const tabs: { id: TerminalTab; label: string; badge?: string; tone?: string; extra?: string; title?: string }[] = [
    { id: 'terminal', label: 'Terminal' },
    { id: 'output', label: 'Output' },
    {
      id: 'problems',
      label: 'Problems',
      badge: String(counts.issues),
      tone: counts.errors ? 'danger' : counts.issues ? 'warning' : undefined,
      extra: counts.notes ? `+${counts.notes}` : undefined,
      title: `${counts.issues} error${counts.issues === 1 ? '' : 's'} and warnings${counts.notes ? `, ${plural(counts.notes, 'coverage note')}` : ''}`,
    },
    { id: 'tests', label: 'Tests', badge: counts.failed ? `${counts.failed} failed` : counts.tests ? `${counts.passed}/${counts.tests}` : '0', tone: counts.failed ? 'danger' : undefined, title: `${counts.passed} of ${counts.tests} checks passed` },
    {
      id: 'security',
      label: 'Security',
      badge: String(sec?.entries.length ?? 0),
      tone: sec?.entries.some((e) => e.review) ? 'warning' : undefined,
      extra: sec?.entries.some((e) => e.review) ? `${sec.entries.filter((e) => e.review).length} review` : undefined,
      title: 'Entry points and their access rules, review flags, identity components and masked keys',
    },
    { id: 'links', label: 'Connections', badge: String(snap?.links?.length ?? 0), title: 'Connections between languages and services: HTTP calls matched to routes, shared tables, queues, topics and files, started programs' },
  ];
  const mode = resolveTerminal(open, counts.issues);
  const build = snap?.buildStatus;
  return (
    <section className={cls('cg-term', !open && 'is-collapsed', mode.mode === 'bar' && 'is-bar')} aria-label="Terminal and output" data-testid="terminal" data-mode={mode.mode}>
      <header className="cg-term__bar">
        {mode.mode === 'bar' && build && (
          <span className={cls('cg-statusbar__build', buildText(build).cls)} data-testid="status-build">
            <StatusDot tone={buildText(build).tone} />
            {buildText(build).pill}
          </span>
        )}
        <LayoutGroup id="terminal-tabs">
          <div role="tablist" aria-label="Output panels" className="cg-term__tabs has-pill">
            {tabs.map((t) => (
              <button
                key={t.id}
                type="button"
                role="tab"
                aria-selected={tab === t.id}
                className={cls('cg-term__tab', tab === t.id && 'is-on')}
                onClick={() => setTerminal({ terminalTab: t.id, terminalOpen: true })}
                title={t.title}
                data-testid={`tab-${t.id}`}
              >
                <SegPill group="terminal-tabs" active={tab === t.id} />
                {t.label}
                {t.badge && <span className={cls('cg-term__badge', t.tone && `tone-${t.tone}`, t.id === 'problems' && mode.pulse && 'is-pulse')}>{t.badge}</span>}
                {t.extra && (
                  <span className="cg-term__badge is-muted" aria-label={`${t.extra.slice(1)} coverage notes`}>
                    {t.extra}
                  </span>
                )}
              </button>
            ))}
          </div>
        </LayoutGroup>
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
          <button type="button" className="cg-icon-btn" title={open ? 'Collapse (Ctrl+)' : 'Expand (Ctrl+)'} aria-label={open ? 'Collapse panel' : 'Expand panel'} aria-expanded={open} onClick={() => setTerminal({ terminalOpen: !open })} data-testid="toggle-terminal">
            {open ? <ChevronDown size={15} /> : <ChevronUp size={15} />}
          </button>
        </div>
      </header>
      {open && (
        <div className="cg-term__body cg-scroll-fade" role="tabpanel" ref={bodyRef}>
          {tab === 'terminal' && <TerminalLog />}
          {tab === 'output' && <Output />}
          {tab === 'problems' && <Problems />}
          {tab === 'tests' && <Tests />}
        {tab === 'links' && <Connections />}
        {tab === 'security' && <SecurityPanel />}
        </div>
      )}
    </section>
  );
}
