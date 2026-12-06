// Focused, read-only source viewer docked over the canvas. Arrow keys move a
// line cursor, Enter selects the narrowest graph node for that line, Escape
// returns focus to the graph. A selected statement gets a statement inspector.
import { useEffect, useMemo, useRef, useState, type KeyboardEvent } from 'react';
import { AnimatePresence, motion } from 'motion/react';
import { Bot, X } from 'lucide-react';
import { drawerPresence, useLatest } from '@/components/motion';
import { explainNode } from '@/graph/explain';
import { functionOf, labelOf, narrowestNodeAt, qualifiedLabel, spanText, statementDependencies } from '@/graph/model';
import { cls, useReducedMotion } from '@/lib/motion';
import { useStore } from '@/state/store';
import { ConflictIndicator, ToneTag } from './ui';

function scrollToLine(body: HTMLElement | null, line: number, mode: 'center' | 'nearest', smooth: boolean) {
  const el = body?.querySelector<HTMLElement>(`[data-line="${line}"]`);
  if (!body || !el) return;
  const top = el.offsetTop;
  const bottom = top + el.offsetHeight;
  let next = body.scrollTop;
  if (mode === 'center') next = top - body.clientHeight / 2 + el.offsetHeight / 2;
  else if (top < body.scrollTop) next = top - 8;
  else if (bottom > body.scrollTop + body.clientHeight) next = bottom - body.clientHeight + 8;
  body.scrollTo({ top: Math.max(0, next), behavior: smooth ? 'smooth' : 'auto' });
}

const ORIGIN = { issue: 'Detected issue', node: 'Selected component', citation: 'AI citation', callsite: 'Call site', line: 'Selected line', file: 'File' } as const;

function StatementInspector({ stmtId }: { stmtId: string }) {
  const idx = useStore((s) => s.idx)!;
  const conflicts = useStore((s) => s.conflicts);
  const history = useStore((s) => s.history.data);
  const learning = useStore((s) => s.interaction === 'guided');
  const explore = useStore((s) => !!s.snapshot?.capabilities.explore);
  const a = useStore.getState();
  const n = idx.byId.get(stmtId);
  const ex = useMemo(() => explainNode(idx, stmtId, conflicts.get(stmtId), history?.requirements ?? []), [idx, stmtId, conflicts, history]);
  const deps = useMemo(() => statementDependencies(idx, stmtId), [idx, stmtId]);
  if (!n?.span) return null;
  const fn = functionOf(idx, stmtId);
  const c = conflicts.get(stmtId);
  const diags = idx.snap.diagnostics.filter((d) => d.nodeId === stmtId);
  return (
    <section className="cg-stmt" aria-label="Statement details" data-testid="statement-inspector">
      <header className="cg-stmt__head">
        <div>
          <p className="cg-eyebrow">
            Statement · {n.detail?.statementKind?.replace(/Statement$/, '').replace(/^First$/, 'Declaration') ?? 'code'}
            {fn ? ` · in ${qualifiedLabel(idx, fn)}()` : ''}
          </p>
          <code className="cg-stmt__code">{n.label}</code>
          <p className="cg-stmt__loc" data-testid="statement-location">
            {n.span.path} · line {n.span.startLine}
            {n.span.endLine !== n.span.startLine ? `–${n.span.endLine}` : ''}
          </p>
        </div>
        {c?.kind && <ConflictIndicator conflict={c} onOpen={() => a.openConflict(stmtId)} />}
      </header>
      {diags.map((d) => (
        <div key={d.id} className={cls('cg-stmt__diag', d.severity === 'error' ? 'tone-danger' : 'tone-warning')}>
          <strong>{d.severity === 'error' ? 'Error' : 'Warning'}:</strong> {d.message}
          <span className="cg-muted"> · {d.evidence.map((e) => `${e.check}${e.code ? ` ${e.code}` : ''}`).join(' + ')} · cause {d.causeStatus}</span>
        </div>
      ))}
      <div className="cg-stmt__grid">
        <div>
          <h4>Intended</h4>
          {ex.intended.length ? (
            <ul>
              {ex.intended.slice(0, 4).map((x, i) => (
                <li key={i}>
                  {x.text} <span className="cg-muted">({x.source})</span>
                </li>
              ))}
            </ul>
          ) : (
            <p className="cg-muted">Nothing states the intended behavior of this statement.</p>
          )}
        </div>
        <div>
          <h4>Observed</h4>
          {ex.observed.length ? (
            <ul>
              {ex.observed.slice(0, 4).map((x, i) => (
                <li key={i}>{x.text}</li>
              ))}
            </ul>
          ) : (
            <p className="cg-muted">No problem observed.</p>
          )}
        </div>
      </div>
      <div>
        <h4>Dependencies</h4>
        {deps.calls.length || deps.bindings.length ? (
          <ul className="cg-stmt__deps">
            {deps.calls.map((x, i) => (
              <li key={`c${i}`}>
                calls{' '}
                <button type="button" className="cg-linkish" onClick={() => a.goTo(x.toId)}>
                  {qualifiedLabel(idx, x.toId)}
                </button>
              </li>
            ))}
            {deps.bindings
              .filter((b) => b.parameter)
              .map((b, i) => (
                <li key={`b${i}`}>
                  passes <code>{b.argument}</code> as <code>{b.parameter}</code> to {labelOf(idx, b.toId)}
                  {b.result ? (
                    <>
                      {' '}
                      → <code>{b.result}</code>
                    </>
                  ) : null}
                </li>
              ))}
          </ul>
        ) : (
          <p className="cg-muted">{diags.some((d) => d.rule === 'unresolved-reference') ? 'Its call target does not resolve, so no dependency edge exists.' : 'No resolved calls in this statement.'}</p>
        )}
      </div>
      {learning && ex.plain.length > 0 && (
        <div className="cg-plain" data-testid="statement-plain">
          {ex.plain.map((p) => (
            <p key={p}>{p}</p>
          ))}
        </div>
      )}
      <div className="cg-stmt__actions">
        <button type="button" className="cg-btn" onClick={() => a.explainWithAI(stmtId)} disabled={!explore} title={explore ? undefined : 'Explorer needs model access or a recorded example for this source'}>
          <Bot size={14} /> Explain this statement
        </button>
        {diags[0] && <ToneTag tone="neutral" text={spanText(diags[0].span)} />}
      </div>
    </section>
  );
}

