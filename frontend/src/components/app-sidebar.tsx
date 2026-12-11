// Workspace navigation, built on the shadcn sidebar-03 block (sidebar with submenus).
// Header: project switcher, revision and build health. Architecture: the live hierarchy
// (application → features → modules) with the same "?" counts as the canvas; clicking a
// row navigates exactly like a breadcrumb or a drill-in. AI & modes: Explorer, Builder,
// Guided · Learning and project context. Footer: project actions that mirror the header.
//
// The header and its Project menu stay the canonical controls (and keep their test ids);
// these rows call the same store actions, so both paths behave identically.
import { useMemo, useRef, useState, type ComponentProps } from 'react';
import { ChevronRight, ChevronsUpDown, Download, FileCode2, FolderSync, GraduationCap, Hammer, History, Layers, LogOut, PackageCheck, Play, RotateCcw, Search, Settings, Waypoints, Workflow } from 'lucide-react';
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from '@/components/ui/collapsible';
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuLabel, DropdownMenuSeparator, DropdownMenuTrigger } from '@/components/ui/dropdown-menu';
import {
  Sidebar,
  SidebarContent,
  SidebarFooter,
  SidebarGroup,
  SidebarGroupLabel,
  SidebarHeader,
  SidebarMenu,
  SidebarMenuAction,
  SidebarMenuButton,
  SidebarMenuItem,
  SidebarMenuSub,
  SidebarMenuSubButton,
  SidebarMenuSubItem,
  SidebarRail,
} from '@/components/ui/sidebar';
import type { ConflictInfo } from '@/graph/conflicts';
import { buildText, distinctLabels } from '@/graph/model';
import type { GraphNode } from '@/api/types';
import { useGlassPane } from '@/lib/glass/registry';
import { cn } from '@/lib/utils';
import { useStore } from '@/state/store';
import { canvasBridge } from './workspace/ArchitectureCanvas';
import { headerBridge } from './workspace/ProjectHeader';

/** How many modules a feature lists before pointing to the canvas. */
const MODULE_LIMIT = 14;

/** The canvas's "?" vocabulary at sidebar size: filled for a finding here, ring for one inside, dashed when affected. */
function NavConflict({ c }: { c: ConflictInfo | undefined }) {
  if (!c?.kind) return null;
  const n = c.kind === 'affected' ? c.affectedBy.length : c.diagnostics.length;
  const sev = c.kind === 'affected' ? 'warning' : c.severity === 'error' ? 'error' : 'warning';
  const what = c.kind === 'affected' ? 'potentially affected' : `${n} finding${n === 1 ? '' : 's'}${c.kind === 'contains' ? ' inside' : ''}`;
  return (
    <span className={cn('cg-navq', `is-${c.kind}`, `is-${sev}`)} title={what} aria-label={what}>
      ?{n > 1 && <span className="cg-navq__n">{n}</span>}
    </span>
  );
}

