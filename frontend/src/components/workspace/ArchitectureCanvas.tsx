// The architectural canvas. Structure comes from graph/layout.ts (one level at
// a time, progressively disclosed); positions come from state/positions.ts
// (automatic on first appearance, manual once dragged, persisted per project
// and view). Dragging updates positions live and commits on drop; nothing else
// moves a node. The camera only moves on explicit requests (navigation, fit,
// reset, auto-arrange), never on selection, chat or build updates.
import { useCallback, useEffect, useMemo, useRef, useState, type KeyboardEvent } from 'react';
import { StageSwitch } from './FlowView';
import { Background, BackgroundVariant, ReactFlow, ReactFlowProvider, useReactFlow, type NodeChangeset, type Viewport } from '@xyflow/react';
import { CornerLeftUp, Focus, LayoutGrid, Maximize, Minus, Plus, ShieldCheck, Undo2, X } from 'lucide-react';
import { SecurityLegend } from './SecurityPanel';
import { SegPill, travel } from '@/components/motion';
import { computeConflicts } from '@/graph/conflicts';
import { EdgePulseContext, edgeTypes, type PulseTone } from '@/graph/edges';
import { buildLevel, frameBox, representative, scopeKey, toFlow, type CgEdge, type CgNode, type CgNodeData, type EdgeMode, type Level } from '@/graph/layout';
import { labelOf, spanText, trail } from '@/graph/model';
import { bounds, type P } from '@/graph/pack';
import { downloadDataUrl, exportGraphPng } from '@/lib/exportPng';
import { cls, prefersReducedMotion } from '@/lib/motion';
import { neighborhood } from '@/state/focusPolicy';
import { computePositions, useLayout } from '@/state/positions';
import { scopeNode, useActiveBuild, useStore, type LegendFocus } from '@/state/store';
import { CanvasActionBar } from './ActionBar';
import { ArchitectureNode, FrameNode, drill } from './ArchitectureNode';
import { ConflictDetailsPopover } from './ConflictDetailsPopover';
import { DiagnosticsLegend } from './DiagnosticsLegend';
import { ConflictIndicator } from './ui';

const nodeTypes = { cgNode: ArchitectureNode, cgFrame: FrameNode };
const PAD = { top: 64, right: 28, bottom: 56, left: 28 };
const READABLE = 0.62;
/**
 * Camera glides for navigation (drill-down and up, cited lines, Trace conflict). They move
 * the viewport only; node positions live in state/positions.ts and are never touched here.
 * 320 ms: the acceptance suite reads the viewport ~300 ms after a navigation and expects
 * the camera to be at rest, so a longer glide would leave it mid-flight.
 */
const GLIDE_MS = 320;
const glide = (duration: number) => ({ duration, ease: travel, interpolate: 'smooth' as const });

export interface CanvasBridge {
  exportPng(): Promise<{ dataUrl: string; fileName: string } | null>;
}
export const canvasBridge: { current: CanvasBridge | null } = { current: null };

const FOCUS: Record<LegendFocus, (d: CgNodeData) => boolean> = {
  direct: (d) => d.conflict?.kind === 'direct',
  contains: (d) => d.conflict?.kind === 'contains',
  affected: (d) => d.conflict?.kind === 'affected',
  suspected: (d) => !!d.conflict?.suspected,
  failed: (d) => d.validation === 'failed',
  unchecked: (d) => d.validation === 'unchecked' && d.role !== 'statement',
};

