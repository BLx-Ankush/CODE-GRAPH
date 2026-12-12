// The inspector dock beside the canvas. What it mounts comes from the focus policy
// (state/focusPolicy.ts): nothing at the application level with nothing selected; a feature
// summary; a module focus with its source behind "View source"; conflict triage with the
// evidence and the fix first; or the IDE source viewer for a statement or a cited line.
// While a build runs the dock steps aside for the Builder cards in the AI workspace.
//
// Source view, from the top: file bar (path, location badge, close), the statement
// inspector, the action row, then the code with a line gutter and syntax colors. Arrow keys
// move a line cursor, Enter selects the narrowest graph node for that line, Escape returns
// focus to the graph. The dock is resizable from its left edge.
//
// Color carries meaning: the selected range is a blue wash unless it holds a finding, which
// turns it red (error) or amber (warning). The wash glides between selections.
import { useCallback, useEffect, useMemo, useRef, useState, type KeyboardEvent, type PointerEvent, type ReactNode } from 'react';
import { AnimatePresence, LayoutGroup, motion } from 'motion/react';
import { ArrowRight, Code2, FileCode2, X } from 'lucide-react';
import type { GraphNode, Span } from '@/api/types';
import { LINE_SPRING, drawerPresence } from '@/components/motion';
import { explainNode } from '@/graph/explain';
import { functionOf, labelOf, moduleOf, narrowestNodeAt, qualifiedLabel, spanText, statementDependencies } from '@/graph/model';
import { cls, useReducedMotion } from '@/lib/motion';
import { lexLine, lexLines, sliceToks } from '@/lib/syntax';
import { languageOfPath } from '@/graph/languages';
import { useStore, type SourceView as Source } from '@/state/store';
import { useFocusPlan, type FocusView } from '@/state/useFocusPlan';
import { ActionButtons } from './ActionBar';
import { CodePills } from './ConflictDetailsPopover';
import { Code, ContractRow, DiagnosticCard, peekHandlers, unpeekAll } from './inspectorParts';
import { NodeInspector } from './NodeInspector';
import { ConflictIndicator } from './ui';

const WIDTH_KEY = 'codegraph.sourceWidth';
const WIDTH = { initial: 420, min: 360, max: 640, step: 16 };
/** Files longer than this render without colors, so very large files stay responsive. */
const HIGHLIGHT_LIMIT = 4000;

function loadWidth(): number {
  const n = Number(localStorage.getItem(WIDTH_KEY));
  return n >= WIDTH.min && n <= WIDTH.max ? n : WIDTH.initial;
}
const clampWidth = (w: number) => Math.round(Math.min(WIDTH.max, Math.max(WIDTH.min, w)));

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

/** `L46:18–31` for one line with columns, `L40–52` for a range. */
function badgeText(r: Span): string {
  if (r.startLine !== r.endLine) return `L${r.startLine}–${r.endLine}`;
  return r.startColumn && r.endColumn ? `L${r.startLine}:${r.startColumn}–${r.endColumn}` : `L${r.startLine}`;
}

// ------------------------------------------------------------- statement