/** The drawer slides in from the side it docks to and leaves faster; its content stays while it leaves. */
export function SourceCodeViewer() {
  const open = useStore((s) => !!s.source && !!s.idx);
  return <AnimatePresence mode="wait">{open && <SourcePane key="source" />}</AnimatePresence>;
}

function SourcePane() {
  const source = useLatest(useStore((s) => s.source));
  const snap = useStore((s) => s.snapshot);
  const idx = useStore((s) => s.idx);
  const selection = useStore((s) => s.selection.nodeId);
  const selectSourceLine = useStore((s) => s.selectSourceLine);
  const closeSource = useStore((s) => s.closeSource);
  const reduced = useReducedMotion();
  const bodyRef = useRef<HTMLDivElement>(null);
  const [cursor, setCursor] = useState(1);
  const [flash, setFlash] = useState(false);

  const file = snap?.files.find((f) => f.path === source?.path);
  const lines = useMemo(() => {
    if (!file) return [];
    const all = file.content.replace(/\r\n/g, '\n').split('\n');
    if (all.length > 1 && all[all.length - 1] === '') all.pop();
    return all;
  }, [file]);

  useEffect(() => {
    if (!source) return;
    setCursor(source.cursorLine);
    scrollToLine(bodyRef.current, source.range?.startLine ?? source.cursorLine, 'center', !reduced);
    if (source.range && !reduced) {
      setFlash(true);
      const t = setTimeout(() => setFlash(false), 900);
      return () => clearTimeout(t);
    }
  }, [source?.token, source?.path, reduced]);

  if (!source || !idx) return null;
  const r = source.range;
  const inRange = (n: number) => !!r && n >= r.startLine && n <= r.endLine;
  const sel = selection ? idx.byId.get(selection) : null;
  const stmt = sel?.kind === 'statement' && sel.span?.path === source.path ? sel.id : null;
  const problems = new Set(idx.snap.diagnostics.filter((d) => d.span?.path === source.path).flatMap((d) => Array.from({ length: d.span!.endLine - d.span!.startLine + 1 }, (_, i) => d.span!.startLine + i)));

  const move = (to: number) => {
    const n = Math.min(Math.max(to, 1), lines.length);
    setCursor(n);
    scrollToLine(bodyRef.current, n, 'nearest', false);
  };
  const onKeyDown = (e: KeyboardEvent<HTMLDivElement>) => {
    if (e.key === 'ArrowDown') move(cursor + 1);
    else if (e.key === 'ArrowUp') move(cursor - 1);
    else if (e.key === 'PageDown') move(cursor + 15);
    else if (e.key === 'PageUp') move(cursor - 15);
    else if (e.key === 'Home') move(1);
    else if (e.key === 'End') move(lines.length);
    else if (e.key === 'Enter' || e.key === ' ') selectSourceLine(source.path, cursor);
    else if (e.key === 'Escape') {
      e.stopPropagation();
      const id = useStore.getState().selection.nodeId;
      const q = (x: string) => document.querySelector<HTMLElement>(`.react-flow__node[data-id="${CSS.escape(x)}"]`);
      (id ? (q(id) ?? q(`frame:${id}`)) : null)?.focus() ?? document.querySelector<HTMLElement>('.cg-canvas')?.focus();
    } else return;
    e.preventDefault();
  };
  const cursorNode = narrowestNodeAt(idx, source.path, cursor);

  return (
    <motion.aside className="cg-source" aria-label="Source code" data-testid="source-pane" {...drawerPresence}>
      <header className="cg-source__head">
        <div className="cg-source__title">
          <span className="cg-source__path" data-testid="source-path">
            {source.path}
          </span>
          <span className="cg-muted" data-testid="source-range">
            {r ? `${ORIGIN[source.origin]} · ${spanText(r)}${r.startColumn ? `, col ${r.startColumn}–${r.endColumn}` : ''}` : file ? `${lines.length} lines` : ''}
          </span>
        </div>
        <button type="button" className="cg-icon-btn" aria-label="Close source" onClick={closeSource} data-testid="close-source">
          <X size={15} />
        </button>
      </header>
      {stmt && <StatementInspector stmtId={stmt} />}
      {!file ? (
        <p className="cg-muted cg-pad">{source.path} is not part of this snapshot.</p>
      ) : (
        <div
          ref={bodyRef}
          className="cg-source__body cg-scroll-fade"
          tabIndex={0}
          role="listbox"
          aria-label={`Source of ${source.path}. Arrow keys move the line, Enter selects its component, Escape returns to the graph.`}
          aria-activedescendant={`src-line-${cursor}`}
          onKeyDown={onKeyDown}
          data-testid="source-body"
        >
          {lines.map((text, i) => {
            const n = i + 1;
            const hit = inRange(n);
            return (
              <div
                key={n}
                id={`src-line-${n}`}
                role="option"
                aria-selected={n === cursor}
                data-line={n}
                data-highlighted={hit || undefined}
                className={cls('cg-line', hit && 'is-hit', hit && flash && 'is-flash', n === cursor && 'is-cursor', problems.has(n) && !hit && 'is-problem')}
                onClick={() => {
                  setCursor(n);
                  selectSourceLine(source.path, n);
                }}
              >
                <span className="cg-line__no">{n}</span>
                <code className="cg-line__code">
                  {hit && r && r.startLine === n && r.startColumn && r.endColumn && r.startLine === r.endLine ? (
                    <>
                      {text.slice(0, r.startColumn - 1)}
                      <mark className="cg-mark" data-testid="source-mark">
                        {text.slice(r.startColumn - 1, r.endColumn - 1)}
                      </mark>
                      {text.slice(r.endColumn - 1)}
                    </>
                  ) : (
                    text || ' '
                  )}
                </code>
              </div>
            );
          })}
        </div>
      )}
      <footer className="cg-source__foot">
        Line {cursor}
        {cursorNode ? ` · ${cursorNode.kind} ${cursorNode.label.slice(0, 48)}` : ''} · Enter selects it · Esc returns to the graph
      </footer>
    </motion.aside>
  );
}
