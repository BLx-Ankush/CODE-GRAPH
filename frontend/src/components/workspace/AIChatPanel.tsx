// The assistant. Explorer (understand) and Builder (create, modify, repair),
// scoped to the selected architectural component. Replies are text on the
// panel, not cards; cards appear only for real objects (a build, a clarifying
// plan). Code references in replies link back to the graph.
import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import Markdown from 'react-markdown';
import { ArrowUp, Bot, ChevronRight, CircleDot, Crosshair, Hammer, Search, Square, SquarePen, Wrench, X } from 'lucide-react';
import type { ChatMessage, InteractionMode } from '@/state/store';
import { STEP_TEXT, scopeNode, useStore } from '@/state/store';
import { labelOf, spanText, trail, type GraphIndex } from '@/graph/model';
import { classifyPrompt } from '@/state/prompt';
import { SegPill } from '@/components/motion';
import { cls, prefersReducedMotion } from '@/lib/motion';
import { StatusDot, type Tone } from './ui';

const MODES: { id: InteractionMode; label: string; hint: string }[] = [
  { id: 'auto', label: 'Auto', hint: 'Guided when a request leaves the goal or place open, direct when it names them' },
  { id: 'guided', label: 'Guided · Learning', hint: 'Clarifying questions, plain explanations, a prediction step' },
  { id: 'technical', label: 'Technical', hint: 'Straight to an implementation plan and review' },
];

export function LearningModeControls() {
  const mode = useStore((s) => s.interaction);
  const setInteraction = useStore((s) => s.setInteraction);
  return (
    <label className="cg-select" title={MODES.find((m) => m.id === mode)?.hint}>
      <span className="cg-sr-only">Interaction mode</span>
      <select value={mode} onChange={(e) => setInteraction(e.target.value as InteractionMode)} data-testid="interaction-mode">
        {MODES.map((m) => (
          <option key={m.id} value={m.id}>
            {m.label}
          </option>
        ))}
      </select>
    </label>
  );
}

/** Inline `code` in a reply becomes a link when it names a module, function or file in this snapshot. */
function useRefIndex(idx: GraphIndex | null) {
  return useMemo(() => {
    const byLabel = new Map<string, string>();
    if (idx) for (const n of idx.snap.nodes) if ((n.kind === 'function' || n.kind === 'module') && !byLabel.has(n.label)) byLabel.set(n.label, n.id);
    const files = new Set(idx?.snap.files.map((f) => f.path) ?? []);
    return { byLabel, files };
  }, [idx]);
}

