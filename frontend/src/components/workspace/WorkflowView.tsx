// The Workflow tab: what the selection takes in and from where, how it processes it (a flowchart of its steps,
// decisions and loops), and what it sends out and to where. A path can be chosen branch by branch, and the
// simulation walks it: inputs arrive, steps run, outputs leave. Nothing is executed.
import { memo, useEffect, useMemo, useState, type ReactNode } from 'react';
import { Background, BackgroundVariant, BaseEdge, Controls, EdgeLabelRenderer, Handle, MarkerType, Position, ReactFlow, getSmoothStepPath, useReactFlow, type Edge, type EdgeProps, type Node, type NodeProps } from '@xyflow/react';
import { ArrowRight, Box, Check, CircleHelp, CircleX, Database, FileCode2, Globe, Mail, Minus, PanelRight, Pause, Play, Plus, RotateCcw, SkipBack, SkipForward, TriangleAlert } from 'lucide-react';
import { buildWorkflow, type WfIO, type WfLevel, type WfNode, type WfParty, type WorkflowModel } from '@/graph/workflow';
import { decisionsOn, pathOf, simulate, summaryOf, type WfStatus, type WfStep } from '@/graph/workflowTrace';
import { dstId, layoutWorkflow, srcId } from '@/graph/workflowLayout';
import { spanText } from '@/graph/model';
import { cls, useReducedMotion } from '@/lib/motion';
import { scopeNode, useStore } from '@/state/store';
import { StageSwitch } from './FlowView';
import { securityIndex, type AccessState } from '@/graph/security';
import { ACCESS_TEXT } from '@/graph/security';
import { AccessBadge } from './SecurityPanel';

/** The route behind a node or an HTTP input, for its access badge. */
const routeOf = (id: string, refId: string | null) => (id.startsWith('in:route:') ? id.slice('in:route:'.length) : id.startsWith('out:resp:') ? id.slice('out:resp:'.length) : refId);

type Phase = 'idle' | 'on' | 'off' | 'dim' | 'active' | WfStatus;
type Picked = { kind: 'node' | 'io' | 'party'; id: string } | null;

const clip = (s: string, n: number) => (s.length > n ? `${s.slice(0, n - 1)}…` : s);
const LEVEL_TEXT: Record<WfLevel, { label: string; title: string }> = {
  process: { label: 'Process', title: 'The components and calls the work passes through' },
  function: { label: 'Function', title: 'Decisions, loops and calls inside the function; plain lines are grouped' },
  line: { label: 'Line', title: 'Every line of the function' },
};

function ShapeSvg({ shape, w, h }: { shape: WfNode['shape'] | 'cylinder' | 'parallelogram'; w: number; h: number }) {
  let el: ReactNode = null;
  if (shape === 'decision') el = <polygon points={`${w / 2},2 ${w - 2},${h / 2} ${w / 2},${h - 2} 2,${h / 2}`} />;
  else if (shape === 'io' || shape === 'parallelogram') el = <polygon points={`16,2 ${w - 2},2 ${w - 16},${h - 2} 2,${h - 2}`} />;
  else if (shape === 'loop') el = <polygon points={`18,2 ${w - 18},2 ${w - 2},${h / 2} ${w - 18},${h - 2} 18,${h - 2} 2,${h / 2}`} />;
  else if (shape === 'store' || shape === 'cylinder') {
    const ry = 8;
    const rx = (w - 4) / 2;
    el = <path d={`M2,${ry + 2} A${rx},${ry} 0 0 1 ${w - 2},${ry + 2} V${h - ry - 2} A${rx},${ry} 0 0 1 2,${h - ry - 2} Z M2,${ry + 2} A${rx},${ry} 0 0 0 ${w - 2},${ry + 2}`} />;
  }
  if (!el) return null;
  return (
    <svg className="cg-wf__svg" width={w} height={h} viewBox={`0 0 ${w} ${h}`} aria-hidden="true">
      {el}
    </svg>
  );
}

const issueClass = (i: WfNode['issue']) => (i ? `has-${i.kind === 'affected' ? 'affected' : i.severity === 'error' ? 'error' : 'warning'}` : null);
const issueText = (i: NonNullable<WfNode['issue']>) => (i.kind === 'affected' ? 'uses code with a finding' : i.kind === 'contains' ? `inside: ${i.refs.length} finding${i.refs.length === 1 ? '' : 's'}` : `${i.own} finding${i.own === 1 ? '' : 's'} here`);

const Handles = () => (
  <>
    <Handle type="target" position={Position.Top} id="t" isConnectable={false} />
    <Handle type="target" position={Position.Left} id="l" isConnectable={false} />
    <Handle type="target" position={Position.Right} id="tr" isConnectable={false} />
    <Handle type="source" position={Position.Bottom} id="b" isConnectable={false} />
    <Handle type="source" position={Position.Right} id="r" isConnectable={false} />
  </>
);

