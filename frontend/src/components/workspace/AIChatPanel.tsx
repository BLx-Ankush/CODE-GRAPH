// The AI workspace: Explorer (understand) and Builder (create, modify, repair),
// scoped to the selected architectural component. Like the OpenUI
// assistant-ui-dashboards reference, the conversation stays text-only and each
// build appears as a card in the thread whose status follows the real request;
// the build itself opens in the activity panel above the chat.
import { useEffect, useMemo, useRef, useState } from 'react';
import Markdown from 'react-markdown';
import { ArrowUp, Bot, ChevronRight, Hammer, Search, Sparkle, X } from 'lucide-react';
import type { ChatMessage, InteractionMode } from '@/state/store';
import { STEP_TEXT, scopeNode, useStore } from '@/state/store';
import { labelOf, spanText, trail } from '@/graph/model';
import { classifyPrompt, promptSignals } from '@/state/prompt';
import { cls } from '@/lib/motion';
import { OriginTag, StatusDot, type Tone } from './ui';

export function LearningModeControls() {
  const mode = useStore((s) => s.interaction);
  const setInteraction = useStore((s) => s.setInteraction);
  const opts: { id: InteractionMode; label: string; title: string }[] = [
    { id: 'auto', label: 'Auto', title: 'Adapts to each request: guided when it leaves the goal or the place open, direct when it names them' },
    { id: 'guided', label: 'Guided · Learning', title: 'Clarifying questions, plain-language explanations, and a prediction step before the measured result' },
    { id: 'technical', label: 'Technical', title: 'Goes straight to an implementation plan, file-level changes and review' },
  ];
  return (
    <div className="cg-seg cg-seg--sm" role="group" aria-label="Interaction mode" data-testid="interaction-mode">
      {opts.map((o) => (
        <button key={o.id} type="button" aria-pressed={mode === o.id} title={o.title} onClick={() => setInteraction(o.id)} data-testid={`interaction-${o.id}`}>
          {o.label}
        </button>
      ))}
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
    return (
      <div className="cg-context is-empty" data-testid="chat-context">
        <span>Context: whole application</span>
        {(selection || scope.level !== 'application') && (
          <button type="button" className="cg-linkish" onClick={() => setContext(undefined)}>
            Use selection
          </button>
        )}
      </div>
    );
  }
  const path = trail(idx, id)
    .map((n) => (n.kind === 'statement' ? `line ${n.span?.startLine}` : n.label))
    .join(' / ');
  return (
    <div className="cg-context" data-testid="chat-context">
      <span className="cg-context__label">Context:</span>
      <span className="cg-context__path" title={path}>
        {path}
      </span>
      <button type="button" className="cg-icon-btn" aria-label="Remove context" title="Remove context" onClick={() => setContext(null)} data-testid="remove-context">
        <X size={13} />
      </button>
    </div>
  );
}