function StatementInspector({ stmtId, view }: { stmtId: string; view: FocusView }) {
  const idx = useStore((s) => s.idx)!;
  const conflicts = useStore((s) => s.conflicts);
  const history = useStore((s) => s.history.data);
  const learning = useStore((s) => s.interaction === 'guided');
  const a = useStore.getState();
  const n = idx.byId.get(stmtId);
  const ex = useMemo(() => explainNode(idx, stmtId, conflicts.get(stmtId), history?.requirements ?? []), [idx, stmtId, conflicts, history]);
  const deps = useMemo(() => statementDependencies(idx, stmtId), [idx, stmtId]);
  useEffect(() => unpeekAll, [stmtId]);
  if (!n?.span) return null;
  const fn = functionOf(idx, stmtId);
  const c = conflicts.get(stmtId);
  const diags = idx.snap.diagnostics.filter((d) => d.nodeId === stmtId);
  const extra = ex.observed.filter((o) => !diags.some((d) => o.text === d.message));
  const kind = n.detail?.statementKind?.replace(/Statement$/, '').replace(/^First$/, 'Declaration') ?? 'Code';
  const bindings = deps.bindings.filter((b) => b.parameter);
  const healthy = !diags.length && !extra.length;
  const triage = view.collapseSecondary;

  const intended = ex.intended.length > 0 && (
    <div className="cg-insp__section">
      <h4 className="cg-insp__label">Intended</h4>
      <div className="cg-contract">
        {ex.intended.slice(0, 4).map((x, i) => (
          <ContractRow key={i} x={x} />
        ))}
      </div>
    </div>
  );
  const flow = (deps.calls.length > 0 || bindings.length > 0) && (
    <div className="cg-insp__section">
      <h4 className="cg-insp__label">Data flow</h4>
      <ul className="cg-flows">
        {deps.calls.map((x, i) => {
          const mod = moduleOf(idx, x.toId);
          return (
            <li key={`c${i}`}>
              <button type="button" className="cg-flow" onClick={() => a.goTo(x.toId)} aria-label={`calls ${qualifiedLabel(idx, x.toId)}`} title={`Go to ${qualifiedLabel(idx, x.toId)}`} {...peekHandlers(x.toId)}>
                <span className="cg-flow__verb">calls</span>
                {mod && mod !== x.toId && <span className="cg-flow__scope">{labelOf(idx, mod)}</span>}
                {mod && mod !== x.toId && <ArrowRight className="cg-flow__arrow" aria-hidden="true" />}
                <code className="cg-flow__tok tk-fn">{labelOf(idx, x.toId)}</code>
              </button>
            </li>
          );
        })}
        {bindings.map((b, i) => (
          <li key={`b${i}`}>
            <button
              type="button"
              className="cg-flow"
              onClick={() => a.goTo(b.toId)}
              aria-label={`passes ${b.argument} as ${b.parameter} to ${labelOf(idx, b.toId)}${b.result ? `, result ${b.result}` : ''}`}
              title={`Go to ${qualifiedLabel(idx, b.toId)}`}
              {...peekHandlers(b.toId)}
            >
              <code className="cg-flow__tok">{b.argument}</code>
              <ArrowRight className="cg-flow__arrow" aria-hidden="true" />
              <code className="cg-flow__tok tk-fn">
                {labelOf(idx, b.toId)}
                {b.parameter !== b.argument && <span className="cg-flow__param">({b.parameter})</span>}
              </code>
              {b.result && (
                <>
                  <ArrowRight className="cg-flow__arrow" aria-hidden="true" />
                  <code className="cg-flow__tok">{b.result}</code>
                </>
              )}
            </button>
          </li>
        ))}
      </ul>
    </div>
  );

  return (
    <section className="cg-stmt" aria-label="Statement details" data-testid="statement-inspector">
      <header className="cg-insp__hero">
        <div className="cg-insp__chips">
          <span className="cg-chip">Statement</span>
          <span className="cg-chip is-kind">{kind}</span>
          {fn && (
            <span className="cg-insp__in" title={qualifiedLabel(idx, fn)}>
              inside <code>{labelOf(idx, fn)}()</code>
            </span>
          )}
        </div>
        {/* Healthy is one quiet badge, never a card. It states what was observed, nothing more. */}
        {healthy ? (
          <span className="cg-badge is-ok" title="No diagnostic or failed check points at this statement">
            <span className="cg-badge__dot" aria-hidden="true" />
            No problem observed
          </span>
        ) : (
          c?.kind && <ConflictIndicator conflict={c} onOpen={() => a.openConflict(stmtId)} />
        )}
      </header>
      <pre className="cg-insp__code">
        <Code toks={lexLine(n.label, undefined, languageOfPath(n.span.path)).toks} />
      </pre>
      <p className="cg-insp__loc" data-testid="statement-location">
        {n.span.path} · line {n.span.startLine}
        {n.span.endLine !== n.span.startLine ? `–${n.span.endLine}` : ''}
      </p>

      {diags.map((d, i) => (
        <DiagnosticCard key={d.id} d={d} extra={i === 0 ? extra : []}>
          {/* Triage: the repair sits with the evidence, at the top. */}
          {i === 0 && triage && view.dockActions.includes('fix') && (
            <div className="cg-triage__cta">
              <ActionButtons actions={['fix']} subject={n} variant="dock" />
            </div>
          )}
        </DiagnosticCard>
      ))}
      {!diags.length && extra.length > 0 && (
        <div className="cg-obs is-warning">
          {extra.map((x, i) => (
            <p key={i} className="cg-obs__extra">
              <CodePills text={x.text} />
            </p>
          ))}
        </div>
      )}

      {triage && (intended || flow) ? (
        <details className="cg-acc">
          <summary>{intended && flow ? 'Intended contract and data flow' : intended ? 'Intended contract' : 'Data flow'}</summary>
          <div className="cg-acc__body">
            {intended}
            {flow}
          </div>
        </details>
      ) : (
        <>
          {intended}
          {flow}
        </>
      )}

      {learning && ex.plain.length > 0 && (
        <div className="cg-plain" data-testid="statement-plain">
          {ex.plain.map((p) => (
            <p key={p}>{p}</p>
          ))}
        </div>
      )}
    </section>
  );
}

