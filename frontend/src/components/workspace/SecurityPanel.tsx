// Access-rule views shared by the map, Flow, Workflow and the bottom pane: a badge for one entry point, a rollup
// chip for a module or feature, the overlay legend, and the Security tab that lists every entry point with its
// rule, roles, evidence and review flag, the components that handle identity, and the keys whose values were masked.
import { useMemo, useState } from 'react';
import { KeyRound, Lock, LockOpen, ShieldAlert, ShieldCheck, ShieldQuestion, Server } from 'lucide-react';
import { ACCESS_TEXT, entryTitle, rollupText, rollupTone, securityIndex, type AccessState, type EntryPoint, type Rollup } from '@/graph/security';
import { qualifiedLabel, spanText } from '@/graph/model';
import { LANGUAGES } from '@/graph/languages';
import { cls } from '@/lib/motion';
import { useStore } from '@/state/store';

const ICON: Record<AccessState, typeof Lock> = { protected: ShieldCheck, open: LockOpen, none: ShieldQuestion, internal: Server, outside: Lock };
const SHORT: Record<AccessState, string> = { protected: 'protected', open: 'open by rule', none: 'no rule found', internal: 'not over HTTP', outside: 'secured outside' };

export function AccessBadge({ state, review, compact, title }: { state: AccessState; review?: boolean; compact?: boolean; title?: string }) {
  const Icon = ICON[state];
  return (
    <span className={cls('cg-acc-badge', `is-${state}`, compact && 'is-compact')} title={title ?? ACCESS_TEXT[state].hint} data-testid="access-badge" data-state={state}>
      <Icon size={compact ? 10 : 11} aria-hidden="true" />
      {!compact && SHORT[state]}
      {review && (
        <span className="cg-acc-review" title="Review: this route reaches a write or sensitive data without a protecting rule">
          review
        </span>
      )}
    </span>
  );
}

export function RollupBadge({ r }: { r: Rollup }) {
  const tone = rollupTone(r);
  return (
    <span className={cls('cg-acc-badge', `is-${tone}`)} title={`${r.protected} protected, ${r.open} open by rule, ${r.none} with no rule found${r.internal ? `, ${r.internal} not over HTTP` : ''}${r.outside ? `, ${r.outside} secured outside the code` : ''}${r.review ? `; ${r.review} to review` : ''}`} data-testid="access-rollup" data-state={tone}>
      {(() => {
        const Icon = ICON[tone];
        return <Icon size={11} aria-hidden="true" />;
      })()}
      {rollupText(r)}
      {r.review > 0 && <span className="cg-acc-review">{r.review} review</span>}
    </span>
  );
}

export function IdentityMark({ providers }: { providers: string[] }) {
  return (
    <span className="cg-acc-key" title={`Signs, verifies or delegates identity: ${providers.join(', ')}`} data-testid="identity-mark">
      <KeyRound size={11} aria-hidden="true" />
    </span>
  );
}

/** What the overlay draws on one map node, or nothing. */
export function useAccessOf(refId: string) {
  const on = useStore((s) => s.securityOverlay);
  const idx = useStore((s) => s.idx);
  if (!on || !idx) return null;
  const sec = securityIndex(idx);
  return { entry: sec.byId.get(refId) ?? null, rollup: sec.rollup.get(refId) ?? null, identity: sec.identity.get(refId) ?? null };
}

export function SecurityLegend() {
  const on = useStore((s) => s.securityOverlay);
  const idx = useStore((s) => s.idx);
  const setTerminal = useStore((s) => s.setTerminal);
  if (!on || !idx) return null;
  const sec = securityIndex(idx);
  const n = (st: AccessState) => sec.entries.filter((e) => e.state === st).length;
  const review = sec.entries.filter((e) => e.review).length;
  const http = sec.entries.some((e) => e.kind === 'http');
  if (!sec.entries.length)
    return (
      <div className="cg-seclegend glass-hud" data-testid="security-legend">
        <span>No routes, listeners, jobs or transactions were found in this project.</span>
      </div>
    );
  return (
    <div className="cg-seclegend glass-hud" data-testid="security-legend">
      {(['protected', 'open', 'none', 'internal', 'outside'] as AccessState[])
        .filter((s) => n(s) > 0 || (http && (s === 'protected' || s === 'none')))
        .map((s) => (
          <span key={s} className="cg-seclegend__item">
            <AccessBadge state={s} compact /> {ACCESS_TEXT[s].label} · {n(s)}
          </span>
        ))}
      {review > 0 && <span className="cg-acc-review">{review} review</span>}
      <button type="button" className="cg-linkish" onClick={() => setTerminal({ terminalOpen: true, terminalTab: 'security' })} data-testid="open-security-list">
        List
      </button>
    </div>
  );
}

