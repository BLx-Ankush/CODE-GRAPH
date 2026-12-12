// The flow of one component: where its input comes from, in what form, and where its output goes.
// Built only from what the analysis recorded (edges, argument bindings, signatures, cross-language
// links), so every arrow carries its evidence and nothing is guessed. Pure functions over a GraphIndex.
import type { Confidence, DataFlow, Diagnostic, EdgeKind, FlowKind, GraphEdge, GraphNode, NodeKind, ResourceType, Span } from '@/api/types';
import type { ConflictInfo } from './conflicts';
import { languageOfNode, typeLabelOf } from './languages';
import { descendants, distinctLabels, featureOf, functionOf, moduleOf, type GraphIndex } from './model';
import { edgeVerb, linkKindLabel } from './evidence';

export type LayerId = 'entry' | 'logic' | 'data' | 'resource' | 'store';

export const LAYERS: { id: LayerId; label: string; hint: string }[] = [
  { id: 'entry', label: 'Entry points', hint: 'Routes, jobs, screens and listeners that start the work' },
  { id: 'logic', label: 'Logic', hint: 'Services, programs and functions that process the work' },
  { id: 'data', label: 'Data access', hint: 'Repositories, mappers, entities and SQL scripts' },
  { id: 'resource', label: 'Tables, queues, files', hint: 'Tables, data sets, files, topics, queues and models' },
  { id: 'store', label: 'Databases and outside systems', hint: 'Databases, caches, external APIs and services' },
];

const ENTRY_ROLES = new Set(['route', 'controller', 'entry', 'job', 'task', 'scheduled', 'message-listener', 'event-listener']);
const DATA_ROLES = new Set(['repository', 'entity', 'schema', 'data-script', 'table-definition', 'view', 'mapper', 'dao']);
const RESOURCE_LAYER: Record<ResourceType, LayerId> = {
  database: 'store', 'auth-provider': 'store', service: 'store', api: 'store', cache: 'store', package: 'store',
  program: 'logic', transaction: 'entry', screen: 'entry',
  table: 'resource', dataset: 'resource', file: 'resource', queue: 'resource', topic: 'resource', model: 'resource',
};

/** Which layer a component belongs to, from what the analyzers recorded about it (route, role, resource type). */
export function layerOf(idx: GraphIndex, id: string): LayerId {
  const n = idx.byId.get(id);
  if (!n) return 'logic';
  if (n.kind === 'resource') return RESOURCE_LAYER[n.detail?.resourceType ?? 'service'] ?? 'store';
  const role = n.detail?.role;
  if (n.detail?.route) return 'entry';
  if (n.kind === 'module') {
    if (role && ENTRY_ROLES.has(role)) return 'entry';
    if (role && DATA_ROLES.has(role)) return 'data';
    if ((idx.children.get(id) ?? []).some((c) => c.detail?.route)) return 'entry';
    return 'logic';
  }
  if (n.kind === 'function' || n.kind === 'statement') {
    if (role && ENTRY_ROLES.has(role)) return 'entry';
    if (role && DATA_ROLES.has(role)) return 'data';
    const m = moduleOf(idx, id);
    const mr = m ? idx.byId.get(m)?.detail?.role : undefined;
    if (mr && DATA_ROLES.has(mr)) return 'data';
    return 'logic';
  }
  return 'logic';
}

export interface ParsedSignature {
  params: string[];
  returns: string | null;
  known: boolean;
  /** Parameters that must be supplied; null when a variadic parameter makes the count open. */
  required: number | null;
}

const MODIFIERS = new Set(['public', 'private', 'protected', 'static', 'final', 'abstract', 'synchronized', 'default', 'async', 'export', 'function', 'def', 'func', 'fn', 'override', 'suspend', 'native', 'const']);

