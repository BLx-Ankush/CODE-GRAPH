// The Flow tab: for the selected application, feature, module, function or line, where its input
// comes from and in what form, what it does with it, and where the output goes. Components sit in
// layers (entry, logic, data access, tables and queues, databases), each arrow carries what is passed
// and what comes back with its evidence, and a simulation walks the recorded path step by step.
// Nothing is executed: every step comes from the static analysis and says how well it is known.
import { memo, useEffect, useMemo, useState } from 'react';
import { Background, BackgroundVariant, BaseEdge, Controls, EdgeLabelRenderer, Handle, MarkerType, Position, ReactFlow, getBezierPath, useReactFlow, type Edge, type EdgeProps, type Node, type NodeProps } from '@xyflow/react';
import { ArrowRight, Check, CircleHelp, CircleX, PanelRight, Pause, Play, RotateCcw, SkipBack, SkipForward, TriangleAlert } from 'lucide-react';
import { LAYERS, buildFlow, layoutFlow, linkVerb, type FlowItem, type FlowLink, type FlowModel, ITEM } from '@/graph/flow';
import { contractChecks, traceOf, type TraceStep } from '@/graph/flowTrace';
import { spanText } from '@/graph/model';
import { cls, useReducedMotion } from '@/lib/motion';
import { securityIndex } from '@/graph/security';
import { AccessBadge } from './SecurityPanel';
import { scopeNode, useStore } from '@/state/store';

type Phase = 'idle' | 'active' | 'done' | 'dim' | 'blocked' | 'unreached';

interface UnitData extends Record<string, unknown> {
  item: FlowItem;
  phase: Phase;
  selected: boolean;
}
interface LaneData extends Record<string, unknown> {
  label: string;
  hint: string;
  count: number;
  h: number;
}
interface EdgeData extends Record<string, unknown> {
  label: string;
  inferred: boolean;
  phase: Phase;
  issue: 'broken' | 'carries' | null;
  /** A cross-language call into a route with no protecting rule (shown with the security overlay on). */
  open: boolean;
  packet: string | null;
  dur: number;
  key: number;
}

const clip = (s: string, n: number) => (s.length > n ? `${s.slice(0, n - 1)}…` : s);

export function StageSwitch({ className }: { className?: string }) {
  const view = useStore((s) => s.stageView);
  const set = useStore((s) => s.setStageView);
  return (
    <div className={cls('cg-seg cg-seg--sm', className)} role="group" aria-label="Stage view" data-testid="stage-switch">
      <button type="button" aria-pressed={view === 'map'} onClick={() => set('map')} title="The architecture map" data-testid="stage-map">
        Map
      </button>
      <button type="button" aria-pressed={view === 'flow'} onClick={() => set('flow')} title="Inputs, outputs and flow of the selection, with simulation" data-testid="stage-flow">
        Flow
      </button>
      <button type="button" aria-pressed={view === 'workflow'} onClick={() => set('workflow')} title="What the selection takes in, how it processes it and what it sends out, as a flowchart" data-testid="stage-workflow">
        Workflow
      </button>
    </div>
  );
}

const UnitNode = memo(function UnitNode({ data }: NodeProps<Node<UnitData>>) {
  const { item, phase, selected } = data;
  const access = useStore((s) => (s.idx ? securityIndex(s.idx).byId.get(item.id) : undefined));
  const subject = item.place === 'subject';
  return (
    <div className={cls('cg-fu', `is-${item.layer}`, subject && 'is-subject', selected && 'is-selected', item.issue && `has-${item.issue.kind === 'affected' ? 'affected' : item.issue.severity === 'error' ? 'error' : 'warning'}`, phase !== 'idle' && `is-${phase}`)} data-testid="flow-unit" data-id={item.id} data-place={item.place} title={item.label}>
      <Handle type="target" position={Position.Left} isConnectable={false} />
      <div className="cg-fu__top">
        <span className="cg-fu__type">{item.typeLabel}</span>
        {item.language && <span className="cg-fu__lang">{item.language}</span>}
        {access && (
          <span className="cg-fu__lock">
            <AccessBadge state={access.state} review={!!access.review} compact />
          </span>
        )}
      </div>
      {item.issue && (
        <span className="cg-fu__issue" title={item.issue.refs.map((r) => `${r.severity}: ${r.message}`).join('\n')} data-testid="flow-issue">
          <TriangleAlert size={11} aria-hidden="true" />
          {item.issue.kind === 'affected' ? 'uses code with a finding' : item.issue.kind === 'contains' ? `inside: ${item.issue.refs.length} finding${item.issue.refs.length === 1 ? '' : 's'}` : `${item.issue.own} finding${item.issue.own === 1 ? '' : 's'} here`}
        </span>
      )}
      <strong className="cg-fu__name">{item.label}</strong>
      <span className="cg-fu__sub">{item.route ?? item.technology ?? (item.inputs.length || item.outputs.length ? `${item.inputs.length} in · ${item.outputs.length} out` : '')}</span>
      <Handle type="source" position={Position.Right} isConnectable={false} />
    </div>
  );
});