type Filter = 'all' | AccessState | 'review';

function EntryRow({ e }: { e: EntryPoint }) {
  const idx = useStore((s) => s.idx)!;
  const goTo = useStore((s) => s.goTo);
  const openSpan = useStore((s) => s.openSpan);
  const explain = useStore((s) => s.explainAccess);
  return (
    <li className={cls('cg-ev__row cg-sec__row', e.review && 'has-review')} data-testid="security-row" data-state={e.state}>
      <AccessBadge state={e.state} />
      <span className="cg-ev__main">
        <span className="cg-sec__head">
          <button type="button" className="code-pill is-link" onClick={() => goTo(e.id)} title={`Go to ${qualifiedLabel(idx, e.id)}`}>
            {entryTitle(e)}
          </button>
          <span className="cg-muted cg-small">
            {qualifiedLabel(idx, e.id)}
            {e.framework ? ` · ${e.framework}` : ''}
            {e.language ? ` · ${LANGUAGES[e.language]?.name ?? e.language}` : ''}
          </span>
          {e.roles.map((r) => (
            <span key={r} className="cg-sec__role">
              {r}
            </span>
          ))}
        </span>
        {e.rules.length > 0 ? (
          <span className="cg-ev__via">
            {e.rules.map((r, i) => (
              <span key={i} className="cg-sec__rule">
                <code>{r.rule}</code> {r.source}
                {r.span && (
                  <button type="button" className="code-pill is-link" onClick={() => openSpan(r.span!, 'node')}>
                    {spanText(r.span)}
                  </button>
                )}
              </span>
            ))}
          </span>
        ) : (
          <span className="cg-ev__via">{ACCESS_TEXT[e.state].hint}.</span>
        )}
        {e.notes.map((n) => (
          <span key={n} className="cg-ev__via">
            {n}
          </span>
        ))}
        {e.callers.length > 0 && (
          <span className="cg-ev__via">
            called from{' '}
            {e.callers.slice(0, 3).map((l) => (
              <button key={l.id} type="button" className="code-pill is-link" onClick={() => goTo(l.fromId)}>
                {qualifiedLabel(idx, l.fromId)} ({l.fromLanguage ?? '?'})
              </button>
            ))}
          </span>
        )}
        {e.review && (
          <span className="cg-sec__review" data-testid="security-review">
            <ShieldAlert size={12} aria-hidden="true" /> {e.review.reason}
            {e.review.span && (
              <button type="button" className="code-pill is-link" onClick={() => openSpan(e.review!.span!, 'node')}>
                {spanText(e.review.span)}
              </button>
            )}
          </span>
        )}
      </span>
      {e.confidence && <span className={cls('cg-cert', e.confidence === 'inferred' ? 'is-inferred' : 'is-exact')}>{e.confidence}</span>}
      <button type="button" className="cg-ghost is-quiet cg-small" onClick={() => explain(e.id)} title="Ask the Explorer who can call it and what it reaches" data-testid="security-explain">
        Explain
      </button>
    </li>
  );
}