interface NodeData extends Record<string, unknown> {
  node: WfNode;
  w: number;
  h: number;
  phase: Phase;
  picked: boolean;
  access: AccessState | null;
  review: boolean;
  onToggle: (key: string) => void;
}
const WfNodeView = memo(function WfNodeView({ data }: NodeProps<Node<NodeData>>) {
  const { node: n, w, h, phase, picked, onToggle, access, review } = data;
  return (
    <div className={cls('cg-wfn', `is-${n.shape}`, `ph-${phase}`, issueClass(n.issue), n.depth > 0 && 'is-inner', picked && 'is-picked')} style={{ width: w, height: h }} data-testid="wf-node" data-shape={n.shape} data-id={n.id} title={n.label}>
      <Handles />
      <ShapeSvg shape={n.shape} w={w} h={h} />
      <div className="cg-wfn__body">
        {n.within && <span className="cg-wfn__within">in {n.within}</span>}
        <strong className="cg-wfn__label">{n.shape === 'start' || n.shape === 'end' || n.shape === 'error' ? n.label : clip(n.label, n.shape === 'decision' ? 48 : 70)}</strong>
        {n.sub && <span className="cg-wfn__sub">{clip(n.sub, 60)}</span>}
        {access && <AccessBadge state={access} review={review} />}
        {n.issue && (
          <span className="cg-wfn__issue" data-testid="wf-issue">
            <TriangleAlert size={10} aria-hidden="true" /> {issueText(n.issue)}
          </span>
        )}
        {n.shape === 'subroutine' &&
          n.calls.slice(0, 3).map((c) => (
            <span key={c.key} className="cg-wfn__call">
              <ArrowRight size={10} aria-hidden="true" />
              <span className="cg-wfn__callee">{clip(c.label, 30)}</span>
              {(c.expandable || c.expanded) && (
                <button
                  type="button"
                  className="cg-wfn__open nodrag"
                  onClick={(e) => {
                    e.stopPropagation();
                    onToggle(c.key);
                  }}
                  aria-label={c.expanded ? `Close ${c.label}` : `Open ${c.label} in place`}
                  title={c.expanded ? `Close ${c.label}` : `Open ${c.label} here: its steps run between this call and what follows`}
                  data-testid="wf-open-call"
                >
                  {c.expanded ? <Minus size={11} /> : <Plus size={11} />}
                </button>
              )}
              {!c.expandable && !c.expanded && c.why && <em className="cg-wfn__why">{c.recursive ? 'recursive' : ''}</em>}
            </span>
          ))}
      </div>
    </div>
  );
});

interface IOData extends Record<string, unknown> {
  io: WfIO;
  w: number;
  h: number;
  phase: Phase;
  picked: boolean;
  access: AccessState | null;
}
const WfIOView = memo(function WfIOView({ data }: NodeProps<Node<IOData>>) {
  const { io, w, h, phase, picked, access } = data;
  return (
    <div className={cls('cg-wfio', `is-${io.dir}`, `ph-${phase}`, io.issue && `has-${io.issue.state}`, io.confidence === 'inferred' && 'is-inferred', picked && 'is-picked')} style={{ width: w, height: h }} data-testid={io.dir === 'in' ? 'wf-input' : 'wf-output'} data-id={io.id} title={`${io.label} ${io.sub}`}>
      <Handle type="target" position={Position.Left} id="l" isConnectable={false} />
      <Handle type="source" position={Position.Right} id="r" isConnectable={false} />
      <ShapeSvg shape="parallelogram" w={w} h={h} />
      <div className="cg-wfio__body">
        <span className="cg-wfio__kind">
          {io.issue && <TriangleAlert size={10} aria-hidden="true" />}
          {io.kind}
          {io.confidence === 'inferred' && ' · inferred'}
          {access && <AccessBadge state={access} compact />}
        </span>
        <strong className="cg-wfio__label">{clip(io.label, 40)}</strong>
        <span className="cg-wfio__sub">{clip(io.sub, 44)}</span>
      </div>
    </div>
  );
});

const PARTY_ICON = { component: FileCode2, store: Database, queue: Mail, external: Globe, line: FileCode2, outside: Box } as const;
interface PartyData extends Record<string, unknown> {
  party: WfParty;
  side: 'src' | 'dst';
  w: number;
  h: number;
  phase: Phase;
}
const WfPartyView = memo(function WfPartyView({ data }: NodeProps<Node<PartyData>>) {
  const { party: p, w, h, phase, side } = data;
  const Icon = PARTY_ICON[p.shape];
  return (
    <div className={cls('cg-wfp', `is-${p.shape}`, `ph-${phase}`, issueClass(p.issue))} style={{ width: w, height: h }} data-testid={side === 'src' ? 'wf-source' : 'wf-destination'} data-id={p.id} title={p.label}>
      <Handle type="target" position={Position.Left} id="l" isConnectable={false} />
      <Handle type="source" position={Position.Right} id="r" isConnectable={false} />
      {p.shape === 'store' && <ShapeSvg shape="cylinder" w={w} h={h} />}
      <div className="cg-wfp__body">
        <span className="cg-wfp__type">
          <Icon size={11} aria-hidden="true" /> {p.typeLabel}
        </span>
        <strong className="cg-wfp__label">{clip(p.label, 34)}</strong>
        {p.issue && <span className="cg-wfn__issue">{issueText(p.issue)}</span>}
      </div>
    </div>
  );
});

interface BandData extends Record<string, unknown> {
  label: string;
}
const BandView = memo(function BandView({ data }: NodeProps<Node<BandData>>) {
  return <div className="cg-wfband">{data.label}</div>;
});

