// Edge renderers for the architecture canvas. Ordinary edges render exactly as React
// Flow's built-in bezier and smooth-step edges. A highlighted edge (on a traced conflict
// path or a measured Learning-mode path) keeps the same crisp base path and adds a small
// travelling pulse: from the root finding toward the affected callers for Impact
// (red for errors, amber for warnings), and along the measured path for Learning (emerald).
// The pulse is SVG <animateMotion> on a two-circle group (no filters), and it is not
// rendered at all under prefers-reduced-motion or in exported images.
import { createContext, memo, useContext } from 'react';
import { BaseEdge, BezierEdge, EdgeLabelRenderer, SmoothStepEdge, getBezierPath, getSmoothStepPath, type EdgeProps } from '@xyflow/react';
import { useReducedMotion } from '@/lib/motion';
import type { CgEdge } from './layout';

export type PulseTone = 'error' | 'warning' | 'learning';

/** What highlighted edges currently mean. Provided by the canvas; null means no pulse. */
export const EdgePulseContext = createContext<{ tone: PulseTone; reverse: boolean } | null>(null);

const Pulse = memo(function Pulse({ path }: { path: string }) {
  const ctx = useContext(EdgePulseContext);
  const reduced = useReducedMotion();
  if (!ctx || reduced) return null;
  // Impact paths run caller → dependency; the pulse travels back from the finding to its callers.
  const dir = ctx.reverse ? { keyPoints: '1;0', keyTimes: '0;1', calcMode: 'linear' as const } : {};
  return (
    <g className={`cg-edge-pulse is-${ctx.tone}`} aria-hidden="true">
      <circle r={6} className="cg-edge-pulse__halo" />
      <circle r={3} className="cg-edge-pulse__core" />
      <animateMotion dur="2.2s" repeatCount="indefinite" path={path} {...dir} />
    </g>
  );
});

type Props = EdgeProps<CgEdge>;

function Highlighted({ props, path, labelX, labelY }: { props: Props; path: string; labelX: number; labelY: number }) {
  return (
    <>
      <BaseEdge
        id={props.id}
        path={path}
        labelX={labelX}
        labelY={labelY}
        label={props.label}
        labelStyle={props.labelStyle}
        labelShowBg={props.labelShowBg}
        labelBgStyle={props.labelBgStyle}
        labelBgPadding={props.labelBgPadding}
        labelBgBorderRadius={props.labelBgBorderRadius}
        style={props.style}
        markerStart={props.markerStart}
        markerEnd={props.markerEnd}
        interactionWidth={props.interactionWidth}
      />
      <Pulse path={path} />
    </>
  );
}

/** Dependencies between components: React Flow's bezier, plus the pulse when highlighted. */
export function FlowBezierEdge(props: Props) {
  if (!props.data?.highlighted) return <BezierEdge {...props} />;
  const [path, labelX, labelY] = getBezierPath(props);
  return <Highlighted props={props} path={path} labelX={labelX} labelY={labelY} />;
}

/** Hierarchy and control flow: React Flow's smooth step, plus the pulse when highlighted. */
export function FlowStepEdge(props: Props) {
  if (!props.data?.highlighted) return <SmoothStepEdge {...props} />;
  const [path, labelX, labelY] = getSmoothStepPath(props);
  return <Highlighted props={props} path={path} labelX={labelX} labelY={labelY} />;
}

/** Dependency between siblings on one row: an arc underneath instead of a line through neighbors. */
export function ArcEdge({ id, sourceX, sourceY, targetX, targetY, style, markerEnd, label, labelStyle, data }: Props) {
  const dip = 56 + Math.min(Math.abs(targetX - sourceX) * 0.16, 80);
  const path = `M ${sourceX} ${sourceY} C ${sourceX} ${sourceY + dip}, ${targetX} ${targetY + dip}, ${targetX} ${targetY}`;
  return (
    <>
      <BaseEdge id={id} path={path} style={style} markerEnd={markerEnd} />
      {data?.highlighted && <Pulse path={path} />}
      {label && (
        <EdgeLabelRenderer>
          <div className="cg-edge-label" style={{ transform: `translate(-50%, -50%) translate(${(sourceX + targetX) / 2}px, ${Math.max(sourceY, targetY) + dip * 0.75}px)`, ...(labelStyle as object) }}>
            {label}
          </div>
        </EdgeLabelRenderer>
      )}
    </>
  );
}

/** `default` and `smoothstep` replace React Flow's built-ins with identical rendering plus the pulse. */
export const edgeTypes = { default: FlowBezierEdge, smoothstep: FlowStepEdge, arc: ArcEdge };