function ProjectSwitcher() {
  const snap = useStore((s) => s.snapshot)!;
  const recent = useStore((s) => s.recent);
  const openProject = useStore((s) => s.openProject);
  const closeProject = useStore((s) => s.closeProject);
  const others = recent.filter((p) => p.projectId !== snap.projectId);
  return (
    <SidebarMenu>
      <SidebarMenuItem>
        <DropdownMenu>
          <DropdownMenuTrigger asChild>
            <SidebarMenuButton size="lg" className="cg-nav__project" tooltip={`${snap.displayName} · ${snap.revision}`} data-testid="nav-project">
              <span className="cg-nav__mark" aria-hidden="true">
                <Waypoints className="size-4" />
              </span>
              <span className="grid min-w-0 flex-1 text-left leading-tight">
                <span className="cg-nav__brand">CodeGraph</span>
                <span className="truncate font-medium text-sidebar-accent-foreground">{snap.displayName}</span>
              </span>
              <ChevronsUpDown className="ml-auto size-4 opacity-60" />
            </SidebarMenuButton>
          </DropdownMenuTrigger>
          <DropdownMenuContent className="cg-nav__menu min-w-60" side="right" align="start" sideOffset={8}>
            <DropdownMenuLabel className="text-xs text-muted-foreground">Projects on this service</DropdownMenuLabel>
            <DropdownMenuItem disabled className="gap-2">
              <Workflow className="size-4" />
              <span className="truncate">{snap.displayName}</span>
              <span className="ml-auto font-mono text-xs text-muted-foreground">{snap.revision}</span>
            </DropdownMenuItem>
            {others.map((p) => (
              <DropdownMenuItem key={p.projectId} className="gap-2" onSelect={() => void openProject(p.projectId)}>
                <Workflow className="size-4 opacity-60" />
                <span className="truncate">{p.displayName}</span>
                <span className="ml-auto font-mono text-xs text-muted-foreground">{p.activeRevision ?? '—'}</span>
              </DropdownMenuItem>
            ))}
            <DropdownMenuSeparator />
            <DropdownMenuItem className="gap-2" onSelect={closeProject}>
              <LogOut className="size-4" /> All projects…
            </DropdownMenuItem>
          </DropdownMenuContent>
        </DropdownMenu>
      </SidebarMenuItem>
      <SidebarMenuItem className="cg-nav__health group-data-[collapsible=icon]:hidden">
        <span className="cg-nav__rev" title="Active revision">
          Revision <span className="code-pill">{snap.revision}</span>
        </span>
        <span className={cn('cg-nav__build', buildText(snap.buildStatus).cls)}>
          <span className="cg-nav__dot" aria-hidden="true" />
          {buildText(snap.buildStatus).pill}
        </span>
      </SidebarMenuItem>
    </SidebarMenu>
  );
}

function FeatureItem({ f, modules, names, active, activeModule, conflicts }: { f: GraphNode; modules: GraphNode[]; names: Map<string, string>; active: boolean; activeModule: string | null; conflicts: Map<string, ConflictInfo> }) {
  const goTo = useStore((s) => s.goTo);
  const [open, setOpen] = useState<boolean | null>(null);
  const c = conflicts.get(f.id);
  const shown = modules.slice(0, MODULE_LIMIT);
  return (
    <Collapsible asChild open={open ?? active} onOpenChange={setOpen}>
      <SidebarMenuItem>
        <SidebarMenuButton isActive={active && !activeModule} tooltip={f.label} onClick={() => goTo(f.id)} className={cn(c?.kind && 'has-conflict')}>
          <Layers />
          <span className="truncate">{f.label}</span>
          <NavConflict c={c} />
        </SidebarMenuButton>
        {modules.length > 0 && (
          <>
            <CollapsibleTrigger asChild>
              <SidebarMenuAction className="cg-nav__chev" aria-label={`${open ?? active ? 'Hide' : 'Show'} modules of ${f.label}`}>
                <ChevronRight />
              </SidebarMenuAction>
            </CollapsibleTrigger>
            <CollapsibleContent className="cg-nav__sub">
              <SidebarMenuSub>
                {shown.map((m) => (
                  <SidebarMenuSubItem key={m.id}>
                    <SidebarMenuSubButton asChild isActive={activeModule === m.id}>
                      <button type="button" onClick={() => goTo(m.id)} title={m.detail?.path ?? m.label}>
                        <FileCode2 />
                        <span className="truncate">{names.get(m.id) ?? m.label}</span>
                        <NavConflict c={conflicts.get(m.id)} />
                      </button>
                    </SidebarMenuSubButton>
                  </SidebarMenuSubItem>
                ))}
                {modules.length > shown.length && (
                  <SidebarMenuSubItem>
                    <SidebarMenuSubButton asChild>
                      <button type="button" className="cg-nav__more" onClick={() => goTo(f.id)}>
                        <span className="truncate">{modules.length - shown.length} more in the canvas</span>
                      </button>
                    </SidebarMenuSubButton>
                  </SidebarMenuSubItem>
                )}
              </SidebarMenuSub>
            </CollapsibleContent>
          </>
        )}
      </SidebarMenuItem>
    </Collapsible>
  );
}