const LaneNode = memo(function LaneNode({ data }: NodeProps<Node<LaneData>>) {
  return (
    <div className={cls('cg-lane', data.count === 0 && 'is-empty')} style={{ height: data.h }} title={data.hint}>
      <span className="cg-lane__label">{data.label}</span>
      <span className="cg-lane__count">{data.count === 0 ? 'none in this flow' : data.count}</span>
    </div>
  );
});

function FlowEdge({ id, sourceX, sourceY, targetX, targetY, sourcePosition, targetPosition, markerEnd, data }: EdgeProps<Edge<EdgeData>>) {
  const reduced = useReducedMotion();
  const d = data!;
  const [path, lx, ly] = getBezierPath({ sourceX, sourceY, targetX, targetY, sourcePosition, targetPosition });
  return (
    <>
      <BaseEdge id={id} path={path} markerEnd={markerEnd} className={cls('cg-fe', d.inferred && 'is-inferred', d.issue && `has-${d.issue}`, d.open && !d.issue && 'has-open', `is-${d.phase}`)} />
      {d.phase === 'active' && !reduced && (
        <circle r={5} className="cg-fe__packet" key={d.key}>
          <animateMotion dur={`${d.dur}ms`} path={path} fill="freeze" />
        </circle>
      )}
      <EdgeLabelRenderer>
        <div className={cls('cg-fe__label nodrag nopan', `is-${d.phase}`, d.inferred && 'is-inferred', d.issue && `has-${d.issue}`)} style={{ transform: `translate(-50%, -50%) translate(${lx}px, ${ly}px)` }}>
          {d.issue && '⚠ '}
          {d.label}
          {d.phase === 'active' && d.packet && <span className="cg-fe__packet-text">{d.packet}</span>}
        </div>
      </EdgeLabelRenderer>
    </>
  );
}

/** Re-fits the view when the subject, the detail level or the available width changes. */
function FitOnChange({ token }: { token: string }) {
  const rf = useReactFlow();
  const reduced = useReducedMotion();
  useEffect(() => {
    const t = setTimeout(() => void rf.fitView({ padding: 0.1, minZoom: 0.5, maxZoom: 1, duration: reduced ? 0 : 200 }), 60);
    return () => clearTimeout(t);
  }, [rf, token, reduced]);
  return null;
}

const nodeTypes = { unit: UnitNode, lane: LaneNode };
const edgeTypes = { flow: FlowEdge };

const Cert = ({ c }: { c: 'exact' | 'inferred' }) => (
  <span className={cls('cg-cert', c === 'inferred' ? 'is-inferred' : 'is-exact')} title={c === 'inferred' ? 'Inferred: matched by a documented rule' : 'Exact: stated in the source'}>
    {c}
  </span>
);

