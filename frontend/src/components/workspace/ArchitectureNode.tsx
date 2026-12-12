// One architectural component: name, type icon, one line of metadata, an
// expand affordance and its "?" marker. Details live in popovers and panels.
// Click selects, drag moves, double-click or the chevron drills in.
//
// Motion: the card springs in when it mounts (a new level, a revealed batch, a proposed
// module). The spring runs on an inner shell, never on React Flow's wrapper, so the
// wrapper's translate() (drag and saved positions) is untouched. Handles sit outside the
// shell, so edge anchors are measured on the unscaled box.
import { memo } from 'react';
import { Handle, Position, type NodeProps } from '@xyflow/react';
import { motion } from 'motion/react';
import { NODE_SPRING, PROPOSED_SPRING } from '@/components/motion';
import { AppWindow, ArrowLeftRight, Braces, Brain, ChevronRight, Cpu, Database, File, FileCode2, FileSpreadsheet, Folder, FunctionSquare, Globe, KeyRound, Layers, MessagesSquare, Monitor, Package, Plus, Server, Table2, Zap } from 'lucide-react';
import type { CgNode } from '@/graph/layout';
import { scopeKey } from '@/graph/layout';
import { cls } from '@/lib/motion';
import { useStore } from '@/state/store';
import { ConflictIndicator } from './ui';
import { AccessBadge, IdentityMark, RollupBadge, useAccessOf } from './SecurityPanel';

const ICON = { app: AppWindow, feature: Layers, folder: Folder, module: FileCode2, function: FunctionSquare, statement: Braces, more: Plus, frame: Layers };
const RESOURCE_ICON: Record<string, typeof Package> = {
  package: Package, database: Database, table: Table2, dataset: FileSpreadsheet, file: File, queue: MessagesSquare, topic: MessagesSquare, api: Globe, service: Server, model: Brain,
  program: Cpu, transaction: ArrowLeftRight, screen: Monitor, cache: Zap, 'auth-provider': KeyRound,
};
const CHANGE = { added: 'New', modified: 'Modified', removed: 'Removal', existing: 'Context' } as const;
const VALIDATION = { passed: 'Checks passed', failed: 'Test failed', skipped: 'Checks skipped', unchecked: 'Unchecked' } as const;

const SIDES = [
  ['t', Position.Top],
  ['r', Position.Right],
  ['b', Position.Bottom],
  ['l', Position.Left],
] as const;

const MOUNT = { initial: { opacity: 0, scale: 0.96 }, animate: { opacity: 1, scale: 1 }, transition: NODE_SPRING } as const;
/** Builder's proposed components (ids prefixed new:) resolve out of a blur, so predicted work reads as arriving. */
const MOUNT_PROPOSED = { initial: { opacity: 0, scale: 0.9, filter: 'blur(4px)' }, animate: { opacity: 1, scale: 1, filter: 'blur(0px)', transitionEnd: { filter: 'none' } }, transition: PROPOSED_SPRING } as const;

function Handles() {
  return (
    <>
      {SIDES.map(([s, p]) => (
        <Handle key={`s-${s}`} id={`s-${s}`} type="source" position={p} isConnectable={false} />
      ))}
      {SIDES.map(([s, p]) => (
        <Handle key={`t-${s}`} id={`t-${s}`} type="target" position={p} isConnectable={false} />
      ))}
    </>
  );
}

export function drill(refId: string, data: CgNode['data']) {
  const s = useStore.getState();
  if (data.role === 'more') return s.revealMore(scopeKey(s.scope));
  if (data.drill?.kind === 'folder') return s.drillFolder(data.drill.featureId, data.drill.folder);
  if (data.drill?.kind === 'node' && s.idx?.byId.has(refId)) return s.drillInto(refId);
}