/** The dock's actions for a statement (Explain; Fix sits in the triage card), plus the source toggle. */
function StatementActions({ statement, view, sourceOpen }: { statement: GraphNode; view: FocusView; sourceOpen: boolean }) {
  const a = useStore.getState();
  const rest = view.dockActions.filter((x) => x !== 'fix' || !view.collapseSecondary);
  if (!rest.length && sourceOpen) return null;
  return (
    <div className="cg-insp__actions" role="group" aria-label="Statement actions">
      <ActionButtons actions={rest} subject={statement} variant="dock" />
      {!sourceOpen && statement.span && (
        <button type="button" className="cg-ghost is-quiet" onClick={() => a.openSpan(statement.span!, 'node')} data-testid="view-source">
          <Code2 size={14} aria-hidden="true" /> View source
        </button>
      )}
    </div>
  );
}

// ------------------------------------------------------------------ dock

export function SourceCodeViewer() {
  const view = useFocusPlan();
  const ready = useStore((s) => !!s.idx);
  const inFlow = useStore((s) => s.stageView === 'flow' && !s.flowInspector);
  const open = ready && view.dock !== 'none' && view.dock !== 'builder-studio' && (!inFlow || view.showSource);
  // Exiting keeps the last view (AnimatePresence holds the element with its last props).
  return <AnimatePresence mode="wait">{open && <DockPane key="dock" view={view} />}</AnimatePresence>;
}

/** Drag (or arrow keys) on the left edge widens or narrows the dock; the width is remembered. */
function useResizableWidth() {
  const [width, setWidth] = useState(loadWidth);
  const latest = useRef(width);
  latest.current = width;
  const save = (w: number) => localStorage.setItem(WIDTH_KEY, String(w));
  const onPointerDown = useCallback((e: PointerEvent<HTMLDivElement>) => {
    e.preventDefault();
    const x0 = e.clientX;
    const w0 = latest.current;
    e.currentTarget.setPointerCapture(e.pointerId);
    const move = (ev: globalThis.PointerEvent) => setWidth(clampWidth(w0 + x0 - ev.clientX));
    const up = () => {
      window.removeEventListener('pointermove', move);
      window.removeEventListener('pointerup', up);
      document.body.classList.remove('is-resizing', 'is-resizing-x');
      save(latest.current);
    };
    document.body.classList.add('is-resizing', 'is-resizing-x');
    window.addEventListener('pointermove', move);
    window.addEventListener('pointerup', up);
  }, []);
  const onKeyDown = useCallback((e: KeyboardEvent<HTMLDivElement>) => {
    const next = e.key === 'ArrowLeft' ? latest.current + WIDTH.step : e.key === 'ArrowRight' ? latest.current - WIDTH.step : e.key === 'Home' ? WIDTH.min : e.key === 'End' ? WIDTH.max : null;
    if (next === null) return;
    e.preventDefault();
    const w = clampWidth(next);
    setWidth(w);
    save(w);
  }, []);
  return { width, onPointerDown, onKeyDown };
}