function LinkRow({ link, dir, model }: { link: FlowLink; dir: 'in' | 'out'; model: FlowModel }) {
  const select = useStore((s) => s.selectNode);
  const openSpan = useStore((s) => s.openSpan);
  const otherId = dir === 'in' ? link.fromId : link.toId;
  const other = model.items.find((i) => i.id === otherId);
  const first = link.items[0];
  return (
    <li className="cg-fr" data-testid="flow-row">
      <div className="cg-fr__head">
        <span className="cg-fr__verb">{dir === 'in' ? 'from' : linkVerb(link.kind)}</span>
        <button type="button" className="cg-fr__who" onClick={() => other && select(other.focusId)} title={other ? `Show the flow of ${other.label}` : undefined}>
          {other?.label ?? otherId}
        </button>
        {dir === 'in' && <span className="cg-fr__verb is-soft">{linkVerb(link.kind)}</span>}
        <Cert c={link.confidence} />
      </div>
      <dl className="cg-fr__io">
        <dt>Passes in</dt>
        <dd>{clip(first.input, 140)}</dd>
        <dt>Comes back</dt>
        <dd>{clip(first.output, 140)}</dd>
      </dl>
      {link.issue && (
        <div className={cls('cg-fr__issue', `is-${link.issue.state}`)} data-testid="flow-link-issue">
          <strong>{link.issue.state === 'broken' ? 'Not established correctly' : 'A finding travels along this connection'}</strong>
          {link.issue.refs.slice(0, 2).map((r) => (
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
        {first.span && (
          <button type="button" className="code-pill is-link" onClick={() => openSpan(first.span!, 'node')} title={first.rule ? `Evidence (${first.rule})` : 'Open the line'}>
            {spanText(first.span)}
          </button>
        )}
        {link.items.length > 1 && (
          <details className="cg-fr__more">
            <summary>{link.items.length - 1} more</summary>
            <ul>
              {link.items.slice(1, 12).map((it, i) => (
                <li key={i}>
                  <code>{clip(it.input, 80)}</code> → <code>{clip(it.output, 60)}</code>
                  {it.span && (
                    <button type="button" className="code-pill is-link" onClick={() => openSpan(it.span!, 'node')}>
                      {spanText(it.span)}
                    </button>
                  )}
                </li>
              ))}
            </ul>
          </details>
        )}
      </div>
    </li>
  );
}

const STATUS_TEXT = { verified: 'verified', inferred: 'inferred', check: 'check', broken: 'broken', blocked: 'stops here', unreached: 'not reached' } as const;

function Simulation({ model, steps, step, playing, speed, onPlay, onPause, onStep, onBack, onReset, onSpeed, onJump }: {
  model: FlowModel;
  steps: TraceStep[];
  step: number;
  playing: boolean;
  speed: number;
  onPlay: () => void;
  onPause: () => void;
  onStep: () => void;
  onBack: () => void;
  onReset: () => void;
  onSpeed: (n: number) => void;
  onJump: (i: number) => void;
}) {
  const idx = useStore((s) => s.idx)!;
  const checks = useMemo(() => contractChecks(idx, model), [idx, model]);
  const label = (id: string) => model.items.find((i) => i.id === id)?.label ?? id;
  const cur = step >= 0 ? steps[step] : null;
  return (
    <div className="cg-sim" data-testid="flow-sim">
      <p className="cg-sim__note">Follows the recorded relationships from where work enters to where it ends. Nothing is run: each step shows what the source says is passed and returned.</p>
      <div className="cg-sim__ctl" role="toolbar" aria-label="Simulation controls">
        <button type="button" className="cg-icon-btn" onClick={onBack} disabled={step < 0} aria-label="Previous step" title="Previous step" data-testid="sim-back">
          <SkipBack size={14} />
        </button>
        {playing ? (
          <button type="button" className="cg-tool is-on" onClick={onPause} data-testid="sim-pause">
            <Pause size={13} /> Pause
          </button>
        ) : (
          <button type="button" className="cg-tool is-on" onClick={onPlay} disabled={!steps.length} data-testid="sim-play">
            <Play size={13} /> {step >= steps.length - 1 && step >= 0 ? 'Replay' : step >= 0 ? 'Resume' : 'Simulate'}
          </button>
        )}
        <button type="button" className="cg-icon-btn" onClick={onStep} disabled={!steps.length || step >= steps.length - 1} aria-label="Next step" title="Next step" data-testid="sim-step">
          <SkipForward size={14} />
        </button>
        <button type="button" className="cg-icon-btn" onClick={onReset} disabled={step < 0} aria-label="Reset simulation" title="Reset" data-testid="sim-reset">
          <RotateCcw size={14} />
        </button>
        <select className="cg-sim__speed" value={speed} onChange={(e) => onSpeed(Number(e.target.value))} aria-label="Simulation speed">
          <option value={0.5}>0.5×</option>
          <option value={1}>1×</option>
          <option value={2}>2×</option>
          <option value={4}>4×</option>
        </select>
        <span className="cg-sim__count" data-testid="sim-count">
          {step >= 0 ? step + 1 : 0} / {steps.length}
        </span>
      </div>
      {!steps.length && <p className="cg-sim__empty">There is no recorded path to follow from here. The component has no connections the analysis could read.</p>}
      {cur && (
        <div className={cls('cg-sim__now', `is-${cur.status}`)} data-testid="sim-now">
          <strong>
            {cur.kind === 'process' ? (
              <>
                {label(cur.fromId)} cannot go on
              </>
            ) : (
              <>
                {label(cur.fromId)} <ArrowRight size={12} aria-hidden="true" /> {label(cur.toId)}
              </>
            )}
          </strong>
          <dl>
            <dt>Passes in</dt>
            <dd>{cur.input}</dd>
            <dt>Comes back</dt>
            <dd>{cur.output}</dd>
            <dt>{cur.status === 'blocked' || cur.status === 'broken' || cur.status === 'unreached' ? 'Problem' : 'Known by'}</dt>
            <dd>{cur.reason}</dd>
          </dl>
          {cur.issues.slice(0, 3).map((r) => r.span && (
            <button key={r.id} type="button" className="code-pill is-link" onClick={() => useStore.getState().openSpan(r.span!, 'node')}>
              {spanText(r.span)}
            </button>
          ))}
        </div>
      )}
      <ol className="cg-sim__steps">
        {steps.map((s, i) => (
          <li key={s.linkId}>
            <button type="button" className={cls('cg-sim__step', i === step && 'is-current', i < step && 'is-past')} onClick={() => onJump(i)} data-testid="sim-step-row">
              <span className="cg-sim__n">{s.n}</span>
              <span className="cg-sim__txt">
                {label(s.fromId)} → {label(s.toId)}
              </span>
              <span className={cls('cg-sim__st', `is-${s.status}`)}>{STATUS_TEXT[s.status]}</span>
            </button>
          </li>
        ))}
      </ol>
      <h4 className="cg-insp__label">Contract checks</h4>
      <ul className="cg-fchks" data-testid="flow-checks">
        {checks.map((c) => (
          <li key={c.id} className={cls('cg-fchk', `is-${c.state}`)}>
            {c.state === 'pass' ? <Check size={13} aria-label="Passed" /> : c.state === 'fail' ? <CircleX size={13} aria-label="Failed" /> : c.state === 'warn' ? <TriangleAlert size={13} aria-label="Needs attention" /> : <CircleHelp size={13} aria-label="Not determined" />}
            <span>
              <strong>{c.title}</strong>
              <em>{c.detail}</em>
            </span>
          </li>
        ))}
      </ul>
    </div>
  );
}

function InterfacePanel({ model }: { model: FlowModel }) {
  const idx = useStore((s) => s.idx)!;
  const subject = idx.byId.get(model.subjectId);
  const item = model.items.find((i) => i.id === model.subjectId);
  const isInside = (id: string) => {
    const p = model.items.find((i) => i.id === id)?.place;
    return p === 'subject' || p === 'inner';
  };
  const inbound = model.links.filter((l) => !isInside(l.fromId) && isInside(l.toId));
  const outbound = model.links.filter((l) => isInside(l.fromId) && !isInside(l.toId));
  const inner = model.links.filter((l) => isInside(l.fromId) && isInside(l.toId) && l.kind !== 'contains');
  const byLayer = LAYERS.map((l) => ({ ...l, n: model.items.filter((i) => i.layer === l.id).length }));
  const brokenIn = inbound.filter((l) => l.issue);
  const brokenOut = outbound.filter((l) => l.issue);
  const nameOf = (id: string) => model.items.find((i) => i.id === id)?.label ?? id;
  return (
    <div className="cg-fpanel" data-testid="flow-interface">
      {item?.issue && item.issue.kind !== 'affected' && (
        <section className={cls('cg-fpanel__alert', item.issue.severity === 'error' ? 'is-error' : 'is-warning')} data-testid="flow-subject-issue">
          <h4 className="cg-insp__label">{item.issue.severity === 'error' ? 'This component has errors and cannot finish its work' : 'This component has warnings'}</h4>
          <p>
            {item.issue.severity === 'error'
              ? 'It receives its input, but the code below stops it from producing its output. Fix these first.'
              : 'It runs, but these should be checked.'}
          </p>
          <ul>
            {item.issue.refs.slice(0, 4).map((r) => (
              <li key={r.id}>
                <span>{clip(r.message, 220)}</span>
                {r.span && (
                  <button type="button" className="code-pill is-link" onClick={() => useStore.getState().openSpan(r.span!, 'node')}>
                    {spanText(r.span)}
                  </button>
                )}
              </li>
            ))}
          </ul>
        </section>
      )}
      {brokenIn.length + brokenOut.length > 0 && (
        <section className="cg-fpanel__alert is-error" data-testid="flow-broken-links">
          <h4 className="cg-insp__label">Connections not established correctly</h4>
          <ul>
            {[...brokenIn, ...brokenOut].slice(0, 6).map((l) => (
              <li key={l.id}>
                <span>
                  {nameOf(l.fromId)} → {nameOf(l.toId)}: {clip(l.issue!.refs[0]?.message ?? '', 160)}
                </span>
              </li>
            ))}
          </ul>
        </section>
      )}
      {subject?.detail?.description && (
        <section>
          <h4 className="cg-insp__label">Intended role</h4>
          <p className="cg-fpanel__desc">{subject.detail.description}</p>
        </section>
      )}
      {item && (item.inputs.length > 0 || item.outputs.length > 0) && (
        <section>
          <h4 className="cg-insp__label">Declared interface</h4>
          <dl className="cg-fr__io">
            <dt>Takes</dt>
            <dd>{item.inputs.length ? item.inputs.map((p) => <code key={p}>{p}</code>) : 'nothing'}</dd>
            <dt>Returns</dt>
            <dd>{item.outputs.length ? item.outputs.map((p) => <code key={p}>{p}</code>) : 'not stated in the source'}</dd>
          </dl>
        </section>
      )}
      {(model.scope === 'application' || model.scope === 'feature') && (
        <section>
          <h4 className="cg-insp__label">Layers</h4>
          <ul className="cg-layersum">
            {byLayer.map((l) => (
              <li key={l.id} title={l.hint}>
                <span>{l.label}</span>
                <b>{l.n}</b>
              </li>
            ))}
          </ul>
        </section>
      )}
      <section>
        <h4 className="cg-insp__label">Receives · {inbound.length}</h4>
        {inbound.length ? (
          <ul className="cg-fr__list">
            {inbound.map((l) => (
              <LinkRow key={l.id} link={l} dir="in" model={model} />
            ))}
          </ul>
        ) : (
          <p className="cg-fpanel__none">{model.scope === 'application' ? 'The whole application is shown, so inputs from outside it are not part of the analysis.' : 'Nothing in the analyzed code feeds this. It may be an entry point, or be used from outside the project.'}</p>
        )}
      </section>
      <section>
        <h4 className="cg-insp__label">Sends · {outbound.length}</h4>
        {outbound.length ? (
          <ul className="cg-fr__list">
            {outbound.map((l) => (
              <LinkRow key={l.id} link={l} dir="out" model={model} />
            ))}
          </ul>
        ) : (
          <p className="cg-fpanel__none">{model.scope === 'application' ? 'The whole application is shown, so outputs to the outside are not part of the analysis.' : 'No outgoing call, write or message was found.'}</p>
        )}
      </section>
      {inner.length > 0 && (
        <section>
          <h4 className="cg-insp__label">Inside · {inner.length}</h4>
          <ul className="cg-fr__list">
            {inner.slice(0, 40).map((l) => (
              <LinkRow key={l.id} link={l} dir="out" model={model} />
            ))}
          </ul>
        </section>
      )}
      {model.notes.map((n) => (
        <p key={n} className="cg-fpanel__none">
          {n}.
        </p>
      ))}
    </div>
  );
}

export function FlowView() {
  const idx = useStore((s) => s.idx);
  const selection = useStore((s) => s.selection.nodeId);
  const conflicts = useStore((s) => s.conflicts);
  const overlay = useStore((s) => s.securityOverlay);
  const scope = useStore((s) => s.scope);
  const select = useStore((s) => s.selectNode);
  const goTo = useStore((s) => s.goTo);
  const reduced = useReducedMotion();
  const [lines, setLines] = useState(false);
  const subjectId = idx && selection && idx.byId.has(selection) ? selection : scopeNode(scope);
  const model = useMemo(() => (idx ? buildFlow(idx, subjectId, { lines, conflicts }) : null), [idx, subjectId, lines, conflicts]);
  const layout = useMemo(() => (model ? layoutFlow(model) : null), [model]);
  const steps = useMemo(() => (model ? traceOf(model) : []), [model]);
  const [tab, setTab] = useState<'interface' | 'simulate'>('interface');
  const [step, setStep] = useState(-1);
  const [playing, setPlaying] = useState(false);
  const [speed, setSpeed] = useState(1);
  const [sideOpen, setSideOpen] = useState(true);
  const inspector = useStore((s) => s.flowInspector);
  const setInspector = useStore((s) => s.setFlowInspector);
  const ms = Math.round(1500 / speed);

  useEffect(() => {
    setStep(-1);
    setPlaying(false);
  }, [subjectId, idx]);
  useEffect(() => {
    if (!playing) return;
    const t = setTimeout(() => {
      if (step >= steps.length - 1) setPlaying(false);
      else setStep(step + 1);
    }, ms);
    return () => clearTimeout(t);
  }, [playing, step, steps.length, ms]);

  const nodes = useMemo<Node[]>(() => {
    if (!model || !layout) return [];
    const simOn = step >= 0;
    const cur = steps[step];
    const seenIds = new Set(steps.slice(0, step).filter((s) => s.status !== 'unreached').flatMap((s) => [s.fromId, s.toId]));
    const lanes: Node[] = layout.lanes.map((l) => ({
      id: `lane:${l.id}`, type: 'lane', position: { x: l.x - 10, y: 0 }, draggable: false, selectable: false, focusable: false, zIndex: -1,
      style: { width: l.w + 20, height: layout.height + 8 }, data: { label: LAYERS.find((x) => x.id === l.id)!.label, hint: LAYERS.find((x) => x.id === l.id)!.hint, count: l.count, h: layout.height + 8 } satisfies LaneData,
    }));
    const units: Node[] = model.items.map((it) => {
      const phase: Phase = !simOn ? 'idle' : cur && (cur.fromId === it.id || cur.toId === it.id) ? (cur.status === 'blocked' ? 'blocked' : cur.status === 'unreached' ? 'unreached' : 'active') : steps.slice(0, step).some((s) => s.status === 'blocked' && s.fromId === it.id) ? 'blocked' : seenIds.has(it.id) ? 'done' : 'dim';
      return { id: it.id, type: 'unit', position: layout.positions[it.id], draggable: false, style: { width: ITEM.w }, data: { item: it, phase, selected: it.id === selection } satisfies UnitData };
    });
    return [...lanes, ...units];
  }, [model, layout, step, steps, selection]);

  const edges = useMemo<Edge[]>(() => {
    if (!model) return [];
    const simOn = step >= 0;
    const sec = overlay && idx ? securityIndex(idx) : null;
    const unprotected = (id: string) => {
      const e = sec?.byId.get(id);
      return e?.kind === 'http' && (e.state === 'open' || e.state === 'none');
    };
    const idxOf = new Map(steps.map((s, i) => [s.linkId, i]));
    return model.links.map((l) => {
      const i = idxOf.get(l.id);
      const phase: Phase = !simOn ? 'idle' : i === step ? (steps[i].status === 'unreached' ? 'unreached' : 'active') : i !== undefined && i < step ? (steps[i].status === 'unreached' ? 'unreached' : 'done') : 'dim';
      const first = l.items[0];
      return {
        id: l.id, source: l.fromId, target: l.toId, type: 'flow', markerEnd: { type: MarkerType.ArrowClosed, width: 14, height: 14 },
        data: { label: `${linkVerb(l.kind)}${l.items.length > 1 ? ` ×${l.items.length}` : ''}`, inferred: l.confidence === 'inferred', phase, issue: l.issue?.state ?? null, open: l.kind === 'cross' && unprotected(l.toId), packet: `${clip(first.input, 46)} → ${clip(first.output, 34)}`, dur: Math.min(ms * 0.8, 1400), key: step } satisfies EdgeData,
      };
    });
  }, [model, step, steps, ms, overlay, idx]);

  if (!idx || !model || !layout) return null;
  const subject = idx.byId.get(subjectId);
  const onNode = (_: unknown, n: Node) => {
    const d = n.data as Partial<UnitData>;
    if (d.item) select(d.item.focusId);
  };
  return (
    <section className="cg-fv" aria-label="Flow" data-testid="flow-view" data-subject={subjectId} data-scope={model.scope}>
      <header className="cg-fv__head">
        <StageSwitch />
        <div className="cg-fv__title">
          <strong title={subject?.label}>{subject?.label ?? 'Application'}</strong>
          <span>
            {model.scope === 'application' ? 'whole application' : model.scope} · {model.items.length} component{model.items.length === 1 ? '' : 's'} · {model.links.length} connection{model.links.length === 1 ? '' : 's'}
          </span>
        </div>
        <div className="cg-fv__legend" aria-label="Legend">
          <span>
            <i className="is-exact" /> stated in source
          </span>
          <span>
            <i className="is-inferred" /> matched by a rule
          </span>
        </div>
        {(model.scope === 'function' || lines) && (
          <button type="button" className={cls('cg-tool', lines && 'is-on')} aria-pressed={lines} onClick={() => setLines(!lines)} title="Show each line of the function and the control flow between lines" data-testid="flow-lines">
            Code lines
          </button>
        )}
        <button
          type="button"
          className="cg-tool is-on"
          onClick={() => {
            setTab('simulate');
            setSideOpen(true);
            if (!playing) {
              setStep(0);
              setPlaying(true);
            }
          }}
          disabled={!steps.length}
          data-testid="flow-simulate"
          title="Walk the recorded path of this flow step by step"
        >
          <Play size={13} /> Simulate
        </button>
        <button type="button" className={cls('cg-tool', inspector && 'is-on')} aria-pressed={inspector} onClick={() => setInspector(!inspector)} title="Show the inspector (source, fix actions) beside the flow" data-testid="flow-inspector">
          Inspector
        </button>
        <button type="button" className="cg-icon-btn" aria-pressed={sideOpen} aria-label={sideOpen ? 'Hide details' : 'Show details'} title={sideOpen ? 'Hide the inputs, outputs and simulation panel' : 'Show the inputs, outputs and simulation panel'} onClick={() => setSideOpen(!sideOpen)} data-testid="flow-side-toggle">
          <PanelRight size={15} />
        </button>
      </header>
      <div className="cg-fv__body">
        <div className="cg-fv__canvas">
          <ReactFlow
            key={subjectId}
            nodes={nodes}
            edges={edges}
            nodeTypes={nodeTypes}
            edgeTypes={edgeTypes}
            forceColorMode="dark"
            onNodeClick={onNode}
            onNodeDoubleClick={(_, n) => {
              const d = n.data as Partial<UnitData>;
              if (d.item) goTo(d.item.focusId);
            }}
            nodesDraggable={false}
            nodesConnectable={false}
            elementsSelectable
            fitView
            fitViewOptions={{ padding: 0.1, minZoom: 0.5, maxZoom: 1, duration: reduced ? 0 : 200 }}
            minZoom={0.1}
            maxZoom={1.6}
            proOptions={{ hideAttribution: true }}
            aria-label={`Flow of ${subject?.label ?? 'the application'}`}
          >
            <Background variant={BackgroundVariant.Dots} gap={24} size={1} color="var(--cg-grid)" />
            <Controls showInteractive={false} position="bottom-left" />
            <FitOnChange token={`|||`} />
          </ReactFlow>
          {model.items.length === 0 && <p className="cg-fv__empty">Nothing connects to this component in the analyzed code.</p>}
        </div>
        {sideOpen && (
        <aside className="cg-fv__side" aria-label="Flow details">
          <div className="cg-seg cg-seg--sm" role="tablist" aria-label="Flow details">
            <button type="button" role="tab" aria-selected={tab === 'interface'} aria-pressed={tab === 'interface'} onClick={() => setTab('interface')} data-testid="flow-tab-interface">
              Inputs and outputs
            </button>
            <button type="button" role="tab" aria-selected={tab === 'simulate'} aria-pressed={tab === 'simulate'} onClick={() => setTab('simulate')} data-testid="flow-tab-simulate">
              Simulation
            </button>
          </div>
          <div className="cg-fv__scroll cg-scroll-fade">
            {tab === 'interface' ? (
              <InterfacePanel model={model} />
            ) : (
              <Simulation
                model={model}
                steps={steps}
                step={step}
                playing={playing}
                speed={speed}
                onPlay={() => {
                  if (step >= steps.length - 1) setStep(0);
                  else if (step < 0) setStep(0);
                  setPlaying(true);
                }}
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