interface EdgeData extends Record<string, unknown> {
  label: string;
  kind: string;
  phase: Phase;
  back: boolean;
  pickable: boolean;
  chosen: boolean;
  issue: string | null;
  onPick: ((id: string) => void) | null;
  key: number;
}
function WfEdgeView({ id, sourceX, sourceY, targetX, targetY, sourcePosition, targetPosition, markerEnd, data }: EdgeProps<Edge<EdgeData>>) {
  const d = data!;
  const reduced = useReducedMotion();
  const [path, lx, ly] = getSmoothStepPath({ sourceX, sourceY, targetX, targetY, sourcePosition, targetPosition, borderRadius: 10, offset: d.back ? 30 : 16 });
  return (
    <>
      <BaseEdge id={id} path={path} markerEnd={markerEnd} className={cls('cg-wfe', `k-${d.kind}`, `ph-${d.phase}`, d.back && 'is-back', d.issue && `has-${d.issue}`, d.chosen && 'is-chosen')} />
      {d.phase === 'active' && !reduced && (
        <circle r={5} className="cg-fe__packet" key={d.key}>
          <animateMotion dur="900ms" path={path} fill="freeze" />
        </circle>
      )}
      {d.label && (
        <EdgeLabelRenderer>
          <div
            className={cls('cg-wfe__label nodrag nopan', `ph-${d.phase}`, d.pickable && 'is-pick', d.chosen && 'is-chosen', d.issue && `has-${d.issue}`)}
            style={{ transform: `translate(-50%, -50%) translate(${lx}px, ${ly}px)`, pointerEvents: d.pickable ? 'all' : 'none' }}
            onClick={d.pickable && d.onPick ? () => d.onPick!(id) : undefined}
            role={d.pickable ? 'button' : undefined}
            title={d.pickable ? 'Follow this branch' : undefined}
            data-testid={d.pickable ? 'wf-branch' : undefined}
          >
            {d.label}
          </div>
        </EdgeLabelRenderer>
      )}
    </>
  );
}

const nodeTypes = { wfnode: WfNodeView, wfio: WfIOView, wfparty: WfPartyView, wfband: BandView };
const edgeTypes = { wfe: WfEdgeView };

function FitOnChange({ token }: { token: string }) {
  const rf = useReactFlow();
  const reduced = useReducedMotion();
  useEffect(() => {
    const t = setTimeout(() => void rf.fitView({ padding: 0.06, minZoom: 0.3, maxZoom: 1, duration: reduced ? 0 : 200 }), 60);
    return () => clearTimeout(t);
  }, [rf, token, reduced]);
  return null;
}

const Cert = ({ c }: { c: 'exact' | 'inferred' }) => (
  <span className={cls('cg-cert', c === 'inferred' ? 'is-inferred' : 'is-exact')} title={c === 'inferred' ? 'Inferred: matched by a documented rule' : 'Exact: stated in the source'}>
    {c}
  </span>
);

function PartyChip({ id, m }: { id: string; m: WorkflowModel }) {
  const select = useStore((s) => s.selectNode);
  const p = m.parties.find((x) => x.id === id);
  if (!p) return null;
  return p.refId ? (
    <button type="button" className="cg-wf__chip" onClick={() => select(p.refId!)} title={`Show the workflow of ${p.label}`}>
      {clip(p.label, 40)}
    </button>
  ) : (
    <span className="cg-wf__chip is-static">{p.label}</span>
  );
}

function IORow({ io, m, picked, onPick }: { io: WfIO; m: WorkflowModel; picked: boolean; onPick: () => void }) {
  const openSpan = useStore((s) => s.openSpan);
  const route = io.kind === 'request' ? routeOf(io.id, null) : null;
  const access = useStore((s) => (route && s.idx ? securityIndex(s.idx).byId.get(route) : undefined));
  const steps = io.steps.map((s) => m.nodes.find((n) => n.id === s)?.label).filter(Boolean) as string[];
  return (
    <li className={cls('cg-fr', picked && 'is-picked')} data-testid="wf-io-row" onClick={onPick}>
      <div className="cg-fr__head">
        <span className="cg-wf__kind">{io.kind}</span>
        <code className="cg-wf__what">{clip(io.label, 80)}</code>
        <Cert c={io.confidence} />
      </div>
      <span className="cg-wf__sub">{io.sub}</span>
      {access?.kind === 'http' && (
        <span className="cg-wf__access">
          <AccessBadge state={access.state} review={!!access.review} />
          <span className="cg-wf__sub">{access.rules.length ? access.rules.map((r) => r.rule).join('; ') : ACCESS_TEXT[access.state].hint}</span>
        </span>
      )}
      {io.parties.length > 0 && (
        <div className="cg-wf__chips">
          <span className="cg-fr__verb">{io.dir === 'in' ? 'from' : 'to'}</span>
          {io.parties.map((p) => (
            <PartyChip key={p} id={p} m={m} />
          ))}
          {io.more > 0 && <span className="cg-fr__verb">and {io.more} more</span>}
        </div>
      )}
      {steps.length > 0 && (
        <span className="cg-wf__sub">
          {io.dir === 'in' ? 'used by' : 'made by'} {steps.slice(0, 3).map((s) => clip(s, 40)).join(', ')}
        </span>
      )}
      {io.detail.length > 0 && (
        <ul className="cg-wf__detail">
          {io.detail.slice(0, 6).map((d) => (
            <li key={d}>{clip(d, 160)}</li>
          ))}
        </ul>
      )}
      {io.issue && (
        <div className={cls('cg-fr__issue', `is-${io.issue.state}`)} data-testid="wf-io-issue">
          <strong>{io.issue.state === 'broken' ? 'Not established correctly' : 'A finding travels along this connection'}</strong>
          {io.issue.refs.slice(0, 2).map((r) => (
            <span key={r.id}>
              {clip(r.message, 200)}
              {r.span && (
                <button type="button" className="code-pill is-link" onClick={() => openSpan(r.span!, 'node')}>
                  {spanText(r.span)}
                </button>
              )}
            </span>
          ))}
        </div>
      )}
      {io.span && (
        <div className="cg-fr__foot">
          <button type="button" className="code-pill is-link" onClick={() => openSpan(io.span!, 'node')}>
            {spanText(io.span)}
          </button>
        </div>
      )}
    </li>
  );
}

