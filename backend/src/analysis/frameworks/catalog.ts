// What framework detection produces, shared by every analyzer: resource nodes with ids that are the same for every
// language (so a table written by Java and read by Python is one node), edges to them, the frameworks seen, and
// facts that only the whole workspace can resolve (an HTTP call needs every route of every language).
import type { Confidence, EdgeKind, FrameworkUse, GraphEdge, GraphNode, LanguageId, NodeDetail, ResourceType, Span } from '../../types.js';

export interface HttpFact {
  kind: 'http';
  fromId: string;
  /** Upper-case verb, or null when the call does not say (a generic `request(method, url)` with a variable). */
  method: string | null;
  /** The URL as written, with variable parts replaced by `{}`; a leading `{}` means an unknown base. */
  url: string;
  span: Span | null;
  via: string;
  /** `exact` when the whole URL is literal in the source. */
  confidence: Confidence;
  language: LanguageId;
}

export interface ProcessFact {
  kind: 'process';
  fromId: string;
  /** The program and its arguments, as far as they are literal. */
  argv: string[];
  span: Span | null;
  via: string;
  language: LanguageId;
}

export type LinkFact = HttpFact | ProcessFact;

const MODEL_FILE = /\.(pt|pth|ckpt|keras|onnx|safetensors|tflite|gguf|mlmodel)$/i;
const DATA_FILE = /\.(csv|tsv|parquet|feather|json|jsonl|ndjson|xlsx?|npy|npz|bin|txt|arrow|avro|orc|h5ad|zarr|tfrecords?|db|sqlite3?|h5|hdf5)$/i;
const SERIALIZED = /\.(pkl|pickle|joblib|sav|pb)$/i;

/** SQL identifiers compare case-insensitively; quotes and brackets are not part of the name. */
export function tableKey(name: string): string {
  return name
    .split('.')
    .map((p) => p.replace(/^["`[]|["`\]]$/g, ''))
    .filter(Boolean)
    .join('.')
    .toUpperCase();
}

export const normalizeFilePath = (p: string) => p.replace(/\\/g, '/').replace(/^\.\//, '').replace(/\/{2,}/g, '/');

export class Catalog {
  readonly nodes = new Map<string, GraphNode>();
  readonly edges: GraphEdge[] = [];
  readonly links: LinkFact[] = [];
  private readonly uses = new Map<string, FrameworkUse>();
  private readonly edgeKeys = new Set<string>();

  constructor(private readonly language: LanguageId | null) {}

  resource(type: ResourceType, key: string, label: string, description: string, extra: Partial<NodeDetail> = {}): string {
    const id = `res:${type}:${key}`;
    const prev = this.nodes.get(id);
    if (!prev) this.nodes.set(id, { id, kind: 'resource', label, parentId: null, span: null, detail: { resourceType: type, description, ...extra } });
    else if (extra.technology && !prev.detail?.technology) prev.detail = { ...prev.detail, technology: extra.technology };
    return id;
  }

  table(name: string, technology?: string, kind: 'table' | 'collection' | 'view' = 'table'): string {
    const label = name.replace(/["`[\]]/g, '');
    const what = kind === 'collection' ? 'Collection' : kind === 'view' ? 'View' : 'Table';
    return this.resource('table', tableKey(name), label, technology ? `${what} (${technology})` : what, technology ? { technology } : {});
  }

  database(key: string, label: string, technology: string, description: string): string {
    return this.resource('database', key, label, description, { technology });
  }

  queue(name: string, technology: string): string {
    return this.resource('queue', `${technology.toLowerCase()}/${name}`, name, `${technology} queue`, { technology });
  }

  topic(name: string, technology: string): string {
    return this.resource('topic', `${technology.toLowerCase()}/${name}`, name, `${technology} topic`, { technology });
  }

  cache(name: string, technology: string): string {
    return this.resource('cache', name, name, `${technology} cache`, { technology });
  }

  /** A file the code opens by path. Model formats become model artifacts, the rest data files. `key` may carry a scope before `#`. */
  file(key: string, description?: string): string {
    const p = normalizeFilePath(key);
    const shown = p.slice(p.indexOf('#') + 1);
    const base = shown.slice(shown.lastIndexOf('/') + 1) || shown;
    if (MODEL_FILE.test(shown)) return this.resource('model', `file/${p}`, base, description ?? 'Model file', { technology: 'file' });
    return this.resource('file', p, base, description ?? (DATA_FILE.test(shown) ? 'Data file' : SERIALIZED.test(shown) ? 'Serialized Python object (pickle/joblib)' : 'File'));
  }

  /** A pretrained model or dataset fetched by name, e.g. from the Hugging Face Hub. */
  hubModel(name: string, technology: string, what: 'model' | 'dataset' = 'model'): string {
    return what === 'model'
      ? this.resource('model', `${technology.toLowerCase().replace(/\s+/g, '-')}/${name}`, name, `Pretrained model from ${technology}`, { technology })
      : this.resource('dataset', `${technology.toLowerCase().replace(/\s+/g, '-')}/${name}`, name, `Dataset from ${technology}`, { technology });
  }

  api(host: string): string {
    return this.resource('api', host.toLowerCase(), host, `HTTP API at ${host}`, { technology: 'HTTP' });
  }

  auth(name: string, description: string, technology?: string): string {
    return this.resource('auth-provider', name.toLowerCase().replace(/\s+/g, '-'), name, description, technology ? { technology } : {});
  }

  service(name: string, description: string, technology?: string): string {
    return this.resource('service', name.toLowerCase().replace(/\s+/g, '-'), name, description, technology ? { technology } : {});
  }

  edge(fromId: string, toId: string, kind: EdgeKind, span: Span | null, confidence: Confidence, rule: string, via?: string) {
    const k = `${fromId}|${toId}|${kind}`;
    if (this.edgeKeys.has(k) || fromId === toId) return;
    this.edgeKeys.add(k);
    this.edges.push({ fromId, toId, kind, span, confidence, rule, ...(via ? { via } : {}) });
  }

  link(f: LinkFact) {
    this.links.push(f);
  }

  use(name: string, category: FrameworkUse['category'], span: Span | null, language: LanguageId | null = this.language) {
    const k = `${name}|${language ?? ''}`;
    const prev = this.uses.get(k);
    if (prev) prev.uses++;
    else this.uses.set(k, { name, category, language, uses: 1, evidence: span });
  }

  frameworks(): FrameworkUse[] {
    return [...this.uses.values()];
  }
}

/** Joins URL or route parts the way a framework does: one slash between parts, none doubled, no trailing slash. */
export function joinUrl(...parts: string[]): string {
  const s = parts
    .filter((p) => p !== '')
    .map((p, i) => (i === 0 ? p.replace(/\/+$/, '') : p.replace(/^\/+/, '').replace(/\/+$/, '')))
    .filter((p, i) => p !== '' || i === 0)
    .join('/');
  if (/^[a-z][a-z0-9+.-]*:\/\//i.test(s)) return s;
  return s.startsWith('/') ? s : `/${s}`;
}
