// The architectural flow canvas: the product's main interface. React Flow owns
// pan, zoom and edge highlighting; Dagre (graph/layout.ts) positions one level.
// Wheel zoom only magnifies. Drilling into a component (double-click, the
// expand control or Enter) changes the level and the breadcrumb.
import { useCallback, useEffect, useMemo, useRef, type KeyboardEvent } from 'react';
import { BaseEdge, Background, BackgroundVariant, EdgeLabelRenderer, ReactFlow, ReactFlowProvider, useReactFlow, type EdgeProps, type Viewport } from '@xyflow/react';
import { ArrowUpLeft, Expand, Minus, Network, Plus, RotateCcw } from 'lucide-react';
import { computeConflicts } from '@/graph/conflicts';
import { buildView, type CgEdge, type CgNode, type Scope } from '@/graph/layout';
import { labelOf, spanText, trail } from '@/graph/model';
import { downloadDataUrl, exportGraphPng } from '@/lib/exportPng';
import { cls, prefersReducedMotion } from '@/lib/motion';
import { scopeNode, useActiveBuild, useStore } from '@/state/store';
import { ArchitectureNode, FrameNode } from './ArchitectureNode';
import { ConflictDetailsPopover } from './ConflictDetailsPopover';
import { ConflictIndicator } from './ui';

/** Feature-to-feature dependency at application level: an arc between siblings, below them. */
function ArcEdge({ id, sourceX, sourceY, targetX, targetY, style, markerEnd, label, labelStyle }: EdgeProps<CgEdge>) {
  const dip = 70 + Math.min(Math.abs(targetX - sourceX) * 0.18, 90);
  const midX = (sourceX + targetX) / 2;
  const path = `M ${sourceX} ${sourceY} C ${sourceX} ${sourceY + dip}, ${targetX} ${targetY + dip}, ${targetX} ${targetY}`;
  const ly = Math.max(sourceY, targetY) + dip * 0.75;
  return (
    <>
      <BaseEdge id={id} path={path} style={style} markerEnd={markerEnd} />
      {label && (
        <EdgeLabelRenderer>
          <div className="cg-edge-label" style={{ transform: `translate(-50%, -50%) translate(${midX}px, ${ly}px)`, ...(labelStyle as object) }}>
            {label}
          </div>
        </EdgeLabelRenderer>
      )}
    </>
  );
}

const nodeTypes = { cgNode: ArchitectureNode, cgFrame: FrameNode };
const edgeTypes = { arc: ArcEdge };
const keyOf = (s: Scope) => `${s.level}:${scopeNode(s)}`;

export interface CanvasBridge {
  exportPng(): Promise<{ dataUrl: string; fileName: string } | null>;
}
export const canvasBridge: { current: CanvasBridge | null } = { current: null };

export function ArchitectureBreadcrumbs() {
  const idx = useStore((s) => s.idx);
  const scope = useStore((s) => s.scope);
  const selection = useStore((s) => s.selection.nodeId);
  const conflicts = useStore((s) => s.conflicts);
  const goTo = useStore((s) => s.goTo);
  const openConflict = useStore((s) => s.openConflict);
  if (!idx) return null;
  const sel = selection ? idx.byId.get(selection) : null;
  const leaf = sel && sel.kind === 'statement' ? sel.id : scopeNode(scope);
  const crumbs = trail(idx, leaf);
  return (
    <nav className="cg-crumbs" aria-label="Architecture level" data-testid="breadcrumbs">
      <ol>
        {crumbs.map((n, i) => {
          const last = i === crumbs.length - 1;
          const c = conflicts.get(n.id);
          return (
            <li key={n.id}>
              {last ? (
                <span aria-current="page" className="cg-crumbs__here">
                  {n.kind === 'statement' ? `Line ${n.span?.startLine}` : n.label}
                </span>
              ) : (
                <button type="button" className="cg-crumbs__btn" onClick={() => goTo(n.id)} data-testid={`crumb-${n.kind}`}>
                  {n.label}
                </button>
              )}
              {c?.kind && c.kind !== 'affected' && <ConflictIndicator conflict={c} size="sm" onOpen={() => openConflict(n.id)} testId="crumb-conflict" />}
            </li>
          );
        })}
      </ol>
    </nav>
  );
}