function BuildCard({ buildId }: { buildId: number }) {
  const b = useStore((s) => s.builds.find((x) => x.id === buildId));
  const active = useStore((s) => s.activeBuild === buildId);
  const idx = useStore((s) => s.idx);
  if (!b || !idx) return null;
  const running = b.steps.find((x) => x.status === 'running');
  const [label, tone]: [string, Tone] =
    b.status === 'integrated'
      ? [`Integrated as ${b.applied?.committedRevision}`, 'success']
      : b.status === 'rejected'
        ? ['Rejected, nothing written', 'neutral']
        : b.status === 'failed'
          ? [b.error?.code === 'STALE_REVISION' ? 'Obsolete: the source changed' : `Couldn't continue: ${b.error?.message ?? ''}`, 'danger']
          : b.status === 'review'
            ? [b.preview?.canApply ? 'Candidate passed validation · review' : 'Candidate blocked · review', b.preview?.canApply ? 'success' : 'danger']
            : b.status === 'choosing'
              ? [`${b.options.length} option${b.options.length === 1 ? '' : 's'} ready · choose one`, 'info']
              : [running ? STEP_TEXT[running.id] : 'Working', 'warning'];
  return (
    <button
      type="button"
      className={cls('cg-buildcard', active && 'is-open')}
      onClick={() => useStore.setState({ activeBuild: active ? null : buildId, buildPanelCollapsed: false, patchView: active ? 'current' : b.preview ? 'candidate' : b.options.length ? 'proposed' : 'current' })}
      aria-pressed={active}
      data-testid="build-card"
    >
      <span className="cg-buildcard__icon">
        <Hammer size={16} />
      </span>
      <span className="cg-buildcard__body">
        <span className="cg-buildcard__title">
          {b.intent === 'repair' ? 'Repair' : 'Build'} · {labelOf(idx, b.moduleId)}
        </span>
        <span className="cg-buildcard__state">
          <StatusDot tone={tone} pulse={tone === 'warning'} /> {label}
        </span>
      </span>
      <span className="cg-buildcard__open">
        {active ? 'Hide' : 'Open'} <ChevronRight size={13} />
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
    <div className="cg-guide" data-testid="guide-card">
      <p className="cg-eyebrow">CodeGraph guide · no model call yet</p>
      <p>
        To build this well I need two things. Pick what should happen and where it belongs. The places below are modules that exist in {idx.snap.displayName}.
      </p>
      <fieldset disabled={m.started}>
        <legend>1. What should it do?</legend>
        <div className="cg-chips">
          {[m.request, ...m.goals.filter((g) => g.toLowerCase() !== m.request.toLowerCase())].map((g) => (
            <button key={g} type="button" className={cls('cg-chip', m.goal === g && 'is-on')} aria-pressed={m.goal === g} onClick={() => update(m.id, { goal: g })}>
              {g}
            </button>
          ))}
        </div>
      </fieldset>
      <fieldset disabled={m.started}>
        <legend>2. Which existing module should it connect to?</legend>
        <div className="cg-chips">
          {m.hosts.map((h) => {
            const n = idx.byId.get(h);
            return (
              <button key={h} type="button" className={cls('cg-chip', m.host === h && 'is-on')} aria-pressed={m.host === h} onClick={() => update(m.id, { host: h })} title={n?.detail?.description}>
                {n?.label} <span className="cg-muted">{n?.detail?.path}</span>
              </button>
            );
          })}
        </div>
        {host?.detail?.description && <p className="cg-muted cg-small">{host.label}: {host.detail.description}</p>}
      </fieldset>
      <fieldset disabled={m.started}>
        <legend>3. Anything it must keep or avoid? (optional)</legend>
        <textarea className="cg-input" rows={2} value={m.details} onChange={(e) => update(m.id, { details: e.target.value })} placeholder="For example: keep the existing login working" />
      </fieldset>
      {m.goal && m.host && (
        <div className="cg-guide__summary" data-testid="guide-summary">
          <strong>Proposed request</strong>
          <p>
            Create a connected module from <strong>{host?.label}</strong>: “{brief}”. Builder will plan it, generate code in a disposable copy, run the project's checks, and show the result here before anything is integrated.
          </p>
          <button type="button" className="cg-btn is-primary" disabled={m.started || busy || !caps?.createModule} onClick={() => void start(m.id)} data-testid="guide-start">
            {m.started ? 'Build started' : 'Start build'}
          </button>
          {!caps?.createModule && <p className="cg-muted cg-small">Builder is unavailable for this project (no model access and no recorded example).</p>}
        </div>
      )}
    </div>
  );
}

