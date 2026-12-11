// Inspector panels for a selected feature, module or function. Which panel shows comes
// from the focus policy: a feature summary, a module focus (interface and direct
// dependencies), or conflict triage (evidence and the fix first, the rest folded away).
// Sections with nothing to say are not rendered.
import { useMemo, type ReactNode } from 'react';
import { AnimatePresence, motion } from 'motion/react';
import { ArrowRight, Code2, FileCode2, FunctionSquare, Layers, X } from 'lucide-react';
import type { GraphNode } from '@/api/types';
import { explainNode } from '@/graph/explain';
import { distinctLabels, labelOf, modulesInFeature, neighborsOf, qualifiedLabel, spanText } from '@/graph/model';
import { typeLabelOf } from '@/graph/languages';
import { cls } from '@/lib/motion';
import type { FocusView } from '@/state/useFocusPlan';
import { useStore } from '@/state/store';
import { ActionButtons, MORPH } from './ActionBar';
import { CodePills } from './ConflictDetailsPopover';
import { CodeLine, HealthBadge, NodeChip, peekHandlers, usePresentId } from './inspectorParts';

const ICON = { feature: Layers, module: FileCode2, function: FunctionSquare } as const;
const KIND = { feature: 'Feature', module: 'Module', function: 'Function', statement: 'Statement', application: 'Application' } as const;

/** Interface and direct dependencies of a module or function, or null when there is nothing to show. */
function useModuleFacts(id: string) {
  const idx = useStore((s) => s.idx)!;
  return useMemo(() => {
    const n = idx.byId.get(id);
    if (!n) return null;
    const exports = n.kind === 'module' ? (idx.children.get(id) ?? []).filter((c) => c.kind === 'function' && c.detail?.exported) : [];
    const signature = n.kind === 'function' ? (n.detail?.signature ?? null) : null;
    const { callers, callees } = neighborsOf(idx, id);
    const empty = !exports.length && !signature && !callers.length && !callees.length;
    return { n, exports, signature, callers, callees, empty };
  }, [idx, id]);
}

function InterfaceAndDeps({ id }: { id: string }) {
  const idx = useStore((s) => s.idx)!;
  const f = useModuleFacts(id);
  const names = useMemo(() => (f ? distinctLabels(idx, [...f.callers, ...f.callees], id) : new Map<string, string>()), [idx, f, id]);
  if (!f || f.empty) return null;
  const shown = f.exports.slice(0, 6);
  return (
    <>
      {(f.signature || shown.length > 0) && (
        <div className="cg-insp__section">
          <h4 className="cg-insp__label">{f.signature ? 'Signature' : 'Public interface'}</h4>
          {f.signature ? (
            <pre className="cg-contract__sig is-block">
              <CodeLine text={f.signature} path={f.n.span?.path} />
            </pre>
          ) : (
            <ul className="cg-iface">
              {shown.map((fn) => (
                <li key={fn.id}>
                  <button type="button" className="cg-iface__row" onClick={() => useStore.getState().goTo(fn.id)} title={`Open ${fn.label}`} {...peekHandlers(fn.id)}>
                    <code>
                      <CodeLine text={fn.detail?.signature ?? `${fn.label}()`} path={fn.span?.path} />
                    </code>
                  </button>
                </li>
              ))}
              {f.exports.length > shown.length && <li className="cg-insp__more">{f.exports.length - shown.length} more exported</li>}
            </ul>
          )}
        </div>
      )}
      {(f.callers.length > 0 || f.callees.length > 0) && (
        <div className="cg-insp__section">
          <h4 className="cg-insp__label">Direct dependencies</h4>
          <div className="cg-deps">
            {f.callers.length > 0 && (
              <div className="cg-deps__row">
                <span className="cg-deps__dir">Used by</span>
                <div className="cg-flows">
                  {f.callers.map((c) => (
                    <NodeChip key={c} id={c} label={names.get(c) ?? labelOf(idx, c)} title={`Go to ${qualifiedLabel(idx, c)}`} />
                  ))}
                </div>
              </div>
            )}
            {f.callees.length > 0 && (
              <div className="cg-deps__row">
                <span className="cg-deps__dir">Uses</span>
                <div className="cg-flows">
                  {f.callees.map((c) => (
                    <NodeChip key={c} id={c} label={names.get(c) ?? labelOf(idx, c)} title={`Go to ${qualifiedLabel(idx, c)}`} />
                  ))}
                </div>
              </div>
            )}
          </div>
        </div>
      )}
    </>
  );
}

