// Project header: identity on the left, one compact status control, actions on
// the right. Build failures and partial coverage stay visible in the status
// control itself; everything secondary (publish time, checks, coverage
// reasons, data source, model access) lives in its details popover.
import { useEffect, useRef, useState } from 'react';
import { ChevronDown, Database, Download, FolderSync, FolderTree, History, LogOut, PanelRight, Play, RotateCcw, X } from 'lucide-react';
import { ExampleClient } from '@/api/examples';
import type { DependencySummary } from '@/api/types';
import { buildText } from '@/graph/model';
import { useStore } from '@/state/store';
import { cls } from '@/lib/motion';
import { useFolderPicker } from '../FolderPicker';
import { canvasBridge } from './ArchitectureCanvas';
import { SidebarTrigger } from '@/components/ui/sidebar';
import { StatusDot } from './ui';

/** Lets the navigation sidebar run the same analysis as the header (one folder picker, one code path). */
export const headerBridge: { current: { run(): void } | null } = { current: null };

/** Closes on outside click and Escape; returns focus to the trigger on Escape. */
function useDismiss(open: boolean, close: () => void) {
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!open) return;
    // Capture phase: the canvas pane (d3-zoom) stops mousedown from bubbling.
    const off = (e: PointerEvent) => !ref.current?.contains(e.target as Node) && close();
    const esc = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return;
      e.preventDefault();
      e.stopPropagation();
      close();
      ref.current?.querySelector<HTMLButtonElement>('button')?.focus();
    };
    window.addEventListener('pointerdown', off, true);
    window.addEventListener('keydown', esc, true);
    return () => {
      window.removeEventListener('pointerdown', off, true);
      window.removeEventListener('keydown', esc, true);
    };
  }, [open, close]);
  return ref;
}

const plural = (n: number, w: string) => `${n} ${w}${n === 1 ? '' : 's'}`;

function packagesText(d: DependencySummary): string {
  const total = d.roots.reduce((n, r) => n + r.packages, 0);
  const where = d.roots.length > 1 ? ` (${d.roots.map((r) => r.dir || 'root').join(', ')})` : '';
  if (d.status === 'installed') return `${plural(total, 'npm package')} installed for analysis and checks${where}`;
  if (d.status === 'cached') return `${plural(total, 'npm package')} from the install cache${where}`;
  if (d.status === 'none') return 'No npm dependencies declared';
  if (d.status === 'disabled') return 'Not installed: dependency installation is off on the server';
  return d.message ?? 'npm packages could not be installed';
}

