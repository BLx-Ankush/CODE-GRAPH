// Python framework catalog. Flask, FastAPI and Django routes with their full prefixes; SQLAlchemy, SQLModel and
// Django models mapped to tables, and the queries that read and write them; data files, model checkpoints and
// pretrained models a script loads and saves; HTTP clients, Celery, Kafka, RabbitMQ and Redis; started programs;
// and who may call each route (FastAPI dependencies, login and JWT decorators, DRF permission classes).
// Literal names and paths are `exact`; framework defaults and values built at run time are `inferred`.
import path from 'node:path';
import type { Confidence, GraphNode, SecurityRule, Span } from '../../types.js';
import { field, fields, named, type Node } from '../treesitter.js';
import { Catalog, joinUrl } from '../frameworks/catalog.js';
import { parseDbUrl, type ProjectConfig } from '../frameworks/config.js';
import { analyzeSql, looksLikeSql } from '../frameworks/sql.js';
import { spanOf, unwrap, type Cls, type Ctx, type Fn, type Mod, type PythonAnalysis, type Value } from './adapter.js';

type Str = { value: string; exact: boolean };

interface Router {
  key: string;
  kind: 'flask' | 'fastapi';
  app: boolean;
  prefix: string;
  deps: Node[];
  mod: Mod;
  mounts: { parent: string; prefix: string | null; deps: Node[]; span: Span }[];
}

const HTTP_VERBS = new Set(['get', 'post', 'put', 'patch', 'delete', 'head', 'options']);
const ROUTE_DECORATORS = new Set([...HTTP_VERBS, 'route', 'api_route', 'websocket']);
const SQLA_WRITE = new Set(['add', 'add_all', 'delete', 'merge', 'bulk_save_objects', 'bulk_insert_mappings', 'bulk_update_mappings']);
const DJANGO_WRITE = new Set(['create', 'update', 'delete', 'bulk_create', 'bulk_update', 'get_or_create', 'update_or_create', 'save', 'raw_delete']);
const READ_FILE: Record<string, number> = {
  'pandas.read_csv': 0, 'pandas.read_excel': 0, 'pandas.read_json': 0, 'pandas.read_parquet': 0, 'pandas.read_feather': 0, 'pandas.read_pickle': 0, 'pandas.read_table': 0,
  'pandas.read_hdf': 0, 'pandas.read_orc': 0, 'pandas.read_xml': 0, 'pandas.read_fwf': 0, 'pandas.read_stata': 0, 'pandas.read_sas': 0, 'polars.read_csv': 0, 'polars.read_parquet': 0,
  'polars.scan_csv': 0, 'polars.scan_parquet': 0, 'numpy.load': 0, 'numpy.loadtxt': 0, 'numpy.genfromtxt': 0, 'numpy.fromfile': 0, 'numpy.memmap': 0, 'torch.load': 0,
  'torch.jit.load': 0, 'joblib.load': 0, 'keras.models.load_model': 0, 'tensorflow.keras.models.load_model': 0, 'tf.keras.models.load_model': 0, 'tensorflow.saved_model.load': 0,
  'PIL.Image.open': 0, 'cv2.imread': 0, 'scipy.io.loadmat': 0, 'h5py.File': 0, 'datasets.load_from_disk': 0, 'safetensors.torch.load_file': 0, 'onnxruntime.InferenceSession': 0,
  'librosa.load': 0, 'soundfile.read': 0, 'imageio.imread': 0, 'gensim.models.Word2Vec.load': 0, 'xgboost.Booster': -1, 'lightgbm.Booster': -1,
};
const WRITE_FILE: Record<string, number> = {
  'numpy.save': 0, 'numpy.savez': 0, 'numpy.savez_compressed': 0, 'numpy.savetxt': 0, 'torch.save': 1, 'torch.jit.save': 1, 'joblib.dump': 1, 'cv2.imwrite': 0,
  'matplotlib.pyplot.savefig': 0, 'scipy.io.savemat': 0, 'safetensors.torch.save_file': 1, 'tensorflow.saved_model.save': 1, 'soundfile.write': 0, 'imageio.imwrite': 0,
};
const WRITE_METHOD = /^(to_csv|to_parquet|to_excel|to_feather|to_pickle|to_hdf|to_stata|to_json|write_csv|write_parquet|savefig|save_pretrained|save_model|tofile|write_text|write_bytes)$/;
const READ_METHOD = /^(read_text|read_bytes|load_model)$/;
const HUB_LOADERS = /(^|\.)(from_pretrained|SentenceTransformer|pipeline|hf_hub_download|snapshot_download)$/;
const SECURITY_DECORATORS: Record<string, string> = {
  login_required: 'login required', jwt_required: 'JWT required', fresh_jwt_required: 'fresh JWT required', jwt_optional: 'JWT optional', permission_required: 'permission required',
  user_passes_test: 'user passes a test', staff_member_required: 'staff only', superuser_required: 'superuser only', roles_required: 'roles required', roles_accepted: 'one of the roles',
  auth_required: 'authentication required', token_required: 'token required', admin_required: 'admin only', requires_auth: 'authentication required', verify_jwt_in_request: 'JWT required',
};
const AUTH_DEP = /(current_user|current_active|superuser|admin|auth|token|login|permission|verify|require|session_user|get_user)/i;
const LLM: [RegExp, string][] = [
  [/^openai\.(OpenAI|AsyncOpenAI|AzureOpenAI)\(\)\..*\.create$|^openai\.(ChatCompletion|Completion|Embedding)\.create$/, 'OpenAI'],
  [/^anthropic\.(Anthropic|AsyncAnthropic)\(\)\..*\.create$/, 'Anthropic'],
  [/^google\.generativeai\.GenerativeModel\(\)\.generate_content$|^google\.genai\.Client\(\)\.models\.generate_content$/, 'Google Gemini'],
  [/^(langchain_openai|langchain\.chat_models|langchain_community\.chat_models)\.\w+\(\)\.(invoke|predict|stream|generate|ainvoke)$/, 'LLM provider (LangChain)'],
  [/^(ollama)\.(chat|generate)$/, 'Ollama'],
  [/^cohere\.Client\(\)\.(chat|generate|embed)$/, 'Cohere'],
];

const clip = (t: string, n = 60) => {
  const s = t.replace(/\s+/g, ' ').trim();
  return s.length > n ? `${s.slice(0, n - 1)}…` : s;
};
const kw = (call: Node, name: string): Node | null => {
  for (const a of named(field(call, 'arguments'))) if (a.type === 'keyword_argument' && field(a, 'name')?.text === name) return field(a, 'value');
  return null;
};
const positional = (call: Node): Node[] => named(field(call, 'arguments')).filter((a) => a.type !== 'keyword_argument' && a.type !== 'comment' && a.type !== 'list_splat' && a.type !== 'dictionary_splat');

export class PythonFrameworks {
  readonly catalog = new Catalog('python');
  readonly notes: string[] = [];
  private readonly config: ProjectConfig;
  private readonly byId: Map<string, GraphNode>;
  private readonly routers = new Map<string, Router>();
  private readonly clsTable = new Map<Cls, { id: string; exact: boolean } | null>();
  private readonly pyTables = new Set<string>();
  private readonly databases = new Set<string>();
  private readonly counts = { routes: 0, tables: 0, queries: 0, files: 0, http: 0, httpUnknown: 0, messaging: 0, rules: 0, process: 0 };

  constructor(private readonly a: PythonAnalysis) {
    this.config = a.input.config;
    this.byId = new Map(a.nodes.map((n) => [n.id, n]));
  }

  private get fns(): Fn[] {
    return [...this.a.mods.values()].flatMap((m) => m.fns);
  }

  run(): this {
    for (const m of this.a.mods.values()) for (const c of m.classes) this.modelTable(c);
    for (const m of this.a.mods.values()) this.moduleTables(m);
    this.collectRouters();
    for (const fn of this.fns) this.routeOf(fn);
    this.django();
    for (const fn of this.fns) this.decorators(fn);
    for (const fn of this.fns) {
      for (const call of this.a.ownedCalls(fn)) {
        try {
          this.call(fn, call);
        } catch {
          // A construct the catalog does not understand is not a relationship.
        }
      }
    }
    this.djangoSettings();
    this.storedIn();
    const c = this.counts;
    if (Object.values(c).some((n) => n > 0)) {
      this.notes.push(
        `Python frameworks: ${c.routes} route(s), ${c.tables} model(s) mapped to tables, ${c.queries} query or ORM call(s), ${c.files} file or model read(s) and write(s), ${c.http} HTTP call(s)${c.httpUnknown ? ` (${c.httpUnknown} more whose URL is only known at run time)` : ''}, ${c.messaging} message endpoint(s), ${c.rules} access rule(s), ${c.process} started program(s).`,
      );
    }
    return this;
  }

  // ----- helpers -----

  private ctx(fn: Fn): Ctx {
    return { fn, mod: fn.mod };
  }

  private value(expr: Node | null, ctx: Ctx): Value | null {
    if (!expr) return null;
    try {
      return expr.type === 'identifier' ? this.a.lookup(expr.text, ctx).value : this.a.valueOf(expr, ctx);
    } catch {
      return null;
    }
  }

  private ext(expr: Node | null, ctx: Ctx): string | null {
    const v = this.value(expr, ctx);
    return v?.k === 'ext' ? v.dotted.replace(/^tf\./, 'tensorflow.').replace(/^np\./, 'numpy.').replace(/^pd\./, 'pandas.') : null;
  }

  private span(fn: Fn, n: Node): Span {
    return spanOf(fn.mod.path, n);
  }

  private node(id: string): GraphNode | undefined {
    return this.byId.get(id);
  }