function ModuleRollup({ id }: { id: string }) {
  const idx = useStore((s) => s.idx)!;
  const conflicts = useStore((s) => s.conflicts);
  const goTo = useStore((s) => s.goTo);
  const modules = modulesInFeature(idx, id);
  const names = useMemo(() => distinctLabels(idx, modulesInFeature(idx, id).map((m) => m.id)), [idx, id]);
  if (!modules.length) return null;
  const flagged = modules.filter((m) => conflicts.get(m.id)?.kind).length;
  return (
    <div className="cg-insp__section">
      <h4 className="cg-insp__label">
        Module health · {modules.length} module{modules.length === 1 ? '' : 's'}
        {flagged ? `, ${flagged} flagged` : ''}
      </h4>
      <ul className="cg-rollup">
        {modules.map((m) => (
          <li key={m.id}>
            <button type="button" className="cg-rollup__row" onClick={() => goTo(m.id)} {...peekHandlers(m.id)}>
              <FileCode2 size={13} aria-hidden="true" />
              <span className="cg-rollup__name">{names.get(m.id) ?? m.label}</span>
              <HealthBadge conflict={conflicts.get(m.id)} health={idx.snap.health[m.id]} />
            </button>
          </li>
        ))}
      </ul>
    </div>
  );
}

function ViewSource({ node, open }: { node: GraphNode; open: boolean }) {
  const testId = usePresentId('view-source');
  const a = useStore.getState();
  if (!node.span) return null;
  return (
    <button type="button" className="cg-ghost is-quiet" aria-pressed={open} onClick={() => (open ? a.closeSource() : a.openSpan(node.span!, 'node'))} data-testid={testId}>
      <Code2 size={14} aria-hidden="true" /> {open ? 'Hide source' : 'View source'}
    </button>
  );
}

function Triage({ node, view }: { node: GraphNode; view: FocusView }) {
  const idx = useStore((s) => s.idx)!;
  const conflicts = useStore((s) => s.conflicts);
  const history = useStore((s) => s.history.data);
  const selectIssue = useStore((s) => s.selectIssue);
  const c = conflicts.get(node.id);
  const ex = useMemo(() => explainNode(idx, node.id, c, history?.requirements ?? []), [idx, node.id, c, history]);
  const root = ex.rootCauses[0] ?? null;
  const affected = c?.kind === 'affected';
  const error = !affected && c?.severity === 'error';
  const codes = root ? ([...new Set(root.evidence.map((e) => e.code).filter(Boolean))] as string[]) : [];
  const observed = ex.observed.filter((o) => o.text !== root?.message).slice(0, 2);
  const title = c?.kind === 'direct' ? 'Conflict detected' : c?.kind === 'contains' ? 'Conflict inside' : 'Potentially affected';
  return (
    <div className={cls('cg-triage', error ? 'is-error' : 'is-warning')} data-testid="triage-card">
      <div className="cg-obs__head">
        <strong>{title}</strong>
        {codes.map((code) => (
          <span key={code} className="code-pill">
            {code}
          </span>
        ))}
        {root && <span className="cg-obs__cause">cause {root.causeStatus}</span>}
      </div>
      {root && (
        <p className="cg-obs__msg">
          <CodePills text={root.message} />
        </p>
      )}
      {root?.span && (
        <button type="button" className="code-pill is-link cg-triage__where" onClick={() => selectIssue(root.id)} title="Open this line">
          {spanText(root.span)}
        </button>
      )}
      <dl className="cg-triage__facts">
        {ex.intended[0] && (
          <>
            <dt>Intended</dt>
            <dd>{ex.intended[0].text}</dd>
          </>
        )}
        {observed.length > 0 && (
          <>
            <dt>Observed</dt>
            <dd>
              {observed.map((o, i) => (
                <span key={i} className="cg-triage__obs">
                  <CodePills text={o.text} />
                </span>
              ))}
            </dd>
          </>
        )}
        {ex.affected.length > 0 && (
          <>
            <dt>{affected ? 'Reaches' : 'Affects'}</dt>
            <dd className="cg-flows">
              {ex.affected.slice(0, 6).map((x) => (
                <NodeChip key={x.moduleId} id={x.moduleId} label={x.label} title={x.via.length ? `via ${x.via.join(', ')}` : undefined}>
                  <ArrowRight className="cg-flow__arrow" aria-hidden="true" />
                </NodeChip>
              ))}
            </dd>
          </>
        )}
      </dl>
      {view.dockActions.includes('fix') && (
        <div className="cg-triage__cta">
          <ActionButtons actions={['fix']} subject={node} variant="dock" />
        </div>
      )}
    </div>
  );
}

