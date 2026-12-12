// Who can reach each entry point, read from the access rules the analysis attached to routes and handlers.
// Three states for HTTP entry points: a rule protects it, a rule opens it to everyone, or no rule was found
// (it may still be protected somewhere the analysis does not read, such as a gateway). Nothing here is a
// finding: review flags are a heuristic for where a reviewer should look first.
import type { Confidence, CrossLink, GraphEdge, GraphNode, LanguageId, SecurityRule, Span } from '@/api/types';
import { languageOfNode } from './languages';
import { featureOf, functionOf, moduleOf, type GraphIndex } from './model';

export type AccessState = 'protected' | 'open' | 'none' | 'internal' | 'outside';
export type EntryKind = 'http' | 'listener' | 'schedule' | 'task' | 'job' | 'cics';

export const ACCESS_TEXT: Record<AccessState, { label: string; hint: string }> = {
  protected: { label: 'Protected', hint: 'A rule requires a login, a role or a permission' },
  open: { label: 'Open by rule', hint: 'A rule allows everyone, such as permitAll or AllowAny' },
  none: { label: 'No rule found', hint: 'No access rule was found in the code. It may be protected outside it, by a gateway, a proxy or the platform' },
  internal: { label: 'Not over HTTP', hint: 'Started by a message, a schedule or a job, not called from outside over HTTP' },
  outside: { label: 'Secured outside the code', hint: 'CICS transactions are secured by the mainframe security system (RACF, ACF2 or Top Secret), not in the program' },
};

export interface Review {
  kind: 'delete' | 'write' | 'sensitive';
  resourceId: string;
  resource: string;
  /** Function labels from the entry point to the one that touches the data. */
  path: string[];
  span: Span | null;
  reason: string;
}

export interface EntryPoint {
  id: string;
  kind: EntryKind;
  label: string;
  method: string | null;
  path: string | null;
  framework: string | null;
  language: LanguageId | null;
  moduleId: string | null;
  featureId: string | null;
  state: AccessState;
  /** Rules that decide the state; identity-only rules (DRF authentication classes) are kept in `notes`. */
  rules: SecurityRule[];
  notes: string[];
  roles: string[];
  confidence: Confidence | null;
  callers: CrossLink[];
  review: Review | null;
  span: Span | null;
}

export interface Rollup {
  total: number;
  http: number;
  protected: number;
  open: number;
  none: number;
  internal: number;
  outside: number;
  review: number;
}

export interface MaskedSecret {
  path: string;
  line: number;
  key: string;
  kind: 'config' | 'code' | 'url' | 'key-block';
  test: boolean;
}

export interface SecurityIndex {
  entries: EntryPoint[];
  byId: Map<string, EntryPoint>;
  rollup: Map<string, Rollup>;
  /** Components that sign, verify or delegate identity (JWT, OAuth, sessions), with the provider names. */
  identity: Map<string, string[]>;
  providers: GraphNode[];
  roles: string[];
  /** Cross-language calls into an HTTP entry point that is open by rule or has no rule. */
  openLinks: Set<string>;
  secrets: MaskedSecret[];
}