export function ArchitectureBreadcrumbs() {
  const idx = useStore((s) => s.idx);
  const scope = useStore((s) => s.scope);
  const selection = useStore((s) => s.selection.nodeId);
  const conflicts = useStore((s) => s.conflicts);
  const goTo = useStore((s) => s.goTo);
  const drillFolder = useStore((s) => s.drillFolder);
  const openConflict = useStore((s) => s.openConflict);
  if (!idx) return null;
  const sel = selection ? idx.byId.get(selection) : null;
  const leaf = sel && sel.kind === 'statement' && scope.level === 'function' ? sel.id : scopeNode(scope);
  const crumbs: { key: string; label: string; onClick?: () => void; conflict?: ReturnType<typeof conflicts.get>; test: string }[] = [];
  for (const n of trail(idx, leaf)) {
    crumbs.push({ key: n.id, label: n.kind === 'statement' ? `Line ${n.span?.startLine}` : n.label, onClick: () => goTo(n.id), conflict: conflicts.get(n.id), test: `crumb-${n.kind}` });
    if (n.kind === 'feature' && scope.level !== 'application') {
      const folder = scope.level === 'feature' ? scope.folder : undefined;
      if (folder) crumbs.push({ key: `folder:${folder}`, label: folder.split('/').pop() ?? folder, onClick: () => drillFolder(n.id, folder), test: 'crumb-folder' });
    }
  }
  return (
    <nav className="cg-crumbs" aria-label="Architecture level" data-testid="breadcrumbs">
      <ol>
        {crumbs.map((c, i) => {
          const last = i === crumbs.length - 1;
          return (
            <li key={c.key}>
              {last ? (
                <span aria-current="page" className="cg-crumbs__here">
                  {c.label}
                </span>
              ) : (
                <button type="button" className="cg-crumbs__btn" onClick={c.onClick} data-testid={c.test}>
                  {c.label}
                </button>
              )}
              {c.conflict?.kind && c.conflict.kind !== 'affected' && <ConflictIndicator conflict={c.conflict} size="sm" onOpen={() => openConflict(c.key)} testId="crumb-conflict" />}
            </li>
          );
        })}
      </ol>
    </nav>
  );
}