function DockPane({ view }: { view: FocusView }) {
  const resize = useResizableWidth();
  const dismiss = useStore((s) => s.dismissDock);
  const subject = view.subject;
  const statement = subject?.kind === 'statement' ? subject : null;
  const nodePanel = !statement && subject && (view.dock === 'feature-summary' || view.dock === 'module-focus' || view.dock === 'conflict-triage') ? subject : null;
  const source = view.showSource ? view.source : null;
  return (
    <motion.aside className={cls('cg-source cg-insp', `is-${view.dock}`)} aria-label="Inspector" data-testid="inspector-dock" data-mode={view.dock} style={{ ['--src-w' as string]: `${resize.width}px` }} {...drawerPresence}>
      <div
        className="cg-insp__resize"
        role="separator"
        aria-orientation="vertical"
        aria-label="Resize inspector"
        aria-valuemin={WIDTH.min}
        aria-valuemax={WIDTH.max}
        aria-valuenow={resize.width}
        tabIndex={0}
        onPointerDown={resize.onPointerDown}
        onKeyDown={resize.onKeyDown}
        title="Drag to resize"
      />
      {nodePanel && <NodeInspector node={nodePanel} view={view} compact={!!source} />}
      {source ? (
        <SourcePane source={source} statement={statement} view={view} onClose={nodePanel ? () => useStore.getState().closeSource() : () => (useStore.getState().closeSource(), dismiss(true))} />
      ) : statement ? (
        <section className="cg-insp__src" aria-label="Statement">
          <header className="cg-source__head">
            <div className="cg-source__title">
              <FileCode2 size={14} className="cg-insp__fileicon" aria-hidden="true" />
              <span className="cg-source__path">{statement.span?.path ?? statement.label}</span>
            </div>
            <button type="button" className="cg-icon-btn" aria-label="Close inspector" onClick={() => dismiss(true)} data-testid="close-inspector">
              <X size={15} />
            </button>
          </header>
          <motion.div key={statement.id} className="cg-insp__body cg-scroll-fade is-solo" initial={{ opacity: 0, y: 4 }} animate={{ opacity: 1, y: 0 }} transition={{ duration: 0.14, ease: 'easeOut' }}>
            <StatementInspector stmtId={statement.id} view={view} />
          </motion.div>
          <StatementActions statement={statement} view={view} sourceOpen={false} />
        </section>
      ) : null}
    </motion.aside>
  );
}