function ArchitectureTree() {
  const idx = useStore((s) => s.idx)!;
  const scope = useStore((s) => s.scope);
  const conflicts = useStore((s) => s.conflicts);
  const goTo = useStore((s) => s.goTo);
  const byFeature = useMemo(() => {
    const m = new Map<string, GraphNode[]>();
    for (const f of idx.features) m.set(f.id, idx.modules.filter((x) => x.parentId === f.id));
    return m;
  }, [idx]);
  const names = useMemo(() => new Map([...byFeature.values()].flatMap((list) => [...distinctLabels(idx, list.map((x) => x.id))])), [idx, byFeature]);
  const moduleId = scope.level === 'module' || scope.level === 'function' ? scope.moduleId : null;
  const featureId = scope.level === 'feature' ? scope.featureId : moduleId ? (idx.byId.get(moduleId)?.parentId ?? null) : null;
  const app = idx.snap.nodes.find((n) => n.kind === 'application');
  return (
    <SidebarGroup>
      <SidebarGroupLabel>Architecture</SidebarGroupLabel>
      <SidebarMenu>
        <SidebarMenuItem>
          <SidebarMenuButton isActive={scope.level === 'application'} tooltip="Application" onClick={() => goTo('app')} className={cn(app && conflicts.get(app.id)?.kind && 'has-conflict')}>
            <Workflow />
            <span className="truncate">Application</span>
            {app && <NavConflict c={conflicts.get(app.id)} />}
          </SidebarMenuButton>
        </SidebarMenuItem>
        {idx.features.map((f) => (
          <FeatureItem key={f.id} f={f} modules={byFeature.get(f.id) ?? []} names={names} active={featureId === f.id} activeModule={featureId === f.id ? moduleId : null} conflicts={conflicts} />
        ))}
      </SidebarMenu>
    </SidebarGroup>
  );
}

function AiModes() {
  const chatIntent = useStore((s) => s.chatIntent);
  const aiOpen = useStore((s) => s.aiOpen);
  const interaction = useStore((s) => s.interaction);
  const historyOpen = useStore((s) => s.historyOpen);
  const s = useStore.getState();
  const open = (intent: 'explore' | 'build') => {
    s.setChatIntent(intent);
    s.setAiOpen(true);
  };
  return (
    <SidebarGroup>
      <SidebarGroupLabel>AI &amp; modes</SidebarGroupLabel>
      <SidebarMenu>
        <SidebarMenuItem>
          <SidebarMenuButton isActive={aiOpen && chatIntent === 'explore'} tooltip="Explorer" onClick={() => open('explore')} data-testid="nav-explorer">
            <Search />
            <span>Explorer</span>
          </SidebarMenuButton>
        </SidebarMenuItem>
        <SidebarMenuItem>
          <SidebarMenuButton isActive={aiOpen && chatIntent === 'build'} tooltip="Builder" onClick={() => open('build')} data-testid="nav-builder">
            <Hammer />
            <span>Builder</span>
          </SidebarMenuButton>
        </SidebarMenuItem>
        <SidebarMenuItem>
          <SidebarMenuButton isActive={interaction === 'guided'} aria-pressed={interaction === 'guided'} tooltip="Guided · Learning" onClick={() => s.setInteraction(interaction === 'guided' ? 'auto' : 'guided')} data-testid="nav-guided">
            <GraduationCap />
            <span>Guided · Learning</span>
          </SidebarMenuButton>
        </SidebarMenuItem>
        <SidebarMenuItem>
          <SidebarMenuButton isActive={historyOpen} tooltip="Project context (brain/history.md)" onClick={() => void s.openHistory()} title="Project context (brain/history.md)" data-testid="nav-history">
            <History />
            <span className="truncate">Project context</span>
            <span className="cg-nav__hint">history.md</span>
          </SidebarMenuButton>
        </SidebarMenuItem>
      </SidebarMenu>
    </SidebarGroup>
  );
}