function PickedCard({ m, picked, onToggle }: { m: WorkflowModel; picked: Picked; onToggle: (k: string) => void }) {
  const openSpan = useStore((s) => s.openSpan);
  const select = useStore((s) => s.selectNode);
  if (picked?.kind !== 'node') return null;
  const n = m.nodes.find((x) => x.id === picked.id);
  if (!n) return null;
  return (
    <section className="cg-wf__picked" data-testid="wf-picked">
      <h4 className="cg-insp__label">Selected step</h4>
      <strong className="cg-wf__what">{n.label}</strong>
      <span className="cg-wf__sub">{n.sub}</span>
      {n.calls.length > 0 && (
        <ul className="cg-wf__detail">
          {n.calls.map((c) => (
            <li key={c.key}>
              calls <b>{c.label}</b>
              {c.bindings ? ` (${c.bindings})` : ''}
              {c.result ? ` → ${c.result}` : ''}
              {(c.expandable || c.expanded) && (
                <button type="button" className="cg-ghost is-quiet cg-small" onClick={() => onToggle(c.key)}>
                  {c.expanded ? 'Close' : 'Open here'}
                </button>
              )}
              {!c.expandable && !c.expanded && c.why && <em> ({c.why})</em>}
            </li>
          ))}
        </ul>
      )}
      {n.issue && (
        <div className={cls('cg-fr__issue', n.issue.severity === 'error' && n.issue.kind !== 'affected' ? 'is-broken' : 'is-carries')}>
          {n.issue.refs.slice(0, 3).map((r) => (
            <span key={r.id}>
              {clip(r.message, 200)}
              {r.span && (
                <button type="button" className="code-pill is-link" onClick={() => openSpan(r.span!, 'node')}>
                  {spanText(r.span)}
                </button>
              )}
            </span>
          ))}
        </div>
      )}
      <div className="cg-fr__foot">
        {n.span && (
          <button type="button" className="code-pill is-link" onClick={() => openSpan(n.span!, 'node')}>
            {spanText(n.span)}
          </button>
        )}
        {n.refId && n.refId !== m.subjectId && (
          <button type="button" className="cg-ghost is-quiet cg-small" onClick={() => select(n.refId!)} data-testid="wf-open-step">
            Show its workflow
          </button>
        )}
      </div>
    </section>
  );
}

function IOPanel({ m, picked, setPicked, onToggle }: { m: WorkflowModel; picked: Picked; setPicked: (p: Picked) => void; onToggle: (k: string) => void }) {
  const idx = useStore((s) => s.idx)!;
  const conflicts = useStore((s) => s.conflicts);
  const openSpan = useStore((s) => s.openSpan);
  const c = conflicts.get(m.subjectId);
  const subject = idx.byId.get(m.subjectId);
  const failing = c?.kind && c.kind !== 'affected' && c.severity === 'error';
  return (
    <div className="cg-fpanel" data-testid="wf-io">
      {failing && (
        <section className="cg-fpanel__alert is-error" data-testid="wf-subject-issue">
          <h4 className="cg-insp__label">This component has errors and cannot finish its work</h4>
          <p>It receives its inputs, but the code below stops it before it produces its outputs.</p>
          <ul>
            {c.diagnostics.slice(0, 4).map((d) => (
              <li key={d.id}>
                <span>{clip(d.message, 220)}</span>
                {d.span && (
                  <button type="button" className="code-pill is-link" onClick={() => openSpan(d.span!, 'node')}>
                    {spanText(d.span)}
                  </button>
                )}
              </li>
            ))}
          </ul>
        </section>
      )}
      <PickedCard m={m} picked={picked} onToggle={onToggle} />
      {subject?.detail?.description && (
        <section>
          <h4 className="cg-insp__label">Intended role</h4>
          <p className="cg-fpanel__desc">{subject.detail.description}</p>
        </section>
      )}
      <section>
        <h4 className="cg-insp__label">Takes in · {m.inputs.length}</h4>
        {m.inputs.length ? (
          <ul className="cg-fr__list">
            {m.inputs.map((io) => (
              <IORow key={io.id} io={io} m={m} picked={picked?.id === io.id} onPick={() => setPicked({ kind: 'io', id: io.id })} />
            ))}
          </ul>
        ) : (
          <p className="cg-fpanel__none">No input was found in the analyzed code: no caller, request, message or data read reaches it.</p>
        )}
      </section>
      <section>
        <h4 className="cg-insp__label">Sends out · {m.outputs.length}</h4>
        {m.outputs.length ? (
          <ul className="cg-fr__list">
            {m.outputs.map((io) => (
              <IORow key={io.id} io={io} m={m} picked={picked?.id === io.id} onPick={() => setPicked({ kind: 'io', id: io.id })} />
            ))}
          </ul>
        ) : (
          <p className="cg-fpanel__none">No output was found: no return value, call, write, message or response leaves it in the analyzed code.</p>
        )}
      </section>
      {m.notes.map((n) => (
        <p key={n} className="cg-fpanel__none">
          {n}.
        </p>
      ))}
    </div>
  );
}

const STATUS_TEXT: Record<WfStatus, string> = { verified: 'verified', inferred: 'inferred', check: 'check', broken: 'broken', blocked: 'stops here', unreached: 'not reached', skipped: 'not on this path' };

