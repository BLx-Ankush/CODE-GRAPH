// Connections only the whole project can resolve. HTTP calls are matched to the routes every analyzer found,
// a started program is matched to the module of its script, and components of different languages that use the
// same table, queue, topic or file are reported as linked through it. Every match here is a rule, so `inferred`.
import path from 'node:path';
import type { CrossLink, GraphEdge, GraphNode, LanguageId, Span } from '../../types.js';
import { shortHash } from '../../util.js';
import type { HttpFact, LinkFact, ProcessFact } from './catalog.js';
import type { ProjectConfig } from './config.js';

interface Route {
  id: string;
  method: string;
  segs: string[];
  raw: string;
  path: string;
}

const LOCAL_HOSTS = /^(localhost|127\.0\.0\.1|0\.0\.0\.0|\[::1\]|host\.docker\.internal)$/i;
const ANY = new Set(['ANY', 'REQUEST', 'ALL', 'USE', '*']);
const PARAM = /^(\{[^}]*\}|:[\w]+\??|<[^>]+>|\*|\[[\w.]+\])$/;

/** `GET /owners/{ownerId}` (Spring), `/items/:id` (Express), `<int:pk>` (Django/Flask) → comparable segments. */
function segments(p: string): string[] {
  return p
    .replace(/[?#].*$/, '')
    .split('/')
    .filter(Boolean)
    .map((s) => (s === '**' || /^\{[^}]*\*\*?\}$|^<path:[^>]+>$|^\*\w*$/.test(s) ? '**' : PARAM.test(s) ? '{}' : s));
}

function parseUrl(url: string): { host: string | null; unknownBase: boolean; path: string } {
  const abs = /^([a-z][a-z0-9+.-]*):\/\/([^/?#]*)(.*)$/i.exec(url);
  if (abs) {
    const host = abs[2].replace(/^[^@]*@/, '').replace(/:\d+$/, '');
    return { host: host === '{}' ? null : host, unknownBase: host === '{}' || host.includes('{}'), path: abs[3] || '/' };
  }
  if (url.startsWith('{}')) return { host: null, unknownBase: true, path: url.slice(2) };
  return { host: null, unknownBase: false, path: url.startsWith('/') ? url : `/${url}` };
}

/** Literal segments that agree, or -1 when the path cannot reach the route. */
function score(url: string[], route: string[], suffix: boolean): number {
  const r = route;
  if (r.includes('**')) {
    const head = r.slice(0, r.indexOf('**'));
    if (url.length < head.length) return -1;
    return scoreFixed(url.slice(0, head.length), head);
  }
  if (suffix) {
    if (url.length > r.length || !url.length) return -1;
    return scoreFixed(url, r.slice(r.length - url.length));
  }
  return url.length === r.length ? scoreFixed(url, r) : -1;
}

function scoreFixed(url: string[], route: string[]): number {
  let n = 0;
  for (let i = 0; i < url.length; i++) {
    const a = url[i];
    const b = route[i];
    if (b === '{}') continue;
    if (a === '{}' || a !== b) return -1;
    n++;
  }
  return n;
}

export interface LinkResult {
  edges: GraphEdge[];
  nodes: GraphNode[];
  /** Resource nodes folded into another one (an unqualified table matched to its schema-qualified name). */
  removed: string[];
  links: CrossLink[];
  notes: string[];
}

export function resolveLinks(input: { nodes: GraphNode[]; edges: GraphEdge[]; facts: LinkFact[]; config: ProjectConfig; files: Map<string, string> }): LinkResult {
  const byId = new Map(input.nodes.map((n) => [n.id, n]));
  const langMemo = new Map<string, LanguageId | null>();
  const languageOf = (id: string): LanguageId | null => {
    if (langMemo.has(id)) return langMemo.get(id)!;
    let cur = byId.get(id);
    let out: LanguageId | null = null;
    const seen = new Set<string>();
    while (cur && !seen.has(cur.id)) {
      seen.add(cur.id);
      if (cur.detail?.language) {
        out = cur.detail.language;
        break;
      }
      cur = cur.parentId ? byId.get(cur.parentId) : undefined;
    }
    langMemo.set(id, out);
    return out;
  };
  const moduleOf = (id: string): GraphNode | null => {
    let cur = byId.get(id);
    while (cur && cur.kind !== 'module') cur = cur.parentId ? byId.get(cur.parentId) : undefined;
    return cur ?? null;
  };
  const featureOf = (id: string): string | null => {
    let cur = byId.get(id);
    while (cur && cur.kind !== 'feature') cur = cur.parentId ? byId.get(cur.parentId) : undefined;
    return cur?.id ?? null;
  };

  const edges: GraphEdge[] = [];
  const nodes: GraphNode[] = [];
  const links: CrossLink[] = [];
  const notes: string[] = [];
  const edgeKeys = new Set(input.edges.map((e) => `${e.fromId}|${e.toId}|${e.kind}`));
  const addEdge = (e: GraphEdge) => {
    const k = `${e.fromId}|${e.toId}|${e.kind}`;
    if (edgeKeys.has(k) || e.fromId === e.toId) return false;
    edgeKeys.add(k);
    edges.push(e);
    return true;
  };
  const resource = (id: string, n: Omit<GraphNode, 'id'>) => {
    if (!byId.has(id)) {
      const node = { id, ...n };
      byId.set(id, node);
      nodes.push(node);
    }
    return id;
  };

  // ----- HTTP -----
  const routes: Route[] = [];
  for (const n of input.nodes) {
    const r = n.kind === 'function' ? n.detail?.route : undefined;
    if (!r) continue;
    const m = /^([A-Z*]+)\s+(\S+)/.exec(r);
    if (!m) continue;
    routes.push({ id: n.id, method: m[1], segs: segments(m[2]), raw: r, path: m[2] });
  }
  const appNames = new Map<string, string>();
  for (const v of input.config.values.get('spring.application.name') ?? []) {
    const i = v.path.indexOf('src/main/resources');
    appNames.set(input.config.resolve(v.value)?.value ?? v.value, i > 0 ? v.path.slice(0, i) : '');
  }
  const inScope = (routeId: string, scope: string | null) => scope === null || (moduleOf(routeId)?.detail?.path ?? '').startsWith(scope);
  const unmatched: string[] = [];
  let unknownBase = 0;
  let external = 0;
  let matched = 0;
  for (const f of input.facts.filter((x): x is HttpFact => x.kind === 'http')) {
    if (!byId.has(f.fromId)) continue;
    const u = parseUrl(f.url);
    let scope: string | null = null;
    if (u.host && !LOCAL_HOSTS.test(u.host)) {
      const svc = input.config.composeService(u.host);
      const app = appNames.get(u.host);
      if (svc?.build) scope = svc.build ? `${svc.build}/` : null;
      else if (app !== undefined) scope = app;
      else {
        external++;
        const id = resource(`res:api:${u.host.toLowerCase()}`, { kind: 'resource', label: u.host, parentId: null, span: null, detail: { resourceType: 'api', description: `HTTP API at ${u.host}`, technology: 'HTTP' } });
        addEdge({ fromId: f.fromId, toId: id, kind: 'requests', span: f.span, confidence: f.confidence, rule: 'http-client', via: `${f.method ?? 'HTTP'} ${u.path} (${f.via})` });
        continue;
      }
    }
    const segs = segments(u.path);
    const method = f.method ?? 'ANY';
    const cands = routes
      .filter((r) => ANY.has(method) || ANY.has(r.method) || r.method === method || (method === 'HEAD' && r.method === 'GET'))
      .filter((r) => inScope(r.id, scope))
      .map((r) => ({ r, s: score(segs, r.segs, u.unknownBase) }))
      .filter((x) => x.s >= 0);
    if (!cands.length) {
      if (u.unknownBase) unknownBase++;
      else unmatched.push(`${f.method ?? 'HTTP'} ${u.path} (${f.span ? `${f.span.path}:${f.span.startLine}` : f.fromId})`);
      continue;
    }
    // Most literal agreement wins; equally good candidates are all drawn.
    const best = Math.max(...cands.map((c) => c.s));
    const top = cands.filter((c) => c.s === best);
    if (u.unknownBase && best === 0) {
      unknownBase++;
      continue;
    }
    matched++;
    for (const { r } of top) {
      const via = `${f.method ?? 'HTTP'} ${f.url} → ${r.raw}${top.length > 1 ? ` (one of ${top.length} matching routes)` : ''}`;
      const rule = u.unknownBase ? 'http-route-suffix-match' : 'http-route-match';
      addEdge({ fromId: f.fromId, toId: r.id, kind: 'requests', span: f.span, confidence: 'inferred', rule, via });
      const fl = languageOf(f.fromId);
      const tl = languageOf(r.id);
      if (fl !== tl || featureOf(f.fromId) !== featureOf(r.id)) {
        links.push({ id: `link:${shortHash(`${f.fromId}|${r.id}|http`)}`, kind: 'http', fromId: f.fromId, fromLanguage: fl, toId: r.id, toLanguage: tl, viaId: null, confidence: 'inferred', rule, evidence: `${f.via} → ${r.raw}`, spans: [f.span, byId.get(r.id)?.span ?? null].filter((s): s is Span => !!s) });
      }
    }
  }
  if (matched || unmatched.length || unknownBase || external) {
    notes.push(`HTTP calls: ${matched} matched to routes in this project, ${external} to external hosts, ${unmatched.length} with a path no route here serves, ${unknownBase} whose base URL is only known at run time.`);
  }
  if (unmatched.length && routes.length) notes.push(`HTTP calls with no matching route: ${unmatched.slice(0, 5).join('; ')}${unmatched.length > 5 ? `; and ${unmatched.length - 5} more` : ''}.`);

  // ----- processes -----
  const modulesByPath = new Map<string, string>();
  for (const n of input.nodes) if (n.kind === 'module' && n.detail?.path) modulesByPath.set(n.detail.path, n.id);
  const byBase = new Map<string, string[]>();
  for (const p of modulesByPath.keys()) (byBase.get(path.posix.basename(p)) ?? byBase.set(path.posix.basename(p), []).get(path.posix.basename(p))!).push(p);
  for (const f of input.facts.filter((x): x is ProcessFact => x.kind === 'process')) {
    if (!byId.has(f.fromId)) continue;
    const callerPath = moduleOf(f.fromId)?.detail?.path ?? '';
    let target: string | null = null;
    let how = '';
    const m = f.argv.indexOf('-m');
    if (m >= 0 && f.argv[m + 1]) {
      const dotted = f.argv[m + 1].replace(/\./g, '/');
      target = [`${dotted}.py`, `${dotted}/__main__.py`].find((p) => modulesByPath.has(p)) ?? null;
      how = `-m ${f.argv[m + 1]}`;
    }
    for (const a of f.argv) {
      if (target) break;
      if (!/\.(py|js|mjs|cjs|ts|sh|jar|rb|pl|php|java)$/i.test(a)) continue;
      const clean = a.replace(/^\.\//, '');
      const rel = path.posix.normalize(path.posix.join(path.posix.dirname(callerPath), clean));
      target = [clean, rel].find((p) => modulesByPath.has(p)) ?? (byBase.get(path.posix.basename(clean))?.length === 1 ? byBase.get(path.posix.basename(clean))![0] : null);
      how = a;
    }
    if (!target) continue;
    const to = modulesByPath.get(target)!;
    const rule = 'process-start';
    if (!addEdge({ fromId: f.fromId, toId: to, kind: 'executes', span: f.span, confidence: 'inferred', rule, via: `${f.via}: ${f.argv.join(' ')}` })) continue;
    const fl = languageOf(f.fromId);
    const tl = languageOf(to);
    if (fl !== tl) links.push({ id: `link:${shortHash(`${f.fromId}|${to}|process`)}`, kind: 'process', fromId: f.fromId, fromLanguage: fl, toId: to, toLanguage: tl, viaId: null, confidence: 'inferred', rule, evidence: `${f.via} starts ${how}`, spans: f.span ? [f.span] : [] });
  }

  // ----- the same table under a schema and without one -----
  const all = [...input.edges, ...edges];

  // ----- file paths with a run-time part (`data/{split}.bin`) that match concrete paths other code uses -----
  const files = [...byId.values()].filter((n) => n.kind === 'resource' && (n.detail?.resourceType === 'file' || n.detail?.resourceType === 'model') && (n.id.startsWith('res:file:') || n.id.startsWith('res:model:file/')));
  const keyOf = (n: GraphNode) => n.id.replace(/^res:file:|^res:model:file\//, '');
  let patterned = 0;
  for (const pat of files) {
    const k = keyOf(pat);
    if (!/\{[^}]*\}/.test(k) || k.includes('#')) continue;
    const re = new RegExp(`^${k.replace(/[.+^$()|[\]\\]/g, '\\$&').replace(/\{[^}]*\}/g, '[^/]+')}$`);
    for (const other of files) {
      if (other === pat || /\{/.test(keyOf(other)) || !re.test(keyOf(other))) continue;
      for (const e of all.filter((x) => x.toId === pat.id && (x.kind === 'writes' || x.kind === 'reads'))) {
        if (addEdge({ fromId: e.fromId, toId: other.id, kind: e.kind, span: e.span, confidence: 'inferred', rule: 'file-path-pattern', via: `${e.via ?? e.kind} (path ${k} can be ${keyOf(other)})` })) patterned++;
      }
    }
  }
  if (patterned) notes.push(`${patterned} file access(es) with a path built at run time were matched to concrete paths other code uses.`);
  all.push(...edges.filter((e) => e.rule === 'file-path-pattern'));
  const tables = [...byId.values()].filter((n) => n.kind === 'resource' && n.detail?.resourceType === 'table' && n.id.startsWith('res:table:') && !n.id.startsWith('res:table:ims/'));
  const qualified = new Map<string, GraphNode[]>();
  for (const t of tables) {
    const key = t.id.slice('res:table:'.length);
    if (!key.includes('.')) continue;
    const short = key.slice(key.lastIndexOf('.') + 1);
    (qualified.get(short) ?? qualified.set(short, []).get(short)!).push(t);
  }
  const merged = new Map<string, string>();
  for (const t of tables) {
    const key = t.id.slice('res:table:'.length);
    if (key.includes('.')) continue;
    const q = qualified.get(key);
    if (q?.length === 1) merged.set(t.id, q[0].id);
  }
  for (const e of all) {
    const to = merged.get(e.toId);
    const from = merged.get(e.fromId);
    if (!to && !from) continue;
    if (to) e.toId = to;
    if (from) e.fromId = from;
    e.confidence = 'inferred';
    e.via = `${e.via ? `${e.via}; ` : ''}table matched to ${byId.get(to ?? from!)?.label} by name`;
  }
  if (merged.size) notes.push(`${merged.size} table name(s) without a schema were matched to the only schema-qualified table of that name: ${[...merged.entries()].slice(0, 4).map(([a, b]) => `${a.slice(10)} → ${b.slice(10)}`).join(', ')}.`);

  // ----- shared resources -----
  const SHARED: Record<string, CrossLink['kind']> = { table: 'table', queue: 'queue', topic: 'topic', file: 'file', dataset: 'dataset', cache: 'cache', model: 'model' };
  const touches = new Map<string, { id: string; write: boolean; span: Span | null; via: string; rule: string }[]>();
  for (const e of all) {
    if (merged.has(e.toId)) continue;
    const r = byId.get(e.toId);
    if (r?.kind !== 'resource' || !r.detail?.resourceType || !SHARED[r.detail.resourceType]) continue;
    if (byId.get(e.fromId)?.kind === 'resource' || byId.get(e.fromId)?.detail?.role === 'config' || byId.get(e.fromId)?.detail?.role === 'deployment') continue;
    (touches.get(r.id) ?? touches.set(r.id, []).get(r.id)!).push({ id: e.fromId, write: e.kind === 'writes' || e.kind === 'sends' || e.kind === 'maps', span: e.span, via: e.via ?? e.rule ?? e.kind, rule: e.rule ?? '' });
  }
  // The side that best shows the relationship: a schema definition, then code that changes it, then code that reads it.
  const rank = (t: { id: string; write: boolean; rule: string }) => (t.rule === 'sql-ddl' ? 0 : byId.get(t.id)?.kind === 'function' ? (t.write ? 1 : 2) : 3);
  for (const [rid, ts] of touches) {
    const byLang = new Map<LanguageId | null, typeof ts>();
    for (const t of ts) {
      const l = languageOf(t.id);
      (byLang.get(l) ?? byLang.set(l, []).get(l)!).push(t);
    }
    const langs = [...byLang.keys()].filter((l) => l !== null);
    if (langs.length < 2) continue;
    const r = byId.get(rid)!;
    for (let i = 0; i < langs.length; i++) {
      for (let j = i + 1; j < langs.length; j++) {
        const a = [...byLang.get(langs[i])!].sort((x, y) => rank(x) - rank(y));
        const b = [...byLang.get(langs[j])!].sort((x, y) => rank(x) - rank(y));
        // Code points at the schema that defines what it uses; otherwise the writer points at the reader.
        const [src, dst] = langs[j] === 'sql' || langs[j] === 'cobol' ? [a, b] : langs[i] === 'sql' || langs[i] === 'cobol' ? [b, a] : a.some((x) => x.write) || !b.some((x) => x.write) ? [a, b] : [b, a];
        const from = src[0];
        const to = dst[0];
        links.push({
          id: `link:${shortHash(`${rid}|${langs[i]}|${langs[j]}`)}`,
          kind: SHARED[r.detail!.resourceType!],
          fromId: from.id,
          fromLanguage: languageOf(from.id),
          toId: to.id,
          toLanguage: languageOf(to.id),
          viaId: rid,
          confidence: 'inferred',
          rule: 'shared-resource',
          evidence: `${byId.get(from.id)?.label ?? from.id} (${from.via}) and ${byId.get(to.id)?.label ?? to.id} (${to.via}) both use ${r.label}`,
          spans: [from.span, to.span].filter((s): s is Span => !!s),
        });
      }
    }
  }
  const cross = links.filter((l) => l.fromLanguage !== l.toLanguage).length;
  if (links.length) notes.push(`Connections between languages or services: ${cross} across languages, ${links.length - cross} between services of one language.`);
  return { edges, nodes, removed: [...merged.keys()], links, notes };
}
