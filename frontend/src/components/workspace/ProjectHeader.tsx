import { useEffect, useRef, useState } from 'react';
import { ChevronDown, Database, Download, FolderSync, History, LogOut, Menu, PanelRight, Play, RotateCcw } from 'lucide-react';
import { ExampleClient } from '@/api/examples';
import { useStore } from '@/state/store';
import { cls } from '@/lib/motion';
import { useFolderPicker } from '../FolderPicker';
import { canvasBridge } from './ArchitectureCanvas';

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
  const menuRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!menu) return;
    const off = (e: MouseEvent) => !menuRef.current?.contains(e.target as Node) && setMenu(false);
    window.addEventListener('mousedown', off);
    return () => window.removeEventListener('mousedown', off);
  }, [menu]);
  if (!snap) return null;
  const imported = snap.projectKind === 'imported';
  const run = () =>
    imported
      ? client.kind === 'live'
        ? picker.open()
        : void refresh({ rootName: snap.displayName, files: [], seen: 0, skipped: 0, bytes: 0 })
      : void refresh();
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
      <button type="button" className={cls('cg-icon-btn cg-header__menu', sidebarOpen && 'is-on')} aria-label={sidebarOpen ? 'Hide file structure' : 'Show file structure'} aria-expanded={sidebarOpen} onClick={() => setSidebarOpen(!sidebarOpen)} data-testid="toggle-sidebar">
        <Menu size={17} />
      </button>
      <span className="cg-brand">CodeGraph</span>
      <span className="cg-header__project" data-testid="project-name">
        {snap.displayName}
      </span>
      <span className="cg-pill" data-testid="revision">
        {snap.revision}
      </span>
      <span className={cls('cg-pill', snap.buildStatus === 'failed' ? 'tone-danger' : snap.buildStatus === 'partial' ? 'tone-warning' : 'tone-success')} data-testid="build-status-pill">
        {snap.buildStatus === 'failed' ? 'Build failed' : snap.buildStatus === 'partial' ? 'Build partial' : 'Build passed'}
      </span>
      {snap.coverage.status === 'partial' && (
        <span className="cg-pill tone-warning" title={snap.coverage.reasons.join('\n')} data-testid="coverage-status">
          Coverage partial
        </span>
      )}
      {client.kind === 'example' && (
        <span className="cg-pill tone-example" data-testid="example-pill" title="Every screen shows recorded backend responses from backend/examples">
          Example data
        </span>
      )}
      <span className="cg-pill tone-muted" title="Model access as reported by the backend">
        {snap.ai.liveConfigured ? 'AI live' : snap.ai.recordedAvailable ? 'AI off · recorded' : 'AI off'}
      </span>
      <nav className="cg-header__views" aria-label="View">
        <span className="cg-header__view is-on" aria-current="page">
          Architecture
        </span>
      </nav>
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
        <button type="button" className={cls('cg-icon-btn', aiOpen && 'is-on')} aria-label={aiOpen ? 'Hide AI workspace' : 'Show AI workspace'} aria-pressed={aiOpen} title={aiOpen ? 'Hide AI workspace' : 'Show AI workspace'} onClick={() => setAiOpen(!aiOpen)} data-testid="toggle-ai">
          <PanelRight size={16} />
        </button>
        <div className="cg-menu" ref={menuRef}>
          <button type="button" className="cg-btn" aria-haspopup="menu" aria-expanded={menu} onClick={() => setMenu(!menu)} data-testid="project-actions">
            Project <ChevronDown size={14} />
          </button>
          {menu && (
            <div className="cg-menu__list" role="menu">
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
      </div>
      {picker.input}
    </header>
  );
}