function PathPanel(props: {
  m: WorkflowModel;
  steps: WfStep[];
  step: number;
  playing: boolean;
  speed: number;
  choices: Record<string, string>;
  onChoose: (node: string, edge: string) => void;
  onPlay: () => void;
  onPause: () => void;
  onStep: () => void;
  onBack: () => void;
  onReset: () => void;
  onSpeed: (n: number) => void;
  onJump: (i: number) => void;
  path: ReturnType<typeof pathOf>;
}) {
  const { m, steps, step, playing, speed, path } = props;
  const openSpan = useStore((s) => s.openSpan);
  const decisions = useMemo(() => decisionsOn(m, path), [m, path]);
  const sum = useMemo(() => summaryOf(m, steps, path), [m, steps, path]);
  const cur = step >= 0 ? steps[step] : null;
  const done = step >= steps.length - 1 && step >= 0;
  return (
    <div className="cg-sim" data-testid="wf-sim">
      {decisions.length > 0 && (
        <section className="cg-wf__decisions">
          <h4 className="cg-insp__label">Path · {decisions.length} decision{decisions.length === 1 ? '' : 's'}</h4>
          <ul>
            {decisions.map((d) => (
              <li key={d.node.id}>
                <span title={d.node.label}>{d.node.shape === 'start' ? 'Entry point' : clip(d.node.label, 46)}</span>
                <select value={d.chosen} onChange={(e) => props.onChoose(d.node.id, e.target.value)} aria-label={`Branch at ${d.node.label}`} data-testid="wf-choose">
                  {d.options.map((o) => (
                    <option key={o.id} value={o.id}>
                      {clip(o.label || (m.nodes.find((n) => n.id === o.to)?.label ?? 'continue'), 36)}
                    </option>
                  ))}
                </select>
              </li>
            ))}
          </ul>
          <p className="cg-sim__note">Click a branch label on the chart, or pick it here, to follow another path.</p>
        </section>
      )}
      <p className="cg-sim__note">The simulation walks this path: inputs arrive, each step runs, outputs leave. Nothing is executed; a step with an error of its own stops the run.</p>
      <div className="cg-sim__ctl" role="toolbar" aria-label="Simulation controls">
        <button type="button" className="cg-icon-btn" onClick={props.onBack} disabled={step < 0} aria-label="Previous step" title="Previous step" data-testid="wf-sim-back">
          <SkipBack size={14} />
        </button>
        {playing ? (
          <button type="button" className="cg-tool is-on" onClick={props.onPause} data-testid="wf-sim-pause">
            <Pause size={13} /> Pause
          </button>
        ) : (
          <button type="button" className="cg-tool is-on" onClick={props.onPlay} disabled={!steps.length} data-testid="wf-sim-play">
            <Play size={13} /> {done ? 'Replay' : step >= 0 ? 'Resume' : 'Simulate'}
          </button>
        )}
        <button type="button" className="cg-icon-btn" onClick={props.onStep} disabled={!steps.length || done} aria-label="Next step" title="Next step" data-testid="wf-sim-step">
          <SkipForward size={14} />
        </button>
        <button type="button" className="cg-icon-btn" onClick={props.onReset} disabled={step < 0} aria-label="Reset simulation" title="Reset" data-testid="wf-sim-reset">
          <RotateCcw size={14} />
        </button>
        <select className="cg-sim__speed" value={speed} onChange={(e) => props.onSpeed(Number(e.target.value))} aria-label="Simulation speed">
          <option value={0.5}>0.5×</option>
          <option value={1}>1×</option>
          <option value={2}>2×</option>
          <option value={4}>4×</option>
        </select>
        <span className="cg-sim__count" data-testid="wf-sim-count">
          {step >= 0 ? step + 1 : 0} / {steps.length}
        </span>
      </div>
      {cur && (
        <div className={cls('cg-sim__now', `is-${cur.status}`)} data-testid="wf-sim-now">
          <strong>
            {cur.at === 'input' ? 'Input arrives: ' : cur.at === 'output' ? 'Output: ' : ''}
            {clip(cur.title, 120)}
          </strong>
          <dl>
            {cur.detail.length > 0 && (
              <>
                <dt>Data</dt>
                <dd>{cur.detail.slice(0, 3).map((d) => clip(d, 120)).join('; ')}</dd>
              </>
            )}
            <dt>{cur.status === 'blocked' || cur.status === 'broken' || cur.status === 'unreached' ? 'Problem' : cur.status === 'skipped' ? 'Note' : 'Known by'}</dt>
            <dd>{cur.reason}</dd>
          </dl>
          {cur.issues.slice(0, 3).map(
            (r) =>
              r.span && (
                <button key={r.id} type="button" className="code-pill is-link" onClick={() => openSpan(r.span!, 'node')}>
                  {spanText(r.span)}
                </button>
              ),
          )}
        </div>
      )}
      <ol className="cg-sim__steps">
        {steps.map((s, i) => (
          <li key={s.id}>
            <button type="button" className={cls('cg-sim__step', i === step && 'is-current', i < step && 'is-past')} onClick={() => props.onJump(i)} data-testid="wf-sim-row">
              <span className="cg-sim__n">{s.n}</span>
              <span className="cg-sim__txt">
                <em className="cg-wf__at">{s.at === 'input' ? 'in' : s.at === 'output' ? 'out' : 'step'}</em> {clip(s.title, 80)}
              </span>
              <span className={cls('cg-sim__st', `is-${s.status}`)}>{STATUS_TEXT[s.status]}</span>
            </button>
          </li>
        ))}
      </ol>
      <h4 className="cg-insp__label">Result of this path</h4>
      <ul className="cg-fchks" data-testid="wf-result">
        <li className={cls('cg-fchk', sum.brokenInputs ? 'is-fail' : sum.inputs ? 'is-pass' : 'is-info')}>
          {sum.brokenInputs ? <CircleX size={13} /> : sum.inputs ? <Check size={13} /> : <CircleHelp size={13} />}
          <span>
            <strong>Inputs</strong>
            <em>{sum.inputs ? `${sum.inputs} input${sum.inputs === 1 ? '' : 's'}${sum.brokenInputs ? `, ${sum.brokenInputs} not established correctly` : ', all connected'}` : 'no input found in the analyzed code'}</em>
          </span>
        </li>
        <li className={cls('cg-fchk', sum.ends === 'stopped' ? 'is-fail' : sum.ends === 'normal' ? 'is-pass' : 'is-info')}>
          {sum.ends === 'stopped' ? <CircleX size={13} /> : sum.ends === 'normal' ? <Check size={13} /> : <CircleHelp size={13} />}
          <span>
            <strong>Completes</strong>
            <em>{sum.ends === 'stopped' ? `stops at ${clip(sum.stopsAt ?? '', 80)}` : sum.ends === 'normal' ? 'reaches the end of the process' : sum.ends === 'error' ? 'ends with an error raised by the code' : 'runs every step drawn'}</em>
          </span>
        </li>
        <li className={cls('cg-fchk', sum.unreached ? 'is-fail' : sum.produced ? 'is-pass' : 'is-info')}>
          {sum.unreached ? <CircleX size={13} /> : sum.produced ? <Check size={13} /> : <CircleHelp size={13} />}
          <span>
            <strong>Outputs</strong>
            <em>
              {m.outputs.length
                ? `${sum.produced} of ${m.outputs.length} produced on this path${sum.skipped ? `; ${sum.skipped} come from other branches` : ''}${sum.unreached ? `; ${sum.unreached} never produced because a step fails first` : ''}`
                : 'no output found in the analyzed code'}
            </em>
          </span>
        </li>
      </ul>
    </div>
  );
}

