// Binds the pure focus policy (focusPolicy.ts) to the workspace store.
import { useMemo, useRef } from 'react';
import type { GraphNode } from '@/api/types';
import { resolveFocus, type BuilderState, type FocusPlan } from './focusPolicy';
import { useActiveBuild, useStore, type BuildSession, type SourceView } from './store';

export interface FocusView extends FocusPlan {
  subject: GraphNode | null;
  source: SourceView | null;
}

/** Whether a build session owns the right side, and whether its candidate can be integrated now. */
export function builderState(b: BuildSession | null, revision: string | undefined, guided: boolean, canApply: boolean): BuilderState {
  if (!b || ['integrated', 'rejected', 'failed'].includes(b.status)) return 'idle';
  const p = b.preview;
  const ready = b.status === 'review' && !!p?.canApply && !b.applied && p.baseRevision === revision && canApply && !(guided && !!p.prediction && !b.prediction);
  return ready ? 'candidate-ready' : 'active';
}

export function useFocusPlan(): FocusView {
  const idx = useStore((s) => s.idx);
  const selId = useStore((s) => s.selection.nodeId);
  const conflicts = useStore((s) => s.conflicts);
  const source = useStore((s) => s.source);
  const dismissed = useStore((s) => s.dockDismissed);
  const caps = useStore((s) => s.snapshot?.capabilities);
  const revision = useStore((s) => s.snapshot?.revision);
  const guided = useStore((s) => s.interaction === 'guided');
  const build = useActiveBuild();
  const builder = builderState(build, revision, guided, !!caps?.apply);
  // During a build only code opened after it started counts as asked for; what was open before steps aside.
  const atStart = useRef<{ build: number | null; token: number | null }>({ build: null, token: null });
  const running = builder === 'idle' ? null : (build?.id ?? null);
  if (atStart.current.build !== running) atStart.current = { build: running, token: source?.token ?? null };
  const live = running === null || (source !== null && source.token !== atStart.current.token) ? source : null;
  return useMemo(() => {
    const subject = (selId && idx?.byId.get(selId)) || null;
    const c = subject ? conflicts.get(subject.id) : undefined;
    const findings = c?.kind === 'affected' ? c.affectedBy : (c?.diagnostics ?? []);
    const plan = resolveFocus({
      selected: subject ? { kind: subject.kind, path: subject.span?.path ?? null } : null,
      conflict: c?.kind ?? null,
      fixable: findings.some((d) => d.moduleId && !d.coverageLimit) && !!caps?.suggest && !!caps.preview,
      locatable: findings.some((d) => !!d.span),
      childCount: subject ? (idx?.children.get(subject.id)?.length ?? 0) : 0,
      source: live && { path: live.path, origin: live.origin },
      builder,
      dismissed: dismissed !== null && dismissed === (selId ?? ''),
      caps: { explore: !!caps?.explore, build: !!(caps?.suggest || caps?.createModule) },
    });
    return { ...plan, subject, source: live };
  }, [idx, selId, conflicts, live, dismissed, caps, builder]);
}