  private addSecurity(id: string, rule: SecurityRule) {
    const n = this.node(id);
    if (!n) return;
    const list = n.detail?.security ?? [];
    if (list.some((r) => r.rule === rule.rule && r.source === rule.source)) return;
    n.detail = { ...n.detail, security: [...list, rule] };
    this.counts.rules++;
  }

  /** The node an expression was assigned from (`router = APIRouter(...)`), followed through imports and module attributes. */
  private origin(expr: Node | null, ctx: Ctx, depth = 0): { node: Node; mod: Mod } | null {
    if (!expr || depth > 10) return null;
    if (expr.type === 'identifier') {
      for (let f: Fn | null = ctx.fn; f && f.kind === 'def'; f = f.parent) {
        const l = f.locals.get(expr.text);
        if (l?.values[0]) return { node: l.values[0], mod: f.mod };
        if (l) return null;
      }
      return this.globalOrigin(ctx.mod, expr.text, depth);
    }
    if (expr.type === 'attribute') {
      const base = this.value(field(expr, 'object'), ctx);
      const attr = field(expr, 'attribute')?.text;
      if (base?.k === 'mod' && base.target.kind === 'file' && attr) {
        const m = this.a.mods.get(base.target.path);
        return m ? this.globalOrigin(m, attr, depth + 1) : null;
      }
    }
    return null;
  }

  private globalOrigin(mod: Mod, name: string, depth: number): { node: Node; mod: Mod } | null {
    for (const b of mod.globals.get(name) ?? []) {
      if (b.k === 'var' && b.values[0]) return { node: b.values[0], mod };
      if (b.k === 'from' && b.target.kind === 'file') {
        const m = this.a.mods.get(b.target.path);
        if (m) return this.globalOrigin(m, b.name, depth + 1);
      }
    }
    return null;
  }