/** Parameters and return type as written in a signature (Java, Python, TypeScript and similar). */
export function parseSignature(sig: string | null | undefined): ParsedSignature {
  const none: ParsedSignature = { params: [], returns: null, known: false, required: null };
  if (!sig) return none;
  const open = sig.indexOf('(');
  if (open < 0) return none;
  let depth = 0;
  let close = -1;
  for (let i = open; i < sig.length; i++) {
    if (sig[i] === '(') depth++;
    else if (sig[i] === ')' && --depth === 0) {
      close = i;
      break;
    }
  }
  if (close < 0) return none;
  const parts: string[] = [];
  let cur = '';
  depth = 0;
  for (const c of sig.slice(open + 1, close)) {
    if ('([{<'.includes(c)) depth++;
    else if (')]}>'.includes(c)) depth = Math.max(0, depth - 1);
    if (c === ',' && depth === 0) {
      parts.push(cur);
      cur = '';
    } else cur += c;
  }
  parts.push(cur);
  const params = parts.map((p) => p.trim()).filter((p) => p && !/^(self|cls|this)$/.test(p));
  const after = sig.slice(close + 1).trim();
  let returns: string | null = /^(?:->|:|=>)\s*(.+?)\s*[{:;]?\s*$/.exec(after)?.[1] ?? null;
  if (!returns) {
    const m = /^(.*?)([A-Za-z_$][\w$.]*)\s*$/s.exec(sig.slice(0, open));
    const rest = (m?.[1] ?? '').split(/\s+/).filter((t) => t && !MODIFIERS.has(t) && !t.startsWith('@'));
    if (rest.length) returns = rest.join(' ');
  }
  const variadic = params.some((p) => /^\*|\.\.\./.test(p));
  const required = variadic ? null : params.filter((p) => !/[=?]/.test(p)).length;
  return { params, returns, known: true, required };
}

export type LinkKind = EdgeKind | FlowKind | 'contains' | 'cross';

export interface LinkItem {
  fromId: string;
  toId: string;
  kind: LinkKind;
  /** What the source passes in, as stated by the code. */
  input: string;
  /** What comes back, as stated by the code. */
  output: string;
  /** Number of arguments bound at the call, and parameters the callee requires (calls only). */
  bound: number | null;
  required: number | null;
  confidence: Confidence;
  rule?: string;
  via?: string;
  span: Span | null;
}

/** One finding that matters to a component or a connection: where it is and what it says. */
export interface IssueRef {
  id: string;
  message: string;
  severity: 'error' | 'warning';
  span: Span | null;
  rule: string;
  suspected: boolean;
}

/** The findings on a component. own is how many sit in the component itself; the rest are inside it or reach it. */
export interface FlowIssue {
  kind: 'direct' | 'contains' | 'affected';
  severity: 'error' | 'warning' | null;
  own: number;
  refs: IssueRef[];
}

/** roken: the finding sits on the line that makes the connection. carries: a finding travels along the connection to reach the next component. */
export interface LinkIssue {
  state: 'broken' | 'carries';
  refs: IssueRef[];
}

export interface FlowLink {
  id: string;
  fromId: string;
  toId: string;
  kind: LinkKind;
  confidence: Confidence;
  items: LinkItem[];
  issue?: LinkIssue;
}

export interface FlowItem {
  id: string;
  /** The graph node to open when this item is picked. */
  focusId: string;
  label: string;
  kind: NodeKind | 'group';
  typeLabel: string;
  layer: LayerId;
  place: 'subject' | 'inner' | 'upstream' | 'downstream' | 'both';
  language: string | null;
  route: string | null;
  secured: boolean | null;
  technology: string | null;
  inputs: string[];
  outputs: string[];
  members: number;
  span: Span | null;
  issue: FlowIssue | null;
}

export interface FlowModel {
  subjectId: string;
  scope: NodeKind;
  items: FlowItem[];
  links: FlowLink[];
  notes: string[];
  /** True when findings were available, so an absent finding means none. */
  issueAware: boolean;
}

export const WORD: Partial<Record<ResourceType, string>> = { table: 'rows', dataset: 'records', file: 'file contents', queue: 'messages', topic: 'messages', cache: 'cached values', model: 'model data', api: 'response data', database: 'data' };
const UNSTATED = 'not stated in the source';

function carryOf(idx: GraphIndex, e: GraphEdge, flows: DataFlow[]): Pick<LinkItem, 'input' | 'output' | 'bound' | 'required'> {
  const to = idx.byId.get(e.toId);
  const label = to?.label ?? e.toId;
  const rt = to?.kind === 'resource' ? to.detail?.resourceType : undefined;
  const word = (rt && WORD[rt]) || 'data';
  const df = flows.find((f) => f.toId === e.toId && (f.fromId === e.fromId || (!!f.span && !!e.span && f.span.path === e.span.path && f.span.startLine === e.span.startLine)));
  const sig = parseSignature(to?.kind === 'function' ? to.detail?.signature : null);
  const bindings = df?.bindings.map((b) => (b.parameter ? `${b.parameter} ← ${b.argument}` : b.argument)).filter(Boolean) ?? [];
  switch (e.kind) {
    case 'calls': {
      const input = bindings.length ? bindings.join(', ') : sig.known ? (sig.params.length ? `(${sig.params.join(', ')}) as declared` : 'no arguments') : `arguments ${UNSTATED}`;
      const out = [sig.returns, df?.resultBinding ? `stored in ${df.resultBinding}` : null].filter(Boolean).join(', ');
      return { input, output: out || `return value ${UNSTATED}`, bound: df ? bindings.length : null, required: sig.known ? sig.required : null };
    }
    case 'reads':
      return { input: `query on ${label}`, output: word, bound: null, required: null };
    case 'writes':
      return { input: `${word} to ${label}`, output: '—', bound: null, required: null };
    case 'sends':
      return { input: `message to ${label}`, output: '—', bound: null, required: null };
    case 'receives':
      return { input: '—', output: `message from ${label}`, bound: null, required: null };
    case 'requests': {
      const ep = to?.detail?.endpoint;
      return { input: ep ? `HTTP ${ep.method} ${ep.path}${bindings.length ? ` with ${bindings.join(', ')}` : ''}` : `HTTP request to ${label}`, output: 'HTTP response', bound: null, required: null };
    }
    case 'executes':
      return { input: `run ${label}`, output: '—', bound: null, required: null };
    case 'imports':
    case 'includes':
      return { input: `names from ${label}`, output: '—', bound: null, required: null };
    case 'inherits':
      return { input: `inherits ${label}`, output: '—', bound: null, required: null };
    case 'stored-in':
      return { input: `held in ${label}`, output: '—', bound: null, required: null };
    default:
      return { input: `${e.kind} ${label}`, output: '—', bound: null, required: null };
  }
}

interface Endpoint {
  unit: string;
  inside: boolean;
}

interface Scoper {
  /** Resolve one end of an edge to a flow unit, or null when it is not part of this view. */
  endpoint(id: string, e: GraphEdge): Endpoint | null;
}
type AddLink = (fromU: Endpoint, toU: Endpoint, item: LinkItem) => void;

const CAP = { inner: 40, outside: 60 };

function functionPorts(n: GraphNode): { inputs: string[]; outputs: string[] } {
  const sig = parseSignature(n.detail?.signature);
  const inputs = [...(n.detail?.route ? [`HTTP ${n.detail.route}`] : []), ...sig.params];
  const outputs = [...(sig.returns ? [sig.returns] : []), ...(n.detail?.route ? ['HTTP response'] : [])];
  return { inputs, outputs };
}

/** The flow around one node of the graph: the application, a feature, module, resource, function or code line. */
export function buildFlow(idx: GraphIndex, subjectId: string, opts: { lines?: boolean; conflicts?: Map<string, ConflictInfo> } = {}): FlowModel | null {
  const subject = idx.byId.get(subjectId);
  if (!subject) return null;
  const notes: string[] = [];
  const edges = idx.snap.edges;
  const flows = idx.snap.dataFlows;
  const sk = subject.kind;
  const stmts = sk === 'function' ? descendants(idx, subjectId, 'statement') : [];
  const shownStmts = new Set((opts.lines ? stmts.slice(0, CAP.inner) : []).map((s) => s.id));
  if (stmts.length > shownStmts.size) notes.push(opts.lines ? `${stmts.length - shownStmts.size} more lines are folded into the function` : `${stmts.length} lines inside the function are folded; turn on Code lines to follow them`);
  const innerFns = sk === 'module' ? (idx.children.get(subjectId) ?? []).filter((c) => c.kind === 'function') : [];
  const clusterMembers = new Map<string, Set<string>>();
  const clusterMeta = new Map<string, { feature: string; layer: LayerId }>();

  const scoper: Scoper = (() => {
    if (sk === 'application') {
      const unitOf = (id: string): Endpoint | null => {
        const m = moduleOf(idx, id);
        if (!m) return null;
        const f = featureOf(idx, m) ?? 'app';
        const layer = layerOf(idx, m);
        const unit = `cluster:${f}:${layer}`;
        clusterMeta.set(unit, { feature: f, layer });
        (clusterMembers.get(unit) ?? clusterMembers.set(unit, new Set()).get(unit)!).add(m);
        return { unit, inside: true };
      };
      return { endpoint: (id) => unitOf(id) };
    }
    if (sk === 'feature') {
      return {
        endpoint: (id) => {
          const m = moduleOf(idx, id);
          return m ? { unit: m, inside: featureOf(idx, m) === subjectId } : null;
        },
      };
    }
    if (sk === 'module') {
      return {
        endpoint: (id) => {
          const m = moduleOf(idx, id);
          if (!m) return null;
          if (m !== subjectId) return { unit: m, inside: false };
          const f = functionOf(idx, id);
          return { unit: f ?? subjectId, inside: true };
        },
      };
    }
    if (sk === 'resource') {
      return {
        endpoint: (id) => (id === subjectId ? { unit: id, inside: true } : { unit: functionOf(idx, id) ?? moduleOf(idx, id) ?? id, inside: false }),
      };
    }
    if (sk === 'function') {
      return {
        endpoint: (id) => {
          if (id === subjectId) return { unit: id, inside: true };
          if (shownStmts.has(id)) return { unit: id, inside: true };
          if (functionOf(idx, id) === subjectId) {
            let cur = idx.byId.get(id);
            while (cur && !shownStmts.has(cur.id) && cur.parentId && cur.parentId !== subjectId) cur = idx.byId.get(cur.parentId);
            return { unit: cur && shownStmts.has(cur.id) ? cur.id : subjectId, inside: true };
          }
          return { unit: functionOf(idx, id) ?? moduleOf(idx, id) ?? id, inside: false };
        },
      };
    }
    // statement: the calls and bindings whose source line lies inside this statement
    const s = subject.span;
    const within = (sp: Span | null) => !!s && !!sp && sp.path === s.path && sp.startLine >= s.startLine && sp.endLine <= s.endLine;
    return {
      endpoint: (id, e) => {
        if (id === subjectId) return { unit: id, inside: true };
        if (id === e.fromId) return within(e.span) ? { unit: subjectId, inside: true } : null;
        return { unit: functionOf(idx, id) ?? moduleOf(idx, id) ?? id, inside: false };
      },
    };
  })();

  const links = new Map<string, FlowLink>();
  const placeOf = new Map<string, FlowItem['place']>();
  const note = (u: Endpoint, side: 'from' | 'to') => {
    const cur = placeOf.get(u.unit);
    const want: FlowItem['place'] = u.inside ? (u.unit === subjectId ? 'subject' : 'inner') : side === 'from' ? 'upstream' : 'downstream';
    placeOf.set(u.unit, cur && cur !== want && !u.inside ? 'both' : (cur ?? want));
  };
  const add: AddLink = (a, b, item) => {
    if (a.unit === b.unit || (!a.inside && !b.inside)) return;
    const key = `${a.unit}>${b.unit}>${item.kind}`;
    const l = links.get(key) ?? { id: key, fromId: a.unit, toId: b.unit, kind: item.kind, confidence: 'exact' as Confidence, items: [] };
    l.items.push(item);
    if (item.confidence === 'inferred') l.confidence = 'inferred';
    links.set(key, l);
    note(a, 'from');
    note(b, 'to');
  };

  for (const e of edges) {
    const a = scoper.endpoint(e.fromId, e);
    const b = scoper.endpoint(e.toId, e);
    if (!a || !b) continue;
    add(a, b, { fromId: e.fromId, toId: e.toId, kind: e.kind, ...carryOf(idx, e, flows), confidence: e.confidence ?? 'exact', rule: e.rule, via: e.via, span: e.span });
  }

  // Cross-language links whose two ends are directly connected (HTTP call to route, started program, RPC).
  for (const l of idx.snap.links ?? []) {
    if (l.kind !== 'http' && l.kind !== 'process' && l.kind !== 'rpc') continue;
    const fake: GraphEdge = { fromId: l.fromId, toId: l.toId, kind: 'calls', span: l.spans[0] ?? null };
    const a = scoper.endpoint(l.fromId, fake);
    const b = scoper.endpoint(l.toId, fake);
    if (!a || !b) continue;
    const to = idx.byId.get(l.toId);
    const sig = parseSignature(to?.detail?.signature);
    add(a, b, {
      fromId: l.fromId, toId: l.toId, kind: 'cross', input: `${linkKindLabel[l.kind]}${to?.detail?.route ? ` ${to.detail.route}` : ''}`,
      output: sig.returns ?? 'response', bound: null, required: null, confidence: l.confidence, rule: l.rule, via: l.evidence, span: l.spans[0] ?? null,
    });
  }

  // Control flow and containment for a function (its lines) and a line (its neighbours).
  if (sk === 'function') {
    for (const f of idx.snap.flowEdges) {
      if (!shownStmts.has(f.fromId) || !shownStmts.has(f.toId)) continue;
      add({ unit: f.fromId, inside: true }, { unit: f.toId, inside: true }, { fromId: f.fromId, toId: f.toId, kind: f.kind, input: 'control passes on', output: '—', bound: null, required: null, confidence: 'exact', span: idx.byId.get(f.toId)?.span ?? null });
    }
    for (const s of stmts) {
      if (s.parentId === subjectId && shownStmts.has(s.id)) add({ unit: subjectId, inside: true }, { unit: s.id, inside: true }, { fromId: subjectId, toId: s.id, kind: 'contains', input: 'starts the body', output: '—', bound: null, required: null, confidence: 'exact', span: s.span });
    }
  }
  if (sk === 'statement') {
    for (const f of idx.snap.flowEdges) {
      if (f.toId === subjectId) add({ unit: f.fromId, inside: false }, { unit: subjectId, inside: true }, { fromId: f.fromId, toId: subjectId, kind: f.kind, input: 'control passes on', output: '—', bound: null, required: null, confidence: 'exact', span: subject.span });
      if (f.fromId === subjectId) add({ unit: subjectId, inside: true }, { unit: f.toId, inside: false }, { fromId: subjectId, toId: f.toId, kind: f.kind, input: 'control passes on', output: '—', bound: null, required: null, confidence: 'exact', span: idx.byId.get(f.toId)?.span ?? null });
    }
    const fn = functionOf(idx, subjectId);
    if (fn) add({ unit: fn, inside: false }, { unit: subjectId, inside: true }, { fromId: fn, toId: subjectId, kind: 'contains', input: 'runs this line', output: '—', bound: null, required: null, confidence: 'exact', span: subject.span });
  }

  // Cap the outside neighbours so a hub does not bury the view; the cut is stated, never silent.
  let linkList = [...links.values()];
  const outsideUnits = [...new Set(linkList.flatMap((l) => [l.fromId, l.toId]).filter((u) => placeOf.get(u) === 'upstream' || placeOf.get(u) === 'downstream' || placeOf.get(u) === 'both'))];
  if (outsideUnits.length > CAP.outside) {
    const keep = new Set(outsideUnits.slice(0, CAP.outside));
    linkList = linkList.filter((l) => [l.fromId, l.toId].every((u) => !outsideUnits.includes(u) || keep.has(u)));
    notes.push(`${outsideUnits.length - CAP.outside} more connected components are not drawn`);
  }

  const used = new Set<string>(sk === 'application' || sk === 'feature' ? [] : [subjectId]);
  for (const l of linkList) {
    used.add(l.fromId);
    used.add(l.toId);
  }
  if (sk === 'application') for (const m of idx.modules) used.add(scoper.endpoint(m.id, { fromId: m.id, toId: m.id, kind: 'imports', span: null })!.unit);
  if (sk === 'module')
    for (const f of innerFns.slice(0, CAP.inner)) {
      used.add(f.id);
      linkList.push({ id: `contains>${f.id}`, fromId: subjectId, toId: f.id, kind: 'contains', confidence: 'exact', items: [{ fromId: subjectId, toId: f.id, kind: 'contains', input: 'entry point of the module', output: '—', bound: null, required: null, confidence: 'exact', span: f.span }] });
    }
  if (sk === 'function') for (const s of shownStmts) used.add(s);
  if (sk === 'feature') for (const m of idx.children.get(subjectId) ?? []) if (m.kind === 'module') used.add(m.id);
  if (innerFns.length > CAP.inner) notes.push(`${innerFns.length - CAP.inner} more methods are folded into the module`);
  for (const u of used) if (!placeOf.has(u)) placeOf.set(u, u === subjectId ? 'subject' : sk === 'application' ? 'inner' : 'inner');

  const issueOf = (ids: string[]) => issueOfIds(opts.conflicts, ids);

  const realIds = [...used].filter((u) => idx.byId.has(u));
  const names = distinctLabels(idx, realIds, subjectId);
  const items: FlowItem[] = [...used].map((u) => {
    if (u.startsWith('cluster:')) {
      const { feature: f, layer } = clusterMeta.get(u)!;
      const feat = idx.byId.get(f);
      const members = clusterMembers.get(u)?.size ?? 0;
      return { id: u, focusId: f, label: feat?.label ?? 'Application', kind: 'group' as const, typeLabel: `${members} component${members === 1 ? '' : 's'}`, layer, place: 'inner' as const, language: null, route: null, secured: null, technology: null, inputs: [], outputs: [], members, span: null, issue: issueOf([...(clusterMembers.get(u) ?? [])]) };
    }
    const n = idx.byId.get(u)!;
    const ports = n.kind === 'function' ? functionPorts(n) : { inputs: [], outputs: [] };
    const sec = n.detail?.security;
    return {
      id: u, focusId: u, label: n.kind === 'statement' ? `Line ${n.span?.startLine ?? ''}: ${n.label}` : (names.get(u) ?? n.label), kind: n.kind, typeLabel: typeLabelOf(idx, u),
      layer: layerOf(idx, u), place: placeOf.get(u) ?? 'inner', language: languageOfNode(idx, u), route: n.detail?.route ?? null,
      secured: n.detail?.route ? (sec?.length ?? 0) > 0 : null, technology: n.detail?.technology ?? null, inputs: ports.inputs, outputs: ports.outputs, members: 1, span: n.span, issue: issueOf([u]),
    };
  });
  markLinkIssues(idx, linkList);
  return { subjectId, scope: sk, items, links: linkList, notes, issueAware: !!opts.conflicts };
}

export const issueRef = (d: Diagnostic): IssueRef => ({ id: d.id, message: d.message, severity: d.severity, span: d.span, rule: d.rule, suspected: d.causeStatus !== 'confirmed' });

/** The findings on a set of components, strongest first: own findings, then findings inside, then findings that reach them. */
export function issueOfIds(conflicts: Map<string, ConflictInfo> | undefined, ids: string[]): FlowIssue | null {
  if (!conflicts) return null;
  const rank = { direct: 3, contains: 2, affected: 1 } as const;
  let kind: FlowIssue['kind'] | null = null;
  let own = 0;
  const refs = new Map<string, Diagnostic>();
  for (const id of ids) {
    const c = conflicts.get(id);
    if (!c?.kind) continue;
    if (!kind || rank[c.kind] > rank[kind]) kind = c.kind;
    own += c.own.length;
    for (const x of c.kind === 'affected' ? c.affectedBy : c.diagnostics) refs.set(x.id, x);
  }
  if (!kind) return null;
  const list = [...refs.values()].sort((x, y) => Number(y.severity === 'error') - Number(x.severity === 'error'));
  return { kind, severity: list.some((x) => x.severity === 'error') ? 'error' : 'warning', own, refs: list.slice(0, 8).map(issueRef) };
}

interface IssueIndex {
  byPath: Map<string, Diagnostic[]>;
  paths: Map<string, Diagnostic[]>;
}
const issueIndexes = new WeakMap<GraphIndex, IssueIndex>();
function issueIndex(idx: GraphIndex): IssueIndex {
  const hit = issueIndexes.get(idx);
  if (hit) return hit;
  const byPath = new Map<string, Diagnostic[]>();
  const paths = new Map<string, Diagnostic[]>();
  for (const x of idx.snap.diagnostics) {
    if (x.coverageLimit) continue;
    if (x.span && x.severity === 'error') (byPath.get(x.span.path) ?? byPath.set(x.span.path, []).get(x.span.path)!).push(x);
    for (const ip of x.impactPaths) for (const e of ip.edges) (paths.get(`${e.fromId}>${e.toId}`) ?? paths.set(`${e.fromId}>${e.toId}`, []).get(`${e.fromId}>${e.toId}`)!).push(x);
  }
  const out = { byPath, paths };
  issueIndexes.set(idx, out);
  return out;
}

/**
 * Whether a connection is broken or carries a finding. `broken`: an error sits on the line that makes the connection.
 * `carries`: a finding's impact path runs along it.
 */
export function connectionIssue(idx: GraphIndex, items: { fromId: string; toId: string; span: Span | null }[]): LinkIssue | null {
  const { byPath, paths } = issueIndex(idx);
  if (!byPath.size && !paths.size) return null;
  const forms = (id: string) => [...new Set([id, functionOf(idx, id), moduleOf(idx, id)].filter((x): x is string => !!x))];
  const broken = new Map<string, Diagnostic>();
  const carries = new Map<string, Diagnostic>();
  for (const it of items) {
    if (it.span) for (const x of byPath.get(it.span.path) ?? []) if (it.span.startLine >= x.span!.startLine && it.span.startLine <= x.span!.endLine) broken.set(x.id, x);
    for (const fa of forms(it.fromId)) for (const fb of forms(it.toId)) for (const x of paths.get(`${fa}>${fb}`) ?? []) carries.set(x.id, x);
  }
  if (broken.size) return { state: 'broken', refs: [...broken.values()].slice(0, 6).map(issueRef) };
  if (carries.size) return { state: 'carries', refs: [...carries.values()].slice(0, 6).map(issueRef) };
  return null;
}

const CONTROL = new Set(['contains', 'next', 'then', 'else', 'body', 'case', 'catch', 'finally']);
function markLinkIssues(idx: GraphIndex, links: FlowLink[]) {
  for (const l of links) {
    if (CONTROL.has(l.kind)) continue;
    const issue = connectionIssue(idx, l.items);
    if (issue) l.issue = issue;
  }
}

export interface FlowLayout {
  positions: Record<string, { x: number; y: number }>;
  lanes: { id: LayerId; x: number; w: number; count: number }[];
  width: number;
  height: number;
}

export const ITEM = { w: 184, h: 60, gapY: 18, laneGap: 72, laneHead: 44, emptyW: 84, perColumn: 9 };

/** Lane columns left to right; inside a lane, items follow the average position of what they connect to. */
export function layoutFlow(m: FlowModel): FlowLayout {
  const byLane = new Map<LayerId, FlowItem[]>(LAYERS.map((l) => [l.id, []]));
  for (const it of m.items) byLane.get(it.layer)!.push(it);
  const rank: Record<FlowItem['place'], number> = { upstream: 0, both: 1, subject: 2, inner: 2, downstream: 3 };
  for (const list of byLane.values()) list.sort((a, b) => rank[a.place] - rank[b.place] || a.label.localeCompare(b.label));
  const row = new Map<string, number>();
  const assign = () => {
    for (const list of byLane.values()) list.forEach((it, i) => row.set(it.id, i));
  };
  assign();
  const neighbors = (id: string) => m.links.filter((l) => l.fromId === id || l.toId === id).map((l) => (l.fromId === id ? l.toId : l.fromId));
  for (let pass = 0; pass < 3; pass++) {
    for (const list of byLane.values()) {
      const score = (it: FlowItem) => {
        const ns = neighbors(it.id).map((n) => row.get(n)).filter((v): v is number => v !== undefined);
        return ns.length ? ns.reduce((a, b) => a + b, 0) / ns.length : (row.get(it.id) ?? 0);
      };
      list.sort((a, b) => score(a) - score(b) || a.label.localeCompare(b.label));
      list.forEach((it, i) => row.set(it.id, i));
    }
  }
  const positions: FlowLayout['positions'] = {};
  const lanes: FlowLayout['lanes'] = [];
  let x = 0;
  let height = 0;
  for (const l of LAYERS) {
    const list = byLane.get(l.id)!;
    const cols = Math.max(1, Math.ceil(list.length / ITEM.perColumn));
    const w = list.length ? cols * ITEM.w + (cols - 1) * 16 : ITEM.emptyW;
    lanes.push({ id: l.id, x, w, count: list.length });
    list.forEach((it, i) => {
      positions[it.id] = { x: x + Math.floor(i / ITEM.perColumn) * (ITEM.w + 16), y: ITEM.laneHead + (i % ITEM.perColumn) * (ITEM.h + ITEM.gapY) };
    });
    height = Math.max(height, ITEM.laneHead + Math.min(list.length, ITEM.perColumn) * (ITEM.h + ITEM.gapY));
    x += w + ITEM.laneGap;
  }
  return { positions, lanes, width: x - ITEM.laneGap, height };
}

/** Short edge label: what the source does to the target. */
export function linkVerb(kind: LinkKind): string {
  if (kind === 'contains') return 'contains';
  if (kind === 'cross') return 'calls across languages';
  if (kind === 'next' || kind === 'then' || kind === 'else' || kind === 'body' || kind === 'case' || kind === 'catch' || kind === 'finally') return kind === 'next' ? 'then' : kind;
  return edgeVerb(kind, false);
}