function StatusDetails() {
  const snap = useStore((s) => s.snapshot)!;
  const client = useStore((s) => s.client);
  const setTerminal = useStore((s) => s.setTerminal);
  const [open, setOpen] = useState(false);
  const close = useRef(() => setOpen(false)).current;
  const ref = useDismiss(open, close);
  const failedBuild = snap.buildStatus === 'failed';
  const partialBuild = snap.buildStatus === 'partial';
  const build = buildText(snap.buildStatus);
  const partialCoverage = snap.coverage.status === 'partial';
  const ds = snap.diagnostics;
  const errors = ds.filter((d) => !d.coverageLimit && d.severity === 'error').length;
  const warnings = ds.filter((d) => !d.coverageLimit && d.severity === 'warning').length;
  const notes = ds.filter((d) => d.coverageLimit).length;
  const compiles = snap.checks.filter((c) => c.kind === 'compile');
  const compile = compiles[0];
  const behavior = snap.checks.filter((c) => c.kind === 'behavior');
  const passed = behavior.filter((c) => c.status === 'passed').length;
  const failed = snap.checks.filter((c) => c.status === 'failed').length;
  const ai = snap.ai.liveConfigured ? 'Live model configured' : snap.ai.recordedAvailable ? 'Off · recorded examples available' : 'Off · no model access';
  const reasons = snap.coverage.reasons;
  return (
    <div className="cg-status" ref={ref}>
      <button type="button" className={cls('cg-status__btn', open && 'is-open')} aria-expanded={open} aria-haspopup="dialog" onClick={() => setOpen(!open)} title="Analysis status and details" data-testid="status-details">
        <span className="cg-status__rev" data-testid="revision">
          {snap.revision}
        </span>
        <span className={cls('cg-status__item', build.cls)} data-testid="build-status-pill">
          <StatusDot tone={build.tone} />
          {build.pill}
        </span>
        {partialCoverage && (
          <span className="cg-status__item is-warning" title={reasons.join('\n')} data-testid="coverage-status">
            <StatusDot tone="warning" />
            Coverage partial
          </span>
        )}
        <ChevronDown size={13} className="cg-status__chev" aria-hidden="true" />
      </button>
      {open && (
        <div className="cg-status__pop glass-popover" role="dialog" aria-label="Analysis status" data-testid="status-popover">
          <header>
            <strong>
              {snap.displayName} · {snap.revision}
            </strong>
            <button type="button" className="cg-icon-btn" aria-label="Close" onClick={close}>
              <X size={14} />
            </button>
          </header>
          <dl>
            <dt>Published</dt>
            <dd>{new Date(snap.publishedAt).toLocaleString()}</dd>
            <dt>Build</dt>
            <dd className={cls(failedBuild && 'is-danger', partialBuild && 'is-warning')}>
              {build.word}
              {compiles.map((c) => ` · ${c.name}: ${c.detail || c.status}`).join('')}
              {behavior.length ? ` · ${passed}/${behavior.length} behavior checks passed` : ''}
              {failed && !compile ? ` · ${plural(failed, 'check')} failed` : ''}
            </dd>
            {snap.languages && snap.languages.length > 0 && (
              <>
                <dt>Languages</dt>
                <dd data-testid="status-languages">
                  <ul>
                    {snap.languages.map((l) => (
                      <li key={l.id} className={cls(!l.analyzer && 'is-warning')}>
                        {l.name}: {plural(l.files, 'file')}
                        {l.analyzer ? ` · ${plural(l.modules, 'module')} mapped by ${l.analyzer}${l.compiled ? '' : ', not compiled'}` : ' · not analyzed yet'}
                      </li>
                    ))}
                  </ul>
                </dd>
              </>
            )}
            {snap.frameworks && snap.frameworks.length > 0 && (
              <>
                <dt>Frameworks</dt>
                <dd data-testid="status-frameworks">
                  {[...new Set(snap.frameworks.map((f) => f.category))].map((cat) => (
                    <div key={cat}>
                      <span className="cg-muted">{FRAMEWORK_CATEGORY[cat] ?? cat}:</span> {snap.frameworks!.filter((f) => f.category === cat).map((f) => f.name).filter((n, i, all) => all.indexOf(n) === i).join(', ')}
                    </div>
                  ))}
                  {(snap.links?.length ?? 0) > 0 && (
                    <div>
                      <span className="cg-muted">Connections:</span> {plural(snap.links!.length, 'link')} between languages and services
                    </div>
                  )}
                </dd>
              </>
            )}
            <dt>Findings</dt>
            <dd>
              {plural(errors, 'error')}, {plural(warnings, 'warning')}
              {notes ? `, ${plural(notes, 'coverage note')}` : ''}
              {ds.length > 0 && (
                <button
                  type="button"
                  className="cg-linkish"
                  onClick={() => {
                    setTerminal({ terminalOpen: true, terminalTab: 'problems' });
                    close();
                  }}
                  data-testid="status-open-problems"
                >
                  Open Problems
                </button>
              )}
            </dd>
            <dt>Coverage</dt>
            <dd className={cls(partialCoverage && 'is-warning')}>
              {partialCoverage ? 'Partial: parts of the project could not be analyzed' : 'Complete for the analyzed scope'}
              {reasons.length > 0 && (
                <ul>
                  {reasons.slice(0, 4).map((r) => (
                    <li key={r}>{r}</li>
                  ))}
                  {reasons.length > 4 && <li className="cg-muted">{reasons.length - 4} more in Output</li>}
                </ul>
              )}
            </dd>
            <dt>Source</dt>
            <dd>
              {client.kind === 'example' ? 'Example data · recorded backend responses' : 'Live analysis service'} · {snap.projectKind === 'imported' ? 'imported folder' : 'sample project'} · {plural(snap.files.length, 'file')}
            </dd>
            {snap.dependencies && (
              <>
                <dt>Packages</dt>
                <dd className={cls((snap.dependencies.status === 'failed' || snap.dependencies.status === 'partial') && 'is-warning')} data-testid="status-packages">
                  {packagesText(snap.dependencies)}
                </dd>
              </>
            )}
            <dt>AI</dt>
            <dd>{ai}</dd>
          </dl>
        </div>
      )}
    </div>
  );
}

const FRAMEWORK_CATEGORY: Record<string, string> = { web: 'Web', data: 'Data', messaging: 'Messaging', security: 'Security', cache: 'Cache', 'http-client': 'HTTP clients', ml: 'ML and AI', platform: 'Platform', scheduling: 'Scheduling', rpc: 'RPC' };