function ProjectActions() {
  const snap = useStore((s) => s.snapshot)!;
  const client = useStore((s) => s.client);
  const busy = useStore((s) => s.jobs.refresh?.status === 'running' || s.jobs.reset?.status === 'running');
  const s = useStore.getState();
  const imported = snap.projectKind === 'imported';
  const deps = snap.dependencies;
  const needsPackages = client.kind === 'live' && imported && (!deps || deps.status === 'failed' || deps.status === 'partial');
  return (
    <SidebarMenu>
      <SidebarMenuItem>
        <SidebarMenuButton tooltip={imported ? 'Analyze folder' : 'Run analysis'} disabled={busy} onClick={() => headerBridge.current?.run()} data-testid="nav-run" className="cg-nav__run">
          {imported ? <FolderSync /> : <Play />}
          <span>{imported ? 'Analyze folder' : 'Run analysis'}</span>
        </SidebarMenuButton>
      </SidebarMenuItem>
      {needsPackages && (
        <SidebarMenuItem>
          <SidebarMenuButton tooltip="Re-analyze with packages" disabled={busy} onClick={() => void s.refresh(null, { reanalyze: true })} data-testid="nav-reanalyze">
            <PackageCheck />
            <span>Re-analyze with packages</span>
          </SidebarMenuButton>
        </SidebarMenuItem>
      )}
      {snap.capabilities.reset && (
        <SidebarMenuItem>
          <SidebarMenuButton tooltip="Reset exercise" disabled={busy} onClick={() => void s.resetSample()} data-testid="nav-reset">
            <RotateCcw />
            <span>Reset exercise</span>
          </SidebarMenuButton>
        </SidebarMenuItem>
      )}
      <SidebarMenuItem>
        <SidebarMenuButton tooltip="Export PNG" onClick={() => void canvasBridge.current?.exportPng()} data-testid="nav-export">
          <Download />
          <span>Export PNG</span>
        </SidebarMenuButton>
      </SidebarMenuItem>
      <SidebarMenuItem>
        <SidebarMenuButton tooltip="Settings" onClick={s.openSettings} data-testid="nav-settings">
          <Settings />
          <span>Settings</span>
        </SidebarMenuButton>
      </SidebarMenuItem>
      <SidebarMenuItem>
        <SidebarMenuButton tooltip="Close project" onClick={s.closeProject} data-testid="nav-close">
          <LogOut />
          <span>Close project</span>
        </SidebarMenuButton>
      </SidebarMenuItem>
    </SidebarMenu>
  );
}

export function AppSidebar(props: ComponentProps<typeof Sidebar>) {
  const snap = useStore((s) => s.snapshot);
  const idx = useStore((s) => s.idx);
  const anchor = useRef<HTMLDivElement>(null);
  // The floating panel is rendered as glass by the WebGL backdrop.
  useGlassPane(anchor, { radius: 12, strength: 1, closest: '[data-slot="sidebar-inner"]' }, !!snap && !!idx);
  if (!snap || !idx) return null;
  return (
    <Sidebar collapsible="icon" variant="floating" aria-label="Workspace navigation" className="cg-nav" {...props}>
      <SidebarHeader ref={anchor}>
        <ProjectSwitcher />
      </SidebarHeader>
      <SidebarContent className="cg-scroll-fade">
        <ArchitectureTree />
        <AiModes />
      </SidebarContent>
      <SidebarFooter>
        <SidebarGroupLabel>Project</SidebarGroupLabel>
        <ProjectActions />
      </SidebarFooter>
      <SidebarRail />
    </Sidebar>
  );
}
