// Four connected regions: file structure (collapsed by default), the
// architectural canvas (dominant) with the terminal below it, and the AI
// workspace on the right. While a build runs, the chat docks below the build
// activity panel; it is the same conversation, never a second session.
import { useEffect, useState, type ReactNode } from 'react';
import { AppSidebar } from '@/components/app-sidebar';
import { SidebarInset, SidebarProvider } from '@/components/ui/sidebar';
import { useActiveBuild, useStore } from '@/state/store';
import { cls } from '@/lib/motion';
import { Splitter } from './ui';

function LiveRegion() {
  const announce = useStore((s) => s.announce);
  return (
    <div className="cg-sr-only" aria-live="polite" aria-atomic="true" data-testid="live-region">
      {announce}
    </div>
  );
}

function Notices() {
  const notices = useStore((s) => s.notices);
  const dismiss = useStore((s) => s.dismissNotice);
  if (!notices.length) return null;
  return (
    <div className="cg-notices" data-testid="notices">
      {notices.map((n) => (
        <div key={n.id} className={`cg-notice tone-${n.tone}`} data-testid="notice">
          <div>
            <strong>{n.title}</strong>
            {n.body && <p>{n.body}</p>}
          </div>
          <button type="button" className="cg-icon-btn" aria-label="Dismiss" onClick={() => dismiss(n.id)}>
            ×
          </button>
        </div>
      ))}
    </div>
  );
}

function Banner() {
  const client = useStore((s) => s.client);
  const connection = useStore((s) => s.connection);
  const checkConnection = useStore((s) => s.checkConnection);
  const useExamples = useStore((s) => s.useExamples);
  const snap = useStore((s) => s.snapshot);
  const refresh = useStore((s) => s.refresh);
  const reanalyzing = useStore((s) => s.jobs.refresh?.status === 'running');
  const deps = snap?.dependencies;
  if (client.kind === 'live' && connection.status === 'offline')
    return (
      <div className="cg-banner tone-danger" role="alert" data-testid="offline-banner">
        <strong>Live service unavailable.</strong> {connection.message} The last view stays on screen.
        <button type="button" className="cg-linkish" onClick={() => void checkConnection()}>
          Retry
        </button>
        <button type="button" className="cg-linkish" onClick={useExamples}>
          Try example
        </button>
      </div>
    );
  // An imported revision analyzed without its npm packages reports errors the real project may not have.
  if (client.kind === 'live' && snap?.projectKind === 'imported' && (!deps || deps.status === 'failed' || deps.status === 'partial'))
    return (
      <div className="cg-banner tone-warning" role="note" data-testid="deps-banner">
        <strong>{deps ? 'Some npm packages could not be installed.' : `${snap.revision} was analyzed without the project's npm packages.`}</strong>
        <span>{deps ? deps.message : 'Findings that involve packages, such as implicit any, failed narrowing or missing globals, may not exist in the real project.'}</span>
        <button type="button" className="cg-linkish" disabled={reanalyzing} onClick={() => void refresh(null, { reanalyze: true })} data-testid="reanalyze-deps">
          {reanalyzing ? 'Re-analyzing…' : deps ? 'Retry' : 'Re-analyze with packages'}
        </button>
      </div>
    );
  if (client.kind === 'example')
    return (
      <div className="cg-banner tone-example" role="note" data-testid="example-banner">
        <strong>Example data.</strong> Every panel shows recorded backend responses from backend/examples, not a live analysis.
      </div>
    );
  return null;
}

/** The navigation sidebar opens expanded on wide screens; afterwards it keeps the user's last choice (shadcn's cookie). */
function initialNavOpen(): boolean {
  const saved = /(?:^|;\s*)sidebar_state=(true|false)/.exec(document.cookie)?.[1];
  return saved ? saved === 'true' : window.innerWidth >= 1280;
}

export function WorkspaceLayout({ header, sidebar, canvas, source, terminal, activity, chat, overlays }: Record<'header' | 'sidebar' | 'canvas' | 'source' | 'terminal' | 'activity' | 'chat' | 'overlays', ReactNode>) {
  const sizes = useStore((s) => s.sizes);
  const setSizes = useStore((s) => s.setSizes);
  const terminalOpen = useStore((s) => s.terminalOpen);
  const aiOpen = useStore((s) => s.aiOpen);
  const hasSource = useStore((s) => !!s.source);
  const sidebarOpen = useStore((s) => s.sidebarOpen);
  const build = useActiveBuild();
  const collapsed = useStore((s) => s.buildPanelCollapsed);
  const docked = !!build;
  const [navOpen] = useState(initialNavOpen);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      // Ctrl+` opens or closes the bottom pane, as in an editor.
      if (e.ctrlKey && !e.metaKey && !e.altKey && (e.code === 'Backquote' || e.key === '`')) {
        e.preventDefault();
        const s = useStore.getState();
        s.setTerminal({ terminalOpen: !s.terminalOpen });
        return;
      }
      if (e.key !== 'Escape' || e.defaultPrevented) return;
      const t = e.target as HTMLElement | null;
      if (t?.closest('input, textarea, select, [role="dialog"]')) return;
      useStore.getState().back();
    };
    window.addEventListener('keydown', onKey);
    const poll = setInterval(() => void useStore.getState().pollStatus(), 4000);
    return () => {
      window.removeEventListener('keydown', onKey);
      clearInterval(poll);
    };
  }, []);

  return (
    // Navigation sidebar (collapsible to an icon rail, Ctrl/Cmd+B) beside the workspace. Resizing the
    // inset only resizes the canvas container: React Flow keeps its viewport and every node position.
    <SidebarProvider defaultOpen={navOpen} className="cg-shell">
      <AppSidebar />
      <SidebarInset className="cg-app" style={{ ['--ai-w' as string]: `${Math.round(sizes.ai * 100)}%`, ['--term-h' as string]: `${Math.round(sizes.terminal * 100)}%`, ['--act-h' as string]: `${Math.round(sizes.activity * 100)}%` }}>
        <a href="#ai-workspace" className="cg-skip">
          Skip to the AI workspace
        </a>
        {header}
        <Banner />
        <div className={cls('cg-body', sidebarOpen && 'has-sidebar', !aiOpen && 'no-ai')}>
          {sidebar}
          <main className="cg-main" aria-label="Architecture workspace">
            <div className={cls('cg-stage', hasSource && 'has-source')}>
              {canvas}
              {source}
              {overlays}
            </div>
            {terminalOpen && <Splitter axis="y" value={1 - sizes.terminal} onChange={(v) => setSizes({ terminal: 1 - v })} min={0.45} max={0.9} label="Resize terminal" />}
            {terminal}
          </main>
          {aiOpen && (
            <>
              <Splitter axis="x" value={1 - sizes.ai} onChange={(v) => setSizes({ ai: 1 - v })} min={0.55} max={0.8} label="Resize AI workspace" />
              <aside id="ai-workspace" className={cls('cg-ai', docked && 'is-docked', docked && collapsed && 'is-activity-collapsed')} aria-label="AI workspace" tabIndex={-1} data-testid="ai-workspace" data-docked={docked || undefined}>
                {docked && <div className="cg-ai__activity">{activity}</div>}
                {docked && !collapsed && <Splitter axis="y" value={sizes.activity} onChange={(v) => setSizes({ activity: v })} min={0.25} max={0.8} label="Resize build activity" />}
                <div className="cg-ai__chat">{chat}</div>
              </aside>
            </>
          )}
        </div>
        <Notices />
        <LiveRegion />
      </SidebarInset>
    </SidebarProvider>
  );
}