export function SecurityPanel() {
  const idx = useStore((s) => s.idx);
  const goTo = useStore((s) => s.goTo);
  const openFile = useStore((s) => s.openSpan);
  const [filter, setFilter] = useState<Filter>('all');
  const [role, setRole] = useState('');
  const [lang, setLang] = useState('');
  const sec = useMemo(() => (idx ? securityIndex(idx) : null), [idx]);
  if (!idx || !sec) return null;
  const count = (f: Filter) => (f === 'all' ? sec.entries.length : f === 'review' ? sec.entries.filter((e) => e.review).length : sec.entries.filter((e) => e.state === f).length);
  const langs = [...new Set(sec.entries.map((e) => e.language).filter((x): x is NonNullable<typeof x> => !!x))];
  const shown = sec.entries.filter((e) => (filter === 'all' ? true : filter === 'review' ? !!e.review : e.state === filter) && (!role || e.roles.includes(role)) && (!lang || e.language === lang));
  const identity = [...sec.identity.entries()].filter(([id]) => idx.byId.get(id)?.kind === 'function');
  const FILTERS: { id: Filter; label: string }[] = [
    { id: 'all', label: 'All' },
    { id: 'protected', label: 'Protected' },
    { id: 'open', label: 'Open by rule' },
    { id: 'none', label: 'No rule found' },
    { id: 'review', label: 'Review' },
    { id: 'internal', label: 'Not over HTTP' },
    { id: 'outside', label: 'Secured outside' },
  ];
  return (
    <div className="cg-links cg-sec" data-testid="security-panel">
      <p className="cg-term__empty">
        {sec.entries.length} entry points · {count('protected')} protected · {count('open')} open by rule · {count('none')} with no rule found
        {count('internal') ? ` · ${count('internal')} not over HTTP` : ''}
        {count('outside') ? ` · ${count('outside')} secured outside the code` : ''}. "No rule found" means the code states none; a gateway, proxy or platform may still protect it. Review flags are a heuristic, not findings.
      </p>
      <div className="cg-sec__filters">
        <div className="cg-seg cg-seg--sm" role="group" aria-label="Access state">
          {FILTERS.filter((f) => f.id === 'all' || count(f.id) > 0).map((f) => (
            <button key={f.id} type="button" aria-pressed={filter === f.id} onClick={() => setFilter(f.id)} data-testid={`security-filter-${f.id}`}>
              {f.label} · {count(f.id)}
            </button>
          ))}
        </div>
        {sec.roles.length > 0 && (
          <select className="cg-sim__speed" value={role} onChange={(e) => setRole(e.target.value)} aria-label="Role">
            <option value="">Any role</option>
            {sec.roles.map((r) => (
              <option key={r} value={r}>
                {r}
              </option>
            ))}
          </select>
        )}
        {langs.length > 1 && (
          <select className="cg-sim__speed" value={lang} onChange={(e) => setLang(e.target.value)} aria-label="Language">
            <option value="">Any language</option>
            {langs.map((l) => (
              <option key={l} value={l}>
                {LANGUAGES[l]?.name ?? l}
              </option>
            ))}
          </select>
        )}
      </div>
      {!sec.entries.length && <p className="cg-term__empty">No routes, listeners, jobs or transactions were found in {idx.snap.revision}.</p>}
      <ul className="cg-ev">
        {shown.slice(0, 300).map((e) => (
          <EntryRow key={e.id} e={e} />
        ))}
        {shown.length > 300 && <li className="cg-insp__more">{shown.length - 300} more</li>}
      </ul>
      {(identity.length > 0 || sec.providers.length > 0) && (
        <section className="cg-links__group" data-testid="security-identity">
          <h5>Identity · {identity.length} component{identity.length === 1 ? '' : 's'}</h5>
          <ul className="cg-ev">
            {identity.map(([id, ps]) => (
              <li key={id} className="cg-ev__row">
                <KeyRound size={12} className="cg-ev__lock" aria-hidden="true" />
                <span className="cg-ev__main">
                  <button type="button" className="code-pill is-link" onClick={() => goTo(id)}>
                    {qualifiedLabel(idx, id)}
                  </button>
                  <span className="cg-ev__via">signs, verifies or delegates identity with {ps.join(', ')}</span>
                </span>
              </li>
            ))}
          </ul>
        </section>
      )}
      {sec.secrets.length > 0 && (
        <section className="cg-links__group" data-testid="security-secrets">
          <h5>Masked values · {sec.secrets.length}</h5>
          <p className="cg-term__empty">These keys held a secret. The value was replaced with ******** when the project was imported, so it is not stored, shown or sent to a model.</p>
          <ul className="cg-ev">
            {sec.secrets.slice(0, 100).map((s) => (
              <li key={`${s.path}:${s.line}`} className="cg-ev__row" data-testid="security-secret">
                <Lock size={12} className="cg-ev__lock" aria-hidden="true" />
                <span className="cg-ev__main">
                  <span>
                    <code>{s.key}</code>
                    {s.test && <span className="cg-muted cg-small"> · test file</span>}
                  </span>
                </span>
                <button type="button" className="code-pill is-link" onClick={() => openFile({ path: s.path, startLine: s.line, endLine: s.line }, 'node')}>
                  {s.path}:{s.line}
                </button>
              </li>
            ))}
          </ul>
        </section>
      )}
    </div>
  );
}