function AnswerCard({ m }: { m: Extract<ChatMessage, { kind: 'answer' }> }) {
  const openSpan = useStore((s) => s.openSpan);
  const idx = useStore((s) => s.idx);
  if (m.status === 'pending')
    return (
      <div className="cg-answer is-pending" data-testid="answer-pending">
        <StatusDot tone="warning" pulse /> Explorer is reading {idx ? labelOf(idx, m.nodeId) : 'the selection'}… (POST /ask, no streaming)
      </div>
    );
  if (m.status === 'error') return <div className="cg-answer is-error">Explorer could not answer: {m.error}</div>;
  const r = m.answer!;
  return (
    <div className="cg-answer" data-testid="explorer-answer">
      <div className="cg-answer__meta">
        <Bot size={13} /> Explorer · {idx ? labelOf(idx, r.nodeId) : r.nodeId} <OriginTag origin={r.origin} />
      </div>
      {r.origin === 'recorded' && (
        <p className="cg-recorded">
          Recorded example{r.recordedQuestion ? ` for “${r.recordedQuestion}”` : ''}. {r.fallbackReason}
        </p>
      )}
      <div className="cg-md">
        <Markdown>{r.answer}</Markdown>
      </div>
      {r.citations.length > 0 && (
        <div className="cg-cites">
          {r.citations.map((c, i) => (
            <button key={i} type="button" className="cg-cite" onClick={() => c.span && openSpan(c.span, 'citation', c.nodeId)} disabled={!c.span} title={c.reason} data-testid="citation">
              <span>{c.label}</span>
              <code>{spanText(c.span)}</code>
            </button>
          ))}
        </div>
      )}
      {r.missingEvidence.length > 0 && <p className="cg-muted cg-small">Missing evidence: {r.missingEvidence.join('; ')}</p>}
    </div>
  );
}

function suggestions(intent: 'explore' | 'build', ctxLabel: string | null, flagged: string | null, hasAuth: boolean): string[] {
  if (intent === 'explore')
    return [
      'Explain the architecture of this application',
      ctxLabel ? `What does ${ctxLabel} do?` : 'Which module has the most callers?',
      flagged ? `Why is ${flagged} flagged?` : 'What happens if I modify this function?',
    ];
  return [flagged ? `Fix the conflict in ${flagged}` : 'Fix the selected conflict', hasAuth ? 'Add email-based two-factor authentication without breaking the existing login' : 'Add a module next to the selected one', 'Build a login system'];
}