  /** A string the code builds; unknown parts become `{name}` (an identifier) or `{}`. */
  private str(n: Node | null, ctx: Ctx, depth = 0): Str | null {
    if (!n || depth > 16) return null;
    switch (n.type) {
      case 'string': {
        let out = '';
        let exact = true;
        for (const c of named(n)) {
          if (c.type === 'string_content' || c.type === 'escape_sequence') out += c.text;
          else if (c.type === 'interpolation') {
            const e = named(c).find((x) => x.type !== 'format_specifier' && x.type !== 'type_conversion') ?? null;
            const v = this.str(e, ctx, depth + 1);
            out += v?.value ?? `{${e?.type === 'identifier' || e?.type === 'attribute' ? e.text : ''}}`;
            exact &&= !!v?.exact;
          }
        }
        return { value: out, exact };
      }
      case 'concatenated_string': {
        const parts = named(n).map((x) => this.str(x, ctx, depth + 1));
        return { value: parts.map((p) => p?.value ?? '{}').join(''), exact: parts.every((p) => p?.exact) };
      }
      case 'parenthesized_expression':
        return this.str(named(n)[0] ?? null, ctx, depth + 1);
      case 'binary_operator': {
        const op = n.children.find((c) => c && !c.isNamed)?.text;
        const l = this.str(field(n, 'left'), ctx, depth + 1);
        const r = this.str(field(n, 'right'), ctx, depth + 1);
        if (op === '+') return { value: `${l?.value ?? `{${field(n, 'left')?.text ?? ''}}`}${r?.value ?? `{${field(n, 'right')?.text ?? ''}}`}`, exact: !!l?.exact && !!r?.exact };
        if (op === '/') return { value: `${l?.value ?? `{${field(n, 'left')?.text ?? ''}}`}/${r?.value ?? `{${field(n, 'right')?.text ?? ''}}`}`, exact: !!l?.exact && !!r?.exact };
        if (op === '%' && l) return { value: l.value.replace(/%[-#+ 0]*\d*(?:\.\d+)?[sdifrx]/g, '{}'), exact: false };
        return null;
      }
      case 'identifier': {
        if (n.text === '__file__') return { value: ctx.mod.path, exact: true };
        const vals = this.literalNodes(n.text, ctx);
        if (!vals || vals.length !== 1) return null;
        const v = this.str(vals[0].node, { fn: vals[0].fn, mod: vals[0].fn.mod }, depth + 1);
        return v ? { value: v.value, exact: v.exact && !ctx.mod.dynamic } : null;
      }
      case 'attribute': {
        const obj = field(n, 'object');
        const attr = field(n, 'attribute')?.text;
        if (!obj || !attr) return null;
        if (attr === 'parent' && obj.type === 'call' && /(^|\.)(Path|PurePath)$/.test(field(obj, 'function')?.text ?? '')) {
          const inner = this.str(positional(obj)[0] ?? null, ctx, depth + 1);
          return inner ? { value: path.posix.dirname(inner.value), exact: inner.exact } : null;
        }
        const base = this.value(obj, ctx);
        const cls = base?.k === 'inst' || base?.k === 'cls' ? base.cls : null;
        if (cls) {
          for (const e of this.a.mro(cls)) {
            if (e.k !== 'cls') continue;
            const vals = e.cls.attrValues.get(attr);
            const lit = vals?.find((x) => x.type !== 'type');
            if (lit) return this.str(lit, { fn: this.a.moduleScope(e.cls.mod), mod: e.cls.mod }, depth + 1);
          }
        }
        if (base?.k === 'mod' && base.target.kind === 'file') {
          const m = this.a.mods.get(base.target.path);
          if (m) {
            const o = this.globalOrigin(m, attr, 0);
            if (o) return this.str(o.node, { fn: this.a.moduleScope(o.mod), mod: o.mod }, depth + 1);
          }
        }
        return null;
      }
      case 'call': {
        const callee = field(n, 'function');
        const args = positional(n);
        const name = this.ext(callee, ctx) ?? (callee?.type === 'identifier' ? callee.text : '');
        if (/^(os\.path\.join|posixpath\.join|ntpath\.join)$/.test(name)) {
          const parts = args.map((x) => this.str(x, ctx, depth + 1) ?? { value: `{${x.type === 'identifier' ? x.text : ''}}`, exact: false });
          return { value: parts.map((p) => p.value).join('/').replace(/\/{2,}/g, '/'), exact: parts.every((p) => p.exact) };
        }
        if (/^os\.path\.(dirname|abspath|realpath|normpath)$/.test(name) && args[0]) {
          const inner = this.str(args[0], ctx, depth + 1);
          if (!inner) return null;
          return { value: name.endsWith('dirname') ? path.posix.dirname(inner.value) : inner.value, exact: inner.exact };
        }
        if (/^(pathlib\.Path|pathlib\.PurePath|Path)$/.test(name) && args.length) {
          const parts = args.map((x) => this.str(x, ctx, depth + 1) ?? { value: `{${x.type === 'identifier' ? x.text : ''}}`, exact: false });
          return { value: parts.map((p) => p.value).join('/'), exact: parts.every((p) => p.exact) };
        }
        if (/^os\.(getenv|environ\.get)$/.test(name)) {
          const d = this.str(args[1] ?? kw(n, 'default'), ctx, depth + 1);
          return d ? { value: d.value, exact: false } : null;
        }
        if (name === 'str' && args[0]) return this.str(args[0], ctx, depth + 1);
        if (callee?.type === 'attribute' && field(callee, 'attribute')?.text === 'format') {
          const f = this.str(field(callee, 'object'), ctx, depth + 1);
          return f ? { value: f.value.replace(/\{[^{}]*\}/g, '{}'), exact: false } : null;
        }
        return null;
      }
      default:
        return null;
    }
  }

  /** The literal right-hand sides a name may hold at this point: locals of the function, else the module's. */
  private literalNodes(name: string, ctx: Ctx): { node: Node; fn: Fn }[] | null {
    for (let f: Fn | null = ctx.fn; f && f.kind === 'def'; f = f.parent) {
      const p = f.params.find((x) => x.name === name);
      if (p) {
        const def = named(field(f.def, 'parameters')).find((x) => (x.type === 'default_parameter' || x.type === 'typed_default_parameter') && field(x, 'name')?.text === name);
        return def && field(def, 'value') ? [{ node: field(def, 'value')!, fn: f }] : null;
      }
      const l = f.locals.get(name);
      if (l) return l.values.map((v) => ({ node: v, fn: f! }));
    }
    const bs = ctx.mod.globals.get(name);
    if (!bs) return null;
    const out: { node: Node; fn: Fn }[] = [];
    for (const b of bs) {
      if (b.k === 'var') for (const v of b.values) out.push({ node: v, fn: this.a.moduleScope(ctx.mod) });
      else if (b.k === 'from' && b.target.kind === 'file') {
        const m = this.a.mods.get(b.target.path);
        const o = m ? this.globalOrigin(m, b.name, 0) : null;
        if (o) out.push({ node: o.node, fn: this.a.moduleScope(o.mod) });
      } else return null;
    }
    return out;
  }

  // ----- models and tables -----

  private djangoApp(mod: Mod): string {
    const dir = path.posix.dirname(mod.path);
    return path.posix.basename(/(^|\/)models$/.test(dir) ? path.posix.dirname(dir) : dir);
  }

  private modelTable(c: Cls): { id: string; exact: boolean } | null {
    if (this.clsTable.has(c)) return this.clsTable.get(c)!;
    this.clsTable.set(c, null);
    const ctx: Ctx = { fn: c.scopeFn ?? this.a.moduleScope(c.mod), mod: c.mod };
    const mro = this.a.mro(c);
    const extBases = mro.filter((e) => e.k === 'ext').map((e) => (e.k === 'ext' ? (e.dotted ?? '') : ''));
    const lit = (name: string) => {
      for (const e of mro) {
        if (e.k !== 'cls') continue;
        const v = e.cls.attrValues.get(name)?.find((x) => x.type !== 'type');
        if (v) return { v, owner: e.cls };
      }
      return null;
    };
    const tablename = c.attrValues.get('__tablename__')?.find((x) => x.type !== 'type');
    const abstract = c.attrValues.get('__abstract__')?.some((x) => x.text === 'True');
    const djangoModel = extBases.some((b) => /^django\.db\.models\.(Model|base\.Model)$|^models\.Model$/.test(b));
    const sqlmodel = extBases.some((b) => /^sqlmodel\.SQLModel$/.test(b));
    const sqlmodelTable = named(field(c.node, 'superclasses')).some((x) => x.type === 'keyword_argument' && field(x, 'name')?.text === 'table' && field(x, 'value')?.text === 'True');
    const flaskModel = extBases.some((b) => /^flask_sqlalchemy\.SQLAlchemy\(\)\.Model$/.test(b));
    const declarative = extBases.some((b) => /^sqlalchemy\.(orm\.)?(declarative_base\(\)|DeclarativeBase|decl_api\.DeclarativeBase)$|declarative_base\(\)$/.test(b));
    let out: { id: string; exact: boolean; via: string; tech: string } | null = null;
    if (djangoModel) {
      const meta = c.inner.get('Meta');
      const dbt = meta?.attrValues.get('db_table')?.[0];
      if (meta?.attrValues.get('abstract')?.some((x) => x.text === 'True')) return null;
      const name = dbt ? this.str(dbt, ctx) : null;
      out = name
        ? { id: this.catalog.table(name.value), exact: true, via: `Meta.db_table = "${name.value}"`, tech: 'Django ORM' }
        : { id: this.catalog.table(`${this.djangoApp(c.mod)}_${c.name.toLowerCase()}`), exact: false, via: `Django model ${c.name} (default table app_label_model)`, tech: 'Django ORM' };
    } else if ((sqlmodel && (sqlmodelTable || tablename)) || ((flaskModel || declarative || tablename) && !abstract)) {
      const tn = tablename ? this.str(tablename, ctx) : null;
      if (tn) out = { id: this.catalog.table(tn.value), exact: tn.exact, via: `__tablename__ = "${tn.value}"`, tech: sqlmodel ? 'SQLModel' : flaskModel ? 'Flask-SQLAlchemy' : 'SQLAlchemy' };
      else if (sqlmodel) out = { id: this.catalog.table(c.name.toLowerCase()), exact: false, via: `SQLModel ${c.name} (table=True, default table name)`, tech: 'SQLModel' };
      else if (flaskModel) out = { id: this.catalog.table(c.name.replace(/([a-z0-9])([A-Z])/g, '$1_$2').toLowerCase()), exact: false, via: `db.Model ${c.name} (default table name)`, tech: 'Flask-SQLAlchemy' };
      else if (lit('__tablename__')) {
        const inherited = this.str(lit('__tablename__')!.v, ctx);
        if (inherited) out = { id: this.catalog.table(inherited.value), exact: false, via: `__tablename__ inherited from ${lit('__tablename__')!.owner.name}`, tech: 'SQLAlchemy' };
      }
    }
    if (!out) return null;
    this.clsTable.set(c, out);
    this.pyTables.add(out.id);
    this.counts.tables++;
    this.catalog.edge(c.mod.id, out.id, 'maps', spanOf(c.mod.path, c.node), out.exact ? 'exact' : 'inferred', out.tech === 'Django ORM' ? 'django-model' : 'sqlalchemy-model', `class ${c.name}: ${out.via}`);
    this.catalog.use(out.tech, 'data', spanOf(c.mod.path, c.node));
    return out;
  }

  /** `Table("name", metadata, …)` and `db.Table(…)`: association tables declared as values. */
  private moduleTables(m: Mod) {
    const scope = this.a.moduleScope(m);
    for (const call of m.root.descendantsOfType('call')) {
      if (!call) continue;
      const name = this.ext(field(call, 'function'), { fn: scope, mod: m }) ?? '';
      if (!/^sqlalchemy\.Table$|^flask_sqlalchemy\.SQLAlchemy\(\)\.Table$|^sqlalchemy\.schema\.Table$/.test(name)) continue;
      const t = this.str(positional(call)[0] ?? null, { fn: scope, mod: m });
      if (!t) continue;
      const id = this.catalog.table(t.value);
      this.pyTables.add(id);
      this.counts.tables++;
      this.catalog.edge(m.id, id, 'maps', spanOf(m.path, call), 'exact', 'sqlalchemy-table', `Table("${t.value}", …)`);
    }
  }

  private tableOfValue(v: Value | null): { id: string; exact: boolean } | null {
    if (!v) return null;
    if (v.k === 'cls' || v.k === 'inst') return this.modelTable(v.cls);
    if (v.k === 'multi') return this.tableOfValue(v.values[0]);
    return null;
  }

  // ----- routes -----

  private collectRouters() {
    for (const m of this.a.mods.values()) {
      const scope = this.a.moduleScope(m);
      for (const call of m.root.descendantsOfType('call')) {
        if (!call) continue;
        const ctx: Ctx = { fn: scope, mod: m };
        const name = this.ext(field(call, 'function'), ctx) ?? '';
        const parent = call.parent;
        if (parent?.type !== 'assignment' || field(parent, 'right')?.id !== call.id) continue;
        let r: Omit<Router, 'key' | 'mod' | 'mounts'> | null = null;
        if (/^flask\.Flask$|^quart\.Quart$/.test(name)) r = { kind: 'flask', app: true, prefix: '', deps: [] };
        else if (/^flask\.Blueprint$|^flask_smorest\.Blueprint$|^quart\.Blueprint$/.test(name)) r = { kind: 'flask', app: false, prefix: this.str(kw(call, 'url_prefix'), ctx)?.value ?? '', deps: [] };
        else if (/^fastapi\.FastAPI$|^starlette\.applications\.Starlette$/.test(name)) r = { kind: 'fastapi', app: true, prefix: this.str(kw(call, 'root_path'), ctx)?.value ?? '', deps: this.depList(kw(call, 'dependencies')) };
        else if (/^fastapi\.APIRouter$|^fastapi\.routing\.APIRouter$/.test(name)) r = { kind: 'fastapi', app: false, prefix: this.str(kw(call, 'prefix'), ctx)?.value ?? '', deps: this.depList(kw(call, 'dependencies')) };
        if (!r) continue;
        const key = `${m.path}:${call.startIndex}`;
        this.routers.set(key, { ...r, key, mod: m, mounts: [] });
        this.catalog.use(r.kind === 'flask' ? (name.startsWith('quart') ? 'Quart' : 'Flask') : 'FastAPI', 'web', spanOf(m.path, call));
      }
    }
    for (const fn of this.fns) {
      for (const call of this.a.ownedCalls(fn)) {
        const callee = field(call, 'function');
        if (callee?.type !== 'attribute') continue;
        const attr = field(callee, 'attribute')?.text;
        if (attr !== 'include_router' && attr !== 'register_blueprint' && attr !== 'mount') continue;
        const ctx = this.ctx(fn);
        const parent = this.routerOf(field(callee, 'object'), ctx);
        const args = positional(call);
        const childExpr = attr === 'mount' ? args[1] : args[0];
        const child = childExpr ? this.routerOf(childExpr, ctx) : null;
        if (!parent || !child) continue;
        const pre = attr === 'mount' ? this.str(args[0] ?? null, ctx) : this.str(kw(call, attr === 'include_router' ? 'prefix' : 'url_prefix'), ctx);
        child.mounts.push({ parent: parent.key, prefix: pre?.value ?? (attr === 'register_blueprint' ? null : ''), deps: this.depList(kw(call, 'dependencies')), span: this.span(fn, call) });
      }
    }
  }

  private routerOf(expr: Node | null, ctx: Ctx): Router | null {
    const o = this.origin(expr, ctx);
    return o ? (this.routers.get(`${o.mod.path}:${o.node.startIndex}`) ?? null) : null;
  }

  private depList(n: Node | null): Node[] {
    if (!n || (n.type !== 'list' && n.type !== 'tuple')) return [];
    return named(n).filter((x) => x.type === 'call');
  }

  /** Every full prefix a router is served under, with the dependencies collected on the way. */
  private prefixes(r: Router, seen = new Set<string>()): { prefix: string; deps: Node[] }[] {
    if (seen.has(r.key)) return [{ prefix: r.prefix, deps: r.deps }];
    seen.add(r.key);
    if (!r.mounts.length) return [{ prefix: r.prefix, deps: r.deps }];
    const out: { prefix: string; deps: Node[] }[] = [];
    for (const m of r.mounts) {
      const parent = this.routers.get(m.parent);
      const own = r.kind === 'flask' && m.prefix !== null ? m.prefix : joinUrl(m.prefix ?? '', r.prefix);
      for (const p of parent ? this.prefixes(parent, new Set(seen)) : [{ prefix: '', deps: [] }]) out.push({ prefix: joinUrl(p.prefix, own), deps: [...p.deps, ...m.deps, ...r.deps] });
    }
    return out;
  }

  private decoratorsOf(fn: Fn): Node[] {
    return fn.outer?.type === 'decorated_definition' ? named(fn.outer).filter((d) => d.type === 'decorator') : [];
  }

  private routeOf(fn: Fn) {
    if (fn.kind !== 'def') return;
    const ctx: Ctx = { fn: fn.parent ?? this.a.moduleScope(fn.mod), mod: fn.mod };
    for (const d of this.decoratorsOf(fn)) {
      const call = named(d).find((x) => x.type === 'call');
      const callee = call ? field(call, 'function') : null;
      if (!call || callee?.type !== 'attribute') continue;
      const attr = field(callee, 'attribute')?.text ?? '';
      if (!ROUTE_DECORATORS.has(attr)) continue;
      const router = this.routerOf(field(callee, 'object'), ctx);
      const ext = this.ext(callee, ctx) ?? '';
      const kind = router?.kind ?? (/^(flask|quart)\./.test(ext) ? 'flask' : /^fastapi\./.test(ext) ? 'fastapi' : null);
      if (!kind) continue;
      const p = this.str(positional(call)[0] ?? kw(call, 'path') ?? kw(call, 'rule'), ctx);
      if (!p) continue;
      let methods = attr === 'route' || attr === 'api_route' ? ['GET'] : attr === 'websocket' ? ['WEBSOCKET'] : [attr.toUpperCase()];
      const mk = kw(call, 'methods');
      if (mk && (mk.type === 'list' || mk.type === 'tuple' || mk.type === 'set')) methods = named(mk).map((x) => this.str(x, ctx)?.value.toUpperCase()).filter((x): x is string => !!x);
      const ps = router ? this.prefixes(router) : [{ prefix: '', deps: [] }];
      const full = ps.map((x) => joinUrl(x.prefix, p.value));
      const route = `${methods.join('|')} ${full[0]}${full.length > 1 ? ` (+${full.length - 1})` : ''}`;
      const n = this.node(fn.id);
      if (!n) continue;
      n.detail = { ...n.detail, route, role: 'route', framework: kind === 'flask' ? 'Flask' : 'FastAPI', ...(n.detail?.description ? {} : { description: route }) };
      this.counts.routes++;
      const deps = [...(ps[0]?.deps ?? []), ...this.depList(kw(call, 'dependencies'))];
      for (const dep of deps) this.dependency(fn, dep, `dependencies=[${clip(dep.text, 50)}]`);
      if (kind === 'fastapi') this.paramDependencies(fn);
    }
  }

  /** FastAPI dependencies declared as parameters: `= Depends(f)`, `Annotated[T, Depends(f)]` and aliases of it. */
  private paramDependencies(fn: Fn) {
    const ctx: Ctx = { fn: this.a.moduleScope(fn.mod), mod: fn.mod };
    for (const p of named(field(fn.def, 'parameters'))) {
      const def = p.type === 'typed_default_parameter' || p.type === 'default_parameter' ? field(p, 'value') : null;
      if (def?.type === 'call' && /(^|\.)(Depends|Security)$/.test(field(def, 'function')?.text ?? '')) this.dependency(fn, def, clip(p.text, 60));
      const type = field(p, 'type');
      if (!type) continue;
      const found = this.annotatedDepends(type, ctx, 0);
      if (found) this.dependency(fn, found.node, clip(p.text, 60), found.mod);
    }
  }

  /** The Depends(...) inside an annotation, following type aliases to the module that writes them. */
  private annotatedDepends(t: Node, ctx: Ctx, depth: number): { node: Node; mod: Mod } | null {
    if (depth > 6) return null;
    const dep = t.descendantsOfType('call').find((c) => !!c && /(^|\.)(Depends|Security)$/.test(field(c, 'function')?.text ?? ''));
    if (dep) return { node: dep, mod: ctx.mod };
    const id = t.type === 'identifier' ? t : named(t).length === 1 && named(t)[0].type === 'identifier' ? named(t)[0] : null;
    if (!id) return null;
    const o = this.origin(id, ctx);
    return o ? this.annotatedDepends(o.node, { fn: this.a.moduleScope(o.mod), mod: o.mod }, depth + 1) : null;
  }

  private dependency(route: Fn, dep: Node, where: string, written: Mod = route.mod) {
    const ctx: Ctx = { fn: this.a.moduleScope(written), mod: written };
    const target = positional(dep)[0] ?? kw(dep, 'dependency');
    const v = target ? this.value(target, ctx) : null;
    const fn = v?.k === 'fn' ? v.fn : null;
    const scheme = this.securityScheme(fn, 0);
    if (fn) this.a.edges.push({ fromId: route.id, toId: fn.id, kind: 'calls', span: this.span(route, dep), confidence: 'inferred', rule: 'fastapi-depends', via: `${field(dep, 'function')?.text ?? 'Depends'}(${fn.label}) in ${where}` });
    const name = fn?.label ?? target?.text ?? '';
    if (scheme || AUTH_DEP.test(name) || /Security$/.test(field(dep, 'function')?.text ?? '')) {
      this.addSecurity(route.id, { rule: `requires ${name}${scheme ? ` (${scheme})` : ''}`, source: `${field(dep, 'function')?.text ?? 'Depends'}(${name})`, span: this.span(route, dep), confidence: scheme ? 'exact' : 'inferred' });
    }
  }

  /** The FastAPI security scheme a dependency (or what it depends on) uses: OAuth2 bearer, HTTP bearer, API key… */
  private securityScheme(fn: Fn | null, depth: number): string | null {
    if (!fn || fn.kind !== 'def' || depth > 3) return null;
    const ctx: Ctx = { fn: this.a.moduleScope(fn.mod), mod: fn.mod };
    for (const p of named(field(fn.def, 'parameters'))) {
      const calls = p.descendantsOfType('call').filter((c): c is Node => !!c && /(^|\.)(Depends|Security)$/.test(field(c, 'function')?.text ?? ''));
      const type = field(p, 'type');
      const alias = type ? this.annotatedDepends(type, ctx, 0) : null;
      for (const { c, mod } of [...calls.map((c) => ({ c, mod: fn.mod })), ...(alias ? [{ c: alias.node, mod: alias.mod }] : [])]) {
        const t = positional(c)[0];
        const v = t ? this.value(t, { fn: this.a.moduleScope(mod), mod }) : null;
        if (v?.k === 'ext' && /fastapi\.security\.(\w+)\(\)$/.test(v.dotted)) return /fastapi\.security\.(\w+)\(\)$/.exec(v.dotted)![1];
        if (v?.k === 'fn') {
          const inner = this.securityScheme(v.fn, depth + 1);
          if (inner) return inner;
        }
      }
    }
    return null;
  }

  // ----- decorators -----

  private decorators(fn: Fn) {
    if (fn.kind !== 'def') return;
    const ctx: Ctx = { fn: fn.parent ?? this.a.moduleScope(fn.mod), mod: fn.mod };
    for (const d of this.decoratorsOf(fn)) {
      const expr = named(d)[0];
      if (!expr) continue;
      const callee = expr.type === 'call' ? field(expr, 'function') : expr;
      const last = (callee?.text ?? '').split('.').pop() ?? '';
      const ext = this.ext(callee, ctx) ?? '';
      if (SECURITY_DECORATORS[last]) {
        const args = expr.type === 'call' ? clip(field(expr, 'arguments')?.text ?? '', 50) : '';
        this.addSecurity(fn.id, { rule: `${SECURITY_DECORATORS[last]}${args && args !== '()' ? ` ${args}` : ''}`, source: `@${clip(expr.text, 60)}`, span: this.span(fn, d), confidence: 'exact' });
        this.catalog.use(/jwt/.test(last) ? 'Flask-JWT-Extended' : /^django\./.test(ext) ? 'Django auth' : /^flask_login\./.test(ext) ? 'Flask-Login' : 'Auth decorators', 'security', this.span(fn, d));
      }
      if (/^(celery\.Celery\(\)\.task|celery\.shared_task|celery\.app\.task|celery\.Celery\(\)\.periodic_task)$/.test(ext) || last === 'shared_task' || (last === 'task' && /^celery\./.test(ext))) {
        const n = this.node(fn.id);
        if (n) n.detail = { ...n.detail, role: 'task', framework: 'Celery' };
        this.catalog.use('Celery', 'messaging', this.span(fn, d));
      }
    }
  }

  // ----- calls -----

  private call(fn: Fn, call: Node) {
    const ctx = this.ctx(fn);
    const callee = field(call, 'function');
    if (!callee) return;
    const args = positional(call);
    const v = this.value(callee, ctx);
    const name = v?.k === 'ext' ? v.dotted.replace(/^tf\./, 'tensorflow.') : '';
    const attr = callee.type === 'attribute' ? (field(callee, 'attribute')?.text ?? '') : '';
    const at = this.span(fn, call);

    // Files, checkpoints and pretrained models.
    if (v?.k === 'builtin' && v.name === 'open') {
      const p = this.str(args[0] ?? kw(call, 'file'), ctx);
      const mode = this.str(args[1] ?? kw(call, 'mode'), ctx)?.value ?? 'r';
      if (p) this.fileEdge(fn, call, p, /[wax+]/.test(mode) ? 'writes' : 'reads', `open("${p.value}", "${mode}")`);
      return;
    }
    const base = name.replace(/\(\)/g, '');
    if (base in READ_FILE && READ_FILE[base] >= 0) {
      const p = this.str(args[READ_FILE[base]] ?? kw(call, 'filepath_or_buffer') ?? kw(call, 'path') ?? kw(call, 'f') ?? kw(call, 'filename') ?? kw(call, 'fname') ?? null, ctx);
      if (p) this.fileEdge(fn, call, p, 'reads', `${base.split('.').slice(-2).join('.')}("${p.value}")`);
      if (base === 'pandas.read_sql' || base === 'pandas.read_sql_query') this.sqlText(fn, call, args[0] ?? null, 'pandas.read_sql');
      return;
    }
    if (/^pandas\.read_sql(_query|_table)?$/.test(base)) {
      if (base === 'pandas.read_sql_table') {
        const t = this.str(args[0] ?? null, ctx);
        if (t) this.tableEdge(fn, call, this.catalog.table(t.value), 'reads', t.exact, 'pandas-sql', `read_sql_table("${t.value}")`);
      } else this.sqlText(fn, call, args[0] ?? null, 'pandas.read_sql');
      return;
    }
    if (base in WRITE_FILE) {
      const p = this.str(args[WRITE_FILE[base]] ?? kw(call, 'f') ?? kw(call, 'fname') ?? kw(call, 'filename') ?? kw(call, 'file') ?? null, ctx);
      if (p) this.fileEdge(fn, call, p, 'writes', `${base.split('.').slice(-2).join('.')}(…, "${p.value}")`);
      return;
    }
    if (HUB_LOADERS.test(base) || /^datasets\.load_dataset$|^torch\.hub\.load$/.test(base)) {
      const target = /pipeline$/.test(base) ? kw(call, 'model') : (args[0] ?? kw(call, 'pretrained_model_name_or_path') ?? kw(call, 'repo_id') ?? kw(call, 'model_name_or_path') ?? kw(call, 'path'));
      const p = this.str(target, ctx);
      if (!p || !p.value) return;
      const local = /^(\.|\/|~)|^\{|[\\]/.test(p.value) || this.a.input.files.has(p.value) || [...this.a.input.files.keys()].some((k) => k.startsWith(`${p.value.replace(/\/$/, '')}/`));
      if (local) this.fileEdge(fn, call, p, 'reads', `${base.split('.').pop()}("${p.value}")`);
      else {
        const what = /load_dataset$/.test(base) ? 'dataset' : 'model';
        const tech = /^torch\.hub/.test(base) ? 'PyTorch Hub' : 'Hugging Face Hub';
        this.counts.files++;
        this.catalog.edge(fn.id, this.catalog.hubModel(p.value, tech, what), 'reads', at, p.exact ? 'exact' : 'inferred', what === 'dataset' ? 'hf-dataset' : 'pretrained-model', `${base.split('.').slice(-2).join('.')}("${p.value}")`);
        this.catalog.use(/^transformers|^sentence_transformers|^datasets|^huggingface_hub/.test(base) ? 'Hugging Face' : tech, 'ml', at);
      }
      return;
    }
    if (attr && WRITE_METHOD.test(attr) && (name || /^(to_csv|to_parquet|to_excel|to_feather|to_pickle|to_hdf|to_stata|savefig|save_pretrained)$/.test(attr))) {
      const p = this.str(args[0] ?? kw(call, 'path_or_buf') ?? kw(call, 'path') ?? kw(call, 'fname') ?? kw(call, 'save_directory') ?? null, ctx);
      if (p) this.fileEdge(fn, call, p, 'writes', `.${attr}("${p.value}")`, !name);
      return;
    }
    if (attr === 'save' && /(keras|tensorflow)/.test(name)) {
      const p = this.str(args[0] ?? kw(call, 'filepath') ?? null, ctx);
      if (p) this.fileEdge(fn, call, p, 'writes', `model.save("${p.value}")`);
      return;
    }
    if (attr && READ_METHOD.test(attr) && /pathlib|xgboost|lightgbm|catboost/.test(name)) {
      const p = attr === 'load_model' ? this.str(args[0] ?? null, ctx) : this.str(field(callee, 'object')?.type === 'call' ? positional(field(callee, 'object')!)[0] ?? null : null, ctx);
      if (p) this.fileEdge(fn, call, p, 'reads', `.${attr}()`);
      return;
    }

    // Databases.
    if (/^(sqlalchemy\.create_engine|sqlalchemy\.ext\.asyncio\.create_async_engine|sqlmodel\.create_engine|psycopg2\.connect|psycopg\.connect|pymysql\.connect|mysql\.connector\.connect|sqlite3\.connect|asyncpg\.connect|asyncpg\.create_pool|motor\.motor_asyncio\.AsyncIOMotorClient|pymongo\.MongoClient|redis\.Redis|redis\.StrictRedis|redis\.from_url|redis\.asyncio\.Redis|redis\.asyncio\.from_url)$/.test(name)) {
      this.connection(fn, call, name);
      return;
    }
    const sessionLike = /(sqlalchemy|sqlmodel|Session)/.test(name) || (!name && /(^|\.)(session|db_session|sess|db\.session)$/i.test(field(callee, 'object')?.text ?? ''));
    if (/^(sqlalchemy|sqlmodel)\.(select|insert|update|delete)$/.test(name) || (/^(query|get)$/.test(attr) && sessionLike)) {
      const verb = (name.split('.').pop() || attr)!;
      const write = verb === 'insert' || verb === 'update' || verb === 'delete';
      for (const a of args.slice(0, verb === 'get' ? 1 : 4)) {
        const t = this.tableOfValue(this.value(a, ctx));
        if (t) this.tableEdge(fn, call, t.id, write ? 'writes' : 'reads', false, 'sqlalchemy-query', `${verb}(${clip(a.text, 30)})`);
      }
      return;
    }
    if (attr && sessionLike && SQLA_WRITE.has(attr)) {
      for (const a of args) {
        const t = this.tableOfValue(this.value(a, ctx));
        if (t) this.tableEdge(fn, call, t.id, 'writes', false, 'sqlalchemy-session', `session.${attr}(${clip(a.text, 30)})`);
      }
      return;
    }
    if (attr === 'execute' || attr === 'executemany' || attr === 'executescript' || attr === 'exec_driver_sql' || attr === 'raw') {
      const first = args[0] ?? null;
      const inner = first?.type === 'call' && /(^|\.)text$/.test(field(first, 'function')?.text ?? '') ? positional(first)[0] ?? null : first;
      if (inner && (inner.type === 'string' || inner.type === 'concatenated_string' || inner.type === 'identifier' || inner.type === 'binary_operator')) this.sqlText(fn, call, inner, `.${attr}()`);
      return;
    }
    // Model.objects.… (Django), Model.query.… (Flask-SQLAlchemy), instance.save()/delete().
    if (attr) {
      const chain = this.attrChain(callee);
      const qAt = chain.findIndex((c) => c.attr === 'objects' || c.attr === 'query' || c.attr === '_default_manager');
      if (qAt >= 0) {
        const owner = chain[qAt].obj;
        const t = this.tableOfValue(this.value(owner, ctx));
        if (t) {
          const ops = chain.slice(qAt + 1).map((c) => c.attr);
          const write = ops.some((o) => DJANGO_WRITE.has(o));
          this.tableEdge(fn, call, t.id, write ? 'writes' : 'reads', false, chain[qAt].attr === 'query' ? 'flask-sqlalchemy-query' : 'django-orm', `${owner.text}.${chain[qAt].attr}.${ops.join('.')}()`);
          return;
        }
      }
      if (attr === 'save' || attr === 'delete') {
        const recv = this.value(field(callee, 'object'), ctx);
        const t = recv?.k === 'inst' ? this.modelTable(recv.cls) : null;
        if (t) {
          this.tableEdge(fn, call, t.id, 'writes', false, 'orm-instance', `${clip(field(callee, 'object')?.text ?? '', 30)}.${attr}()`);
          return;
        }
      }
    }
    if (/^(django\.shortcuts\.get_object_or_404|django\.shortcuts\.get_list_or_404)$/.test(name)) {
      const t = this.tableOfValue(this.value(args[0] ?? null, ctx));
      if (t) this.tableEdge(fn, call, t.id, 'reads', false, 'django-orm', `${name.split('.').pop()}(${clip(args[0]?.text ?? '', 30)})`);
      return;
    }

    // HTTP clients.
    const http = /^(requests|httpx|aiohttp\.ClientSession\(\)|requests\.Session\(\)|requests\.sessions\.Session\(\)|httpx\.Client\(\)|httpx\.AsyncClient\(\)|urllib3\.PoolManager\(\))\.(get|post|put|patch|delete|head|options|request|stream)$/.exec(name);
    if (http) {
      const verb = http[2];
      const urlArg = verb === 'request' || (verb === 'stream' && args.length > 1) ? (args[1] ?? kw(call, 'url')) : (args[0] ?? kw(call, 'url'));
      const methodArg = verb === 'request' || verb === 'stream' ? this.str(args[0] ?? kw(call, 'method'), ctx)?.value.toUpperCase() ?? null : verb.toUpperCase();
      const base = this.clientBase(field(callee, 'object'), ctx);
      const u = this.str(urlArg ?? null, ctx);
      const url = u && base && !/^[a-z]+:\/\//i.test(u.value) ? { value: joinUrl(base.value, u.value), exact: u.exact && base.exact } : u;
      this.httpFact(fn, call, methodArg, url, `${http[1].replace(/\(\)/g, '')}.${verb}(…)`);
      this.catalog.use(http[1].split(/[.(]/)[0] === 'aiohttp' ? 'aiohttp' : http[1].split(/[.(]/)[0], 'http-client', at);
      return;
    }
    if (/^urllib\.request\.urlopen$/.test(name)) {
      const a0 = args[0] ?? null;
      const inner = a0?.type === 'call' && /Request$/.test(field(a0, 'function')?.text ?? '') ? positional(a0)[0] ?? null : a0;
      this.httpFact(fn, call, 'GET', this.str(inner, ctx), 'urllib.request.urlopen(…)');
      return;
    }

    // Messaging.
    if (/^(kafka\.KafkaProducer\(\)|aiokafka\.AIOKafkaProducer\(\))\.(send|send_and_wait)$/.test(name) || /^confluent_kafka\.Producer\(\)\.produce$/.test(name)) {
      const t = this.str(args[0] ?? kw(call, 'topic'), ctx);
      if (t) this.message(fn, call, this.catalog.topic(t.value, 'Kafka'), 'sends', t, 'kafka-producer', `${name.replace(/\(\)/g, '')}("${t.value}", …)`);
      this.catalog.use('Kafka client', 'messaging', at);
      return;
    }
    if (/^(kafka\.KafkaConsumer|aiokafka\.AIOKafkaConsumer)$/.test(name) || /^(kafka\.KafkaConsumer\(\)|confluent_kafka\.Consumer\(\)|aiokafka\.AIOKafkaConsumer\(\))\.subscribe$/.test(name)) {
      const topics = /subscribe$/.test(name) ? (args[0] && (args[0].type === 'list' || args[0].type === 'tuple') ? named(args[0]) : args.slice(0, 1)) : args;
      for (const tn of topics) {
        const t = this.str(tn, ctx);
        if (t) this.message(fn, call, this.catalog.topic(t.value, 'Kafka'), 'receives', t, 'kafka-consumer', `${name.replace(/\(\)/g, '')}("${t.value}")`);
      }
      this.catalog.use('Kafka client', 'messaging', at);
      return;
    }
    if (/^pika\..*\.basic_publish$/.test(name) || (attr === 'basic_publish' && kw(call, 'routing_key'))) {
      const ex = this.str(kw(call, 'exchange') ?? args[0] ?? null, ctx);
      const rk = this.str(kw(call, 'routing_key') ?? args[1] ?? null, ctx);
      if (ex?.value) this.message(fn, call, this.catalog.topic(ex.value, 'RabbitMQ exchange'), 'sends', ex, 'pika-publish', `basic_publish(exchange="${ex.value}", routing_key="${rk?.value ?? '…'}")`);
      else if (rk) this.message(fn, call, this.catalog.queue(rk.value, 'RabbitMQ'), 'sends', rk, 'pika-publish', `basic_publish(routing_key="${rk.value}")`);
      this.catalog.use('pika (RabbitMQ)', 'messaging', at);
      return;
    }
    if (/^pika\..*\.basic_consume$/.test(name) || (attr === 'basic_consume' && kw(call, 'queue'))) {
      const q = this.str(kw(call, 'queue') ?? args[0] ?? null, ctx);
      if (!q) return;
      const qid = this.catalog.queue(q.value, 'RabbitMQ');
      this.message(fn, call, qid, 'receives', q, 'pika-consume', `basic_consume(queue="${q.value}")`);
      const cb = this.value(kw(call, 'on_message_callback') ?? args[1] ?? null, ctx);
      if (cb?.k === 'fn') this.catalog.edge(cb.fn.id, qid, 'receives', at, q.exact ? 'exact' : 'inferred', 'pika-consume', `on_message_callback of basic_consume(queue="${q.value}")`);
      return;
    }
    if (/^(redis\.Redis\(\)|redis\.StrictRedis\(\)|redis\.from_url\(\)|redis\.asyncio\.Redis\(\)|redis\.asyncio\.from_url\(\))\.(\w+)$/.test(name)) {
      const op = name.split('.').pop()!;
      if (op === 'publish') {
        const t = this.str(args[0] ?? null, ctx);
        if (t) this.message(fn, call, this.catalog.topic(t.value, 'Redis pub/sub'), 'sends', t, 'redis-publish', `publish("${t.value}", …)`);
      } else if (/^(get|mget|hget|hgetall|exists|keys|scan|lrange|smembers|zrange|ttl|getex)$/.test(op) || /^(set|mset|setex|hset|delete|incr|decr|expire|lpush|rpush|sadd|zadd|hdel|setnx)$/.test(op)) {
        this.catalog.edge(fn.id, this.catalog.cache('redis', 'Redis'), /^(set|mset|setex|hset|delete|incr|decr|expire|lpush|rpush|sadd|zadd|hdel|setnx)$/.test(op) ? 'writes' : 'reads', at, 'exact', 'redis-client', `redis.${op}(…)`);
      }
      this.catalog.use('Redis client', 'cache', at);
      return;
    }
    if (attr === 'delay' || attr === 'apply_async' || attr === 's' || attr === 'si') {
      const t = this.value(field(callee, 'object'), ctx);
      if (t?.k === 'fn' && this.node(t.fn.id)?.detail?.framework === 'Celery') {
        this.a.edges.push({ fromId: fn.id, toId: t.fn.id, kind: 'calls', span: at, confidence: 'inferred', rule: 'celery-task', via: `${t.fn.label}.${attr}(…) runs on a Celery worker` });
        this.counts.messaging++;
      }
      return;
    }

    // Programs started from Python.
    if (/^(subprocess\.(run|call|check_call|check_output|Popen)|asyncio\.create_subprocess_exec|os\.system|os\.popen|os\.execvp?|os\.spawnlp?)$/.test(name)) {
      const a0 = args[0] ?? kw(call, 'args');
      let argv: string[] = [];
      if (a0 && (a0.type === 'list' || a0.type === 'tuple')) argv = named(a0).map((x) => this.str(x, ctx)?.value ?? (x.type === 'attribute' && x.text === 'sys.executable' ? 'python' : '{}'));
      else if (name === 'asyncio.create_subprocess_exec') argv = args.map((x) => this.str(x, ctx)?.value ?? '{}');
      else {
        const s = this.str(a0 ?? null, ctx);
        argv = s ? s.value.split(/\s+/).filter(Boolean) : [];
      }
      if (argv.some((x) => x !== '{}')) {
        this.counts.process++;
        this.catalog.link({ kind: 'process', fromId: fn.id, argv, span: at, via: `${name}(…)`, language: 'python' });
      }
      return;
    }

    // Auth, tracking and model services.
    if (/^(jwt\.encode|jwt\.decode|jose\.jwt\.encode|jose\.jwt\.decode|flask_jwt_extended\.create_access_token|flask_jwt_extended\.create_refresh_token|flask_jwt_extended\.decode_token)$/.test(name)) {
      this.catalog.edge(fn.id, this.catalog.auth('JWT', 'JSON Web Tokens signed and verified in code', 'JWT'), 'requests', at, 'exact', 'jwt-library', `${name}(…)`);
      this.catalog.use(name.startsWith('flask_jwt') ? 'Flask-JWT-Extended' : name.startsWith('jose') ? 'python-jose' : 'PyJWT', 'security', at);
      return;
    }
    if (/^passlib\.context\.CryptContext\(\)\.(hash|verify)$|^bcrypt\.(hashpw|checkpw)$|^werkzeug\.security\.(generate_password_hash|check_password_hash)$|^django\.contrib\.auth\.hashers\./.test(name)) {
      this.catalog.use(name.startsWith('passlib') ? 'passlib' : name.startsWith('bcrypt') ? 'bcrypt' : name.startsWith('werkzeug') ? 'Werkzeug security' : 'Django auth', 'security', at);
      return;
    }
    if (/^wandb\.(init|log|log_artifact|save)$/.test(name)) {
      this.catalog.edge(fn.id, this.catalog.service('Weights & Biases', 'Experiment tracking (wandb)', 'wandb'), 'sends', at, 'exact', 'experiment-tracking', `${name}(…)`);
      this.catalog.use('Weights & Biases', 'ml', at);
      return;
    }
    if (/^mlflow\.(start_run|log_metric|log_metrics|log_param|log_params|log_artifact|log_model|sklearn\.log_model|pytorch\.log_model|register_model)$/.test(name)) {
      this.catalog.edge(fn.id, this.catalog.service('MLflow', 'Experiment tracking and model registry (MLflow)', 'MLflow'), 'sends', at, 'exact', 'experiment-tracking', `${name}(…)`);
      this.catalog.use('MLflow', 'ml', at);
      return;
    }
    if (/^torch\.utils\.tensorboard\.SummaryWriter$|^tensorboardX\.SummaryWriter$/.test(name)) {
      const p = this.str(args[0] ?? kw(call, 'log_dir'), ctx);
      if (p) this.fileEdge(fn, call, p, 'writes', 'SummaryWriter(log_dir)');
      return;
    }
    for (const [re, label] of LLM) {
      if (!re.test(name)) continue;
      const model = this.str(kw(call, 'model') ?? null, ctx);
      this.catalog.edge(fn.id, this.catalog.service(label, `Large language model API (${label})`, 'LLM'), 'requests', at, 'exact', 'llm-client', `${name.replace(/\(\)/g, '')}(${model ? `model="${model.value}"` : '…'})`);
      this.catalog.use(label, 'ml', at);
      return;
    }
    if (/^boto3\.(client|resource)$/.test(name)) {
      const svc = this.str(args[0] ?? kw(call, 'service_name'), ctx);
      if (svc) this.catalog.edge(fn.id, this.catalog.service(`AWS ${svc.value}`, `Amazon Web Services ${svc.value}`, 'AWS'), 'requests', at, 'exact', 'aws-sdk', `boto3.${name.split('.').pop()}("${svc.value}")`);
      this.catalog.use('AWS SDK (boto3)', 'platform', at);
    }
  }

  private attrChain(callee: Node): { obj: Node; attr: string }[] {
    const out: { obj: Node; attr: string }[] = [];
    let cur: Node | null = callee;
    while (cur && (cur.type === 'attribute' || cur.type === 'call')) {
      if (cur.type === 'call') {
        cur = field(cur, 'function');
        continue;
      }
      const obj = field(cur, 'object');
      out.unshift({ obj: obj!, attr: field(cur, 'attribute')?.text ?? '' });
      cur = obj;
    }
    return out;
  }

  private clientBase(obj: Node | null, ctx: Ctx): Str | null {
    const o = obj ? this.origin(obj, ctx) : null;
    if (!o || o.node.type !== 'call') return null;
    const b = kw(o.node, 'base_url');
    return b ? this.str(b, { fn: this.a.moduleScope(o.mod), mod: o.mod }) : null;
  }

  private fileEdge(fn: Fn, call: Node, p: Str, kind: 'reads' | 'writes', via: string, guessed = false) {
    if (!p.value || p.value === '{}' || /^(-|\{\})$/.test(p.value)) return;
    if (/^[a-z][a-z0-9+.-]*:\/\//i.test(p.value)) return;
    this.counts.files++;
    const conf = p.exact && !guessed && !p.value.includes('{') ? 'exact' : 'inferred';
    const at = this.span(fn, call);
    const clean = p.value.replace(/^\.\//, '');
    const project = [clean, path.posix.normalize(path.posix.join(path.posix.dirname(fn.mod.path), clean))].find((x) => this.byId.has(`module:${x}`));
    if (project) {
      // A project script opened for exec() or as text is that module, not an outside file. The path is relative to
      // the working directory, so the match is a rule.
      let execd = false;
      for (let q: Node | null = call.parent; q && !execd; q = q.parent) if (q.type === 'call' && /^(exec|eval|compile)$/.test(field(q, 'function')?.text ?? '')) execd = true;
      this.catalog.edge(fn.id, `module:${project}`, execd ? 'executes' : kind, at, 'inferred', execd ? 'python-exec' : kind === 'reads' ? 'file-read' : 'file-write', via);
      return;
    }
    // A path whose base is unknown is only the same file within one script.
    const key = /\{\}/.test(p.value) ? `${fn.mod.path}#${p.value}` : p.value;
    const id = this.catalog.file(key, /\{\}/.test(p.value) ? `File whose folder is set at run time in ${fn.mod.path}` : undefined);
    this.catalog.edge(fn.id, id, kind, at, conf, kind === 'reads' ? 'file-read' : 'file-write', via);
    if (/\.(pt|pth|ckpt|safetensors|keras|onnx|gguf|tflite)$/i.test(p.value)) this.catalog.use('Model checkpoints', 'ml', at);
  }

  private tableEdge(fn: Fn, call: Node, id: string, kind: 'reads' | 'writes', exact: boolean, rule: string, via: string) {
    this.counts.queries++;
    this.pyTables.add(id);
    this.catalog.edge(fn.id, id, kind, this.span(fn, call), exact ? 'exact' : 'inferred', rule, via);
  }

  private sqlText(fn: Fn, call: Node, expr: Node | null, via: string) {
    const s = this.str(expr, this.ctx(fn));
    if (!s || !looksLikeSql(s.value)) return;
    for (const t of analyzeSql(s.value).tables) this.tableEdge(fn, call, this.catalog.table(t.name), t.write ? 'writes' : 'reads', s.exact, 'python-sql', `${via} "${t.verb} … ${t.name}"`);
  }

  private httpFact(fn: Fn, call: Node, method: string | null, url: Str | null, via: string) {
    if (!url || !url.value) {
      this.counts.httpUnknown++;
      return;
    }
    this.counts.http++;
    const norm = url.value.replace(/\{[^}]*\}/g, '{}');
    const value = /^([a-z][a-z0-9+.-]*:\/\/|\/|\{\})/i.test(norm) ? norm : `{}/${norm}`;
    this.catalog.link({ kind: 'http', fromId: fn.id, method, url: value, span: this.span(fn, call), via, confidence: url.exact ? 'exact' : 'inferred', language: 'python' });
  }

  private message(fn: Fn, call: Node, id: string, kind: 'sends' | 'receives', n: Str, rule: string, via: string) {
    this.counts.messaging++;
    this.catalog.edge(fn.id, id, kind, this.span(fn, call), n.exact ? 'exact' : 'inferred', rule, via);
  }

  private connection(fn: Fn, call: Node, name: string) {
    const ctx = this.ctx(fn);
    const args = positional(call);
    const at = this.span(fn, call);
    const known: Record<string, string> = { psycopg2: 'PostgreSQL', psycopg: 'PostgreSQL', asyncpg: 'PostgreSQL', pymysql: 'MySQL', mysql: 'MySQL', sqlite3: 'SQLite', pymongo: 'MongoDB', motor: 'MongoDB', redis: 'Redis' };
    const top = name.split('.')[0];
    const u = this.str(args[0] ?? kw(call, 'url') ?? kw(call, 'dsn') ?? kw(call, 'database') ?? kw(call, 'host') ?? null, ctx);
    if (top === 'redis') {
      this.catalog.edge(fn.id, this.catalog.cache('redis', 'Redis'), 'requests', at, 'exact', 'redis-client', `${name}(…)`);
      return;
    }
    const parsed = u ? parseDbUrl(u.value) : null;
    const tech = parsed?.technology ?? known[top] ?? (u ? null : null);
    if (!tech) {
      // The URL is computed at run time; a compose file with exactly one database says which one it is.
      const composeDbs = this.config.compose.filter((s) => s.resourceId?.startsWith('res:database:'));
      if (composeDbs.length === 1) {
        const id = composeDbs[0].resourceId!;
        this.databases.add(id);
        this.catalog.edge(fn.id, id, 'requests', at, 'inferred', 'db-connection', `${name}(…); the only database in ${composeDbs[0].span.path} is service ${composeDbs[0].name}`);
        return;
      }
      const id = this.catalog.database(`python/${fn.mod.path}`, 'SQL database', 'SQL', `Database opened with ${name}(); its URL is only known at run time`);
      this.databases.add(id);
      this.catalog.edge(fn.id, id, 'requests', at, 'inferred', 'db-connection', `${name}(…)`);
      return;
    }
    const dbName = parsed?.name ?? (top === 'sqlite3' ? (u?.value ?? null) : null);
    const id = this.config.databaseFor(tech, parsed?.host ?? null, dbName, path.posix.dirname(fn.mod.path));
    this.databases.add(id);
    this.catalog.edge(fn.id, id, 'requests', at, u?.exact ? 'exact' : 'inferred', 'db-connection', `${name}(…)`);
    this.catalog.use(tech, 'data', at);
  }

  // ----- Django -----

  private django() {
    const urlMods = [...this.a.mods.values()].filter((m) => m.globals.has('urlpatterns'));
    if (!urlMods.length) return;
    const scope = (m: Mod): Ctx => ({ fn: this.a.moduleScope(m), mod: m });
    const isInclude = (n: Node | null) => n?.type === 'call' && /(^|\.)include$/.test(field(n, 'function')?.text ?? '');
    /** The module an include("pkg.urls") or include(("pkg.urls", "ns")) names. */
    const includedModule = (target: Node | null, ctx: Ctx): Mod | null => {
      const first = target?.type === 'tuple' || target?.type === 'parenthesized_expression' ? (named(target)[0] ?? null) : target;
      const dotted = this.str(first, ctx)?.value;
      if (!dotted) return null;
      const file = `${dotted.replace(/\./g, '/')}.py`;
      const hit = [...this.a.mods.keys()].find((k) => k === file || k.endsWith(`/${file}`) || k === `${dotted.replace(/\./g, '/')}/__init__.py`);
      return hit ? this.a.mods.get(hit)! : null;
    };
    // A URLconf another one includes is not a root; the rest are served from "/".
    const included = new Set<string>();
    for (const m of urlMods) for (const c of m.root.descendantsOfType('call')) if (c && isInclude(c)) {
      const t = includedModule(positional(c)[0] ?? null, scope(m));
      if (t) included.add(t.path);
    }
    const routers = this.drfRouters();
    const seen = new Set<string>();
    const lists = (m: Mod): Node[] => {
      const out: Node[] = [];
      for (const b of m.globals.get('urlpatterns') ?? []) if (b.k === 'var') out.push(...b.values);
      for (const st of named(m.root)) {
        const aug = st.type === 'expression_statement' ? named(st)[0] : null;
        if (aug?.type === 'augmented_assignment' && field(aug, 'left')?.text === 'urlpatterns' && field(aug, 'right')) out.push(field(aug, 'right')!);
      }
      return out;
    };
    const walkValue = (v: Node, m: Mod, prefix: string, depth: number) => {
      if (depth > 10) return;
      if (v.type === 'list' || v.type === 'tuple') for (const el of named(v)) walkValue(el, m, prefix, depth + 1);
      else if (v.type === 'binary_operator') {
        for (const side of [field(v, 'left'), field(v, 'right')]) if (side) walkValue(side, m, prefix, depth + 1);
      } else if (v.type === 'call' && field(v, 'function')?.text.split('.').pop() === 'format_suffix_patterns' && positional(v)[0]) walkValue(positional(v)[0], m, prefix, depth + 1);
      else if (v.type === 'call') entry(v, m, prefix, depth);
      else if (v.type === 'attribute' && field(v, 'attribute')?.text === 'urls') drf(field(v, 'object'), m, prefix);
      else if (v.type === 'identifier') {
        const o = this.origin(v, scope(m));
        if (o) walkValue(o.node, o.mod, prefix, depth + 1);
      }
    };
    const drf = (routerExpr: Node | null, m: Mod, prefix: string) => {
      const reg = routers.get(this.origin(routerExpr, scope(m))?.node.startIndex ?? -1);
      for (const r of reg ?? []) this.viewSet(r.cls, joinUrl(prefix, r.prefix), r.span);
    };
    const entry = (call: Node, m: Mod, prefix: string, depth: number) => {
      const ctx = scope(m);
      const name = this.ext(field(call, 'function'), ctx) ?? field(call, 'function')?.text ?? '';
      if (!/(^|\.)(path|re_path|url)$/.test(name)) return;
      const args = positional(call);
      const raw = this.str(args[0] ?? kw(call, 'route') ?? null, ctx);
      const view = args[1] ?? kw(call, 'view');
      if (!raw || !view) return;
      const p = /re_path|url$/.test(name) ? raw.value.replace(/^\^/, '').replace(/\$$/, '').replace(/\(\?P<(\w+)>[^)]*\)/g, '{$1}').replace(/\\/g, '') : raw.value;
      const full = joinUrl(prefix, p);
      if (isInclude(view)) {
        const target = positional(view)[0] ?? null;
        const mod = includedModule(target, ctx);
        if (mod) return walkModule(mod, full, depth + 1);
        if (target) walkValue(target.type === 'tuple' ? (named(target)[0] ?? target) : target, m, full, depth + 1);
        return;
      }
      let target = view;
      if (target.type === 'call' && field(target, 'function')?.type === 'attribute' && field(field(target, 'function')!, 'attribute')?.text === 'as_view') target = field(field(target, 'function')!, 'object')!;
      const v = this.value(target, ctx);
      if (v?.k === 'fn') this.setRoute(v.fn, `ANY ${full}`, 'Django');
      else if (v?.k === 'cls') {
        let any = false;
        for (const verb of ['get', 'post', 'put', 'patch', 'delete', 'head']) {
          const mm = this.a.method(v.cls, verb).fn;
          if (mm && mm.cls === v.cls) {
            this.setRoute(mm, `${verb.toUpperCase()} ${full}`, 'Django', v.cls);
            any = true;
          }
        }
        if (!any) this.viewSet(v.cls, full, spanOf(m.path, call), true);
      }
    };
    const walkModule = (m: Mod, prefix: string, depth: number) => {
      const k = `${m.path}|${prefix}`;
      if (depth > 10 || seen.has(k)) return;
      seen.add(k);
      for (const v of lists(m)) walkValue(v, m, prefix, depth);
    };
    for (const m of urlMods) if (!included.has(m.path)) walkModule(m, '', 0);
    this.catalog.use('Django', 'web', spanOf(urlMods[0].path, urlMods[0].root));
  }

  /** `router.register(r'articles', ArticleViewSet)` registrations, keyed by the router's creation node. */
  private drfRouters(): Map<number, { prefix: string; cls: Cls; span: Span }[]> {
    const out = new Map<number, { prefix: string; cls: Cls; span: Span }[]>();
    for (const fn of this.fns) {
      for (const call of this.a.ownedCalls(fn)) {
        const callee = field(call, 'function');
        if (callee?.type !== 'attribute' || field(callee, 'attribute')?.text !== 'register') continue;
        const ctx = this.ctx(fn);
        const o = this.origin(field(callee, 'object'), ctx);
        if (!o || !/rest_framework\.routers\.(DefaultRouter|SimpleRouter)$/.test(this.ext(field(o.node, 'function'), { fn: this.a.moduleScope(o.mod), mod: o.mod }) ?? '')) continue;
        const args = positional(call);
        const p = this.str(args[0] ?? null, ctx);
        const v = this.value(args[1] ?? null, ctx);
        if (p && v?.k === 'cls') (out.get(o.node.startIndex) ?? out.set(o.node.startIndex, []).get(o.node.startIndex)!).push({ prefix: p.value.replace(/^\^/, ''), cls: v.cls, span: this.span(fn, call) });
      }
    }
    return out;
  }

  private viewSet(cls: Cls, base: string, _span: Span, plain = false) {
    const actions: [string, string, boolean][] = [['list', 'GET', false], ['create', 'POST', false], ['retrieve', 'GET', true], ['update', 'PUT', true], ['partial_update', 'PATCH', true], ['destroy', 'DELETE', true]];
    for (const [name, verb, detail] of actions) {
      const fn = this.a.method(cls, name).fn;
      if (fn) this.setRoute(fn, `${verb} ${detail ? joinUrl(base, '{pk}') : base}`, 'Django REST framework', cls);
    }
    for (const fn of cls.methods.values()) {
      const dec = this.decoratorsOf(fn).find((d) => /(^|\.)action\(/.test(d.text));
      if (!dec) continue;
      const call = named(dec).find((x) => x.type === 'call');
      const ctx: Ctx = { fn: this.a.moduleScope(cls.mod), mod: cls.mod };
      const detail = call ? kw(call, 'detail')?.text === 'True' : false;
      const urlPath = (call && this.str(kw(call, 'url_path'), ctx)?.value) ?? fn.label.split('.').pop()!;
      const methods = call && kw(call, 'methods') ? named(kw(call, 'methods')!).map((x) => this.str(x, ctx)?.value.toUpperCase()).filter(Boolean) : ['GET'];
      this.setRoute(fn, `${methods.join('|')} ${joinUrl(detail ? joinUrl(base, '{pk}') : base, urlPath)}`, 'Django REST framework', cls);
    }
    if (plain) {
      const mm = ['get', 'post', 'put', 'patch', 'delete'].map((v) => this.a.method(cls, v).fn).filter((x): x is Fn => !!x);
      for (const fn of mm) this.setRoute(fn, `${fn.label.split('.').pop()!.toUpperCase()} ${base}`, 'Django', cls);
    }
  }

  private setRoute(fn: Fn, route: string, framework: string, cls?: Cls) {
    const n = this.node(fn.id);
    if (!n || n.detail?.route) return;
    n.detail = { ...n.detail, route, role: 'route', framework, ...(n.detail?.description ? {} : { description: route }) };
    this.counts.routes++;
    if (cls) {
      const ctx: Ctx = { fn: this.a.moduleScope(cls.mod), mod: cls.mod };
      for (const e of this.a.mro(cls)) {
        if (e.k === 'ext' && /LoginRequiredMixin$|PermissionRequiredMixin$|UserPassesTestMixin$/.test(e.dotted ?? '')) this.addSecurity(fn.id, { rule: /Login/.test(e.dotted ?? '') ? 'login required' : 'permission required', source: `${cls.name}(${(e.dotted ?? '').split('.').pop()})`, span: spanOf(cls.mod.path, cls.node), confidence: 'exact' });
        if (e.k !== 'cls') continue;
        for (const attr of ['permission_classes', 'authentication_classes']) {
          const v = e.cls.attrValues.get(attr)?.[0];
          if (!v) continue;
          const names = named(v).map((x) => x.text.split('.').pop()).filter(Boolean);
          if (names.length) this.addSecurity(fn.id, { rule: `${attr === 'permission_classes' ? 'permissions' : 'authentication'}: ${names.join(', ')}`, source: `${e.cls.name}.${attr}`, span: spanOf(e.cls.mod.path, v), confidence: 'exact' });
        }
      }
      void ctx;
    }
  }

  private djangoSettings() {
    for (const m of this.a.mods.values()) {
      if (!/(^|\/)settings(\/[\w]+)?\.py$|(^|\/)settings\.py$/.test(m.path)) continue;
      const dbs = m.globals.get('DATABASES')?.find((b) => b.k === 'var' && b.values[0]?.type === 'dictionary');
      if (!dbs || dbs.k !== 'var') continue;
      const ctx: Ctx = { fn: this.a.moduleScope(m), mod: m };
      for (const pair of named(dbs.values[0])) {
        if (pair.type !== 'pair' || field(pair, 'value')?.type !== 'dictionary') continue;
        let engine: string | null = null;
        let name: string | null = null;
        let host: string | null = null;
        for (const kv of named(field(pair, 'value'))) {
          const k = this.str(field(kv, 'key'), ctx)?.value;
          const v = this.str(field(kv, 'value'), ctx)?.value ?? null;
          if (k === 'ENGINE') engine = v;
          if (k === 'NAME') name = v;
          if (k === 'HOST') host = v;
        }
        const tech = engine ? ({ postgresql: 'PostgreSQL', postgresql_psycopg2: 'PostgreSQL', mysql: 'MySQL', sqlite3: 'SQLite', oracle: 'Oracle' } as Record<string, string>)[engine.split('.').pop()!] ?? engine.split('.').pop()! : null;
        if (!tech) continue;
        const id = this.config.databaseFor(tech, host, name, path.posix.dirname(m.path));
        this.databases.add(id);
        this.catalog.edge(m.id, id, 'configures', spanOf(m.path, pair), 'exact', 'django-databases', `DATABASES[${field(pair, 'key')?.text}] ENGINE = "${engine}"`);
        this.catalog.use(tech, 'data', spanOf(m.path, pair));
      }
      const rf = m.globals.get('REST_FRAMEWORK')?.find((b) => b.k === 'var' && b.values[0]?.type === 'dictionary');
      if (rf?.k === 'var') {
        for (const pair of named(rf.values[0])) {
          const k = this.str(field(pair, 'key'), ctx)?.value ?? '';
          if (!/DEFAULT_(PERMISSION|AUTHENTICATION)_CLASSES/.test(k)) continue;
          const names = named(field(pair, 'value')).map((x) => this.str(x, ctx)?.value.split('.').pop()).filter(Boolean);
          if (names.length) this.notes.push(`Django REST framework default ${/PERMISSION/.test(k) ? 'permissions' : 'authentication'} (${m.path}): ${names.join(', ')}; they apply to every API view without its own setting.`);
          for (const nm of names) if (/JWT|Token|Session|Basic|OAuth/i.test(nm!)) this.catalog.edge(m.id, this.catalog.auth(nm!, `Django REST framework authentication ${nm}`, 'DRF'), 'configures', spanOf(m.path, pair), 'exact', 'drf-settings', k);
        }
      }
    }
  }

  private storedIn() {
    if (this.databases.size !== 1) return;
    const db = [...this.databases][0];
    for (const t of this.pyTables) this.catalog.edge(t, db, 'stored-in', null, 'inferred', 'python-database', 'the only database the Python code connects to');
  }
}

export type { Confidence };