function Panel({ node, view }: { node: GraphNode; view: FocusView }) {
  const facts = useModuleFacts(node.id);
  const sourceOpen = view.showSource && !!view.source && view.source.path === node.span?.path;
  const rest = view.dockActions.filter((a) => a !== 'fix');
  const actions = (rest.length > 0 || (node.kind !== 'feature' && node.span)) && (
    <div className="cg-insp__actrow">
      <ActionButtons actions={rest} subject={node} variant="dock" />
      {node.kind !== 'feature' && <ViewSource node={node} open={sourceOpen} />}
    </div>
  );
  if (view.dock === 'conflict-triage') {
    const secondary: ReactNode = node.kind === 'feature' ? <ModuleRollup id={node.id} /> : facts && !facts.empty ? <InterfaceAndDeps id={node.id} /> : null;
    return (
      <>
        <Triage node={node} view={view} />
        {actions}
        {secondary && (
          <details className="cg-acc">
            <summary>{node.kind === 'feature' ? 'Modules' : 'Interface and dependencies'}</summary>
            <div className="cg-acc__body">{secondary}</div>
          </details>
        )}
      </>
    );
  }
  if (view.dock === 'feature-summary')
    return (
      <>
        <ModuleRollup id={node.id} />
        {actions}
      </>
    );
  return (
    <>
      <InterfaceAndDeps id={node.id} />
      {actions}
    </>
  );
}

/** Header plus the panel for the focus; the panel morphs when the focus or the mode changes. */
export function NodeInspector({ node, view, compact }: { node: GraphNode; view: FocusView; compact: boolean }) {
  const conflicts = useStore((s) => s.conflicts);
  const health = useStore((s) => s.snapshot?.health[node.id]);
  const dismiss = useStore((s) => s.dismissDock);
  const idx = useStore((s) => s.idx);
  const kindLabel = idx ? typeLabelOf(idx, node.id, KIND[node.kind as keyof typeof KIND]) : (KIND[node.kind as keyof typeof KIND] ?? 'Component');
  const Icon = ICON[node.kind as keyof typeof ICON] ?? FileCode2;
  const sub = node.kind === 'feature' ? null : (node.span?.path ?? null);
  return (
    <section className={cls('cg-insp__node', compact && 'is-compact')} aria-label={`${kindLabel} ${node.label}`} data-testid="node-inspector" data-mode={view.dock}>
      <header className="cg-insp__nodehead">
        <span className="cg-insp__nodeicon" aria-hidden="true">
          <Icon size={15} />
        </span>
        <div className="cg-insp__nodetitle">
          <strong title={node.label}>{node.label}</strong>
          <span>
            {kindLabel}
            {sub ? ` · ${sub}` : ''}
          </span>
        </div>
        <HealthBadge conflict={conflicts.get(node.id)} health={health} />
        <button type="button" className="cg-icon-btn" aria-label="Close inspector" title="Close inspector (the selection reopens it)" onClick={() => dismiss(true)} data-testid="close-inspector">
          <X size={15} />
        </button>
      </header>
      {node.detail?.description && <p className="cg-insp__desc">{node.detail.description}</p>}
      <div className="cg-insp__panel cg-scroll-fade">
        <AnimatePresence initial={false} mode="popLayout">
          <motion.div key={`${view.dock}:${node.id}`} className="cg-insp__stack" layout="position" initial={{ opacity: 0, y: 6 }} animate={{ opacity: 1, y: 0 }} exit={{ opacity: 0, y: -4 }} transition={MORPH}>
            <Panel node={node} view={view} />
          </motion.div>
        </AnimatePresence>
      </div>
    </section>
  );
}
