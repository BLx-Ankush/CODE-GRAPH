// One architectural component on the canvas. Click selects, double-click or
// the expand control drills into its internal structure (semantic zoom).
import { memo } from 'react';
import { Handle, Position, type NodeProps } from '@xyflow/react';
import { AppWindow, Boxes, Braces, ChevronRight, FileCode2, FunctionSquare, Layers } from 'lucide-react';
import type { CgNode } from '@/graph/layout';
import { cls } from '@/lib/motion';
import { useStore } from '@/state/store';
import { ConflictIndicator } from './ui';

const ICON = { app: AppWindow, feature: Layers, module: FileCode2, function: FunctionSquare, statement: Braces, frame: Boxes };
const CHANGE = { added: 'Proposed new', modified: 'Modified', removed: 'Proposed removal', existing: 'Context' } as const;
const VALIDATION = { passed: 'Checks passed', failed: 'Test failed', skipped: 'Checks skipped', unchecked: 'Unchecked' } as const;

function Handles() {
  return (
    <>
      <Handle id="t-t" type="target" position={Position.Top} isConnectable={false} />
      <Handle id="l-t" type="target" position={Position.Left} isConnectable={false} />
      <Handle id="b-t" type="target" position={Position.Bottom} isConnectable={false} />
      <Handle id="b-s" type="source" position={Position.Bottom} isConnectable={false} />
      <Handle id="r-s" type="source" position={Position.Right} isConnectable={false} />
    </>
  );
}

export const ArchitectureNode = memo(function ArchitectureNode({ data }: NodeProps<CgNode>) {
  const openConflict = useStore((s) => s.openConflict);
  const drillInto = useStore((s) => s.drillInto);
  const known = useStore((s) => !!s.idx?.byId.has(data.refId));
  const Icon = ICON[data.role];
  const c = data.conflict;
  const expandable = known && data.role !== 'statement' && (data.childCount ?? 0) > 0;
  const tone = c?.kind ? (c.kind === 'affected' ? 'affected' : c.severity === 'error' ? 'error' : 'warning') : data.validation === 'failed' ? 'error' : null;
  return (
    <div
      className={cls(
        'cg-node',
        `cg-node--${data.role}`,
        tone && `has-${tone}`,
        c?.kind && `is-${c.kind}`,
        data.neighbor && 'is-neighbor',
        data.selected && 'is-selected',
        data.highlighted && 'is-hi',
        data.related && 'is-related',
        data.dimmed && 'is-dim',
        data.processing && 'is-processing',
        data.change && `is-${data.change}`,
      )}
      data-node={data.refId}
    >
      <Handles />
      {c && <ConflictIndicator conflict={c} onOpen={() => openConflict(data.refId)} />}
      <div className="cg-node__head">
        <Icon className="cg-node__icon" size={13} aria-hidden="true" />
        <span className="cg-node__type">{data.neighbor ? `${data.typeLabel} · ${data.neighbor}` : data.typeLabel}</span>
        {data.change && data.change !== 'existing' && <span className={`cg-change cg-change--${data.change}`}>{CHANGE[data.change]}</span>}
        {data.processing && <span className="cg-change cg-change--processing">Processing</span>}
      </div>
      <div className="cg-node__name" title={data.label}>
        {data.label}
      </div>
      {data.description && data.role !== 'statement' && <div className="cg-node__desc">{data.description}</div>}
      {data.changeNotes.length > 0 && (
        <ul className="cg-node__notes">
          {data.changeNotes.map((n) => (
            <li key={n}>{n}</li>
          ))}
        </ul>
      )}
      <div className="cg-node__foot">
        {data.meta && <span className="cg-node__meta">{data.meta}</span>}
        {data.validation && data.role !== 'statement' && !data.change && (
          <span className={cls('cg-node__val', `is-${data.validation}`)}>{VALIDATION[data.validation]}</span>
        )}
        {expandable && (
          <button
            type="button"
            className="cg-node__expand nodrag"
            aria-label={`Open ${data.label}: ${data.childCount} ${data.childNoun}${data.childCount === 1 ? '' : 's'}`}
            title={`Open ${data.label} (double-click)`}
            data-testid="expand-node"
            onClick={(e) => {
              e.stopPropagation();
              drillInto(data.refId);
            }}
          >
            {data.childCount} {data.childNoun}
            {data.childCount === 1 ? '' : 's'} <ChevronRight size={12} aria-hidden="true" />
          </button>
        )}
      </div>
    </div>
  );
});

/** The parent component kept in view after drilling in (feature, module or function frame). */
export const FrameNode = memo(function FrameNode({ data }: NodeProps<CgNode>) {
  const openConflict = useStore((s) => s.openConflict);
  const c = data.conflict;
  return (
    <div className={cls('cg-frame', `cg-frame--${data.frameKind}`, c?.kind && `has-${c.kind === 'affected' ? 'affected' : c.severity === 'error' ? 'error' : 'warning'}`, data.change && `is-${data.change}`)} data-node={data.refId}>
      <Handles />
      <div className="cg-frame__head">
        <span className="cg-frame__type">{data.typeLabel}</span>
        <span className="cg-frame__name">{data.label}</span>
        {c && <ConflictIndicator conflict={c} size="sm" onOpen={() => openConflict(data.refId)} testId="frame-conflict" />}
        {data.description && <span className="cg-frame__desc">{data.description}</span>}
      </div>
    </div>
  );
});
