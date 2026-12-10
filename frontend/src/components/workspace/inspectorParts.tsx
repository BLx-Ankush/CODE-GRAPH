// Small pieces shared by the inspector dock's panels: colored code, file chips, contract
// rows, diagnostic cards, dependency chips that light their canvas target, health badges.
import { Fragment, type ReactNode } from 'react';
import { useIsPresent } from 'motion/react';
import { AlertTriangle, CircleAlert, FileCode2, FileJson } from 'lucide-react';
import type { Diagnostic, NodeHealth } from '@/api/types';
import type { ConflictInfo } from '@/graph/conflicts';
import type { Sourced } from '@/graph/explain';
import { healthText } from '@/graph/model';
import { cls } from '@/lib/motion';
import { lexLine, type Tok } from '@/lib/syntax';
import { languageOfPath } from '@/graph/languages';
import { useStore } from '@/state/store';
import { CodePills } from './ConflictDetailsPopover';

/** Colored tokens. Plain text stays a text node, so long files add few elements. */
export function Code({ toks }: { toks: Tok[] }) {
  return (
    <>
      {toks.map((t, i) => (t.k === 'plain' ? <Fragment key={i}>{t.t}</Fragment> : <span key={i} className={`tk-${t.k}`}>{t.t}</span>))}
    </>
  );
}

export const CodeLine = ({ text, path }: { text: string; path?: string | null }) => <Code toks={lexLine(text, undefined, path ? languageOfPath(path) : null).toks} />;

/** A test id only while the element is present, so an element animating out never duplicates one. */
export function usePresentId(id: string): string | undefined {
  return useIsPresent() ? id : undefined;
}

/** Highlights a canvas node (and the edges into it) while a chip that names it is hovered or focused. */
export function peek(id: string, on: boolean) {
  const canvas = document.querySelector('.cg-canvas');
  if (!canvas) return;
  const set = (el: Element) => (on ? el.setAttribute('data-peek', '') : el.removeAttribute('data-peek'));
  canvas.querySelectorAll(`[data-node="${CSS.escape(id)}"]`).forEach(set);
  canvas.querySelectorAll('.react-flow__edge').forEach((e) => (e.getAttribute('data-testid') ?? '').endsWith(`->${id}`) && set(e));
}
export const unpeekAll = () => document.querySelectorAll('[data-peek]').forEach((el) => el.removeAttribute('data-peek'));
export const peekHandlers = (id: string) => ({ onMouseEnter: () => peek(id, true), onMouseLeave: () => peek(id, false), onFocus: () => peek(id, true), onBlur: () => peek(id, false) });

/** Splits a source label such as "Responsibility of Products (codegraph.json)" into its text and file. */
export function sourceParts(source: string): { tag: string; file: string | null } {
  const m = /\s*\(([^(),]+\.(?:json|md|ts|tsx|js))(?:,\s*([^)]*))?\)\s*$/.exec(source);
  if (!m) return { tag: source, file: null };
  return { tag: `${source.slice(0, m.index)}${m[2] ? ` · ${m[2]}` : ''}`, file: m[1] };
}

export function FileChip({ file }: { file: string }) {
  const hasFile = useStore((s) => !!s.snapshot?.files.some((f) => f.path === file));
  const a = useStore.getState();
  const Icon = file.endsWith('.json') ? FileJson : FileCode2;
  const body = (
    <>
      <Icon size={11} aria-hidden="true" />
      {file}
    </>
  );
  if (file === 'brain/history.md')
    return (
      <button type="button" className="cg-filechip is-link" onClick={() => void a.openHistory()} title="Open project context (brain/history.md)">
        {body}
      </button>
    );
  if (hasFile)
    return (
      <button type="button" className="cg-filechip is-link" onClick={() => a.openFile(file)} title={`Open ${file}`}>
        {body}
      </button>
    );
  return <span className="cg-filechip">{body}</span>;
}

export function ContractRow({ x }: { x: Sourced }) {
  const { tag, file } = sourceParts(x.source);
  const signature = /signature/i.test(x.source);
  return (
    <div className="cg-contract__row">
      <div className="cg-contract__meta">
        <span className={cls('cg-microtag', x.tone && `tone-${x.tone}`)}>{tag}</span>
        {file && <FileChip file={file} />}
      </div>
      {signature ? (
        <pre className="cg-contract__sig">
          <CodeLine text={x.text} />
        </pre>
      ) : (
        <p className="cg-contract__text">{x.text}</p>
      )}
    </div>
  );
}

export function DiagnosticCard({ d, extra, children }: { d: Diagnostic; extra: Sourced[]; children?: ReactNode }) {
  const error = d.severity === 'error';
  const codes = [...new Set(d.evidence.map((e) => e.code).filter(Boolean))] as string[];
  const checks = [...new Set(d.evidence.map((e) => e.check))].join(' + ');
  const Icon = error ? CircleAlert : AlertTriangle;
  return (
    <div className={cls('cg-obs', error ? 'is-error' : 'is-warning')}>
      <div className="cg-obs__head">
        <Icon size={14} aria-hidden="true" />
        <strong>{error ? 'Error' : 'Warning'}</strong>
        {codes.map((c) => (
          <span key={c} className="code-pill">
            {c}
          </span>
        ))}
        <span className="cg-obs__cause">cause {d.causeStatus}</span>
      </div>
      <p className="cg-obs__msg">
        <CodePills text={d.message} />
      </p>
      <p className="cg-obs__src">{checks}</p>
      {extra.map((x, i) => (
        <p key={i} className="cg-obs__extra">
          <CodePills text={x.text} />
        </p>
      ))}
      {children}
    </div>
  );
}

/** A component the inspector mentions: click goes there, hover lights it on the canvas. */
export function NodeChip({ id, label, title, children }: { id: string; label: string; title?: string; children?: ReactNode }) {
  const goTo = useStore((s) => s.goTo);
  return (
    <button type="button" className="cg-flow" onClick={() => goTo(id)} title={title ?? `Go to ${label}`} {...peekHandlers(id)}>
      {children}
      <code className="cg-flow__tok">{label}</code>
    </button>
  );
}

/** One small badge for a component's state: its "?" when flagged, otherwise its check result. */
export function HealthBadge({ conflict, health }: { conflict: ConflictInfo | undefined; health: NodeHealth | undefined }) {
  if (conflict?.kind) {
    const affected = conflict.kind === 'affected';
    const n = affected ? conflict.affectedBy.length : conflict.diagnostics.length;
    const text = affected ? 'Potentially affected' : `${n} finding${n === 1 ? '' : 's'}${conflict.kind === 'contains' ? ' inside' : ''}`;
    return <span className={cls('cg-badge', affected ? 'is-warning' : conflict.severity === 'error' ? 'is-error' : 'is-warning')}>{text}</span>;
  }
  const h = healthText(health);
  if (!h.label) return null;
  const tone = h.tone === 'success' ? 'is-ok' : h.tone === 'danger' ? 'is-error' : h.tone === 'warning' ? 'is-warning' : 'is-muted';
  return (
    <span className={cls('cg-badge', tone)}>
      {tone === 'is-ok' && <span className="cg-badge__dot" aria-hidden="true" />}
      {h.label}
    </span>
  );
}