export function AIChatPanel() {
  const idx = useStore((s) => s.idx);
  const messages = useStore((s) => s.messages);
  const intent = useStore((s) => s.chatIntent);
  const setIntent = useStore((s) => s.setChatIntent);
  const interaction = useStore((s) => s.interaction);
  const send = useStore((s) => s.sendPrompt);
  const caps = useStore((s) => s.snapshot?.capabilities);
  const asking = useStore((s) => s.jobs.ask?.status === 'running');
  const selection = useStore((s) => s.selection.nodeId);
  const override = useStore((s) => s.contextOverride);
  const conflicts = useStore((s) => s.conflicts);
  const [text, setText] = useState('');
  const listRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    listRef.current?.scrollTo({ top: listRef.current.scrollHeight });
  }, [messages.length]);

  const ctx = override === null ? null : (override ?? selection);
  const flagged = useMemo(() => {
    if (!idx) return null;
    const m = idx.modules.find((x) => conflicts.get(x.id)?.kind === 'direct' || conflicts.get(x.id)?.kind === 'contains');
    return m?.label ?? null;
  }, [idx, conflicts]);
  if (!idx) return null;
  const allowed = intent === 'explore' ? !!caps?.explore : !!(caps?.suggest || caps?.createModule);
  const style = text.trim() ? (interaction === 'auto' ? classifyPrompt(text, idx) : interaction === 'guided' ? 'guided' : 'technical') : null;
  const sig = text.trim() ? promptSignals(text, idx) : null;
  const submit = () => {
    if (!text.trim() || !allowed) return;
    void send(text);
    setText('');
  };
  return (
    <section className="cg-chat" aria-label="AI chat" data-testid="ai-chat">
      <header className="cg-chat__head">
        <div className="cg-seg cg-seg--sm" role="group" aria-label="Assistant mode">
          <button type="button" aria-pressed={intent === 'explore'} onClick={() => setIntent('explore')} data-testid="intent-explore">
            <Search size={12} /> Explorer
          </button>
          <button type="button" aria-pressed={intent === 'build'} onClick={() => setIntent('build')} data-testid="intent-build">
            <Hammer size={12} /> Builder
          </button>
        </div>
        <LearningModeControls />
      </header>
      <div className="cg-chat__list" ref={listRef} aria-live="polite" data-testid="chat-thread">
        {messages.length === 0 && (
          <div className="cg-chat__empty">
            <p className="cg-eyebrow">
              <Sparkle size={12} /> {intent === 'explore' ? 'Ask about the code' : 'Build, modify or repair'}
            </p>
            <p className="cg-muted">
              {intent === 'explore'
                ? 'Questions use the selected component as their scope. Answers cite source lines in this revision.'
                : 'Builder plans a change for the selected component, generates it in a disposable copy, runs the checks, and shows the proposal on the graph before anything is integrated.'}
            </p>
            <div className="cg-chips">
              {suggestions(intent, ctx ? labelOf(idx, ctx) : null, flagged, idx.modules.some((m) => /auth/i.test(m.label))).map((s) => (
                <button key={s} type="button" className="cg-chip" onClick={() => setText(s)}>
                  {s}
                </button>
              ))}
            </div>
          </div>
        )}
        {messages.map((m) =>
          m.role === 'user' ? (
            <div key={m.id} className="cg-msg cg-msg--user">
              <span className="cg-msg__meta">
                {m.intent === 'explore' ? 'Explorer' : 'Builder'} · {m.style === 'guided' ? 'guided' : 'direct'}
                {m.context ? ` · ${labelOf(idx, m.context)}` : ''}
              </span>
              <p>{m.text}</p>
            </div>
          ) : (
            <div key={m.id} className="cg-msg cg-msg--ai">
              {m.kind === 'answer' && <AnswerCard m={m} />}
              {m.kind === 'guide' && <GuideCard m={m} />}
              {m.kind === 'build' && <BuildCard buildId={m.buildId} />}
              {m.kind === 'note' && <p className={`tone-${m.tone}`}>{m.text}</p>}
            </div>
          ),
        )}
      </div>
      <footer className="cg-chat__foot">
        <ContextChip />
        <div className="cg-prompt">
          <textarea
            className="cg-prompt__input"
            rows={2}
            value={text}
            placeholder={intent === 'explore' ? 'Ask how this works…' : 'Describe what to build, modify or fix…'}
            aria-label="Prompt"
            data-testid="prompt-input"
            onChange={(e) => setText(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter' && !e.shiftKey) {
                e.preventDefault();
                submit();
              }
            }}
          />
          <button type="button" className="cg-prompt__send" aria-label="Send" disabled={!text.trim() || !allowed || (intent === 'explore' && asking)} onClick={submit} data-testid="send-prompt">
            <ArrowUp size={16} />
          </button>
        </div>
        <p className="cg-prompt__hint" data-testid="prompt-hint">
          {!allowed
            ? intent === 'explore'
              ? 'Explorer is off for this project: no model access and no recorded example. Navigation and diagnosis still work.'
              : 'Builder is off for this project: no model access and no recorded example.'
            : style
              ? `${interaction === 'auto' ? 'Auto: ' : ''}${style === 'guided' ? 'guided (asks before building)' : 'direct plan'}${interaction === 'auto' && sig ? ` · names ${sig.symbols.length} project symbol${sig.symbols.length === 1 ? '' : 's'}, ${sig.terms.length} technical term${sig.terms.length === 1 ? '' : 's'}` : ''}`
              : 'Enter sends · Shift+Enter adds a line'}
        </p>
      </footer>
    </section>
  );
}