function Reply({ text }: { text: string }) {
  const idx = useStore((s) => s.idx);
  const goTo = useStore((s) => s.goTo);
  const openFile = useStore((s) => s.openFile);
  const refs = useRefIndex(idx);
  return (
    <div className="cg-md">
      <Markdown
        components={{
          pre: ({ children }) => <pre className="cg-codeblock">{children}</pre>,
          code: ({ children, className }) => {
            const raw = String(children ?? '');
            if (className || raw.includes('\n')) return <code className={className}>{children}</code>;
            const name = raw.match(/^[A-Za-z_$][\w$.]*/)?.[0]?.split('.').pop() ?? '';
            const path = raw.replace(/[:#].*$/, '');
            if (refs.files.has(path))
              return (
                <button type="button" className="cg-ref" onClick={() => openFile(path)} title={`Open ${path}`}>
                  <code>{raw}</code>
                </button>
              );
            const id = refs.byLabel.get(name);
            if (id)
              return (
                <button type="button" className="cg-ref" onClick={() => goTo(id)} title={`Show ${idx ? labelOf(idx, id) : name} on the graph`}>
                  <code>{raw}</code>
                </button>
              );
            return <code>{raw}</code>;
          },
        }}
      >
        {text}
      </Markdown>
    </div>
  );
}

function AnswerMessage({ m }: { m: Extract<ChatMessage, { kind: 'answer' }> }) {
  const idx = useStore((s) => s.idx);
  const openSpan = useStore((s) => s.openSpan);
  const stop = useStore((s) => s.stopActive);
  const subject = idx ? labelOf(idx, m.nodeId) : m.nodeId;
  if (m.status === 'pending')
    return (
      <div className="cg-reply is-pending" data-testid="answer-pending">
        <span className="cg-typing" aria-hidden="true">
          <i />
          <i />
          <i />
        </span>
        <span>Reading {subject}…</span>
        <button type="button" className="cg-linkish" onClick={stop}>
          Stop
        </button>
      </div>
    );
  if (m.status === 'error')
    return (
      <div className="cg-reply is-error" role="status">
        Couldn't answer: {m.error}
      </div>
    );
  const r = m.answer!;
  return (
    <article className="cg-reply" data-testid="explorer-answer">
      <Reply text={r.answer} />
      {r.citations.length > 0 && (
        <div className="cg-sources">
          <span className="cg-sources__label">Sources</span>
          {r.citations.map((c, i) => (
            <button key={i} type="button" className="cg-source-ref" onClick={() => c.span && openSpan(c.span, 'citation', c.nodeId)} disabled={!c.span} title={c.reason} data-testid="citation">
              {c.label}
              <span>{spanText(c.span).split('/').pop()}</span>
            </button>
          ))}
        </div>
      )}
      {r.missingEvidence.length > 0 && <p className="cg-reply__note">Missing evidence: {r.missingEvidence.join('; ')}</p>}
      <p className="cg-reply__meta">
        Explorer · {subject}
        {r.origin === 'recorded' && (
          <span className="cg-recorded-tag" title={r.fallbackReason}>
            Recorded example{r.recordedQuestion && r.recordedQuestion !== m.question ? ` for “${r.recordedQuestion}”` : ''}
          </span>
        )}
      </p>
    </article>
  );
}

function BuildCard({ buildId }: { buildId: number }) {
  const b = useStore((s) => s.builds.find((x) => x.id === buildId));
  const active = useStore((s) => s.activeBuild === buildId);
  const idx = useStore((s) => s.idx);
  if (!b || !idx) return null;
  const issue = b.issueId ? idx.diagById.get(b.issueId) : null;
  const running = b.steps.find((x) => x.status === 'running');
  const checks = b.preview ? `${b.preview.checks.filter((c) => c.status === 'passed').length}/${b.preview.checks.length} checks` : '';
  const [status, tone, action]: [string, Tone, string] =
    b.status === 'integrated'
      ? [`Integrated as ${b.applied?.committedRevision}`, 'success', 'View result']
      : b.status === 'rejected'
        ? ['Rejected · nothing written', 'neutral', 'Details']
        : b.status === 'failed'
          ? [b.error?.code === 'CANCELLED' ? 'Stopped' : b.error?.code === 'STALE_REVISION' ? 'Obsolete · source changed' : "Couldn't continue", 'danger', 'Details']
          : b.status === 'review'
            ? [b.preview?.canApply ? `Validated · ${checks}` : `Blocked · ${b.preview?.checks.filter((c) => c.status === 'failed').length} check failed`, b.preview?.canApply ? 'success' : 'danger', 'Review candidate']
            : b.status === 'choosing'
              ? [`${b.options.length} option${b.options.length === 1 ? '' : 's'} ready`, 'info', 'Review options']
              : [running ? STEP_TEXT[running.id] : 'Working', 'warning', 'View progress'];
  const Icon = b.intent === 'repair' ? Wrench : Hammer;
  return (
    <button
      type="button"
      className={cls('cg-bcard', active && 'is-open')}
      onClick={() => useStore.setState({ activeBuild: active ? null : buildId, buildPanelCollapsed: false, patchView: active ? 'current' : b.preview && b.status !== 'integrated' ? 'candidate' : b.options.length && b.status !== 'integrated' ? 'proposed' : 'current' })}
      aria-pressed={active}
      data-testid="build-card"
    >
      <span className="cg-bcard__head">
        <Icon size={14} className="cg-bcard__icon" aria-hidden="true" />
        <span className="cg-bcard__kind">{b.intent === 'repair' ? 'Repair' : 'New module'}</span>
        <span className="cg-bcard__target">{labelOf(idx, b.moduleId)}</span>
      </span>
      <span className="cg-bcard__what">{issue ? issue.message : b.brief}</span>
      <span className="cg-bcard__where">{issue ? spanText(issue.span) : (idx.byId.get(b.moduleId)?.detail?.path ?? '')}</span>
      <span className="cg-bcard__foot">
        <StatusDot tone={tone} pulse={tone === 'warning'} />
        <span className="cg-bcard__status">{status}</span>
        <span className="cg-bcard__action">
          {active ? 'Hide' : action} <ChevronRight size={13} />
        </span>
      </span>
    </button>
  );
}

function GuideCard({ m }: { m: Extract<ChatMessage, { kind: 'guide' }> }) {
  const idx = useStore((s) => s.idx);
  const caps = useStore((s) => s.snapshot?.capabilities);
  const update = useStore((s) => s.updateGuide);
  const start = useStore((s) => s.startGuidedBuild);
  const busy = useStore((s) => s.jobs.options?.status === 'running');
  if (!idx) return null;
  const brief = [m.goal ?? m.request, m.details.trim()].filter(Boolean).join('. ');
  const host = m.host ? idx.byId.get(m.host) : null;
  return (
    <div className="cg-plan" data-testid="guide-card">
      <p className="cg-plan__title">Let's pin this down before building</p>
      <p className="cg-plan__note">Two choices make this buildable. The places listed are modules that exist in {idx.snap.displayName}. No model call has been made yet.</p>
      <fieldset disabled={m.started}>
        <legend>What should it do?</legend>
        <div className="cg-chips">
          {[m.request, ...m.goals.filter((g) => g.toLowerCase() !== m.request.toLowerCase())].map((g) => (
            <button key={g} type="button" className={cls('cg-chip', m.goal === g && 'is-on')} aria-pressed={m.goal === g} onClick={() => update(m.id, { goal: g })}>
              {g}
            </button>
          ))}
        </div>
      </fieldset>
      <fieldset disabled={m.started}>
        <legend>Where does it connect?</legend>
        <div className="cg-chips">
          {m.hosts.map((h) => {
            const n = idx.byId.get(h);
            return (
              <button key={h} type="button" className={cls('cg-chip', m.host === h && 'is-on')} aria-pressed={m.host === h} onClick={() => update(m.id, { host: h })} title={n?.detail?.description ?? n?.detail?.path}>
                {n?.label}
              </button>
            );
          })}
        </div>
        {host?.detail?.description && <p className="cg-plan__note">{host.label}: {host.detail.description}</p>}
      </fieldset>
      <fieldset disabled={m.started}>
        <legend>Anything it must keep or avoid?</legend>
        <textarea className="cg-input" rows={2} value={m.details} onChange={(e) => update(m.id, { details: e.target.value })} placeholder="Optional, for example: keep the existing login working" />
      </fieldset>
      {m.goal && m.host && (
        <div className="cg-plan__summary" data-testid="guide-summary">
          <p>
            Create a module connected to <strong>{host?.label}</strong>: “{brief}”. Builder plans it, generates it in a disposable copy and runs the project's checks; nothing is integrated until you accept it.
          </p>
          <button type="button" className="cg-btn is-primary" disabled={m.started || busy || !caps?.createModule} onClick={() => void start(m.id)} data-testid="guide-start">
            {m.started ? 'Build started' : 'Start build'}
          </button>
          {!caps?.createModule && <p className="cg-plan__note">Builder is unavailable for this project: no model access and no recorded example.</p>}
        </div>
      )}
    </div>
  );
}

function ContextChip() {
  const idx = useStore((s) => s.idx);
  const override = useStore((s) => s.contextOverride);
  const selection = useStore((s) => s.selection.nodeId);
  const scope = useStore((s) => s.scope);
  const setContext = useStore((s) => s.setContext);
  if (!idx) return null;
  const id = override === null ? null : (override ?? selection ?? (scope.level === 'application' ? null : scopeNode(scope)));
  if (!id) {
    const canAttach = selection || scope.level !== 'application';
    return (
      <div className="cg-ctx is-empty" data-testid="chat-context">
        <span>Whole application</span>
        {canAttach && (
          <button type="button" className="cg-ctx__add" onClick={() => setContext(undefined)} title="Use the selected component as context">
            <Crosshair size={12} /> Use selection
          </button>
        )}
      </div>
    );
  }
  const path = trail(idx, id).map((n) => (n.kind === 'statement' ? `line ${n.span?.startLine}` : n.label));
  return (
    <div className="cg-ctx" data-testid="chat-context" title={path.join(' / ')}>
      <CircleDot size={12} className="cg-ctx__icon" aria-hidden="true" />
      <span className="cg-ctx__path">
        {path.length > 3 ? `${path[0]} / … / ${path.slice(-2).join(' / ')}` : path.join(' / ')}
      </span>
      <button type="button" className="cg-ctx__x" aria-label="Remove context" title="Remove context" onClick={() => setContext(null)} data-testid="remove-context">
        <X size={12} />
      </button>
    </div>
  );
}

function suggestions(intent: 'explore' | 'build', ctx: string | null, flagged: string | null, hasAuth: boolean): string[] {
  if (intent === 'explore') return ['Explain the architecture of this application', ctx ? `What does ${ctx} do?` : 'Which module has the most callers?', flagged ? `Why is ${flagged} flagged?` : 'What happens if I modify this function?'];
  return [flagged ? `Fix the conflict in ${flagged}` : 'Fix the selected conflict', hasAuth ? 'Add email-based two-factor authentication without breaking the existing login' : 'Add a module next to the selected one', 'Build a login system'];
}

function Message({ m }: { m: ChatMessage }) {
  const idx = useStore((s) => s.idx);
  if (m.role === 'user') {
    return (
      <div className="cg-msg-user">
        <p>{m.text}</p>
        {m.context && idx && <span className="cg-msg-user__ctx">{labelOf(idx, m.context)}</span>}
      </div>
    );
  }
  let body: ReactNode = null;
  if (m.kind === 'answer') body = <AnswerMessage m={m} />;
  else if (m.kind === 'guide') body = <GuideCard m={m} />;
  else if (m.kind === 'build') body = <BuildCard buildId={m.buildId} />;
  else body = <p className={`cg-reply tone-${m.tone}`}>{m.text}</p>;
  return <div className="cg-msg-ai">{body}</div>;
}

export function AIChatPanel() {
  const idx = useStore((s) => s.idx);
  const messages = useStore((s) => s.messages);
  const intent = useStore((s) => s.chatIntent);
  const setIntent = useStore((s) => s.setChatIntent);
  const interaction = useStore((s) => s.interaction);
  const send = useStore((s) => s.sendPrompt);
  const caps = useStore((s) => s.snapshot?.capabilities);
  const busy = useStore((s) => s.jobs.ask?.status === 'running' || s.jobs.options?.status === 'running' || s.jobs.preview?.status === 'running');
  const stop = useStore((s) => s.stopActive);
  const newConversation = useStore((s) => s.newConversation);
  const selection = useStore((s) => s.selection.nodeId);
  const override = useStore((s) => s.contextOverride);
  const conflicts = useStore((s) => s.conflicts);
  const [text, setText] = useState('');
  const listRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    listRef.current?.scrollTo({ top: listRef.current.scrollHeight, behavior: prefersReducedMotion() ? 'auto' : 'smooth' });
  }, [messages.length]);

  const ctx = override === null ? null : (override ?? selection);
  const flagged = useMemo(() => (idx ? (idx.modules.find((x) => ['direct', 'contains'].includes(conflicts.get(x.id)?.kind ?? ''))?.label ?? null) : null), [idx, conflicts]);
  if (!idx) return null;
  const allowed = intent === 'explore' ? !!caps?.explore : !!(caps?.suggest || caps?.createModule);
  const style = text.trim() ? (interaction === 'auto' ? classifyPrompt(text, idx) : interaction === 'guided' ? 'guided' : 'technical') : null;
  const submit = () => {
    if (!text.trim() || !allowed || busy) return;
    void send(text);
    setText('');
  };
  const modeText = `${intent === 'explore' ? 'Explorer' : 'Builder'} · ${interaction === 'auto' ? (style ? `Auto → ${style === 'guided' ? 'guided' : 'direct'}` : 'Auto') : interaction === 'guided' ? 'Guided' : 'Technical'}`;
  return (
    <section className="cg-chat" aria-label="Assistant" data-testid="ai-chat">
      <header className="cg-chat__head">
        <span className="cg-chat__id">
          <Bot size={15} aria-hidden="true" /> Assistant
        </span>
        <div className="cg-seg cg-seg--sm has-pill" role="group" aria-label="Assistant mode">
          <button type="button" aria-pressed={intent === 'explore'} onClick={() => setIntent('explore')} data-testid="intent-explore" title="Understand the code">
            <SegPill group="assistant-intent" active={intent === 'explore'} />
            <Search size={12} /> Explorer
          </button>
          <button type="button" aria-pressed={intent === 'build'} onClick={() => setIntent('build')} data-testid="intent-build" title="Create, modify or repair">
            <SegPill group="assistant-intent" active={intent === 'build'} />
            <Hammer size={12} /> Builder
          </button>
        </div>
        <span className="cg-chat__spacer" />
        <LearningModeControls />
        <button type="button" className="cg-icon-btn" onClick={newConversation} disabled={!messages.length || busy} aria-label="New conversation" title="New conversation" data-testid="new-conversation">
          <SquarePen size={14} />
        </button>
      </header>
      <div className="cg-chat__list cg-scroll-fade" ref={listRef} aria-live="polite" data-testid="chat-thread">
        {messages.length === 0 && (
          <div className="cg-chat__empty">
            <p className="cg-chat__empty-title">{intent === 'explore' ? 'Ask about the code' : 'Build, modify or repair'}</p>
            <p className="cg-muted">{intent === 'explore' ? 'Questions use the selected component as scope. Answers cite source lines in this revision.' : 'Builder plans a change for the selected component, validates it in a disposable copy and shows it on the graph before anything is integrated.'}</p>
            <ul className="cg-suggest">
              {suggestions(intent, ctx ? labelOf(idx, ctx) : null, flagged, idx.modules.some((m) => /auth/i.test(m.label))).map((s) => (
                <li key={s}>
                  <button type="button" onClick={() => setText(s)}>
                    {s}
                  </button>
                </li>
              ))}
            </ul>
          </div>
        )}
        {messages.map((m) => (
          <Message key={m.id} m={m} />
        ))}
      </div>
      <footer className="cg-chat__foot">
        <div className={cls('cg-composer', !allowed && 'is-disabled')}>
          <ContextChip />
          <textarea
            className="cg-composer__input"
            rows={2}
            value={text}
            placeholder={!allowed ? (intent === 'explore' ? 'Explorer is off for this project' : 'Builder is off for this project') : intent === 'explore' ? 'Ask how this works…' : 'Describe what to build, change or fix…'}
            aria-label="Message"
            data-testid="prompt-input"
            disabled={!allowed}
            onChange={(e) => setText(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) {
                e.preventDefault();
                submit();
              }
            }}
          />
          <div className="cg-composer__bar">
            <span className="cg-composer__mode" data-testid="prompt-hint">
              {!allowed ? 'No model access and no recorded example for this source' : modeText}
            </span>
            {busy ? (
              <button type="button" className="cg-composer__send is-stop" aria-label="Stop" title="Stop the running request" onClick={stop} data-testid="stop-prompt">
                <Square size={12} />
              </button>
            ) : (
              <button type="button" className="cg-composer__send" aria-label="Send" title="Send (Enter)" disabled={!text.trim() || !allowed} onClick={submit} data-testid="send-prompt">
                <ArrowUp size={15} />
              </button>
            )}
          </div>
        </div>
      </footer>
    </section>
  );
}