function Toolbar({ level, onFit, onArrange, onReset, hasManual }: { level: Level; onFit: () => void; onArrange: () => void; onReset: () => void; hasManual: boolean }) {
  const rf = useReactFlow<CgNode, CgEdge>();
  const scope = useStore((s) => s.scope);
  const back = useStore((s) => s.back);
  const edgeMode = useStore((s) => s.edgeMode);
  const setEdgeMode = useStore((s) => s.setEdgeMode);
  const build = useActiveBuild();
  const patchView = useStore((s) => s.patchView);
  const setPatchView = useStore((s) => s.setPatchView);
  const guided = useStore((s) => s.interaction === 'guided');
  const impact = useStore((s) => s.impact);
  const focusScope = useStore((s) => s.focusScope);
  const setFocusScope = useStore((s) => s.setFocusScope);
  const security = useStore((s) => s.securityOverlay);
  const setSecurity = useStore((s) => s.setSecurityOverlay);
  const d = prefersReducedMotion() ? 0 : 180;
  const predictionPending = !!build?.preview?.prediction && !build.prediction && guided;
  const modes: { id: EdgeMode; label: string; title: string }[] = [
    { id: 'architecture', label: 'Architecture', title: 'Hierarchy and dependencies between components at this level' },
    { id: 'dependencies', label: 'Dependencies', title: 'Also show callers and dependencies outside this level' },
    { id: 'impact', label: 'Impact', title: impact ? 'Only relationships on the traced conflict paths' : 'Trace a conflict to see its impact paths' },
  ];
  return (
    <div className="cg-toolbar glass-hud" role="toolbar" aria-label="Canvas controls">
      <StageSwitch />
      {build && (build.options.length > 0 || build.preview) && build.status !== 'integrated' && build.status !== 'rejected' && (
        <div className="cg-seg cg-seg--sm has-pill" role="group" aria-label="Graph version" data-testid="view-toggle">
          <button type="button" aria-pressed={patchView === 'current'} onClick={() => setPatchView('current')} title="The committed graph">
            <SegPill group="patch-view" active={patchView === 'current'} />
            Current
          </button>
          <button type="button" aria-pressed={patchView === 'proposed'} disabled={!build.selectedOptionId || !build.options.length} onClick={() => setPatchView('proposed')} data-testid="view-proposed" title="Predicted changes of the selected option (not generated)">
            <SegPill group="patch-view" active={patchView === 'proposed'} />
            Proposed
          </button>
          <button type="button" aria-pressed={patchView === 'candidate'} disabled={!build.preview || predictionPending} title={predictionPending ? 'Submit your prediction to see the measured graph' : 'Changes measured from the validated candidate (not integrated)'} onClick={() => setPatchView('candidate')} data-testid="view-candidate">
            <SegPill group="patch-view" active={patchView === 'candidate'} />
            Candidate
          </button>
        </div>
      )}
      <div className="cg-seg cg-seg--sm has-pill" role="group" aria-label="Relationships" data-testid="edge-mode">
        {modes.map((m) => (
          <button key={m.id} type="button" aria-pressed={edgeMode === m.id} title={m.title} disabled={m.id === 'impact' && !impact && edgeMode !== 'impact'} onClick={() => setEdgeMode(m.id)} data-testid={`edges-${m.id}`}>
            <SegPill group="edge-mode" active={edgeMode === m.id} />
            {m.label}
          </button>
        ))}
      </div>
      <button
        type="button"
        className={cls('cg-tool cg-focus', focusScope === 'neighborhood' && 'is-on')}
        aria-pressed={focusScope === 'neighborhood'}
        onClick={() => setFocusScope(focusScope === 'all' ? 'neighborhood' : 'all')}
        title={focusScope === 'all' ? 'Focus: All. Spotlight the selection and its direct dependencies (F)' : 'Focus: Active module. Show every component again (F)'}
        data-testid="focus-scope"
      >
        <Focus size={13} aria-hidden="true" />
        Focus<span className="cg-focus__value">{focusScope === 'all' ? 'All' : 'Module'}</span>
      </button>
      <button type="button" className={cls('cg-tool', security && 'is-on')} aria-pressed={security} onClick={() => setSecurity(!security)} title={security ? 'Hide access rules' : 'Show which routes have access rules, rolled up to modules and features'} data-testid="security-overlay">
        <ShieldCheck size={13} aria-hidden="true" />
        Security
      </button>
      {impact && (
        <button type="button" className="cg-tool is-trace" onClick={() => useStore.getState().clearTrace()} title="Stop highlighting the traced conflict paths" data-testid="clear-trace">
          <X size={13} /> Clear trace
        </button>
      )}
      <span className="cg-toolbar__sep" aria-hidden="true" />
      <button type="button" className="cg-icon-btn" onClick={onArrange} aria-label="Auto-arrange graph" title="Auto-arrange graph (recomputes every position at this level)" data-testid="auto-arrange">
        <LayoutGrid size={15} />
      </button>
      <button type="button" className="cg-icon-btn" onClick={onReset} disabled={!hasManual} aria-label="Reset manual layout" title={hasManual ? 'Reset manual layout (moved nodes return to their automatic positions)' : 'No manually moved nodes at this level'} data-testid="reset-layout">
        <Undo2 size={15} />
      </button>
      <button type="button" className="cg-icon-btn" onClick={onFit} aria-label="Fit graph to viewport" title="Fit graph to viewport" data-testid="fit-view">
        <Maximize size={14} />
      </button>
      <button type="button" className="cg-icon-btn" onClick={() => void rf.zoomOut({ duration: d })} aria-label="Zoom out" title="Zoom out" data-testid="zoom-out">
        <Minus size={15} />
      </button>
      <button type="button" className="cg-icon-btn" onClick={() => void rf.zoomIn({ duration: d })} aria-label="Zoom in" title="Zoom in" data-testid="zoom-in">
        <Plus size={15} />
      </button>
      {scope.level !== 'application' && (
        <>
          <span className="cg-toolbar__sep" aria-hidden="true" />
          <button type="button" className="cg-icon-btn" onClick={back} aria-label="Up one level" title="Up one level (Esc)" data-testid="level-up">
            <CornerLeftUp size={15} />
          </button>
        </>
      )}
      {level.hidden > 0 && <span className="cg-toolbar__note">{level.hidden} more not shown</span>}
    </div>
  );
}