export const ArchitectureNode = memo(function ArchitectureNode({ data }: NodeProps<CgNode>) {
  const openConflict = useStore((s) => s.openConflict);
  const access = useAccessOf(data.refId);
  const Icon = (data.resourceType && RESOURCE_ICON[data.resourceType]) || ICON[data.role];
  const c = data.conflict;
  if (data.role === 'more') {
    return (
      <>
        <Handles />
        <motion.div className="cg-node-shell" {...MOUNT}>
          <div className="cg-node cg-node--more" data-node={data.refId}>
            <button
              type="button"
              className="cg-more nodrag"
              onClick={(e) => {
                // The node's own click handler reveals too; one click must reveal one batch.
                e.stopPropagation();
                drill(data.refId, data);
              }}
              data-testid="show-more"
            >
              <Plus size={13} /> {data.label}
            </button>
            <span className="cg-node__meta">{data.meta}</span>
          </div>
        </motion.div>
      </>
    );
  }
  const drillable = !!data.drill && (data.childCount ?? 1) > 0;
  const tone = c?.kind ? (c.kind === 'affected' ? 'affected' : c.severity === 'error' ? 'error' : 'warning') : null;
  const mount = data.refId.startsWith('new:') ? MOUNT_PROPOSED : MOUNT;
  return (
    <>
      <Handles />
      <motion.div className="cg-node-shell" {...mount}>
        <div
          className={cls(
            'cg-node',
            `cg-node--${data.role}`,
            tone && `has-${tone}`,
            c?.kind && `is-${c.kind}`,
            data.external && 'is-external',
            data.selected && 'is-selected',
            data.highlighted && 'is-hi',
            data.related && 'is-related',
            data.dimmed && 'is-dim',
            data.focused && 'is-focused',
            data.processing && 'is-processing',
            data.change && `is-${data.change}`,
            data.unfocused && 'is-unfocused',
            data.context && 'is-context',
          )}
          data-node={data.refId}
          data-access={access?.entry?.state ?? (access?.rollup ? 'rollup' : undefined)}
          title={data.description ? `${data.label}\n${data.description}` : data.label}
        >
          {c && <ConflictIndicator conflict={c} onOpen={() => openConflict(data.refId)} />}
          <div className="cg-node__row">
            <Icon className="cg-node__icon" size={14} aria-hidden="true" />
            <span className="cg-node__name">{data.label}</span>
            {drillable && (
              <button
                type="button"
                className="cg-node__drill nodrag"
                aria-label={`Open ${data.label}${data.childCount ? `: ${data.childCount} ${data.childNoun}${data.childCount === 1 ? '' : 's'}` : ''}`}
                title={`Open ${data.typeLabel.toLowerCase()} (double-click)`}
                data-testid="expand-node"
                onClick={(e) => {
                  e.stopPropagation();
                  drill(data.refId, data);
                }}
              >
                <ChevronRight size={14} />
              </button>
            )}
          </div>
          <div className="cg-node__sub">
            {data.external && <span className="cg-node__ext">{data.external === 'caller' ? 'Caller' : 'Uses'}{data.externalOf ? ` · ${data.externalOf}` : ''}</span>}
            {data.change && data.change !== 'existing' && <span className={`cg-chg cg-chg--${data.change}`}>{CHANGE[data.change]}</span>}
            <span className={cls('cg-node__meta', data.role === 'statement' && 'is-mono')}>{data.meta}</span>
            {data.validation && data.role !== 'statement' && !data.change && <span className={cls('cg-val', `is-${data.validation}`)} title={VALIDATION[data.validation]} aria-label={VALIDATION[data.validation]} />}
          </div>
          {access && (access.entry || access.rollup || access.identity) && (
            <div className="cg-node__sec">
              {access.entry ? <AccessBadge state={access.entry.state} review={!!access.entry.review} /> : access.rollup ? <RollupBadge r={access.rollup} /> : null}
              {access.identity && <IdentityMark providers={access.identity} />}
            </div>
          )}
          {data.changeNotes.length > 0 && (
            <ul className="cg-node__notes">
              {data.changeNotes.map((n) => (
                <li key={n}>{n}</li>
              ))}
            </ul>
          )}
        </div>
      </motion.div>
    </>
  );
});

/** The parent component kept in view after drilling in. Drag it by its header; its body lets the canvas pan. */
export const FrameNode = memo(function FrameNode({ data }: NodeProps<CgNode>) {
  const openConflict = useStore((s) => s.openConflict);
  const c = data.conflict;
  const Icon = ICON[data.frameKind === 'folder' ? 'folder' : data.frameKind === 'module' ? 'module' : data.frameKind === 'function' ? 'function' : 'feature'];
  return (
    <div className={cls('cg-frame', `cg-frame--${data.frameKind}`, c?.kind && `has-${c.kind === 'affected' ? 'affected' : c.severity === 'error' ? 'error' : 'warning'}`, data.change && `is-${data.change}`)} data-node={data.refId}>
      <div className="cg-frame__head" title="Drag to move this group">
        <Icon size={13} className="cg-frame__icon" aria-hidden="true" />
        <span className="cg-frame__name">{data.label}</span>
        {c && <ConflictIndicator conflict={c} size="sm" onOpen={() => openConflict(data.refId)} testId="frame-conflict" />}
        {data.meta && <span className="cg-frame__meta">{data.meta}</span>}
      </div>
    </div>
  );
});