function Toolbar() {
  const rf = useReactFlow<CgNode>();
  const scope = useStore((s) => s.scope);
  const back = useStore((s) => s.back);
  const showNeighbors = useStore((s) => s.showNeighbors);
  const toggleNeighbors = useStore((s) => s.toggleNeighbors);
  const build = useActiveBuild();
  const patchView = useStore((s) => s.patchView);
  const setPatchView = useStore((s) => s.setPatchView);
  const guided = useStore((s) => s.interaction === 'guided');
  const impact = useStore((s) => s.impact);
  const clearTrace = useStore((s) => s.clearTrace);
  const d = prefersReducedMotion() ? 0 : 250;
  const predictionPending = !!build?.preview?.prediction && !build.prediction && guided;
  return (
    <div className="cg-toolbar" role="toolbar" aria-label="Canvas controls">
      {build && (build.options.length > 0 || build.preview) && build.status !== 'integrated' && build.status !== 'rejected' && (
        <div className="cg-seg" role="group" aria-label="Graph view" data-testid="view-toggle">
          <button type="button" aria-pressed={patchView === 'current'} onClick={() => setPatchView('current')}>
            Current
          </button>
          <button type="button" aria-pressed={patchView === 'proposed'} disabled={!build.selectedOptionId || !build.options.length} onClick={() => setPatchView('proposed')} data-testid="view-proposed">
            Proposed
          </button>
          <button type="button" aria-pressed={patchView === 'candidate'} disabled={!build.preview || predictionPending} title={predictionPending ? 'Submit your prediction to see the measured graph' : undefined} onClick={() => setPatchView('candidate')} data-testid="view-candidate">
            Candidate
          </button>
        </div>
      )}
      {impact && (
        <button type="button" className="cg-tool is-on" onClick={clearTrace} data-testid="clear-trace">
          Tracing impact · clear
        </button>
      )}
      {(scope.level === 'feature' || scope.level === 'module') && (
        <button type="button" className={cls('cg-tool', showNeighbors && 'is-on')} aria-pressed={showNeighbors} onClick={toggleNeighbors} title="Show callers and dependencies outside this level" data-testid="toggle-neighbors">
          <Network size={14} /> Dependencies
        </button>
      )}
      {scope.level !== 'application' && (
        <button type="button" className="cg-icon-btn" onClick={back} aria-label="Up one level" title="Up one level (Esc)" data-testid="level-up">
          <ArrowUpLeft size={15} />
        </button>
      )}
      <button type="button" className="cg-icon-btn" onClick={() => void rf.zoomIn({ duration: d })} aria-label="Zoom in" title="Zoom in">
        <Plus size={15} />
      </button>
      <button type="button" className="cg-icon-btn" onClick={() => void rf.zoomOut({ duration: d })} aria-label="Zoom out" title="Zoom out">
        <Minus size={15} />
      </button>
      <button type="button" className="cg-icon-btn" onClick={() => void rf.fitView({ padding: 0.18, duration: d, maxZoom: 1.1 })} aria-label="Zoom to fit" title="Zoom to fit" data-testid="fit-view">
        <Expand size={15} />
      </button>
      <button type="button" className="cg-icon-btn" onClick={() => useStore.getState().requestCamera('reset')} aria-label="Reset view" title="Reset view" data-testid="reset-view">
        <RotateCcw size={15} />
      </button>
    </div>
  );
}

function Legend() {
  const patchView = useStore((s) => s.patchView);
  return (
    <div className="cg-legend" aria-label="Legend">
      <span className="cg-legend__q cg-q--direct cg-q--error">?</span> Detected here
      <span className="cg-legend__q cg-q--contains cg-q--error">?</span> Inside
      <span className="cg-legend__q cg-q--affected cg-q--warning">?</span> Potentially affected
      <span className="cg-legend__q is-suspected cg-q--direct cg-q--warning">?</span> Suspected cause
      <span className="cg-legend__sw is-failed" /> Test failed
      <span className="cg-legend__sw is-unchecked" /> Unchecked
      {patchView !== 'current' && (
        <>
          <span className="cg-legend__sw is-added" /> Proposed new
          <span className="cg-legend__sw is-modified" /> Modified
          <span className="cg-legend__sw is-removed" /> Proposed removal
        </>
      )}
    </div>
  );
}