function Inner() {
  const rf = useReactFlow<CgNode, CgEdge>();
  const containerRef = useRef<HTMLDivElement>(null);
  const memory = useRef(new Map<string, Viewport>());
  const idx = useStore((s) => s.idx);
  const snapshot = useStore((s) => s.snapshot);
  const conflicts = useStore((s) => s.conflicts);
  const scope = useStore((s) => s.scope);
  const selection = useStore((s) => s.selection);
  const edgeMode = useStore((s) => s.edgeMode);
  const reveal = useStore((s) => s.reveal);
  const impact = useStore((s) => s.impact);
  const build = useActiveBuild();
  const patchView = useStore((s) => s.patchView);
  const learningTrace = useStore((s) => s.learningTrace);
  const camera = useStore((s) => s.camera);
  const legendFocus = useStore((s) => s.legendFocus);
  const focusScope = useStore((s) => s.focusScope);
  const conflictTarget = useStore((s) => s.conflictTarget);
  const key = scopeKey(scope);
  const view = useLayout((s) => s.views[key]);
  const [drag, setDragState] = useState<Record<string, P>>({});
  // Mirrors `drag` so the drop can commit without side effects inside a state updater.
  const dragRef = useRef<Record<string, P>>({});
  const setDrag = useCallback((next: Record<string, P>) => {
    dragRef.current = next;
    setDragState(next);
  }, []);
  const dragStart = useRef<{ frame: P; members: Record<string, P> } | null>(null);

  const overlay = useMemo(() => {
    if (!build) return null;
    if (patchView === 'proposed') return build.options.find((o) => o.optionId === build.selectedOptionId)?.graphChanges ?? null;
    if (patchView === 'candidate') return build.preview?.actualGraphChanges ?? null;
    return null;
  }, [build, patchView]);
  const viewConflicts = useMemo(() => (idx && patchView === 'candidate' && build?.preview ? computeConflicts(idx, build.preview.candidateDiagnostics, build.preview.checks) : conflicts), [idx, patchView, build, conflicts]);

  const impactEdges = useMemo(() => {
    const edges: { fromId: string; toId: string }[] = [];
    const nodes: string[] = [];
    if (impact && idx) {
      for (const id of impact.diagnosticIds) {
        const d = idx.diagById.get(id);
        if (!d) continue;
        for (const p of d.impactPaths) {
          nodes.push(p.affectedNodeId);
          edges.push(...p.edges);
        }
        if (d.nodeId) nodes.push(d.nodeId);
        else if (d.moduleId) nodes.push(d.moduleId);
      }
    }
    if (learningTrace) for (const p of learningTrace) edges.push(...p.edges);
    return { edges, nodes };
  }, [impact, idx, learningTrace]);

  const pinned = useMemo(() => [selection.nodeId, ...impactEdges.nodes].filter(Boolean) as string[], [selection.nodeId, impactEdges]);

  // Highlighted edges pulse from the root finding toward its callers (Impact) or along measured Learning paths.
  const pulse = useMemo<{ tone: PulseTone; reverse: boolean } | null>(() => {
    if (impact && idx) return { tone: impact.diagnosticIds.some((id) => idx.diagById.get(id)?.severity === 'error') ? 'error' : 'warning', reverse: true };
    if (learningTrace?.length) return { tone: 'learning', reverse: false };
    return null;
  }, [impact, idx, learningTrace]);

  const level = useMemo<Level | null>(() => {
    if (!idx) return null;
    return buildLevel({ idx, scope, conflicts: viewConflicts, edgeMode, overlay, overlayKind: patchView === 'current' ? null : patchView, reveal: reveal[key] ?? 0, pinned, impactEdges: impactEdges.edges });
  }, [idx, scope, viewConflicts, edgeMode, overlay, patchView, reveal, key, pinned, impactEdges]);

  const computed = useMemo(() => (level ? computePositions(level, view) : { pos: {}, added: {} }), [level, view]);
  useEffect(() => {
    if (level && Object.keys(computed.added).length) useLayout.getState().commitAuto(level.key, computed.added);
  }, [computed, level]);
  useEffect(() => setDrag({}), [key, setDrag]);

  const positions = useMemo(() => ({ ...computed.pos, ...drag }), [computed.pos, drag]);

  const deco = useMemo(() => {
    if (!level || !idx) return null;
    const rep = (id: string | null | undefined) => (id ? representative(level, idx, id) : null);
    const hiEdges = new Set<string>();
    const hiNodes = new Set<string>();
    const want = new Set(impactEdges.edges.map((e) => `${e.fromId}->${e.toId}`));
    if (want.size) {
      for (const e of level.edges) {
        if (e.refs.some((r) => want.has(`${r.fromId}->${r.toId}`))) {
          hiEdges.add(`${e.source}->${e.target}`);
          hiNodes.add(e.source);
          hiNodes.add(e.target);
        }
      }
      for (const n of impactEdges.nodes) {
        const r = rep(n);
        if (r) hiNodes.add(r);
      }
    }
    const processing = new Set<string>();
    if (build && ['planning', 'generating', 'applying'].includes(build.status)) {
      const r = rep(build.moduleId);
      if (r) processing.add(r);
    }
    const selected = rep(selection.nodeId);
    // Focus Mode: the selected component and its 1-hop neighborhood stay crisp; the rest dims (positions untouched).
    const center = focusScope === 'neighborhood' && selected && selected !== level.frame?.id && level.items.some((i) => i.id === selected) ? selected : null;
    const spotlight = center ? neighborhood(level.edges.map((e) => ({ source: e.source, target: e.target, kind: e.data.kind })), center, level.frame?.id) : null;
    // Isolation: a Builder view keeps what changed and what it connects to; an open conflict keeps its causal chain.
    let context: Set<string> | null = null;
    if (patchView !== 'current') {
      const keep = new Set<string>();
      for (const i of level.items) if (i.data.change && i.data.change !== 'existing') keep.add(i.id);
      for (const e of level.edges)
        if (e.data.change && e.data.change !== 'existing') {
          keep.add(e.source);
          keep.add(e.target);
        }
      context = keep.size ? keep : null;
    } else if (conflictTarget && !hiNodes.size) {
      const c = viewConflicts.get(conflictTarget);
      if (c?.kind) {
        const ids = [conflictTarget];
        for (const dg of c.kind === 'affected' ? c.affectedBy : c.diagnostics) {
          if (dg.nodeId) ids.push(dg.nodeId);
          if (dg.moduleId) ids.push(dg.moduleId);
          for (const p of dg.impactPaths) {
            ids.push(p.affectedNodeId);
            for (const pe of p.edges) ids.push(pe.fromId, pe.toId);
          }
        }
        const keep = new Set(ids.map(rep).filter(Boolean) as string[]);
        context = keep.size > 1 ? keep : null;
      }
    }
    return { selected, highlightNodes: hiNodes, highlightEdges: hiEdges, processing, manual: new Set(Object.keys(view?.manual ?? {})), focus: legendFocus ? FOCUS[legendFocus] : null, spotlight, context };
  }, [level, idx, selection.nodeId, impactEdges, build, view, legendFocus, focusScope, patchView, conflictTarget, viewConflicts]);

  const flow = useMemo(() => {
    if (!level || !deco) return { nodes: [] as CgNode[], edges: [] as CgEdge[] };
    const f = toFlow(level, positions, deco);
    // React Flow forgets a node's measured handles whenever it receives the node without
    // `measured`, and the node's edges disappear until its next ResizeObserver pass (a
    // one-frame flicker on every drag step). Hand back what it measured while the size is
    // unchanged; a new or resized node is measured again.
    const nodes = f.nodes.map((n) => {
      const m = rf.getInternalNode(n.id)?.measured;
      return m && m.width === n.width && m.height === n.height ? { ...n, measured: m } : n;
    });
    return { nodes, edges: f.edges };
  }, [level, positions, deco, rf]);

  // ---------------------------------------------------------------- camera
  const fitReadable = useCallback(
    (duration: number, focusId?: string | null) => {
      const el = containerRef.current;
      if (!el || !level) return;
      const W = el.clientWidth;
      const H = el.clientHeight;
      const boxes = flow.nodes.map((n) => ({ x: n.position.x, y: n.position.y, w: n.width ?? 200, h: n.height ?? 60 }));
      if (!boxes.length || !W || !H) return;
      const b = bounds(boxes);
      const aw = W - PAD.left - PAD.right;
      const ah = H - PAD.top - PAD.bottom;
      let zoom = Math.min(aw / b.w, ah / b.h, 1);
      let cx = b.x + b.w / 2;
      let cy = b.y + b.h / 2;
      if (zoom < READABLE) {
        // Too large to read in one screen: keep labels readable and start at what matters.
        zoom = READABLE;
        const target = (focusId && flow.nodes.find((n) => n.id === focusId)) || flow.nodes.find((n) => n.type === 'cgNode' && n.data.conflict?.kind && n.data.conflict.kind !== 'affected') || null;
        if (target) {
          cx = Math.min(Math.max(target.position.x + (target.width ?? 0) / 2, b.x + aw / 2 / zoom), b.x + b.w - aw / 2 / zoom);
          cy = Math.min(Math.max(target.position.y + (target.height ?? 0) / 2, b.y + ah / 2 / zoom), b.y + b.h - ah / 2 / zoom);
        } else {
          cx = b.x + aw / 2 / zoom;
          cy = b.y + ah / 2 / zoom;
        }
      }
      void rf.setViewport({ x: PAD.left + aw / 2 - cx * zoom, y: PAD.top + ah / 2 - cy * zoom, zoom }, glide(duration));
    },
    [flow.nodes, level, rf],
  );

  const handled = useRef(-1);
  useEffect(() => {
    if (!level || camera.token === handled.current || !flow.nodes.length) return;
    const duration = prefersReducedMotion() ? 0 : GLIDE_MS;
    const id = requestAnimationFrame(() => {
      handled.current = camera.token;
      if (camera.kind === 'restore' && memory.current.has(level.key)) {
        void rf.setViewport(memory.current.get(level.key)!, glide(duration));
        return;
      }
      if (camera.kind === 'focus' && camera.nodeId) {
        const r = idx ? representative(level, idx, camera.nodeId) : null;
        const n = r ? flow.nodes.find((x) => x.id === r) : null;
        if (n && memory.current.has(level.key)) {
          void rf.setCenter(n.position.x + (n.width ?? 0) / 2, n.position.y + (n.height ?? 0) / 2, { zoom: Math.max(rf.getZoom(), 0.8), ...glide(duration) });
          return;
        }
        return fitReadable(duration, r);
      }
      fitReadable(duration, camera.kind === 'reset' ? null : deco?.selected);
    });
    return () => cancelAnimationFrame(id);
    // Runs for a new camera request (and once the new level has nodes), never for unrelated updates.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [camera.token, level?.key, flow.nodes.length > 0]);

  // When the canvas narrows (the inspector dock opens beside it), pan just enough to keep the selection on screen.
  // Only on a shrink: selection alone never moves the camera, and nothing moves when the canvas widens.
  const keepVisible = useRef<{ nodes: CgNode[]; selected: string | null }>({ nodes: [], selected: null });
  keepVisible.current = { nodes: flow.nodes, selected: deco?.selected ?? null };
  useEffect(() => {
    const el = containerRef.current;
    if (!el || typeof ResizeObserver === 'undefined') return;
    let prev = el.clientWidth;
    const ro = new ResizeObserver(() => {
      const w = el.clientWidth;
      const shrunk = w < prev - 1;
      prev = w;
      const { nodes, selected } = keepVisible.current;
      const n = shrunk && selected ? nodes.find((x) => x.id === selected) : null;
      if (!n) return;
      const vp = rf.getViewport();
      const left = n.position.x * vp.zoom + vp.x;
      const right = left + (n.width ?? 0) * vp.zoom;
      const margin = 24;
      if (right - left > w - margin * 2) return;
      const dx = right > w - margin ? w - margin - right : left < margin ? margin - left : 0;
      if (Math.abs(dx) >= 1) void rf.setViewport({ x: vp.x + dx, y: vp.y, zoom: vp.zoom }, glide(prefersReducedMotion() ? 0 : GLIDE_MS));
    });
    ro.observe(el);
    return () => ro.disconnect();
  }, [rf]);

  // F toggles Focus Mode, like the toolbar pill. Ignored while typing or with a modifier.
  useEffect(() => {
    const onKey = (e: globalThis.KeyboardEvent) => {
      if (e.key !== 'f' && e.key !== 'F') return;
      if (e.ctrlKey || e.metaKey || e.altKey || e.defaultPrevented) return;
      const t = e.target as HTMLElement | null;
      if (t?.closest('input, textarea, select, [contenteditable="true"]')) return;
      e.preventDefault();
      const s = useStore.getState();
      s.setFocusScope(s.focusScope === 'all' ? 'neighborhood' : 'all');
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);

  const onMoveEnd = useCallback((_: unknown, vp: Viewport) => level && memory.current.set(level.key, vp), [level]);

  // Switching to Dependencies is an explicit request that can add callers and callees outside the view:
  // bring them in only if some node is off screen; otherwise the camera stays where the user left it.
  const latest = useRef({ flow, fitReadable });
  useEffect(() => {
    latest.current = { flow, fitReadable };
  });
  const modeSeen = useRef(edgeMode);
  useEffect(() => {
    if (modeSeen.current === edgeMode) return;
    modeSeen.current = edgeMode;
    if (edgeMode !== 'dependencies') return;
    // Runs once the new nodes have positions (they are committed right after the first render).
    const id = setTimeout(() => {
      const el = containerRef.current;
      if (!el) return;
      const vp = rf.getViewport();
      const off = latest.current.flow.nodes.some((n) => {
        const x = n.position.x * vp.zoom + vp.x;
        const y = n.position.y * vp.zoom + vp.y;
        return x < 0 || y < 0 || x + (n.width ?? 0) * vp.zoom > el.clientWidth || y + (n.height ?? 0) * vp.zoom > el.clientHeight;
      });
      if (off) latest.current.fitReadable(prefersReducedMotion() ? 0 : 260);
    }, 60);
    return () => clearTimeout(id);
  }, [edgeMode, rf]);

  // ------------------------------------------------------------------ drag
  const onNodesChange = useCallback(
    (changes: NodeChangeset<CgNode>) => {
      if (!level) return;
      const next: Record<string, P> = {};
      for (const ch of changes.getByType('position')) {
        if (!ch.position) continue;
        if (level.frame && ch.id === level.frame.id) {
          const start = dragStart.current;
          if (!start) continue;
          const dx = ch.position.x - start.frame.x;
          const dy = ch.position.y - start.frame.y;
          for (const [id, p] of Object.entries(start.members)) next[id] = { x: p.x + dx, y: p.y + dy };
        } else next[ch.id] = ch.position;
      }
      if (Object.keys(next).length) setDrag({ ...dragRef.current, ...next });
    },
    [level, setDrag],
  );
  const onNodeDragStart = useCallback(
    (_: unknown, node: CgNode) => {
      if (!level?.frame || node.id !== level.frame.id) return;
      const fb = frameBox(level, positions);
      if (!fb) return;
      const members: Record<string, P> = {};
      for (const i of level.items) if (i.frame === level.frame.id && positions[i.id]) members[i.id] = positions[i.id];
      dragStart.current = { frame: { x: fb.x, y: fb.y }, members };
    },
    [level, positions],
  );
  const onNodeDragStop = useCallback(() => {
    dragStart.current = null;
    const moved = dragRef.current;
    // Commit first, then drop the live overlay: both land in one render, so nothing jumps.
    if (level && Object.keys(moved).length) useLayout.getState().setManual(level.key, moved);
    setDrag({});
  }, [level, setDrag]);

  const arrange = useCallback(() => {
    if (!level) return;
    useLayout.getState().autoArrange(level);
    memory.current.delete(level.key);
    useStore.getState().requestCamera('reset');
  }, [level]);
  const resetManual = useCallback(() => {
    if (!level) return;
    useLayout.getState().resetManual(level.key);
  }, [level]);

  const real = (id: string) => (id.startsWith('frame:') ? id.slice(6) : id);
  const onKeyDown = useCallback(
    (e: KeyboardEvent<HTMLDivElement>) => {
      const el = (document.activeElement as HTMLElement | null)?.closest('.react-flow__node');
      const id = el?.getAttribute('data-id');
      if (!id || !level) return;
      const s = useStore.getState();
      const item = level.items.find((i) => i.id === id);
      const ref = real(id);
      if (e.key === 'Enter') {
        e.preventDefault();
        if (item) drill(item.id, item.data);
        else if (s.idx?.byId.has(ref)) s.selectNode(ref, { openSource: true });
      } else if (e.key === ' ') {
        e.preventDefault();
        if (s.idx?.byId.has(ref)) s.selectNode(ref);
      } else if (e.key === '?' || (e.key === '/' && e.shiftKey)) {
        e.preventDefault();
        if (s.conflicts.get(ref)?.kind) s.openConflict(ref);
      }
    },
    [level],
  );

  useEffect(() => {
    canvasBridge.current = {
      async exportPng() {
        const s = useStore.getState();
        const el = containerRef.current?.querySelector<HTMLElement>('.react-flow__viewport');
        if (!el || !s.snapshot || !s.idx) return null;
        const crumbs = trail(s.idx, scopeNode(s.scope)).map((n) => n.label);
        if (s.scope.level === 'feature' && s.scope.folder) crumbs.push(s.scope.folder.split('/').pop() ?? s.scope.folder);
        const d = s.selection.issueId ? s.idx.diagById.get(s.selection.issueId) : null;
        const v = s.patchView === 'current' ? 'Current' : s.patchView === 'proposed' ? 'Proposed' : 'Candidate';
        const fileName = `${s.snapshot.displayName}-${s.snapshot.revision}-${crumbs.at(-1)}-${v}.png`.replace(/[^\w.-]+/g, '_');
        const out = await exportGraphPng(el, rf.getNodes(), {
          project: s.snapshot.displayName,
          revision: s.snapshot.revision,
          scope: crumbs.join(' / '),
          view: v,
          viewNote: v === 'Current' ? 'Committed graph' : v === 'Proposed' ? 'Predicted changes, not generated' : 'Measured from candidate validation, not integrated',
          dataSource: s.client.kind === 'example' ? 'Example data' : 'Live analysis',
          selectedDiagnostic: d ? `${d.severity === 'error' ? 'Error' : 'Warning'} · ${d.message} · ${spanText(d.span)}` : null,
          fileName,
        });
        downloadDataUrl(out.dataUrl, fileName);
        return { dataUrl: out.dataUrl, fileName };
      },
    };
    return () => {
      canvasBridge.current = null;
    };
  }, [rf]);

  if (!snapshot || !idx || !level) return null;
  const hasManual = Object.keys(view?.manual ?? {}).length > 0;
  return (
    <div ref={containerRef} className={cls('cg-canvas', patchView !== 'current' && 'is-overlay')} onKeyDown={onKeyDown} data-scope={key} data-view={patchView} data-edge-mode={edgeMode} data-pulse={pulse?.tone} tabIndex={-1} aria-label="Architectural canvas">
      <EdgePulseContext.Provider value={pulse}>
        <ReactFlow
          nodes={flow.nodes}
          edges={flow.edges}
          nodeTypes={nodeTypes}
          edgeTypes={edgeTypes}
          forceColorMode="dark"
          onNodesChange={onNodesChange}
          onNodeDragStart={onNodeDragStart}
          onNodeDragStop={onNodeDragStop}
          onNodeClick={(_, n) => {
            const s = useStore.getState();
            const ref = real(n.id);
            if (n.data.role === 'more') return drill(n.id, n.data);
            if (!s.idx?.byId.has(ref) || n.id.startsWith('frame:')) return;
            s.selectNode(ref, { openSource: s.idx.byId.get(ref)?.kind === 'statement' });
          }}
          onNodeDoubleClick={(_, n) => {
            if (!n.id.startsWith('frame:')) drill(n.id, n.data);
          }}
          onPaneClick={() => useStore.getState().openConflict(null)}
          onMoveEnd={onMoveEnd}
          zoomOnDoubleClick={false}
          nodesDraggable
          nodeDragThreshold={4}
          selectNodesOnDrag={false}
          nodesConnectable={false}
          elementsSelectable
          nodesFocusable
          edgesFocusable={false}
          minZoom={0.15}
          maxZoom={2}
          proOptions={{ hideAttribution: true }}
          aria-label={`Architecture, ${scope.level} level`}
        >
          <Background variant={BackgroundVariant.Dots} gap={24} size={1} color="var(--cg-grid)" />
        </ReactFlow>
      </EdgePulseContext.Provider>
      <div className="cg-canvas__top">
        <ArchitectureBreadcrumbs />
        <Toolbar level={level} onFit={() => fitReadable(prefersReducedMotion() ? 0 : 260)} onArrange={arrange} onReset={resetManual} hasManual={hasManual} />
      </div>
      <div className="cg-canvas__bottom">
        <DiagnosticsLegend level={level} />
        <SecurityLegend />
        {patchView !== 'current' && (
          <div className="cg-viewlabel glass-hud is-overlay" data-testid="view-label">
            <strong>{patchView === 'proposed' ? 'Proposed' : 'Candidate'}</strong>
            <span>{patchView === 'proposed' ? 'predicted, not generated' : 'measured from validation, not integrated'}</span>
            {learningTrace && <span className="cg-viewlabel__trace">tracing {learningTrace.length} path{learningTrace.length === 1 ? '' : 's'}</span>}
          </div>
        )}
        {patchView === 'current' && (
          <div className="cg-viewlabel glass-hud" data-testid="view-label">
            <span>
              {scope.level === 'application' ? 'Application' : scope.level === 'feature' ? (scope.folder ? 'Folder' : 'Feature') : scope.level === 'module' ? 'Module' : 'Function'} · {scope.level === 'feature' && scope.folder ? scope.folder : labelOf(idx, scopeNode(scope))}
            </span>
            {hasManual && <span className="cg-viewlabel__manual">manual layout</span>}
            {deco?.spotlight && (
              <span className="cg-viewlabel__focus" data-testid="focus-count">
                focus · {deco.spotlight.size} of {level.items.length}
              </span>
            )}
          </div>
        )}
        <CanvasActionBar />
      </div>
      <ConflictDetailsPopover containerRef={containerRef} anchor={positions} />
    </div>
  );
}

export function ArchitectureCanvas() {
  return (
    <ReactFlowProvider>
      <Inner />
    </ReactFlowProvider>
  );
}