export function WorkflowView() {
  const idx = useStore((s) => s.idx);
  const selection = useStore((s) => s.selection.nodeId);
  const conflicts = useStore((s) => s.conflicts);
  const scope = useStore((s) => s.scope);
  const select = useStore((s) => s.selectNode);
  const inspector = useStore((s) => s.flowInspector);
  const setInspector = useStore((s) => s.setFlowInspector);
  const subjectId = idx && selection && idx.byId.has(selection) ? selection : scopeNode(scope);
  const kind = idx?.byId.get(subjectId)?.kind;
  const [level, setLevel] = useState<WfLevel | null>(null);
  const [expanded, setExpanded] = useState<ReadonlySet<string>>(new Set());
  const [choices, setChoices] = useState<Record<string, string>>({});
  const [picked, setPicked] = useState<Picked>(null);
  const [tab, setTab] = useState<'io' | 'path'>('io');
  const [sideOpen, setSideOpen] = useState(true);
  const [step, setStep] = useState(-1);
  const [playing, setPlaying] = useState(false);
  const [speed, setSpeed] = useState(1);

  useEffect(() => {
    setLevel(null);
    setExpanded(new Set());
    setChoices({});
    setPicked(null);
    setStep(-1);
    setPlaying(false);
  }, [subjectId, idx]);

  const model = useMemo(() => (idx ? buildWorkflow(idx, subjectId, { level: level ?? undefined, conflicts, expanded }) : null), [idx, subjectId, level, conflicts, expanded]);
  const layout = useMemo(() => (model ? layoutWorkflow(model) : null), [model]);
  const path = useMemo(() => (model ? pathOf(model, choices) : { nodes: [], edges: [] }), [model, choices]);
  const steps = useMemo(() => (model ? simulate(model, path) : []), [model, path]);
  const ms = Math.round(1300 / speed);

  useEffect(() => {
    setStep(-1);
    setPlaying(false);
  }, [model, choices]);
  useEffect(() => {
    if (!playing) return;
    const t = setTimeout(() => {
      if (step >= steps.length - 1) setPlaying(false);
      else setStep(step + 1);
    }, ms);
    return () => clearTimeout(t);
  }, [playing, step, steps.length, ms]);

  const toggle = (key: string) =>
    setExpanded((cur) => {
      const next = new Set(cur);
      if (next.has(key)) for (const k of [...next]) k.startsWith(key) && next.delete(k);
      else next.add(key);
      return next;
    });
  const choose = (nodeId: string, edgeId: string) => setChoices((c) => ({ ...c, [nodeId]: edgeId }));

  const simOn = step >= 0;
  const showPath = simOn || tab === 'path' || Object.keys(choices).length > 0;
  const seen = useMemo(() => {
    const m = new Map<string, WfStatus>();
    for (const s of steps.slice(0, step + 1)) m.set(s.ref, s.status);
    return m;
  }, [steps, step]);
  const cur = simOn ? steps[step] : null;
  const elemPhase = (ref: string, onPath: boolean): Phase => {
    if (simOn) {
      if (cur?.ref === ref) return cur.status === 'verified' || cur.status === 'inferred' ? 'active' : cur.status;
      const st = seen.get(ref);
      return st ? (st === 'verified' || st === 'inferred' ? 'verified' : st) : 'dim';
    }
    if (showPath) return onPath ? 'on' : 'off';
    return 'idle';
  };

  const pathNodes = useMemo(() => new Set(path.nodes), [path]);
  const pathEdges = useMemo(() => new Set(path.edges), [path]);
  const nodes = useMemo<Node[]>(() => {
    if (!model || !layout) return [];
    const sec = idx ? securityIndex(idx) : null;
    const accessOf = (id: string | null) => {
      const e = id ? sec?.byId.get(id) : undefined;
      return e?.kind === 'http' ? e : undefined;
    };
    const out: Node[] = [];
    for (const b of layout.bands) out.push({ id: `band:${b.id}`, type: 'wfband', position: { x: b.x, y: layout.top - 54 }, draggable: false, selectable: false, focusable: false, style: { width: b.w }, data: { label: b.label } satisfies BandData });
    for (const n of model.nodes) {
      const p = layout.pos[n.id];
      if (!p) continue;
      out.push({ id: n.id, type: 'wfnode', position: { x: p.x, y: p.y }, draggable: false, data: { node: n, w: p.w, h: p.h, phase: elemPhase(n.id, pathNodes.has(n.id)), picked: picked?.id === n.id, onToggle: toggle, access: accessOf(routeOf(n.id, n.refId))?.state ?? null, review: !!accessOf(routeOf(n.id, n.refId))?.review } satisfies NodeData });
    }
    for (const io of [...model.inputs, ...model.outputs]) {
      const p = layout.pos[io.id];
      out.push({ id: io.id, type: 'wfio', position: { x: p.x, y: p.y }, draggable: false, data: { io, w: p.w, h: p.h, phase: elemPhase(io.id, true), picked: picked?.id === io.id, access: io.kind === 'request' || io.kind === 'response' ? (accessOf(routeOf(io.id, null))?.state ?? null) : null } satisfies IOData });
    }
    const phaseOfParty = (pid: string, dir: 'in' | 'out') => {
      const ios = (dir === 'in' ? model.inputs : model.outputs).filter((x) => x.parties.includes(pid));
      const ph = ios.map((x) => elemPhase(x.id, true));
      return ph.find((x) => x === 'active') ?? ph.find((x) => x !== 'dim' && x !== 'idle' && x !== 'on') ?? ph[0] ?? 'idle';
    };
    for (const p of model.parties) {
      for (const side of ['src', 'dst'] as const) {
        const id = side === 'src' ? srcId(p.id) : dstId(p.id);
        const b = layout.pos[id];
        if (!b) continue;
        out.push({ id, type: 'wfparty', position: { x: b.x, y: b.y }, draggable: false, data: { party: p, side, w: b.w, h: b.h, phase: phaseOfParty(p.id, side === 'src' ? 'in' : 'out') } satisfies PartyData });
      }
    }
    return out;
    // elemPhase and toggle read the latest state through the dependencies listed here.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [model, layout, step, steps, picked, pathNodes, showPath]);

  const edges = useMemo<Edge[]>(() => {
    if (!model || !layout) return [];
    const outCount = new Map<string, number>();
    for (const e of model.edges) outCount.set(e.from, (outCount.get(e.from) ?? 0) + 1);
    const stepOfEdge = new Map<string, number>();
    steps.forEach((s, i) => s.edgeId && !stepOfEdge.has(s.edgeId) && stepOfEdge.set(s.edgeId, i));
    const out: Edge[] = [];
    const mk = (id: string, source: string, target: string, sh: string, th: string, d: Partial<EdgeData>): Edge => ({
      id, source, target, sourceHandle: sh, targetHandle: th, type: 'wfe', markerEnd: { type: MarkerType.ArrowClosed, width: 13, height: 13 },
      data: { label: '', kind: 'flow', phase: 'idle', back: false, pickable: false, chosen: false, issue: null, onPick: null, key: step, ...d } satisfies EdgeData,
    });
    for (const e of model.edges) {
      const back = layout.back.has(e.id);
      const i = stepOfEdge.get(e.id);
      let phase: Phase;
      if (simOn) phase = i === undefined || i > step ? 'dim' : i === step ? (steps[i].status === 'verified' || steps[i].status === 'inferred' ? 'active' : steps[i].status) : steps[i].status === 'unreached' ? 'unreached' : 'verified';
      else phase = showPath ? (pathEdges.has(e.id) ? 'on' : 'off') : 'idle';
      const pickable = (outCount.get(e.from) ?? 0) > 1;
      out.push(mk(e.id, e.from, e.to, back ? 'r' : 'b', back ? 'tr' : 't', { label: e.label, kind: e.kind, phase, back, pickable, chosen: pickable && pathEdges.has(e.id) && showPath, onPick: (id: string) => choose(e.from, id) }));
    }
    const entry = model.startId ?? model.nodes[0]?.id;
    const exit = model.endId ?? model.nodes[0]?.id;
    for (const io of model.inputs) {
      const ph = elemPhase(io.id, true);
      for (const p of io.parties) out.push(mk(`${srcId(p)}>${io.id}`, srcId(p), io.id, 'r', 'l', { phase: ph, issue: io.issue?.state ?? null }));
      if (entry) out.push(mk(`${io.id}>${entry}`, io.id, entry, 'r', 'l', { phase: ph, issue: io.issue?.state ?? null }));
    }
    for (const io of model.outputs) {
      const ph = elemPhase(io.id, true);
      if (exit) out.push(mk(`${exit}>${io.id}`, exit, io.id, 'r', 'l', { phase: ph, issue: io.issue?.state ?? null }));
      for (const p of io.parties) out.push(mk(`${io.id}>${dstId(p)}`, io.id, dstId(p), 'r', 'l', { phase: ph, issue: io.issue?.state ?? null }));
    }
    return out;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [model, layout, step, steps, pathEdges, showPath]);

  if (!idx || !model || !layout) return null;
  const subject = idx.byId.get(subjectId);
  const onNodeClick = (_: unknown, n: Node) => {
    if (n.type === 'wfnode') setPicked({ kind: 'node', id: n.id });
    else if (n.type === 'wfio') setPicked({ kind: 'io', id: n.id });
    else if (n.type === 'wfparty') setPicked({ kind: 'party', id: (n.data as PartyData).party.id });
    if (n.type === 'wfnode' || n.type === 'wfio') {
      setTab('io');
      setSideOpen(true);
    }
  };
  const onNodeDoubleClick = (_: unknown, n: Node) => {
    const ref = n.type === 'wfnode' ? (n.data as NodeData).node.refId : n.type === 'wfparty' ? (n.data as PartyData).party.refId : null;
    if (ref && ref !== subjectId && idx.byId.has(ref)) select(ref);
  };
  const play = () => {
    setTab('path');
    setSideOpen(true);
    if (step >= steps.length - 1 || step < 0) setStep(0);
    setPlaying(true);
  };
  return (
    <section className="cg-fv cg-wf" aria-label="Workflow" data-testid="workflow-view" data-subject={subjectId} data-scope={model.scope} data-level={model.level}>
      <header className="cg-fv__head">
        <StageSwitch />
        <div className="cg-fv__title">
          <strong title={subject?.label}>{subject?.label ?? 'Application'}</strong>
          <span>
            {model.scope === 'application' ? 'whole application' : model.scope} · {model.inputs.length} in · {model.outputs.length} out · {model.nodes.filter((n) => n.shape !== 'start' && n.shape !== 'end' && n.shape !== 'error').length} steps
          </span>
        </div>
        {kind === 'function' && (
          <div className="cg-seg cg-seg--sm" role="group" aria-label="Detail level" data-testid="wf-level">
            {model.levels.map((l) => (
              <button key={l} type="button" aria-pressed={model.level === l} onClick={() => setLevel(l)} title={LEVEL_TEXT[l].title} data-testid={`wf-level-${l}`}>
                {LEVEL_TEXT[l].label}
              </button>
            ))}
          </div>
        )}
        <button type="button" className="cg-tool is-on" onClick={play} disabled={!steps.length} data-testid="wf-simulate" title="Walk the chosen path: inputs arrive, steps run, outputs leave">
          <Play size={13} /> Simulate
        </button>
        <button type="button" className={cls('cg-tool', inspector && 'is-on')} aria-pressed={inspector} onClick={() => setInspector(!inspector)} title="Show the inspector (source, fix actions) beside the workflow">
          Inspector
        </button>
        <button type="button" className="cg-icon-btn" aria-pressed={sideOpen} aria-label={sideOpen ? 'Hide details' : 'Show details'} onClick={() => setSideOpen(!sideOpen)} data-testid="wf-side-toggle">
          <PanelRight size={15} />
        </button>
      </header>
      <div className="cg-fv__body">
        <div className="cg-fv__canvas">
          <ReactFlow
            key={`${subjectId}|${model.level}`}
            nodes={nodes}
            edges={edges}
            nodeTypes={nodeTypes}
            edgeTypes={edgeTypes}
            forceColorMode="dark"
            onNodeClick={onNodeClick}
            onNodeDoubleClick={onNodeDoubleClick}
            onPaneClick={() => setPicked(null)}
            nodesDraggable={false}
            nodesConnectable={false}
            elementsSelectable
            zoomOnDoubleClick={false}
            fitView
            fitViewOptions={{ padding: 0.06, minZoom: 0.3, maxZoom: 1 }}
            minZoom={0.1}
            maxZoom={1.6}
            proOptions={{ hideAttribution: true }}
            aria-label={`Workflow of ${subject?.label ?? 'the application'}`}
          >
            <Background variant={BackgroundVariant.Dots} gap={24} size={1} color="var(--cg-grid)" />
            <Controls showInteractive={false} position="bottom-left" />
            <FitOnChange token={`${subjectId}|${model.level}|${sideOpen}|${model.nodes.length}`} />
          </ReactFlow>
          <div className="cg-wf__legend" aria-label="Shapes">
            <span>
              <i className="lg-pill" /> start, end
            </span>
            <span>
              <i className="lg-rect" /> step
            </span>
            <span>
              <i className="lg-sub" /> call
            </span>
            <span>
              <i className="lg-dia" /> decision
            </span>
            <span>
              <i className="lg-hex" /> loop
            </span>
            <span>
              <i className="lg-par" /> input, output
            </span>
            <span>
              <i className="lg-cyl" /> data store
            </span>
          </div>
        </div>
        {sideOpen && (
          <aside className="cg-fv__side" aria-label="Workflow details">
            <div className="cg-seg cg-seg--sm" role="tablist" aria-label="Workflow details">
              <button type="button" role="tab" aria-selected={tab === 'io'} aria-pressed={tab === 'io'} onClick={() => setTab('io')} data-testid="wf-tab-io">
                Inputs and outputs
              </button>
              <button type="button" role="tab" aria-selected={tab === 'path'} aria-pressed={tab === 'path'} onClick={() => setTab('path')} data-testid="wf-tab-path">
                Path and simulation
              </button>
            </div>
            <div className="cg-fv__scroll cg-scroll-fade">
              {tab === 'io' ? (
                <IOPanel m={model} picked={picked} setPicked={setPicked} onToggle={toggle} />
              ) : (
                <PathPanel
                  m={model}
                  steps={steps}
                  step={step}
                  playing={playing}
                  speed={speed}
                  choices={choices}
                  path={path}
                  onChoose={choose}
                  onPlay={play}
                  onPause={() => setPlaying(false)}
                  onStep={() => {
                    setPlaying(false);
                    setStep((s) => Math.min(steps.length - 1, s + 1));
                  }}
                  onBack={() => {
                    setPlaying(false);
                    setStep((s) => s - 1);
                  }}
                  onReset={() => {
                    setPlaying(false);
                    setStep(-1);
                  }}
                  onSpeed={setSpeed}
                  onJump={(i) => {
                    setPlaying(false);
                    setStep(i);
                  }}
                />
              )}
            </div>
          </aside>
        )}
      </div>
    </section>
  );
}