export function ProjectHeader() {
  const snap = useStore((s) => s.snapshot);
  const client = useStore((s) => s.client);
  const sidebarOpen = useStore((s) => s.sidebarOpen);
  const setSidebarOpen = useStore((s) => s.setSidebarOpen);
  const refresh = useStore((s) => s.refresh);
  const resetSample = useStore((s) => s.resetSample);
  const openHistory = useStore((s) => s.openHistory);
  const closeProject = useStore((s) => s.closeProject);
  const useLive = useStore((s) => s.useLive);
  const useExamples = useStore((s) => s.useExamples);
  const restartExamples = useStore((s) => s.restartExamples);
  const openFailing = useStore((s) => s.openRecordedFailingCandidate);
  const busy = useStore((s) => s.jobs.refresh?.status === 'running' || s.jobs.reset?.status === 'running');
  const changed = useStore((s) => s.workingCopyChanged);
  const aiOpen = useStore((s) => s.aiOpen);
  const setAiOpen = useStore((s) => s.setAiOpen);
  const picker = useFolderPicker((p) => void refresh(p));
  const [menu, setMenu] = useState(false);
  const closeMenu = useRef(() => setMenu(false)).current;
  const menuRef = useDismiss(menu, closeMenu);
  const runRef = useRef<() => void>(() => {});
  useEffect(() => {
    headerBridge.current = { run: () => runRef.current() };
    return () => {
      headerBridge.current = null;
    };
  }, []);
  if (!snap) return null;
  const imported = snap.projectKind === 'imported';
  const run = () =>
    imported
      ? client.kind === 'live'
        ? picker.open()
        : void refresh({ rootName: snap.displayName, files: [], seen: 0, skipped: 0, bytes: 0 })
      : void refresh();
  runRef.current = run;
  const item = (label: string, icon: React.ReactNode, onClick: () => void, opts: { disabled?: boolean; testId?: string } = {}) => (
    <button
      type="button"
      role="menuitem"
      disabled={opts.disabled}
      data-testid={opts.testId}
      onClick={() => {
        setMenu(false);
        onClick();
      }}
    >
      {icon}
      {label}
    </button>
  );
  return (
    <header className="cg-header" aria-label="Project">
      <SidebarTrigger className="cg-icon-btn cg-header__nav" aria-label="Toggle navigation" title="Toggle navigation (Ctrl+B)" data-testid="toggle-nav" />
      <button type="button" className={cls('cg-icon-btn cg-header__menu', sidebarOpen && 'is-on')} aria-label={sidebarOpen ? 'Hide file structure' : 'Show file structure'} aria-expanded={sidebarOpen} onClick={() => setSidebarOpen(!sidebarOpen)} data-testid="toggle-sidebar">
        <FolderTree size={15} />
      </button>
      <span className="cg-brand">CodeGraph</span>
      <span className="cg-header__sep" aria-hidden="true" />
      <span className="cg-header__project" data-testid="project-name" title={snap.displayName}>
        {snap.displayName}
      </span>
      <StatusDetails />
      {client.kind === 'example' && (
        <span className="cg-pill tone-example" data-testid="example-pill" title="Every screen shows recorded backend responses from backend/examples">
          Example data
        </span>
      )}
      <div className="cg-header__right">
        {changed && (
          <button type="button" className="cg-pill tone-warning is-button" onClick={() => void refresh()} data-testid="source-changed">
            Source changed · analyze
          </button>
        )}
        <button type="button" className="cg-btn is-run" onClick={run} disabled={busy} title={imported ? 'Reselect the folder and analyze its current files' : 'Analyze the working copy: compile, run checks, rebuild the graph'} data-testid="run">
          {imported ? <FolderSync size={14} /> : <Play size={14} />}
          {imported ? 'Analyze folder' : 'Run analysis'}
        </button>
        <div className="cg-menu" ref={menuRef}>
          <button type="button" className="cg-btn is-quiet" aria-haspopup="menu" aria-expanded={menu} onClick={() => setMenu(!menu)} data-testid="project-actions">
            Project <ChevronDown size={14} />
          </button>
          {menu && (
            <div className="cg-menu__list glass-popover" role="menu">
              {item('Project context (brain/history.md)', <History size={14} />, () => void openHistory(), { testId: 'open-history' })}
              {imported && item('Refresh from folder', <FolderSync size={14} />, run)}
              {snap.capabilities.reset && item('Reset exercise', <RotateCcw size={14} />, () => void resetSample(), { disabled: busy, testId: 'reset' })}
              {item('Export graph as PNG', <Download size={14} />, () => void canvasBridge.current?.exportPng(), { testId: 'export-png' })}
              {client instanceof ExampleClient && snap.projectId === 'shop' && snap.revision === 'r1' && item('Open recorded failing candidate', <Database size={14} />, () => void openFailing(), { testId: 'open-failing' })}
              {client.kind === 'example' ? item('Restart example sequence', <RotateCcw size={14} />, restartExamples) : null}
              {client.kind === 'example' ? item('Switch to live service', <Database size={14} />, useLive) : item('Use example data', <Database size={14} />, useExamples)}
              {item('Close project', <LogOut size={14} />, closeProject, { testId: 'close-project' })}
            </div>
          )}
        </div>
        <button type="button" className={cls('cg-icon-btn', aiOpen && 'is-on')} aria-label={aiOpen ? 'Hide AI workspace' : 'Show AI workspace'} aria-pressed={aiOpen} title={aiOpen ? 'Hide AI workspace' : 'Show AI workspace'} onClick={() => setAiOpen(!aiOpen)} data-testid="toggle-ai">
          <PanelRight size={16} />
        </button>
      </div>
      {picker.input}
    </header>
  );
}