function SourcePane({ source, statement, view, onClose }: { source: Source; statement: GraphNode | null; view: FocusView; onClose: () => void }) {
  const snap = useStore((s) => s.snapshot);
  const idx = useStore((s) => s.idx);
  const selectSourceLine = useStore((s) => s.selectSourceLine);
  const reduced = useReducedMotion();
  const bodyRef = useRef<HTMLDivElement>(null);
  const [cursor, setCursor] = useState(1);
  const [flash, setFlash] = useState(false);

  const file = snap?.files.find((f) => f.path === source.path);
  const lines = useMemo(() => {
    if (!file) return [];
    const all = file.content.replace(/\r\n/g, '\n').split('\n');
    if (all.length > 1 && all[all.length - 1] === '') all.pop();
    return all;
  }, [file]);
  const toks = useMemo(() => (lines.length <= HIGHLIGHT_LIMIT ? lexLines(lines, languageOfPath(source.path)) : null), [lines, source.path]);

  useEffect(() => {
    setCursor(source.cursorLine);
    scrollToLine(bodyRef.current, source.range?.startLine ?? source.cursorLine, 'center', !reduced);
    if (source.range && !reduced) {
      setFlash(true);
      const t = setTimeout(() => setFlash(false), 700);
      return () => clearTimeout(t);
    }
  }, [source.token, source.path, reduced]);

  const diagLines = useMemo(() => {
    const out = new Map<number, 'error' | 'warning'>();
    if (!idx) return out;
    for (const d of idx.snap.diagnostics) {
      if (d.coverageLimit || d.span?.path !== source.path) continue;
      for (let l = d.span.startLine; l <= d.span.endLine; l++) if (out.get(l) !== 'error') out.set(l, d.severity);
    }
    return out;
  }, [idx, source.path]);

  if (!idx) return null;
  // A range that is (nearly) the whole file, such as a module, is context rather than a selection: no wash.
  const r = source.range && source.range.endLine - source.range.startLine + 1 < Math.max(2, lines.length * 0.9) ? source.range : null;
  const inRange = (n: number) => !!r && n >= r.startLine && n <= r.endLine;
  const stmt = statement && statement.span?.path === source.path ? statement : null;
  // The selection is red or amber only when it is itself a finding: an issue, or a short range a finding sits on.
  let tone: 'info' | 'error' | 'warning' = 'info';
  if (r && (source.origin === 'issue' || r.endLine - r.startLine <= 2)) {
    for (let l = r.startLine; l <= r.endLine; l++) {
      const t = diagLines.get(l);
      if (t === 'error') tone = 'error';
      else if (t === 'warning' && tone === 'info') tone = 'warning';
    }
  }
  const rangeLines = r ? Math.max(1, Math.min(r.endLine, lines.length) - r.startLine + 1) : 0;
  const slash = source.path.lastIndexOf('/');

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

  const lineCode = (text: string, n: number): ReactNode => {
    const lt = toks?.[n - 1] ?? [{ k: 'plain' as const, t: text }];
    if (!text) return ' ';
    if (r && r.startLine === n && r.startLine === r.endLine && r.startColumn && r.endColumn) {
      const s = r.startColumn - 1;
      const e = r.endColumn - 1;
      return (
        <>
          <Code toks={sliceToks(lt, 0, s)} />
          <mark className={cls('cg-mark', `is-${tone}`)} data-testid="source-mark">
            <Code toks={sliceToks(lt, s, e)} />
          </mark>
          <Code toks={sliceToks(lt, e, text.length)} />
        </>
      );
    }
    return <Code toks={lt} />;
  };

  return (
    <section className="cg-insp__src" aria-label="Source code" data-testid="source-pane">
      <header className="cg-source__head">
        <div className="cg-source__title">
          <FileCode2 size={14} className="cg-insp__fileicon" aria-hidden="true" />
          <span className="cg-source__path" data-testid="source-path" title={source.path}>
            <span className="cg-insp__dir">{source.path.slice(0, slash + 1)}</span>
            <span className="cg-insp__file">{source.path.slice(slash + 1)}</span>
          </span>
          <span className="cg-insp__range" data-testid="source-range" title={r ? `${ORIGIN[source.origin]} · ${spanText(r)}${r.startColumn ? `, col ${r.startColumn}–${r.endColumn}` : ''}` : undefined}>
            {r && <span className="cg-insp__origin">{ORIGIN[source.origin]}</span>}
            {(r || file) && <span className="cg-insp__badge">{r ? badgeText(r) : `${lines.length} lines`}</span>}
          </span>
        </div>
        <button type="button" className="cg-icon-btn" aria-label="Close source" onClick={onClose} data-testid="close-source">
          <X size={15} />
        </button>
      </header>
      {stmt && (
        <>
          <motion.div key={stmt.id} className="cg-insp__body cg-scroll-fade" initial={{ opacity: 0, y: 4 }} animate={{ opacity: 1, y: 0 }} transition={{ duration: 0.14, ease: 'easeOut' }}>
            <StatementInspector stmtId={stmt.id} view={view} />
          </motion.div>
          <StatementActions statement={stmt} view={view} sourceOpen />
        </>
      )}
      {!file ? (
        <p className="cg-muted cg-pad">{source.path} is not part of this snapshot.</p>
      ) : (
        <LayoutGroup id={`source:${source.path}`}>
          <motion.div
            ref={bodyRef}
            layoutScroll
            className="cg-source__body cg-scroll-fade"
            style={{ ['--gutter-ch' as string]: Math.max(3, String(lines.length).length + 1) }}
            tabIndex={0}
            role="listbox"
            aria-label={`Source of ${source.path}. Arrow keys move the line, Enter selects its component, Escape returns to the graph.`}
            aria-activedescendant={`src-line-${cursor}`}
            onKeyDown={onKeyDown}
            data-testid="source-body"
          >
            <div className="cg-code__lines" role="presentation">
              {lines.map((text, i) => {
                const n = i + 1;
                const hit = inRange(n);
                const problem = diagLines.get(n);
                return (
                  <div
                    key={n}
                    id={`src-line-${n}`}
                    role="option"
                    aria-selected={n === cursor}
                    data-line={n}
                    data-highlighted={hit || undefined}
                    className={cls('cg-line', hit && 'is-hit', hit && `is-${tone}`, n === cursor && 'is-cursor', problem && `is-problem is-problem-${problem}`)}
                    onClick={() => {
                      setCursor(n);
                      selectSourceLine(source.path, n);
                    }}
                  >
                    {hit && r && n === r.startLine && (
                      <motion.span
                        layoutId="active-source-line"
                        className={cls('cg-line__active', `is-${tone}`, flash && 'is-flash')}
                        style={{ height: `calc(${rangeLines} * var(--line-h))` }}
                        transition={LINE_SPRING}
                        aria-hidden="true"
                      />
                    )}
                    <span className="cg-line__no">{n}</span>
                    <code className="cg-line__code">{lineCode(text, n)}</code>
                  </div>
                );
              })}
            </div>
          </motion.div>
        </LayoutGroup>
      )}
      <footer className="cg-source__foot">
        <span className="cg-foot__pos">Line {cursor}</span>
        {cursorNode && (
          <span className="cg-foot__node">
            {' · '}
            {cursorNode.kind} <code>{cursorNode.label.slice(0, 48)}</code>
          </span>
        )}
        <span className="cg-foot__keys">
          <span className="cg-sr-only"> · </span>
          <kbd className="cg-key">Enter</kbd> selects it · <kbd className="cg-key">Esc</kbd> returns to the graph
        </span>
      </footer>
    </section>
  );
}