function Inner() {
  const rf = useReactFlow<CgNode>();
  const containerRef = useRef<HTMLDivElement>(null);
  const memory = useRef(new Map<string, Viewport>());
  const idx = useStore((s) => s.idx);
  const snapshot = useStore((s) => s.snapshot);
  const conflicts = useStore((s) => s.conflicts);
  const scope = useStore((s) => s.scope);
  const selection = useStore((s) => s.selection);
  const showNeighbors = useStore((s) => s.showNeighbors);
  const impact = useStore((s) => s.impact);
  const build = useActiveBuild();
  const patchView = useStore((s) => s.patchView);
  const learningTrace = useStore((s) => s.learningTrace);
  const camera = useStore((s) => s.camera);
  const clientKind = useStore((s) => s.client.kind);

  const overlay = useMemo(() => {
    if (!build) return null;
    if (patchView === 'proposed') return build.options.find((o) => o.optionId === build.selectedOptionId)?.graphChanges ?? null;
    if (patchView === 'candidate') return build.preview?.actualGraphChanges ?? null;
    return null;
  }, [build, patchView]);

  const processing = useMemo(() => {
    if (!build || !(build.status === 'planning' || build.status === 'generating' || build.status === 'applying')) return [];
    const opt = build.options.find((o) => o.optionId === build.selectedOptionId);
    return [build.moduleId, ...(opt?.graphChanges.nodes.filter((n) => n.change === 'modified').map((n) => n.id) ?? [])];
  }, [build]);

  const highlight = useMemo(() => {
    const nodes: string[] = [];
    const edges: { fromId: string; toId: string }[] = [];
    if (impact && idx) {
      for (const id of impact.diagnosticIds) {
        const d = idx.diagById.get(id);
        if (!d) continue;
        for (const p of d.impactPaths) {
          nodes.push(p.affectedNodeId);
          edges.push(...p.edges);
        }
        if (d.nodeId) nodes.push(d.nodeId);
      }
    }
    if (learningTrace) for (const p of learningTrace) edges.push(...p.edges);
    return { nodes, edges };
  }, [impact, idx, learningTrace]);

  // Candidate view shows the candidate's own measured findings and checks, not the committed ones.
  const viewConflicts = useMemo(() => (idx && patchView === 'candidate' && build?.preview ? computeConflicts(idx, build.preview.candidateDiagnostics, build.preview.checks) : conflicts), [idx, patchView, build, conflicts]);

  const view = useMemo(() => {
    if (!idx) return { nodes: [] as CgNode[], edges: [] as CgEdge[] };
    return buildView({ idx, scope, conflicts: viewConflicts, showNeighbors, overlay, highlightNodes: highlight.nodes, highlightEdges: highlight.edges, selectedId: selection.nodeId, processing });
  }, [idx, scope, viewConflicts, showNeighbors, overlay, highlight, selection.nodeId, processing]);

  const key = keyOf(scope);

  useEffect(() => {
    const duration = prefersReducedMotion() ? 0 : 420;
    const run = () => {
      if (camera.kind === 'reset') {
        memory.current.delete(key);
        void rf.fitView({ padding: 0.18, duration, maxZoom: 1 });
        return;
      }
      if (camera.kind === 'restore' && memory.current.has(key)) {
        void rf.setViewport(memory.current.get(key)!, { duration });
        return;
      }
      if (camera.kind === 'focus' && camera.nodeId) {
        const n = rf.getInternalNode(camera.nodeId);
        if (n) {
          const p = n.internals.positionAbsolute;
          void rf.setCenter(p.x + (n.measured.width ?? n.width ?? 200) / 2, p.y + (n.measured.height ?? n.height ?? 60) / 2, { zoom: Math.max(Math.min(rf.getZoom(), 1.15), 0.95), duration });
          return;
        }
      }
      void rf.fitView({ padding: 0.18, duration, maxZoom: 1.05 });
    };
    const id = requestAnimationFrame(() => requestAnimationFrame(run));
    return () => cancelAnimationFrame(id);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [camera.token, view]);

  const onMoveEnd = useCallback((_: unknown, vp: Viewport) => memory.current.set(key, vp), [key]);

  const real = (nodeId: string) => (nodeId.startsWith('frame:') ? nodeId.slice(6) : nodeId);
  const onKeyDown = useCallback((e: KeyboardEvent<HTMLDivElement>) => {
    const el = (document.activeElement as HTMLElement | null)?.closest('.react-flow__node');
    const id = el?.getAttribute('data-id');
    if (!id) return;
    const s = useStore.getState();
    const ref = real(id);
    if (!s.idx?.byId.has(ref)) return;
    if (e.key === 'Enter') {
      e.preventDefault();
      if (id.startsWith('frame:')) s.selectNode(ref, { openSource: true });
      else s.drillInto(ref);
    } else if (e.key === ' ') {
      e.preventDefault();
      s.selectNode(ref);
    } else if (e.key === '?' || (e.key === '/' && e.shiftKey)) {
      e.preventDefault();
      if (s.conflicts.get(ref)?.kind) s.openConflict(ref);
    }
  }, []);

  useEffect(() => {
    canvasBridge.current = {
      async exportPng() {
        const s = useStore.getState();
        const el = containerRef.current?.querySelector<HTMLElement>('.react-flow__viewport');
        if (!el || !s.snapshot || !s.idx) return null;
        const crumbs = trail(s.idx, scopeNode(s.scope)).map((n) => n.label);
        const d = s.selection.issueId ? s.idx.diagById.get(s.selection.issueId) : null;
        const view = s.patchView === 'current' ? 'Current' : s.patchView === 'proposed' ? 'Proposed' : 'Candidate';
        const fileName = `${s.snapshot.displayName}-${s.snapshot.revision}-${crumbs.at(-1)}-${view}.png`.replace(/[^\w.-]+/g, '_');
        const out = await exportGraphPng(el, rf.getNodes(), {
          project: s.snapshot.displayName,
          revision: s.snapshot.revision,
          scope: crumbs.join(' / '),
          view,
          viewNote: view === 'Current' ? 'Committed graph' : view === 'Proposed' ? 'Predicted changes, not generated' : 'Measured from candidate validation, not integrated',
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

  if (!snapshot || !idx) return null;
  const level = scope.level;
  const viewText = patchView === 'current' ? `Committed · ${snapshot.revision}${clientKind === 'example' ? ' · Example data' : ''}` : patchView === 'proposed' ? 'Proposed · predicted, not generated' : 'Candidate · measured, not integrated';
  return (
    <div ref={containerRef} className={cls('cg-canvas', patchView !== 'current' && 'is-overlay')} onKeyDown={onKeyDown} data-scope={key} data-view={patchView} tabIndex={-1} aria-label="Architectural flow">
      <ReactFlow
        nodes={view.nodes}
        edges={view.edges}
        nodeTypes={nodeTypes}
        edgeTypes={edgeTypes}
        forceColorMode="dark"
        onNodeClick={(_, n) => {
          const s = useStore.getState();
          const ref = real(n.id);
          if (!s.idx?.byId.has(ref)) return;
          s.selectNode(ref, { openSource: n.id.startsWith('frame:') ? false : s.idx.byId.get(ref)?.kind === 'statement' });
        }}
        onNodeDoubleClick={(_, n) => {
          const ref = real(n.id);
          if (useStore.getState().idx?.byId.has(ref) && !n.id.startsWith('frame:')) useStore.getState().drillInto(ref);
        }}
        onPaneClick={() => useStore.getState().openConflict(null)}
        onMoveEnd={onMoveEnd}
        zoomOnDoubleClick={false}
        nodesDraggable={false}
        nodesConnectable={false}
        elementsSelectable
        nodesFocusable
        edgesFocusable={false}
        minZoom={0.15}
        maxZoom={2.4}
        fitView
        proOptions={{ hideAttribution: true }}
        aria-label={`Architecture, ${level} level`}
      >
        <Background variant={BackgroundVariant.Dots} gap={22} size={1.2} color="var(--cg-grid)" />
      </ReactFlow>
      <div className="cg-canvas__top">
        <ArchitectureBreadcrumbs />
        <Toolbar />
      </div>
      <div className="cg-canvas__bottom">
      <Legend />
      <div className={cls('cg-viewlabel', patchView !== 'current' && 'is-overlay')} data-testid="view-label">
        <strong>{patchView === 'current' ? 'Architecture' : patchView === 'proposed' ? 'Proposed' : 'Candidate'}</strong>
        <span>{viewText}</span>
        {learningTrace && <span className="cg-viewlabel__trace">tracing {learningTrace.length} path{learningTrace.length === 1 ? '' : 's'} to the new module</span>}
        <span className="cg-viewlabel__level">
          {level === 'application' ? 'Application level' : level === 'feature' ? 'Feature level' : level === 'module' ? 'Module level' : 'Function level'} · {labelOf(idx, scopeNode(scope))}
        </span>
      </div>
      </div>
      <ConflictDetailsPopover containerRef={containerRef} />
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