const OPEN_RULE = /^(permitAll|anonymous)\b|\bpermitAll\b|\bAllowAny\b|^Public\b|^JWT optional$/;
const READ_ONLY_OPEN = /\bIsAuthenticatedOrReadOnly\b|\bDjangoModelPermissionsOrAnonReadOnly\b/;
const IDENTITY_ONLY = /^authentication:/;
const SAFE_METHOD = /^(GET|HEAD|OPTIONS)$/;
/** Writing to these raises a write's priority; reading only these is flagged at all, since user and account tables are read everywhere. */
const SENSITIVE = /(user|account|acct|payment|card|credit|password|passwd|credential|token|secret|customer|cust|ssn|salary|bank|wallet|billing|auth|session|profile|xref)/i;
const SENSITIVE_READ = /(password|passwd|credential|secret|token|payment|card|credit|ssn|salary|bank|wallet|billing)/i;
const DELETE = /\bDELETE\b|\.delete\b|\bdelete_|\bremove\(|\.destroy\(|\bDLET\b|\bdeleteBy|\.delete_one|\.delete_many|\btruncate\b/i;
const MAX_HOPS = 6;
const MAX_VISIT = 300;

const clean = (s: string) => s.trim().replace(/^['"`]|['"`]$/g, '').replace(/^ROLE_/, '').trim();

/** Roles and permissions named by a rule: hasRole('ADMIN'), @RolesAllowed, @Roles('admin'), IsAdminUser, superuser dependencies. */
export function rolesOf(rule: string): string[] {
  const out = new Set<string>();
  for (const m of rule.matchAll(/has(?:Any)?(?:Role|Authority)\(([^)]*)\)/g)) for (const r of m[1].split(',')) if (clean(r)) out.add(clean(r));
  const list = /^(?:roles|Roles|roles required|one of the roles)\s*\(?(.+?)\)?$/.exec(rule);
  if (list) for (const r of list[1].split(',')) if (clean(r) && !/^\[/.test(clean(r))) out.add(clean(r));
  const perm = /^permission required\s*\(?(.+?)\)?$/.exec(rule) ?? /^Permissions\((.+)\)$/.exec(rule);
  if (perm) for (const r of perm[1].split(',')) if (clean(r)) out.add(`permission ${clean(r)}`);
  if (/superuser/i.test(rule)) out.add('superuser');
  if (/\bIsAdminUser\b|\badmin only\b|admin_required/i.test(rule)) out.add('admin');
  if (/\bstaff only\b|\bIsStaff/i.test(rule)) out.add('staff');
  return [...out];
}

function decide(rules: SecurityRule[], method: string | null): { state: 'protected' | 'open' | 'none'; deciding: SecurityRule[]; notes: string[] } {
  const notes = rules.filter((r) => IDENTITY_ONLY.test(r.rule)).map((r) => `${r.rule} (${r.source}); identity is checked, but no permission rule was found`);
  const real = rules.filter((r) => !IDENTITY_ONLY.test(r.rule));
  if (!real.length) return { state: 'none', deciding: [], notes };
  const isOpen = (r: SecurityRule) => OPEN_RULE.test(r.rule) || (READ_ONLY_OPEN.test(r.rule) && !!method && SAFE_METHOD.test(method));
  const closing = real.filter((r) => !isOpen(r));
  if (closing.length) {
    const opened = real.filter(isOpen);
    if (opened.length) notes.push(`also opened by ${opened.map((r) => `${r.rule} (${r.source})`).join('; ')}`);
    return { state: 'protected', deciding: closing, notes };
  }
  return { state: 'open', deciding: real, notes };
}

const SECRET_AT = /([A-Za-z_$][\w$.\-]*)["'`]?\s*[:=]\s*["'`]?\*{8}(?!\*)|:\/\/[^:\s/@]+:\*{8}@|-----BEGIN [A-Z ]*PRIVATE KEY-----\*{8}|\$\{([\w.\-]+):-?\*{8}\}/;
const CONFIG = /\.(properties|ya?ml|toml|ini|cfg|conf|env)$|(^|\/)\.env[\w.-]*$|docker-compose/i;
const TEST_PATH = /(^|\/)(tests?|__tests__|spec|e2e)(\/|$)|[._-](test|spec)\.[a-z]+$|(^|\/)test_[^/]+$/i;

/** Keys whose values the import masked, read from the stored files (values are already `********`). */
export function maskedSecrets(files: { path: string; content: string }[]): MaskedSecret[] {
  const out: MaskedSecret[] = [];
  for (const f of files) {
    if (!f.content.includes('********')) continue;
    const yaml = /\.ya?ml$/i.test(f.path);
    const stack: { indent: number; key: string }[] = [];
    f.content.split('\n').forEach((line, i) => {
      let keyLine = false;
      if (yaml) {
        const k = /^(\s*)(?:-\s+)?([\w.\-]+)\s*:/.exec(line);
        if (k && !/^\s*#/.test(line)) {
          const indent = k[1].length;
          while (stack.length && stack[stack.length - 1].indent >= indent) stack.pop();
          stack.push({ indent, key: k[2] });
          keyLine = true;
        }
      }
      if (!line.includes('********')) return;
      const m = SECRET_AT.exec(line);
      if (!m) return;
      const kind: MaskedSecret['kind'] = m[0].startsWith('://') ? 'url' : m[0].startsWith('-----') ? 'key-block' : CONFIG.test(f.path) ? 'config' : 'code';
      const key = kind === 'key-block' ? 'private key' : kind === 'url' ? 'password in a connection URL' : yaml && stack.length ? [...stack.map((s) => s.key), ...(!keyLine && m[1] ? [m[1]] : [])].join('.') : (m[1] ?? m[2] ?? 'value');
      out.push({ path: f.path, line: i + 1, key, kind, test: TEST_PATH.test(f.path) });
    });
  }
  return out.sort((a, b) => Number(a.test) - Number(b.test) || Number(a.kind === 'code') - Number(b.kind === 'code') || a.path.localeCompare(b.path) || a.line - b.line);
}

const cache = new WeakMap<GraphIndex, SecurityIndex>();

export function securityIndex(idx: GraphIndex): SecurityIndex {
  const hit = cache.get(idx);
  if (hit) return hit;
  const { nodes, edges } = idx.snap;
  const links = idx.snap.links ?? [];

  const calls = new Map<string, Set<string>>();
  const data = new Map<string, GraphEdge[]>();
  for (const e of edges) {
    if (e.kind === 'calls') {
      const a = functionOf(idx, e.fromId) ?? e.fromId;
      const b = functionOf(idx, e.toId);
      if (b && a !== b) (calls.get(a) ?? calls.set(a, new Set()).get(a)!).add(b);
    } else if ((e.kind === 'writes' || e.kind === 'reads') && idx.byId.get(e.toId)?.kind === 'resource') {
      const a = functionOf(idx, e.fromId) ?? e.fromId;
      (data.get(a) ?? data.set(a, []).get(a)!).push(e);
    }
  }
  const label = (id: string) => idx.byId.get(id)?.label ?? id;

  const reviewOf = (start: string, state: 'open' | 'none'): Review | null => {
    const prev = new Map<string, string | null>([[start, null]]);
    let frontier = [start];
    const RANK = { delete: 4, write: 3, sensitive: 1 } as const;
    let best: { rank: number; fn: string; e: GraphEdge; kind: Review['kind'] } | null = null;
    for (let hop = 0; hop <= MAX_HOPS && frontier.length && prev.size < MAX_VISIT; hop++) {
      const next: string[] = [];
      for (const fn of frontier) {
        for (const e of data.get(fn) ?? []) {
          const res = idx.byId.get(e.toId);
          const sensitive = SENSITIVE.test(res?.label ?? '');
          const kind: Review['kind'] | null = e.kind === 'writes' ? (DELETE.test(`${e.via ?? ''} ${e.rule ?? ''}`) ? 'delete' : 'write') : SENSITIVE_READ.test(res?.label ?? '') ? 'sensitive' : null;
          if (!kind) continue;
          const rank = RANK[kind] + (sensitive && kind !== 'sensitive' ? 1 : 0);
          if (!best || rank > best.rank) best = { rank, fn, e, kind };
        }
        for (const t of calls.get(fn) ?? []) if (!prev.has(t)) {
          prev.set(t, fn);
          next.push(t);
        }
      }
      frontier = next;
    }
    if (!best) return null;
    const chain: string[] = [];
    for (let cur: string | null | undefined = best.fn; cur; cur = prev.get(cur)) chain.unshift(label(cur));
    const res = label(best.e.toId);
    const verb = best.kind === 'delete' ? `deletes from ${res}` : best.kind === 'write' ? `writes to ${res}` : `reads ${res}`;
    const why = state === 'open' ? 'A rule opens it to everyone' : 'No access rule was found';
    return { kind: best.kind, resourceId: best.e.toId, resource: res, path: chain, span: best.e.span, reason: `${why}, and it ${verb}${chain.length > 1 ? ` through ${chain.join(' → ')}` : ''}. Check that this is intended.` };
  };

  const entries: EntryPoint[] = [];
  for (const n of nodes) {
    const d = n.detail;
    let kind: EntryKind | null = null;
    if (n.kind === 'function' && d?.route) kind = 'http';
    else if (n.kind === 'function' && d?.role === 'message-listener') kind = 'listener';
    else if (n.kind === 'function' && (d?.role === 'scheduled' || d?.role === 'event-listener')) kind = 'schedule';
    else if (n.kind === 'function' && d?.role === 'task') kind = 'task';
    else if (n.kind === 'function' && d?.role === 'job') kind = 'job';
    else if (n.kind === 'module' && d?.role === 'cics-program') kind = 'cics';
    if (!kind) continue;
    const [method, ...rest] = (d?.route ?? '').split(/\s+/);
    const routePath = d?.route ? rest.join(' ').replace(/\s*\(\+\d+\)$/, '') : null;
    const rules = d?.security ?? [];
    let state: AccessState;
    let deciding: SecurityRule[] = [];
    let notes: string[] = [];
    if (kind === 'http') ({ state, deciding, notes } = decide(rules, method || null));
    else if (kind === 'cics') state = 'outside';
    else state = 'internal';
    const m = moduleOf(idx, n.id);
    entries.push({
      id: n.id, kind, label: n.label, method: kind === 'http' ? method || null : null, path: routePath, framework: d?.framework ?? null, language: languageOfNode(idx, n.id),
      moduleId: m, featureId: m ? featureOf(idx, m) : null, state, rules: deciding, notes, roles: [...new Set(deciding.flatMap((r) => rolesOf(r.rule)))],
      confidence: deciding.length ? (deciding.some((r) => r.confidence !== 'inferred') ? 'exact' : 'inferred') : null,
      callers: links.filter((l) => l.toId === n.id && (l.kind === 'http' || l.kind === 'rpc')), review: null, span: n.span,
    });
  }
  for (const e of entries) if (e.kind === 'http' && (e.state === 'open' || e.state === 'none')) e.review = reviewOf(e.id, e.state);
  entries.sort((a, b) => (a.path ?? a.label).localeCompare(b.path ?? b.label) || (a.method ?? '').localeCompare(b.method ?? ''));

  const byId = new Map(entries.map((e) => [e.id, e]));
  const rollup = new Map<string, Rollup>();
  for (const e of entries) {
    let cur = idx.byId.get(idx.byId.get(e.id)?.parentId ?? '');
    const seen = new Set<string>();
    while (cur && !seen.has(cur.id)) {
      seen.add(cur.id);
      const r = rollup.get(cur.id) ?? { total: 0, http: 0, protected: 0, open: 0, none: 0, internal: 0, outside: 0, review: 0 };
      r.total++;
      if (e.kind === 'http') r.http++;
      r[e.state]++;
      if (e.review) r.review++;
      rollup.set(cur.id, r);
      cur = cur.parentId ? idx.byId.get(cur.parentId) : undefined;
    }
  }

  const providers = nodes.filter((n) => n.detail?.resourceType === 'auth-provider');
  const providerIds = new Set(providers.map((p) => p.id));
  const identity = new Map<string, string[]>();
  for (const e of edges) {
    if (!providerIds.has(e.toId)) continue;
    const who = functionOf(idx, e.fromId) ?? e.fromId;
    const p = label(e.toId);
    for (const id of [who, moduleOf(idx, who)].filter((x): x is string => !!x)) {
      const list = identity.get(id) ?? identity.set(id, []).get(id)!;
      if (!list.includes(p)) list.push(p);
    }
  }

  const openLinks = new Set(links.filter((l) => {
    const t = byId.get(l.toId);
    return t?.kind === 'http' && (t.state === 'open' || t.state === 'none');
  }).map((l) => l.id));

  const out: SecurityIndex = {
    entries, byId, rollup, identity, providers, openLinks,
    roles: [...new Set(entries.flatMap((e) => e.roles))].sort(),
    secrets: maskedSecrets(idx.snap.files),
  };
  cache.set(idx, out);
  return out;
}

/** "4 of 5 routes have a rule": the short rollup text for a module, a feature or the application. */
export function rollupText(r: Rollup): string {
  if (!r.http) return r.outside ? `${r.outside} secured outside the code` : `${r.internal} not over HTTP`;
  return `${r.protected} of ${r.http} route${r.http === 1 ? '' : 's'} protected`;
}

export function rollupTone(r: Rollup): AccessState {
  if (!r.http) return r.outside ? 'outside' : 'internal';
  if (r.none) return 'none';
  if (r.open) return 'open';
  return 'protected';
}

export function entryTitle(e: EntryPoint): string {
  return e.kind === 'http' ? `${e.method ?? ''} ${e.path ?? e.label}`.trim() : e.label;
}
