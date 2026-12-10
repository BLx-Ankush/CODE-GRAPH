// Context-aware actions. The focus policy decides which actions exist for the current
// focus and where they live: in the inspector dock, or on the floating canvas bar. The bar
// shows only what the dock does not, so each action appears once. Buttons enter and leave
// with a spring instead of switching in one frame; nothing disabled is left on screen.
import { AnimatePresence, motion } from 'motion/react';
import { Bot, Check, ChevronsDown, Crosshair, Hammer, PanelRightOpen, Route, Trash2, Wrench } from 'lucide-react';
import type { GraphNode } from '@/api/types';
import { labelOf } from '@/graph/model';
import { cls } from '@/lib/motion';
import type { ActionId } from '@/state/focusPolicy';
import { useActiveBuild, useStore } from '@/state/store';
import { useFocusPlan } from '@/state/useFocusPlan';
import { usePresentId } from './inspectorParts';

export const MORPH = { type: 'spring', stiffness: 440, damping: 35 } as const;

const ICONS: Record<ActionId, typeof Bot> = { drill: ChevronsDown, ask: Bot, extend: Hammer, fix: Wrench, trace: Route, jump: Crosshair, accept: Check, discard: Trash2, reopen: PanelRightOpen };

function labelFor(a: ActionId, n: GraphNode | null, conflict: string | null | undefined): string {
  switch (a) {
    case 'drill':
      return n?.kind === 'feature' ? 'Open modules' : n?.kind === 'function' ? 'Show statements' : 'Drill into functions';
    case 'ask':
      return n?.kind === 'statement' ? 'Explain this statement' : 'Ask Explorer';
    case 'extend':
      return 'Extend with Builder';
    case 'fix':
      return 'Fix with AI';
    case 'trace':
      return 'Trace impact';
    case 'jump':
      return conflict === 'affected' ? 'Jump to root cause' : 'Jump to error line';
    case 'accept':
      return 'Accept and integrate';
    case 'discard':
      return 'Discard preview';
    case 'reopen':
      return 'Show inspector';
  }
}

export function runAction(a: ActionId, id: string | null) {
  const s = useStore.getState();
  if (a === 'accept') return void s.apply();
  if (a === 'discard') return void s.discard();
  if (a === 'reopen') return s.dismissDock(false);
  if (!id) return;
  if (a === 'drill') return s.drillInto(id);
  if (a === 'ask') return s.explainWithAI(id);
  if (a === 'fix') return s.fixWithAI(id);
  if (a === 'trace') return s.traceConflict(id);
  if (a === 'jump') return s.investigateRootCause(id);
  // Extend: Builder's composer, scoped to this component; the user describes the change.
  s.setChatIntent('build');
  s.setContext(id);
  s.setAiOpen(true);
  requestAnimationFrame(() => document.querySelector<HTMLTextAreaElement>('[data-testid="prompt-input"]')?.focus());
}

function ActionButton({ a, subject, conflict, variant }: { a: ActionId; subject: GraphNode | null; conflict: string | null | undefined; variant: 'bar' | 'dock' }) {
  const testId = usePresentId(`${variant}-action-${a}`);
  const busy = useStore((s) => (a === 'fix' ? s.jobs.options?.status === 'running' || s.jobs.preview?.status === 'running' : a === 'accept' || a === 'discard' ? s.jobs.apply?.status === 'running' : false));
  const Icon = ICONS[a];
  const primary = a === 'fix' || a === 'accept';
  return (
    <motion.button
      layout="position"
      type="button"
      className={cls('cg-ghost', primary && 'is-primary', a === 'discard' && 'is-quiet')}
      initial={{ opacity: 0, scale: 0.96 }}
      animate={{ opacity: 1, scale: 1 }}
      exit={{ opacity: 0, scale: 0.96 }}
      transition={MORPH}
      disabled={busy}
      onClick={() => runAction(a, subject?.id ?? null)}
      data-testid={testId}
    >
      <Icon size={14} aria-hidden="true" />
      {a === 'accept' && busy ? 'Integrating…' : labelFor(a, subject, conflict)}
    </motion.button>
  );
}

/** A row of actions; `variant` only changes the test ids and the surrounding styles. */
export function ActionButtons({ actions, subject, variant }: { actions: ActionId[]; subject: GraphNode | null; variant: 'bar' | 'dock' }) {
  const conflict = useStore((s) => (subject ? s.conflicts.get(subject.id)?.kind : null));
  return (
    <AnimatePresence initial={false} mode="popLayout">
      {actions.map((a) => (
        <ActionButton key={a} a={a} subject={subject} conflict={conflict} variant={variant} />
      ))}
    </AnimatePresence>
  );
}

/** The floating bar at the bottom of the canvas: what you can do with the selection, or with a ready candidate. */
export function CanvasActionBar() {
  const view = useFocusPlan();
  const idx = useStore((s) => s.idx);
  const build = useActiveBuild();
  const show = view.barActions.length > 0;
  const candidate = view.barActions.includes('accept');
  const context = candidate ? `Candidate ${build?.preview?.proposalId ?? ''}`.trim() : view.subject && idx ? labelOf(idx, view.subject.id) : '';
  return (
    <AnimatePresence initial={false}>
      {show && (
        <motion.div
          key="bar"
          layout
          className={cls('cg-actionbar glass-hud', candidate && 'is-candidate')}
          role="toolbar"
          aria-label="Actions for the selection"
          data-testid="action-bar"
          initial={{ opacity: 0, y: 6 }}
          animate={{ opacity: 1, y: 0 }}
          exit={{ opacity: 0, y: 4 }}
          transition={MORPH}
        >
          {context && (
            <motion.span layout="position" className="cg-actionbar__ctx" title={context}>
              {context}
            </motion.span>
          )}
          <ActionButtons actions={view.barActions} subject={view.subject} variant="bar" />
        </motion.div>
      )}
    </AnimatePresence>
  );
}
