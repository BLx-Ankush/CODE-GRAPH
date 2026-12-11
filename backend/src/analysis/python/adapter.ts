import path from 'node:path';
import type { Confidence, DataFlow, Diagnostic, Evidence, FlowEdge, FlowKind, GraphEdge, GraphNode, Span } from '../../types.js';
import { shortHash } from '../../util.js';
import { isTestPath } from '../../project/paths.js';
import type { AdapterInput, AdapterOutput, LanguageAdapter } from '../adapter.js';
import { field, fields, named, parse, type Node, type Tree } from '../treesitter.js';
import { compileWithCPython } from './cpython.js';
import { ModuleIndex, type ModTarget } from './modules.js';
import { CELL_MARKER } from './notebook.js';
import { BUILTINS, STDLIB } from './stdlib.js';
import { PythonFrameworks } from './frameworks.js';

const MODULE_GLOBALS = new Set(['__name__', '__file__', '__doc__', '__spec__', '__loader__', '__package__', '__builtins__', '__cached__', '__path__', '__annotations__', '__all__']);
const DIST_TO_IMPORT: Record<string, string> = {
  'scikit-learn': 'sklearn', sklearn: 'sklearn', pillow: 'PIL', 'opencv-python': 'cv2', 'opencv-python-headless': 'cv2', 'opencv-contrib-python': 'cv2', pyyaml: 'yaml',
  beautifulsoup4: 'bs4', 'python-dateutil': 'dateutil', protobuf: 'google', 'tensorflow-gpu': 'tensorflow', 'tensorflow-cpu': 'tensorflow', 'pytorch-lightning': 'pytorch_lightning',
  'python-dotenv': 'dotenv', 'psycopg2-binary': 'psycopg2', mysqlclient: 'MySQLdb', pyjwt: 'jwt', 'faiss-cpu': 'faiss', 'faiss-gpu': 'faiss', attrs: 'attr', 'msgpack-python': 'msgpack',
  'google-cloud-storage': 'google', 'google-cloud-bigquery': 'google', 'google-generativeai': 'google', 'python-multipart': 'multipart', 'pymupdf': 'fitz', 'scikit-image': 'skimage',
};

type Rule = string;

export interface Mod {
  path: string;
  id: string;
  source: string;
  tree: Tree;
  root: Node;
  notebook: boolean;
  isInit: boolean;
  globals: Map<string, Binding[]>;
  stars: ({ kind: 'project'; target: ModTarget } | { kind: 'ext'; dotted: string })[];
  dynamic: boolean;
  all: Set<string> | null;
  fns: Fn[];
  classes: Cls[];
  imports: ImportRec[];
  cells: { n: number; start: number; end: number }[];
}

export interface Param {
  name: string;
  annotation: Node | null;
  kind: 'normal' | 'star' | 'kwstar';
}

export interface Fn {
  id: string;
  label: string;
  qual: string;
  mod: Mod;
  cls: Cls | null;
  parent: Fn | null;
  kind: 'def' | 'module' | 'cell';
  def: Node | null;
  outer: Node | null;
  stmts: Node[];
  params: Param[];
  locals: Map<string, Local>;
  declaredGlobal: Set<string>;
  isStatic: boolean;
  isClassMethod: boolean;
  returns: Node | null;
}

export interface Local {
  values: Node[];
  annotation: Node | null;
  fn?: Fn;
  cls?: Cls;
  imported?: Binding;
}

export interface Cls {
  name: string;
  qual: string;
  mod: Mod;
  node: Node;
  bases: Node[];
  methods: Map<string, Fn>;
  inner: Map<string, Cls>;
  attrValues: Map<string, Node[]>;
  attrNames: Set<string>;
  hasGetattr: boolean;
  scopeFn: Fn | null;
  mro?: MroEntry[];
}

export type MroEntry = { k: 'cls'; cls: Cls } | { k: 'ext'; dotted: string | null };

export type Binding =
  | { k: 'fn'; fn: Fn }
  | { k: 'cls'; cls: Cls }
  | { k: 'mod'; target: ModTarget }
  | { k: 'from'; target: ModTarget; name: string }
  | { k: 'ext'; dotted: string }
  | { k: 'var'; values: Node[]; annotation: Node | null };

export type Value =
  | { k: 'fn'; fn: Fn; bound: boolean; confidence: Confidence; rule: Rule }
  | { k: 'cls'; cls: Cls }
  | { k: 'inst'; cls: Cls; confidence: Confidence; rule: Rule }
  | { k: 'mod'; target: ModTarget }
  | { k: 'ext'; dotted: string }
  | { k: 'builtin'; name: string }
  | { k: 'multi'; values: Value[] };

interface ImportRec {
  node: Node;
  level: number;
  dotted: string;
  names: { name: string; node: Node }[] | null;
  star: boolean;
}

export interface Ctx {
  fn: Fn;
  mod: Mod;
}

const clip = (t: string, n = 80) => {
  const s = t.replace(/\s+/g, ' ').trim();
  return s.length > n ? s.slice(0, n - 1) + '…' : s;
};
export const spanOf = (p: string, n: Node): Span => ({ path: p, startLine: n.startPosition.row + 1, endLine: n.endPosition.row + 1, startColumn: n.startPosition.column + 1, endColumn: n.endPosition.column + 1 });
export const unwrap = (n: Node): Node => (n.type === 'decorated_definition' ? (field(n, 'definition') ?? n) : n);
const isDef = (n: Node) => {
  const u = unwrap(n);
  return u.type === 'function_definition' || u.type === 'class_definition';
};
const docstringOf = (block: Node | null): string | undefined => {
  const first = named(block).find((c) => c.type !== 'comment');
  if (first?.type !== 'expression_statement') return undefined;
  const s = named(first)[0];
  if (s?.type !== 'string') return undefined;
  const body = named(s).filter((c) => c.type === 'string_content').map((c) => c.text).join('').trim();
  const line = body.split('\n').find((l) => l.trim());
  return line ? clip(line, 160) : undefined;
};
const identifiersIn = (n: Node | null, out: string[] = []): string[] => {
  if (!n) return out;
  if (n.type === 'identifier') out.push(n.text);
  else if (n.type === 'attribute' || n.type === 'subscript') return out;
  else for (const c of named(n)) identifiersIn(c, out);
  return out;
};

export class PythonAnalysis {
  readonly mods = new Map<string, Mod>();
  readonly nodes: GraphNode[] = [];
  readonly edges: GraphEdge[] = [];
  readonly flowEdges: FlowEdge[] = [];
  readonly dataFlows: DataFlow[] = [];
  readonly diagnostics: Diagnostic[] = [];
  readonly notes: string[] = [];
  readonly reasons: string[] = [];
  private readonly nodeIds = new Set<string>();
  private readonly ranges = new Map<string, { id: string; start: number; end: number }[]>();
  private readonly symbolMemo = new Map<string, Value | null | 'missing'>();
  private readonly packages = new Map<string, string>();
  private readonly scoped = new Set<Fn>();
  readonly counts = { exact: 0, inferred: 0, external: 0, builtin: 0, dynamic: 0 };
  /** The project targets a Python newer than the tree-sitter grammar reads, so parse errors are not proof of a mistake. */
  private targetNewer = false;
  private unreadable = 0;
  index!: ModuleIndex;

  constructor(readonly input: AdapterInput) {}

  async run(): Promise<AdapterOutput> {
    const { sources, files } = this.input;
    const visible = sources.filter((f) => !isTestPath(f.path) && !/(^|\/)setup\.py$/.test(f.path));
    const hidden = sources.length - visible.length;
    this.index = new ModuleIndex(sources.map((f) => f.path).filter((p) => p.endsWith('.py') || p.endsWith('.pyw')), [...files.keys()]);
    let compile = await compileWithCPython(visible.map((f) => ({ path: f.path, content: f.content })));
    // An interpreter older than the project's target rejects syntax the project is allowed to use.
    const need = requiredPython(files);
    if (need && compile.ran && compile.version && olderThan(compile.version, need.min)) {
      compile = { ran: false, version: compile.version, errors: [], reason: `the CPython on PATH is ${compile.version}, older than the project's requires-python ${need.spec}` };
    }
    this.targetNewer = !!need && olderThan(GRAMMAR_PYTHON, need.min);
    let fw: PythonFrameworks | null = null;
    try {
      for (const f of visible) this.load(f.path, f.content);
      for (const m of this.mods.values()) this.collectModule(m);
      for (const m of this.mods.values()) for (const fn of m.fns) this.collectScope(fn);
      for (const m of this.mods.values()) this.emitModule(m);
      for (const m of this.mods.values()) {
        for (const fn of m.fns) this.emitFunction(fn);
        for (const c of m.classes) this.emitInheritance(c);
        this.emitImports(m);
        for (const fn of m.fns) this.emitCalls(fn);
      }
      this.syntaxFindings(compile.ran ? compile.errors : null);
      this.packageNotes();
      try {
        fw = new PythonFrameworks(this).run();
      } catch (e: any) {
        this.reasons.push(`The Python framework catalog stopped: ${String(e?.message ?? e).slice(0, 160)}; routes, tables, files and HTTP calls are not shown for Python.`);
      }
    } finally {
      for (const m of this.mods.values()) m.tree.delete();
    }
    if (hidden) this.notes.push(`${hidden} Python test or packaging file(s) are excluded from the map.`);
    if (this.unreadable) this.notes.push(`${this.unreadable} place(s) the parser could not read. The project targets a newer Python than the parser (${GRAMMAR_PYTHON}) and the local interpreter know, so they are not reported as errors.`);
    const nb = [...this.mods.values()].filter((m) => m.notebook).length;
    if (nb) this.notes.push(`${nb} Jupyter notebook(s) are mapped from their code cells; markdown is kept as comments and outputs are not analyzed.`);
    const c = this.counts;
    this.notes.push(`Python calls: ${c.exact} resolved exactly, ${c.inferred} inferred from types, annotations or framework conventions, ${c.external} into external libraries, ${c.builtin} to builtins, ${c.dynamic} not resolvable statically.`);
    const syntaxErrors = this.diagnostics.filter((d) => d.rule === 'syntax-error').length;
    if (fw) this.notes.push(...fw.notes);
    return {
      nodes: [...this.nodes, ...(fw?.catalog.nodes.values() ?? [])],
      edges: [...this.edges, ...(fw?.catalog.edges ?? [])],
      links: fw?.catalog.links ?? [],
      frameworks: fw?.catalog.frameworks() ?? [],
      flowEdges: this.flowEdges,
      dataFlows: this.dataFlows,
      diagnostics: this.diagnostics,
      compile: compile.ran
        ? { ran: true, tool: `CPython ${compile.version} compile`, status: syntaxErrors ? 'failed' : 'passed', detail: syntaxErrors ? `${syntaxErrors} syntax error(s)` : 'No syntax errors; names and types are checked by CodeGraph, not by a compiler' }
        : { ran: false, tool: 'tree-sitter Python parser', status: 'unchecked', detail: `parsed and resolved by CodeGraph; no Python compiler ran (${compile.reason})` },
      reasons: this.reasons,
      notes: this.notes,
    };
  }

  private load(p: string, content: string) {
    const tree = parse('python', content);
    const notebook = p.toLowerCase().endsWith('.ipynb');
    const lines = content.split('\n');
    const cells: Mod['cells'] = [];
    if (notebook) {
      lines.forEach((l, i) => {
        const m = CELL_MARKER.exec(l);
        if (m) {
          if (cells.length) cells[cells.length - 1].end = i;
          cells.push({ n: Number(m[1]), start: i + 1, end: lines.length });
        } else if (/^# %% \[markdown\]$/.test(l) && cells.length && cells[cells.length - 1].end === lines.length) cells[cells.length - 1].end = i;
      });
    }
    this.mods.set(p, {
      path: p,
      id: `module:${p}`,
      source: content,
      tree,
      root: tree.rootNode,
      notebook,
      isInit: /(^|\/)__init__\.py$/.test(p),
      globals: new Map(),
      stars: [],
      dynamic: /\b(globals|locals|vars)\(\)|\bexec\(|\[magic\] %run|get_ipython\(\)|sys\.modules\[/.test(content),
      all: null,
      fns: [],
      classes: [],
      imports: [],
      cells,
    });
  }

  private bind(map: Map<string, Binding[]>, name: string, b: Binding) {
    (map.get(name) ?? map.set(name, []).get(name)!).push(b);
  }

  private newFn(mod: Mod, init: Partial<Fn> & Pick<Fn, 'qual' | 'label' | 'kind'>): Fn {
    let id = `fn:${mod.path}#${init.qual}`;
    if (this.nodeIds.has(id) || mod.fns.some((f) => f.id === id)) id = `${id}@${init.def?.startIndex ?? mod.fns.length}`;
    const fn: Fn = { id, mod, cls: null, parent: null, def: null, outer: null, stmts: [], params: [], locals: new Map(), declaredGlobal: new Set(), isStatic: false, isClassMethod: false, returns: null, ...init };
    mod.fns.push(fn);
    return fn;
  }

  private defFn(mod: Mod, stmt: Node, qualPrefix: string, cls: Cls | null, parent: Fn | null): Fn {
    const def = unwrap(stmt);
    const name = field(def, 'name')?.text ?? '<lambda>';
    const decorators = stmt.type === 'decorated_definition' ? named(stmt).filter((d) => d.type === 'decorator').map((d) => d.text.replace(/^@\s*/, '')) : [];
    const fn = this.newFn(mod, { qual: `${qualPrefix}${name}`, label: `${qualPrefix}${name}`, kind: 'def', def, outer: stmt, cls, parent, stmts: named(field(def, 'body')), returns: field(def, 'return_type') });
    fn.isStatic = decorators.some((d) => d === 'staticmethod');
    fn.isClassMethod = decorators.some((d) => d === 'classmethod');
    for (const p of named(field(def, 'parameters'))) {
      if (p.type === 'identifier') fn.params.push({ name: p.text, annotation: null, kind: 'normal' });
      else if (p.type === 'typed_parameter') {
        const inner = named(p)[0];
        const kind = inner?.type === 'list_splat_pattern' ? 'star' : inner?.type === 'dictionary_splat_pattern' ? 'kwstar' : 'normal';
        const id = inner?.type === 'identifier' ? inner : named(inner)[0];
        if (id) fn.params.push({ name: id.text, annotation: field(p, 'type'), kind });
      } else if (p.type === 'default_parameter' || p.type === 'typed_default_parameter') {
        const n = field(p, 'name');
        if (n) fn.params.push({ name: n.text, annotation: field(p, 'type'), kind: 'normal' });
      } else if (p.type === 'list_splat_pattern' || p.type === 'dictionary_splat_pattern') {
        const id = named(p)[0];
        if (id) fn.params.push({ name: id.text, annotation: null, kind: p.type === 'list_splat_pattern' ? 'star' : 'kwstar' });
      }
    }
    return fn;
  }

  private classOf(mod: Mod, stmt: Node, qualPrefix: string, scopeFn: Fn | null): Cls {
    const node = unwrap(stmt);
    const name = field(node, 'name')?.text ?? '?';
    const cls: Cls = {
      name,
      qual: `${qualPrefix}${name}`,
      mod,
      node,
      bases: named(field(node, 'superclasses')).filter((b) => b.type !== 'keyword_argument'),
      methods: new Map(),
      inner: new Map(),
      attrValues: new Map(),
      attrNames: new Set(),
      hasGetattr: false,
      scopeFn,
    };
    mod.classes.push(cls);
    for (const s of named(field(node, 'body'))) {
      const u = unwrap(s);
      if (u.type === 'function_definition') {
        const fn = this.defFn(mod, s, `${cls.qual}.`, cls, scopeFn);
        const mname = field(u, 'name')?.text ?? '';
        cls.methods.set(mname, fn);
        if (mname === '__getattr__' || mname === '__getattribute__') cls.hasGetattr = true;
      } else if (u.type === 'class_definition') {
        const inner = this.classOf(mod, s, `${cls.qual}.`, scopeFn);
        cls.inner.set(inner.name, inner);
      } else if (u.type === 'expression_statement') {
        for (const a of named(u)) {
          if (a.type !== 'assignment') continue;
          for (const id of identifiersIn(field(a, 'left'))) cls.attrNames.add(id);
          const left = field(a, 'left');
          if (left?.type === 'identifier') {
            const right = field(a, 'right');
            const ann = field(a, 'type');
            (cls.attrValues.get(left.text) ?? cls.attrValues.set(left.text, []).get(left.text)!).push(...(right ? [right] : []), ...(ann ? [ann] : []));
          }
        }
      }
    }
    return cls;
  }

  private collectImport(mod: Mod, st: Node, into: Map<string, Binding[]>) {
    if (st.type === 'import_statement') {
      for (const n of fields(st, 'name')) {
        const aliased = n.type === 'aliased_import';
        const dotted = (aliased ? field(n, 'name') : n)?.text ?? '';
        const alias = aliased ? field(n, 'alias')?.text : undefined;
        mod.imports.push({ node: st, level: 0, dotted, names: null, star: false });
        const bindName = alias ?? dotted.split('.')[0];
        const bindDotted = alias ? dotted : dotted.split('.')[0];
        const t = this.index.absolute(bindDotted, mod.path)[0];
        this.bind(into, bindName, t ? { k: 'mod', target: t } : { k: 'ext', dotted: bindDotted });
      }
      return;
    }
    if (st.type !== 'import_from_statement') return;
    const mn = field(st, 'module_name');
    let level = 0;
    let dotted = mn?.text ?? '';
    if (mn?.type === 'relative_import') {
      level = (named(mn).find((c) => c.type === 'import_prefix')?.text ?? '.').length;
      dotted = named(mn).find((c) => c.type === 'dotted_name')?.text ?? '';
    }
    if (dotted === '__future__') return;
    const star = named(st).some((c) => c.type === 'wildcard_import');
    const names = fields(st, 'name').map((n) => ({ name: (n.type === 'aliased_import' ? field(n, 'name') : n)?.text ?? '', alias: n.type === 'aliased_import' ? field(n, 'alias')?.text : undefined, node: n }));
    mod.imports.push({ node: st, level, dotted, names: names.map((x) => ({ name: x.name, node: x.node })), star });
    const target = level ? this.index.relative(level, dotted, mod.path) : this.index.absolute(dotted, mod.path)[0] ?? null;
    if (star) mod.stars.push(target ? { kind: 'project', target } : { kind: 'ext', dotted });
    for (const x of names) {
      const bindName = x.alias ?? x.name.split('.')[0];
      if (target) this.bind(into, bindName, { k: 'from', target, name: x.name });
      else if (!level) this.bind(into, bindName, { k: 'ext', dotted: dotted ? `${dotted}.${x.name}` : x.name });
      else this.bind(into, bindName, { k: 'var', values: [], annotation: null });
    }
  }

  /** Module-level names: definitions, imports and assignments, including those inside if/try/with/for blocks. */
  private collectModule(mod: Mod) {
    const visit = (stmts: Node[]) => {
      for (const st of stmts) {
        const u = unwrap(st);
        if (u.type === 'function_definition') {
          const fn = this.defFn(mod, st, '', null, null);
          this.bind(mod.globals, field(u, 'name')?.text ?? '', { k: 'fn', fn });
        } else if (u.type === 'class_definition') {
          const cls = this.classOf(mod, st, '', null);
          this.bind(mod.globals, cls.name, { k: 'cls', cls });
        } else if (st.type === 'import_statement' || st.type === 'import_from_statement') this.collectImport(mod, st, mod.globals);
        else if (st.type === 'expression_statement') this.collectAssignments(st, (name, value, ann) => this.bind(mod.globals, name, { k: 'var', values: value ? [value] : [], annotation: ann }));
        else if (['if_statement', 'for_statement', 'while_statement', 'try_statement', 'with_statement', 'match_statement'].includes(st.type)) {
          for (const name of this.compoundTargets(st)) this.bind(mod.globals, name, { k: 'var', values: [], annotation: null });
          visit(this.innerBlocks(st));
        }
      }
    };
    visit(named(mod.root));
    for (const n of mod.root.descendantsOfType('named_expression')) {
      const name = field(n, 'name')?.text;
      if (name && !mod.globals.has(name)) this.bind(mod.globals, name, { k: 'var', values: [], annotation: null });
    }
    const all = mod.globals.get('__all__')?.find((b) => b.k === 'var' && b.values[0]?.type === 'list');
    if (all && all.k === 'var') mod.all = new Set(named(all.values[0]).filter((s) => s.type === 'string').map((s) => named(s).filter((c) => c.type === 'string_content').map((c) => c.text).join('')));
    if (mod.globals.get('__getattr__')?.some((b) => b.k === 'fn')) mod.dynamic = true;
    this.moduleCode(mod);
  }

  private collectAssignments(stmt: Node, add: (name: string, value: Node | null, annotation: Node | null) => void) {
    for (const a of named(stmt)) {
      if (a.type === 'assignment') {
        const left = field(a, 'left');
        if (left?.type === 'identifier') add(left.text, field(a, 'right'), field(a, 'type'));
        else for (const id of identifiersIn(left)) add(id, null, null);
        let right = field(a, 'right');
        while (right?.type === 'assignment') {
          const l = field(right, 'left');
          if (l?.type === 'identifier') add(l.text, field(right, 'right'), null);
          right = field(right, 'right');
        }
      } else if (a.type === 'augmented_assignment') for (const id of identifiersIn(field(a, 'left'))) add(id, null, null);
    }
  }

  private compoundTargets(st: Node): string[] {
    const out: string[] = [];
    if (st.type === 'for_statement') identifiersIn(field(st, 'left'), out);
    if (st.type === 'with_statement') for (const t of st.descendantsOfType('as_pattern_target')) if (t?.parent?.parent?.type === 'with_item') identifiersIn(t, out);
    if (st.type === 'try_statement') for (const ex of named(st).filter((c) => c.type === 'except_clause' || c.type === 'except_group_clause')) for (const t of ex.descendantsOfType('as_pattern_target')) identifiersIn(t, out);
    return out;
  }

  private innerBlocks(st: Node): Node[] {
    const out: Node[] = [];
    const take = (b: Node | null) => b && out.push(...named(b));
    take(field(st, 'consequence'));
    take(field(st, 'body'));
    for (const alt of fields(st, 'alternative')) {
      if (alt.type === 'elif_clause') take(field(alt, 'consequence'));
      else if (alt.type === 'else_clause') take(field(alt, 'body'));
      else if (alt.type === 'case_clause') take(field(alt, 'consequence'));
    }
    if (st.type === 'match_statement') for (const c of named(field(st, 'body'))) if (c.type === 'case_clause') take(field(c, 'consequence'));
    for (const c of named(st)) {
      if (c.type === 'except_clause' || c.type === 'except_group_clause' || c.type === 'finally_clause') take(named(c).find((x) => x.type === 'block') ?? null);
      if (c.type === 'else_clause') take(field(c, 'body'));
    }
    return out;
  }

  private moduleCode(mod: Mod) {
    const top = named(mod.root).filter((s) => s.type !== 'comment' && !isDef(s) && s.type !== 'future_import_statement' && !(s.type === 'import_from_statement' && field(s, 'module_name')?.text === '__future__'));
    const docIdx = top.findIndex((s) => s.type === 'expression_statement' && named(s)[0]?.type === 'string');
    const code = top.filter((s, i) => !(i === docIdx && i === 0));
    if (mod.notebook) {
      for (const cell of mod.cells) {
        const stmts = code.filter((s) => s.startPosition.row + 1 >= cell.start && s.startPosition.row + 1 <= cell.end);
        const defs = named(mod.root).filter((s) => isDef(s) && s.startPosition.row + 1 >= cell.start && s.startPosition.row + 1 <= cell.end);
        if (!stmts.length && !defs.length) continue;
        this.newFn(mod, { qual: `cell ${cell.n}`, label: `Cell ${cell.n}`, kind: 'cell', stmts: [...stmts, ...defs].sort((a, b) => a.startIndex - b.startIndex) });
      }
      return;
    }
    const executable = code.filter((s) => s.type !== 'import_statement' && s.type !== 'import_from_statement');
    const acts = executable.some((s) => s.type !== 'expression_statement' || s.descendantsOfType('call').length > 0);
    if (!acts) return;
    const main = executable.some((s) => s.type === 'if_statement' && /__name__\s*==\s*['"]__main__['"]|['"]__main__['"]\s*==\s*__name__/.test(field(s, 'condition')?.text ?? ''));
    this.newFn(mod, { qual: '<module>', label: main ? '__main__' : '<module code>', kind: 'module', stmts: executable });
  }

  private collectScope(fn: Fn) {
    if (fn.kind !== 'def' || this.scoped.has(fn)) return;
    this.scoped.add(fn);
    const add = (name: string, value: Node | null, ann: Node | null) => {
      const l = fn.locals.get(name) ?? fn.locals.set(name, { values: [], annotation: null }).get(name)!;
      if (value) l.values.push(value);
      if (ann) l.annotation = ann;
    };
    const visit = (n: Node) => {
      for (const c of named(n)) {
        const u = unwrap(c);
        if (u.type === 'function_definition') {
          const inner = this.defFn(fn.mod, c, `${fn.qual}.`, null, fn);
          const name = field(u, 'name')?.text ?? '';
          fn.locals.set(name, { values: [], annotation: null, fn: inner });
          this.collectScope(inner);
          continue;
        }
        if (u.type === 'class_definition') {
          const cls = this.classOf(fn.mod, c, `${fn.qual}.`, fn);
          fn.locals.set(cls.name, { values: [], annotation: null, cls });
          for (const m of cls.methods.values()) this.collectScope(m);
          continue;
        }
        if (c.type === 'lambda') {
          for (const id of identifiersIn(field(c, 'parameters'))) add(id, null, null);
          visit(c);
          continue;
        }
        switch (c.type) {
          case 'import_statement':
          case 'import_from_statement': {
            const tmp = new Map<string, Binding[]>();
            this.collectImport(fn.mod, c, tmp);
            for (const [name, bs] of tmp) fn.locals.set(name, { values: [], annotation: null, imported: bs[0] });
            break;
          }
          case 'global_statement':
            for (const id of named(c)) {
              fn.declaredGlobal.add(id.text);
              if (!fn.mod.globals.has(id.text)) this.bind(fn.mod.globals, id.text, { k: 'var', values: [], annotation: null });
            }
            break;
          case 'nonlocal_statement':
            break;
          case 'expression_statement':
            this.collectAssignments(c, (name, value, ann) => !fn.declaredGlobal.has(name) && add(name, value, ann));
            this.selfAttributes(fn, c);
            break;
          case 'for_statement':
          case 'for_in_clause':
            for (const id of identifiersIn(field(c, 'left'))) add(id, null, null);
            break;
          case 'as_pattern_target':
            for (const id of identifiersIn(c)) add(id, null, null);
            break;
          case 'named_expression': {
            const name = field(c, 'name')?.text;
            if (name) add(name, field(c, 'value'), null);
            break;
          }
          case 'case_pattern':
            for (const id of identifiersIn(c)) add(id, null, null);
            break;
        }
        visit(c);
      }
    };
    visit(field(fn.def, 'body') ?? fn.def!);
  }

  private selfAttributes(fn: Fn, stmt: Node) {
    const cls = fn.cls ?? this.enclosingMethod(fn)?.cls ?? null;
    const selfName = this.selfParam(fn);
    if (!cls || !selfName) return;
    for (const a of named(stmt)) {
      if (a.type !== 'assignment' && a.type !== 'augmented_assignment') continue;
      const left = field(a, 'left');
      const targets = left?.type === 'pattern_list' || left?.type === 'tuple_pattern' ? named(left) : left ? [left] : [];
      for (const t of targets) {
        if (t.type !== 'attribute' || field(t, 'object')?.text !== selfName) continue;
        const name = field(t, 'attribute')?.text;
        if (!name) continue;
        cls.attrNames.add(name);
        const right = targets.length === 1 && a.type === 'assignment' ? field(a, 'right') : null;
        const ann = field(a, 'type');
        if (right || ann) (cls.attrValues.get(name) ?? cls.attrValues.set(name, []).get(name)!).push(...(ann ? [ann] : []), ...(right ? [right] : []));
      }
    }
  }

  private enclosingMethod(fn: Fn): Fn | null {
    let f: Fn | null = fn;
    while (f && !f.cls) f = f.parent;
    return f;
  }

  private selfParam(fn: Fn): string | null {
    const m = fn.cls ? fn : null;
    if (!m || m.isStatic || m.isClassMethod) return null;
    return m.params[0]?.name ?? null;
  }

  // ----- static evaluation -----

  private bindingValue(b: Binding, mod: Mod, depth: number): Value | null {
    switch (b.k) {
      case 'fn':
        return { k: 'fn', fn: b.fn, bound: false, confidence: 'exact', rule: 'python-name' };
      case 'cls':
        return { k: 'cls', cls: b.cls };
      case 'mod':
        return { k: 'mod', target: b.target };
      case 'ext':
        return { k: 'ext', dotted: b.dotted };
      case 'from': {
        const v = this.symbol(b.target, b.name, depth + 1);
        return v === 'missing' ? null : v;
      }
      case 'var':
        return this.inferValues(b.values, b.annotation, { fn: this.moduleScope(mod), mod }, depth + 1);
    }
  }

  moduleScope(mod: Mod): Fn {
    return mod.fns.find((f) => f.kind !== 'def') ?? ({ id: mod.id, label: '', qual: '', mod, cls: null, parent: null, kind: 'module', def: null, outer: null, stmts: [], params: [], locals: new Map(), declaredGlobal: new Set(), isStatic: false, isClassMethod: false, returns: null } satisfies Fn);
  }

  private globalValue(mod: Mod, name: string, depth: number): { found: boolean; value: Value | null } {
    const bs = mod.globals.get(name);
    if (bs?.length) {
      const values = bs.map((b) => this.bindingValue(b, mod, depth)).filter((v): v is Value => !!v);
      const distinct = values.filter((v, i) => values.findIndex((w) => this.sameValue(v, w)) === i);
      if (distinct.length > 1 && distinct.every((v) => v.k === 'fn' || v.k === 'cls')) return { found: true, value: { k: 'multi', values: distinct } };
      return { found: true, value: distinct[0] ?? null };
    }
    for (const s of mod.stars) {
      if (s.kind === 'ext') return { found: true, value: null };
      const v = this.symbol(s.target, name, depth + 1);
      if (v !== 'missing') return { found: true, value: v };
    }
    if (MODULE_GLOBALS.has(name)) return { found: true, value: null };
    if (BUILTINS.has(name)) return { found: true, value: { k: 'builtin', name } };
    return { found: false, value: null };
  }

  private sameValue(a: Value, b: Value): boolean {
    if (a.k !== b.k) return false;
    switch (a.k) {
      case 'fn':
        return a.fn === (b as typeof a).fn;
      case 'cls':
        return a.cls === (b as typeof a).cls;
      case 'inst':
        return a.cls === (b as typeof a).cls;
      case 'mod': {
        const t = (b as typeof a).target;
        return a.target.kind === 'file' ? t.kind === 'file' && t.path === a.target.path : t.kind === 'ns' && t.dir === a.target.dir;
      }
      case 'ext':
        return a.dotted === (b as typeof a).dotted;
      case 'builtin':
        return a.name === (b as typeof a).name;
      case 'multi':
        return false;
    }
  }

  /** What `name` is at a point inside `fn`: local, enclosing function, module, star import or builtin. */
  lookup(name: string, ctx: Ctx, depth = 0): { found: boolean; value: Value | null } {
    for (let f: Fn | null = ctx.fn; f; f = f.parent) {
      if (f.kind !== 'def') break;
      if (f.declaredGlobal.has(name)) break;
      const p = f.params.find((x) => x.name === name);
      if (p) {
        if (f.cls && !f.isStatic && f.params[0] === p) return { found: true, value: f.isClassMethod ? { k: 'cls', cls: f.cls } : { k: 'inst', cls: f.cls, confidence: 'exact', rule: 'python-self' } };
        if (p.annotation) {
          const cls = this.classFromType(p.annotation, { fn: f, mod: f.mod }, depth + 1);
          return { found: true, value: cls ? { k: 'inst', cls, confidence: 'inferred', rule: 'python-annotation' } : null };
        }
        return { found: true, value: null };
      }
      const l = f.locals.get(name);
      if (l) {
        if (l.fn) return { found: true, value: { k: 'fn', fn: l.fn, bound: false, confidence: 'exact', rule: 'python-name' } };
        if (l.cls) return { found: true, value: { k: 'cls', cls: l.cls } };
        if (l.imported) return { found: true, value: this.bindingValue(l.imported, f.mod, depth + 1) };
        return { found: true, value: this.inferValues(l.values, l.annotation, { fn: f, mod: f.mod }, depth + 1) };
      }
    }
    return this.globalValue(ctx.mod, name, depth);
  }

  symbol(target: ModTarget, name: string, depth: number): Value | null | 'missing' {
    if (depth > 24) return null;
    const key = `${target.kind === 'file' ? target.path : `ns:${target.dir}`}|${name}`;
    if (this.symbolMemo.has(key)) return this.symbolMemo.get(key)!;
    this.symbolMemo.set(key, null);
    let out: Value | null | 'missing' = 'missing';
    const head = name.split('.')[0];
    const child = this.index.child(target, head);
    if (target.kind === 'file') {
      const mod = this.mods.get(target.path);
      if (!mod) out = this.index.has(target.path) ? null : 'missing';
      else {
        const g = this.globalValue(mod, head, depth);
        if (g.found) out = g.value;
        else if (child) out = { k: 'mod', target: child };
        else if (mod.dynamic) out = null;
      }
    } else if (child) out = { k: 'mod', target: child };
    if (out && out !== 'missing' && name.includes('.')) {
      const rest = name.slice(head.length + 1);
      out = out.k === 'mod' ? this.symbol(out.target, rest, depth + 1) : null;
    }
    this.symbolMemo.set(key, out);
    return out;
  }

  inferValues(values: Node[], annotation: Node | null, ctx: Ctx, depth: number): Value | null {
    if (depth > 24) return null;
    if (annotation) {
      const cls = this.classFromType(annotation, ctx, depth + 1);
      if (cls) return { k: 'inst', cls, confidence: 'inferred', rule: 'python-annotation' };
    }
    let found: Value | null = null;
    for (const v of values) {
      const typed = v.type === 'type' ? this.classFromType(v, ctx, depth + 1) : null;
      const x: Value | null = typed ? { k: 'inst', cls: typed, confidence: 'inferred', rule: 'python-annotation' } : this.valueOf(v, ctx, depth + 1);
      if (!x) return null;
      const asInst: Value | null = x.k === 'inst' ? { ...x, confidence: 'inferred', rule: 'python-assignment' } : x.k === 'fn' || x.k === 'cls' || x.k === 'mod' || x.k === 'ext' ? x : null;
      if (!asInst) return null;
      if (found && !this.sameValue(found, asInst) && !(found.k === 'inst' && asInst.k === 'inst' && found.cls === asInst.cls)) return null;
      found ??= asInst;
    }
    return found;
  }

  private classFromType(t: Node, ctx: Ctx, depth: number): Cls | null {
    if (depth > 24) return null;
    if (t.type === 'type' || t.type === 'type_parameter') {
      const c = named(t)[0];
      return c ? this.classFromType(c, ctx, depth + 1) : null;
    }
    if (t.type === 'string') {
      const text = named(t).filter((c) => c.type === 'string_content').map((c) => c.text).join('');
      if (!/^[A-Za-z_][\w.]*$/.test(text)) return null;
      const [head, ...rest] = text.split('.');
      let v = this.lookup(head, ctx, depth + 1).value;
      for (const r of rest) v = v ? this.member(v, r, ctx, depth + 1) : null;
      return v?.k === 'cls' ? v.cls : null;
    }
    if (t.type === 'generic_type' || t.type === 'subscript') {
      const head = named(t)[0]?.text ?? '';
      const arg = named(t)[1];
      return /(^|\.)(Optional|Annotated|Type|Final|ClassVar)$/.test(head) && arg ? this.classFromType(arg, ctx, depth + 1) : null;
    }
    if (t.type === 'binary_operator') {
      for (const side of [field(t, 'left'), field(t, 'right')]) {
        if (!side || side.text === 'None') continue;
        const c = this.classFromType(side, ctx, depth + 1);
        if (c) return c;
      }
      return null;
    }
    const v = this.valueOf(t, ctx, depth + 1);
    return v?.k === 'cls' ? v.cls : null;
  }

  valueOf(expr: Node, ctx: Ctx, depth = 0): Value | null {
    if (depth > 24) return null;
    switch (expr.type) {
      case 'identifier':
        return this.lookup(expr.text, ctx, depth).value;
      case 'parenthesized_expression':
        return named(expr)[0] ? this.valueOf(named(expr)[0], ctx, depth + 1) : null;
      case 'conditional_expression':
      case 'boolean_operator': {
        const [a, b] = expr.type === 'conditional_expression' ? [named(expr)[0], named(expr)[2]] : [field(expr, 'left'), field(expr, 'right')];
        const va = a ? this.valueOf(a, ctx, depth + 1) : null;
        const vb = b ? this.valueOf(b, ctx, depth + 1) : null;
        if (va && vb && !this.sameValue(va, vb)) return null;
        const v = va ?? vb;
        return v?.k === 'inst' ? { ...v, confidence: 'inferred', rule: 'python-branch-value' } : v;
      }
      case 'attribute': {
        const obj = field(expr, 'object');
        const attr = field(expr, 'attribute')?.text;
        if (!obj || !attr) return null;
        const base = this.valueOf(obj, ctx, depth + 1);
        return base ? this.member(base, attr, ctx, depth + 1) : null;
      }
      case 'call': {
        const callee = field(expr, 'function');
        if (!callee) return null;
        const v = this.valueOf(callee, ctx, depth + 1);
        if (v?.k === 'cls') return { k: 'inst', cls: v.cls, confidence: 'exact', rule: 'python-constructor' };
        if (v?.k === 'fn' && v.fn.returns) {
          const cls = this.classFromType(v.fn.returns, { fn: v.fn, mod: v.fn.mod }, depth + 1);
          return cls ? { k: 'inst', cls, confidence: 'inferred', rule: 'python-return-annotation' } : null;
        }
        if (v?.k === 'ext') return { k: 'ext', dotted: `${v.dotted}()` };
        return null;
      }
      default:
        return null;
    }
  }

  mro(cls: Cls, depth = 0): MroEntry[] {
    if (cls.mro) return cls.mro;
    cls.mro = [{ k: 'cls', cls }];
    if (depth > 24) return cls.mro;
    const ctx: Ctx = { fn: cls.scopeFn ?? this.moduleScope(cls.mod), mod: cls.mod };
    const bases: MroEntry[] = cls.bases
      .filter((b) => b.text !== 'object')
      .map((b) => {
        const v = this.valueOf(b, ctx, depth + 1);
        return v?.k === 'cls' ? { k: 'cls' as const, cls: v.cls } : { k: 'ext' as const, dotted: v?.k === 'ext' ? v.dotted : null };
      });
    const seqs = bases.map((b) => (b.k === 'cls' ? [...this.mro(b.cls, depth + 1)] : [b])).concat([[...bases]]);
    const out: MroEntry[] = [{ k: 'cls', cls }];
    const same = (a: MroEntry, b: MroEntry) => (a.k === 'cls' && b.k === 'cls' ? a.cls === b.cls : a === b);
    while (seqs.some((s) => s.length)) {
      const head = seqs.map((s) => s[0]).find((h) => h && !seqs.some((s) => s.slice(1).some((x) => same(x, h))));
      if (!head) {
        for (const s of seqs) for (const x of s) if (!out.some((o) => same(o, x))) out.push(x);
        break;
      }
      out.push(head);
      for (const s of seqs) if (s[0] && same(s[0], head)) s.shift();
    }
    cls.mro = out;
    return out;
  }

  /** A method found through the class's MRO; an external base before it makes the result inferred. */
  method(cls: Cls, name: string, skipSelf = false): { fn: Fn | null; external: boolean; afterExternal: boolean } {
    let external = false;
    for (const e of this.mro(cls).slice(skipSelf ? 1 : 0)) {
      if (e.k === 'ext') {
        external = true;
        continue;
      }
      const fn = e.cls.methods.get(name);
      if (fn) return { fn, external, afterExternal: external };
    }
    return { fn: null, external, afterExternal: false };
  }

  private externalBase(cls: Cls, suffix: RegExp): boolean {
    return this.mro(cls).some((e) => e.k === 'ext' && !!e.dotted && suffix.test(e.dotted));
  }

  private member(base: Value, attr: string, ctx: Ctx, depth: number): Value | null {
    switch (base.k) {
      case 'mod': {
        const v = this.symbol(base.target, attr, depth + 1);
        return v === 'missing' ? null : v;
      }
      case 'ext':
        return { k: 'ext', dotted: `${base.dotted}.${attr}` };
      case 'cls': {
        const m = this.method(base.cls, attr);
        if (m.fn) return { k: 'fn', fn: m.fn, bound: m.fn.isClassMethod, confidence: m.afterExternal ? 'inferred' : 'exact', rule: m.afterExternal ? 'python-mro-after-external' : 'python-class-attribute' };
        const inner = base.cls.inner.get(attr);
        return inner ? { k: 'cls', cls: inner } : null;
      }
      case 'inst': {
        const m = this.method(base.cls, attr);
        if (m.fn) {
          const confidence: Confidence = base.confidence === 'exact' && !m.afterExternal ? 'exact' : 'inferred';
          return { k: 'fn', fn: m.fn, bound: !m.fn.isStatic, confidence, rule: confidence === 'exact' ? 'python-method' : m.afterExternal ? 'python-mro-after-external' : base.rule };
        }
        for (const e of this.mro(base.cls)) {
          if (e.k !== 'cls') continue;
          const vals = e.cls.attrValues.get(attr);
          if (vals?.length) {
            const v = this.inferValues(vals, null, { fn: this.moduleScope(e.cls.mod), mod: e.cls.mod }, depth + 1);
            if (v?.k === 'inst') return { ...v, confidence: 'inferred', rule: 'python-attribute-type' };
            return v;
          }
        }
        return null;
      }
      default:
        return null;
    }
  }

  // ----- graph emission -----

  private addNode(n: GraphNode, mod: Mod, at: Node | null) {
    this.nodes.push(n);
    this.nodeIds.add(n.id);
    if (at) (this.ranges.get(mod.path) ?? this.ranges.set(mod.path, []).get(mod.path)!).push({ id: n.id, start: at.startIndex, end: at.endIndex });
  }

  private emitModule(m: Mod) {
    const base = path.posix.basename(m.path).replace(/\.(pyw?|ipynb)$/i, '');
    const label = this.input.groups.moduleLabel(m.path) ?? (base === '__init__' ? path.posix.basename(path.posix.dirname(m.path)) || base : base);
    const lines = m.source.split('\n').length;
    this.addNode(
      {
        id: m.id,
        kind: 'module',
        label,
        parentId: this.input.groups.featureFor(m.path),
        span: { path: m.path, startLine: 1, endLine: lines },
        detail: { path: m.path, language: 'python', role: m.notebook ? 'notebook' : m.isInit ? 'package' : 'module', ...this.describe(this.input.groups.moduleDescription(m.path), docstringOf(m.root)), contentHash: shortHash(m.source) },
      },
      m,
      m.root,
    );
  }

  private describe(manifest: string | undefined, docstring: string | undefined): { description?: string; descriptionSource?: 'manifest' | 'docstring' } {
    if (manifest) return { description: manifest, descriptionSource: 'manifest' };
    return docstring ? { description: docstring, descriptionSource: 'docstring' } : {};
  }

  private exported(fn: Fn): boolean {
    const top = fn.cls ? fn.cls.qual.split('.')[0] : fn.qual.split('.')[0];
    if (fn.parent || fn.kind !== 'def') return false;
    if (fn.mod.all) return fn.mod.all.has(top);
    const name = fn.qual.split('.').pop() ?? '';
    return !top.startsWith('_') && (!name.startsWith('_') || name === '__init__' || name === '__call__');
  }

  private emitFunction(fn: Fn) {
    const m = fn.mod;
    const role = fn.kind === 'cell' ? 'cell' : fn.kind === 'module' ? (fn.label === '__main__' ? 'entry' : 'module-code') : fn.cls ? 'method' : fn.parent ? 'nested-function' : 'function';
    let span: Span;
    let signature: string;
    let at: Node | null = fn.outer;
    if (fn.kind === 'def' && fn.def && fn.outer) {
      span = spanOf(m.path, fn.outer);
      const body = field(fn.def, 'body');
      signature = clip(m.source.slice(fn.def.startIndex, body ? body.startIndex : fn.def.endIndex).replace(/:\s*$/, ''), 160);
    } else if (fn.kind === 'cell') {
      const cell = m.cells.find((c) => `cell ${c.n}` === fn.qual)!;
      span = { path: m.path, startLine: cell.start, endLine: Math.max(cell.start, cell.end) };
      signature = `Cell ${cell.n} of ${path.posix.basename(m.path)}`;
      at = null;
      const lineStarts = this.lineStarts(m);
      (this.ranges.get(m.path) ?? this.ranges.set(m.path, []).get(m.path)!).push({ id: fn.id, start: lineStarts[cell.start - 1] ?? 0, end: lineStarts[cell.end] ?? m.source.length });
    } else {
      const first = fn.stmts[0];
      const last = fn.stmts[fn.stmts.length - 1];
      span = { path: m.path, startLine: first.startPosition.row + 1, endLine: last.endPosition.row + 1 };
      signature = fn.label === '__main__' ? 'if __name__ == "__main__"' : 'code that runs when the module is imported or executed';
      at = null;
    }
    this.addNode(
      {
        id: fn.id,
        kind: 'function',
        label: fn.label,
        parentId: m.id,
        span,
        detail: { exported: this.exported(fn), signature, contentHash: shortHash(fn.outer?.text ?? fn.stmts.map((s) => s.text).join('\n')), language: 'python', role, ...this.describe(undefined, fn.def ? docstringOf(field(fn.def, 'body')) : undefined) },
      },
      m,
      at,
    );
    this.walk(fn, fn.stmts, fn.id, '');
  }

  private lineStartsMemo = new Map<string, number[]>();
  private lineStarts(m: Mod): number[] {
    let ls = this.lineStartsMemo.get(m.path);
    if (!ls) {
      ls = [0];
      for (let i = 0; i < m.source.length; i++) if (m.source.charCodeAt(i) === 10) ls.push(i + 1);
      this.lineStartsMemo.set(m.path, ls);
    }
    return ls;
  }

  private stmtLabel(s: Node, src: string): string {
    const t = (n: Node | null) => clip(n?.text ?? '', 70);
    switch (s.type) {
      case 'if_statement':
        return `if ${t(field(s, 'condition'))}:`;
      case 'elif_clause':
        return `elif ${t(field(s, 'condition'))}:`;
      case 'for_statement':
        return `for ${t(field(s, 'left'))} in ${t(field(s, 'right'))}:`;
      case 'while_statement':
        return `while ${t(field(s, 'condition'))}:`;
      case 'try_statement':
        return 'try:';
      case 'except_clause':
      case 'except_group_clause': {
        const v = named(s).find((c) => c.type !== 'block');
        return v ? `except ${t(v)}:` : 'except:';
      }
      case 'with_statement':
        return `with ${t(named(s).find((c) => c.type === 'with_clause') ?? null)}:`;
      case 'match_statement':
        return `match ${t(field(s, 'subject'))}:`;
      case 'case_clause':
        return `case ${t(named(s).find((c) => c.type === 'case_pattern') ?? null)}:`;
      case 'decorated_definition':
      case 'function_definition':
      case 'class_definition': {
        const u = unwrap(s);
        const body = field(u, 'body');
        return clip(src.slice(u.startIndex, body ? body.startIndex : u.endIndex).replace(/:\s*$/, ''), 80);
      }
      default:
        return clip(s.text.split('\n')[0]);
    }
  }

  private walk(fn: Fn, stmts: Node[], parentId: string, prefix: string): string | null {
    let prev: string | null = null;
    let first: string | null = null;
    stmts
      .filter((s) => s.type !== 'comment')
      .forEach((s, i) => {
        const key = `${prefix}${i}`;
        const id = this.stmtNode(fn, s, parentId, key);
        if (prev) this.flowEdges.push({ fromId: prev, toId: id, kind: 'next' });
        first ??= id;
        const child = (list: Node[], kind: FlowKind, suffix: string, from = id) => {
          const c = this.walk(fn, list, from, `${key}.${suffix}.`);
          if (c) this.flowEdges.push({ fromId: from, toId: c, kind });
        };
        const clause = (c: Node, kind: FlowKind, suffix: string, from: string, body: Node[]) => {
          const cid = this.stmtNode(fn, c, id, `${key}.${suffix}`);
          this.flowEdges.push({ fromId: from, toId: cid, kind });
          const b = this.walk(fn, body, cid, `${key}.${suffix}.`);
          if (b) this.flowEdges.push({ fromId: cid, toId: b, kind: kind === 'else' ? 'then' : 'body' });
          return cid;
        };
        switch (s.type) {
          case 'if_statement': {
            child(named(field(s, 'consequence')), 'then', 'then');
            let from = id;
            fields(s, 'alternative').forEach((alt, ai) => {
              if (alt.type === 'elif_clause') from = clause(alt, 'else', `elif${ai}`, from, named(field(alt, 'consequence')));
              else if (alt.type === 'else_clause') child(named(field(alt, 'body')), 'else', 'else', from);
            });
            break;
          }
          case 'for_statement':
          case 'while_statement':
            child(named(field(s, 'body')), 'body', 'body');
            for (const alt of fields(s, 'alternative')) if (alt.type === 'else_clause') child(named(field(alt, 'body')), 'else', 'else');
            break;
          case 'try_statement': {
            child(named(field(s, 'body')), 'body', 'try');
            let ci = 0;
            for (const c of named(s)) {
              if (c.type === 'except_clause' || c.type === 'except_group_clause') clause(c, 'catch', `except${ci++}`, id, named(named(c).find((x) => x.type === 'block') ?? null));
              else if (c.type === 'else_clause') child(named(field(c, 'body')), 'else', 'else');
              else if (c.type === 'finally_clause') child(named(named(c).find((x) => x.type === 'block') ?? null), 'finally', 'finally');
            }
            break;
          }
          case 'with_statement':
            child(named(field(s, 'body')), 'body', 'body');
            break;
          case 'match_statement':
            named(field(s, 'body'))
              .filter((c) => c.type === 'case_clause')
              .forEach((c, ci) => clause(c, 'case', `case${ci}`, id, named(field(c, 'consequence'))));
            break;
        }
        prev = ['return_statement', 'raise_statement', 'break_statement', 'continue_statement'].includes(s.type) ? null : id;
      });
    return first;
  }

  private stmtNode(fn: Fn, s: Node, parentId: string, key: string): string {
    const id = `stmt:${fn.mod.path}#${fn.qual}/${key}`;
    this.addNode({ id, kind: 'statement', label: this.stmtLabel(s, fn.mod.source), parentId, span: spanOf(fn.mod.path, s), detail: { statementKind: s.type } }, fn.mod, s);
    return id;
  }

  private edge(e: GraphEdge) {
    this.edges.push(e);
  }

  private emitInheritance(c: Cls) {
    const ctx: Ctx = { fn: c.scopeFn ?? this.moduleScope(c.mod), mod: c.mod };
    for (const b of c.bases) {
      const v = this.valueOf(b, ctx);
      if (v?.k === 'cls' && v.cls.mod !== c.mod) this.edge({ fromId: c.mod.id, toId: v.cls.mod.id, kind: 'inherits', span: spanOf(c.mod.path, b), confidence: 'exact', rule: 'python-class-bases', via: `class ${c.name}(${b.text})` });
    }
  }

  private packageNode(top: string): string {
    const id = `res:package:python/${top}`;
    if (!this.packages.has(top)) {
      this.packages.set(top, id);
      this.nodes.push({ id, kind: 'resource', label: top, parentId: null, span: null, detail: { resourceType: 'package', language: 'python', description: `Python package ${top}` } });
    }
    return id;
  }

  private emitImports(m: Mod) {
    const seen = new Set<string>();
    const link = (to: string, node: Node, confidence: Confidence, rule: string) => {
      if (to === m.id || seen.has(to)) return;
      seen.add(to);
      this.edge({ fromId: m.id, toId: to, kind: 'imports', span: spanOf(m.path, node), confidence, rule });
    };
    const modId = (t: ModTarget) => (t.kind === 'file' && this.mods.has(t.path) ? `module:${t.path}` : null);
    for (const imp of m.imports) {
      const rel = imp.level > 0;
      const shown = imp.level ? `${'.'.repeat(imp.level)}${imp.dotted}` : imp.dotted;
      const candidates = rel ? [this.index.relative(imp.level, imp.dotted, m.path)].filter((t): t is ModTarget => !!t) : this.index.absolute(imp.dotted, m.path);
      const target = candidates[0];
      const confidence: Confidence = candidates.filter((c) => c.kind === 'file').length > 1 ? 'inferred' : 'exact';
      const rule = confidence === 'exact' ? 'python-import' : 'python-import-search-path';
      if (!target) {
        const top = imp.dotted.split('.')[0];
        if (rel) this.finding(m, imp.node, 'missing-module', 'dependency', 'error', `Cannot find module '${shown}' relative to ${path.posix.dirname(m.path) === '.' ? 'the project root' : path.posix.dirname(m.path)}.`, { check: 'python-import-check', code: null, message: `No ${shown} module or package exists at that location.` });
        else if (top && !STDLIB.has(top) && this.index.ownsTopLevel(top, m.path)) this.finding(m, imp.node, 'missing-module', 'dependency', 'error', `Cannot find module '${imp.dotted}': the project has '${top}' but not this module inside it.`, { check: 'python-import-check', code: null, message: `'${top}' resolves to project code, so this import cannot come from an installed package.` });
        else if (top && !STDLIB.has(top)) link(this.packageNode(top), imp.node, 'exact', 'python-import');
        continue;
      }
      const id = modId(target);
      if (id) link(id, imp.node, confidence, rule);
      for (const n of imp.names ?? []) {
        const v = this.symbol(target, n.name, 0);
        if (v === 'missing') {
          this.finding(m, n.node, 'missing-export', 'dependency', 'error', `Module '${shown || '.'}' has no name '${n.name}'.`, { check: 'python-import-check', code: null, message: `${target.kind === 'file' ? target.path : `${target.dir}/`} neither defines, imports nor contains '${n.name}'.` });
          continue;
        }
        if (v?.k === 'mod') {
          const sub = modId(v.target);
          if (sub) link(sub, n.node, confidence, rule);
        }
      }
    }
  }

  ownedCalls(fn: Fn): Node[] {
    const out: Node[] = [];
    const visit = (n: Node) => {
      if (n.type === 'call') out.push(n);
      for (const c of named(n)) if (c.type !== 'function_definition' && c.type !== 'class_definition' && c.type !== 'decorated_definition') visit(c);
    };
    if (fn.kind === 'def') visit(field(fn.def, 'body') ?? fn.def!);
    else for (const s of fn.stmts) if (!isDef(s)) visit(s);
    return out;
  }

  private emitCalls(fn: Fn) {
    const ctx: Ctx = { fn, mod: fn.mod };
    const m = fn.mod;
    const seen = new Set<string>();
    for (const call of this.ownedCalls(fn)) {
      const callee = field(call, 'function');
      if (!callee) continue;
      const targets = this.callTargets(callee, call, ctx);
      if (!targets.length) continue;
      for (const t of targets) {
        if (t.confidence === 'exact') this.counts.exact++;
        else this.counts.inferred++;
        const key = `${t.fn.id}|${call.startIndex}`;
        if (seen.has(key)) continue;
        seen.add(key);
        this.edge({ fromId: fn.id, toId: t.fn.id, kind: 'calls', span: spanOf(m.path, call), confidence: t.confidence, rule: t.rule, via: t.via });
        this.dataFlow(fn, call, t.fn, t.skipFirst);
      }
    }
  }

  private callTargets(callee: Node, call: Node, ctx: Ctx): { fn: Fn; confidence: Confidence; rule: string; via: string; skipFirst: boolean }[] {
    const obj = callee.type === 'attribute' ? field(callee, 'object') : null;
    const attr = callee.type === 'attribute' ? field(callee, 'attribute')?.text : undefined;
    if (obj?.type === 'call' && field(obj, 'function')?.text === 'super' && attr) {
      const owner = this.enclosingMethod(ctx.fn);
      if (owner?.cls) {
        const r = this.method(owner.cls, attr, true);
        if (r.fn) return [{ fn: r.fn, confidence: r.afterExternal ? 'inferred' : 'exact', rule: r.afterExternal ? 'python-mro-after-external' : 'python-super', via: 'super()', skipFirst: true }];
        this.counts.external++;
        return [];
      }
    }
    const resolved = callee.type === 'identifier' ? this.lookup(callee.text, ctx) : { found: true, value: this.valueOf(callee, ctx) };
    const v = resolved.value;
    const one = (x: Value): { fn: Fn; confidence: Confidence; rule: string; via: string; skipFirst: boolean }[] => {
      if (x.k === 'fn') return [{ fn: x.fn, confidence: x.confidence, rule: x.rule, via: x.bound ? 'method call' : 'call', skipFirst: x.bound }];
      if (x.k === 'cls') {
        const init = this.method(x.cls, '__init__');
        if (init.fn) return [{ fn: init.fn, confidence: init.afterExternal ? 'inferred' : 'exact', rule: init.afterExternal ? 'python-mro-after-external' : 'python-constructor', via: `${x.cls.name}()`, skipFirst: true }];
        this.counts.external++;
        return [];
      }
      if (x.k === 'inst') {
        const dunder = this.method(x.cls, '__call__');
        if (dunder.fn) return [{ fn: dunder.fn, confidence: 'inferred', rule: 'python-__call__', via: 'instance call', skipFirst: true }];
        if (this.externalBase(x.cls, /(^|\.)(nn\.Module|Module|LightningModule|Layer|Model)$/)) {
          const fwd = this.method(x.cls, 'forward').fn ?? this.method(x.cls, 'call').fn;
          if (fwd) return [{ fn: fwd, confidence: 'inferred', rule: fwd.qual.endsWith('.forward') ? 'pytorch-module-forward' : 'keras-layer-call', via: 'model(...)', skipFirst: true }];
        }
        this.counts.external++;
        return [];
      }
      if (x.k === 'ext') this.counts.external++;
      else if (x.k === 'builtin') this.counts.builtin++;
      else this.counts.dynamic++;
      return [];
    };
    if (v?.k === 'multi') return v.values.flatMap(one).map((t) => ({ ...t, confidence: 'inferred' as const, rule: 'python-conditional-definition' }));
    if (v) return one(v);
    if (callee.type === 'identifier' && !resolved.found) this.unresolvedName(ctx, callee);
    else if (callee.type === 'attribute' && obj && attr) this.unresolvedAttribute(ctx, obj, attr, callee);
    else this.counts.dynamic++;
    return [];
  }

  private unresolvedName(ctx: Ctx, id: Node) {
    this.counts.dynamic++;
    const m = ctx.mod;
    if (m.dynamic || m.stars.some((s) => s.kind === 'ext')) return;
    this.finding(m, id, 'unresolved-reference', 'code', 'error', `Name '${id.text}' is not defined.`, { check: 'python-name-check', code: null, message: `'${id.text}' is not a parameter, local, enclosing or module name, is not imported, and is not a Python builtin.` });
  }

  private unresolvedAttribute(ctx: Ctx, obj: Node, attr: string, at: Node) {
    this.counts.dynamic++;
    const owner = this.enclosingMethod(ctx.fn);
    if (!owner?.cls || obj.type !== 'identifier' || obj.text !== this.selfParam(owner)) return;
    const cls = owner.cls;
    const mro = this.mro(cls);
    if (mro.some((e) => e.k === 'ext' || (e.k === 'cls' && (e.cls.hasGetattr || e.cls.attrNames.has(attr) || e.cls.inner.has(attr))))) return;
    if (ctx.mod.dynamic) return;
    this.finding(ctx.mod, at, 'unresolved-attribute', 'code', 'warning', `'${cls.name}' has no method or attribute '${attr}'.`, { check: 'python-attribute-check', code: null, message: `No class in ${cls.name}'s hierarchy defines or assigns '${attr}', and none of them is an external class or defines __getattr__.` });
  }

  private dataFlow(fn: Fn, call: Node, target: Fn, skipFirst: boolean) {
    const params = target.params.slice(skipFirst && target.params.length && !target.isStatic ? 1 : 0).filter((p) => p.kind === 'normal');
    const bindings: DataFlow['bindings'] = [];
    let i = 0;
    for (const a of named(field(call, 'arguments'))) {
      if (a.type === 'keyword_argument') {
        const name = field(a, 'name')?.text ?? '';
        bindings.push({ parameter: name, argument: clip(field(a, 'value')?.text ?? '', 60) });
      } else if (a.type === 'list_splat' || a.type === 'dictionary_splat') bindings.push({ parameter: a.type === 'list_splat' ? '*args' : '**kwargs', argument: clip(a.text, 60) });
      else if (a.type !== 'comment') bindings.push({ parameter: params[i++]?.name ?? `(extra ${i})`, argument: clip(a.text, 60) });
    }
    const p = call.parent;
    let resultBinding: string | null = null;
    if (p?.type === 'assignment' && field(p, 'right')?.startIndex === call.startIndex) resultBinding = clip(field(p, 'left')?.text ?? '', 40);
    else if (p?.type === 'return_statement') resultBinding = 'return';
    this.dataFlows.push({ fromId: fn.id, toId: target.id, span: spanOf(fn.mod.path, call), bindings, resultBinding });
  }

  private finding(m: Mod, at: Node | { line: number; col: number; endLine?: number | null; endCol?: number | null }, rule: string, category: Diagnostic['category'], severity: Diagnostic['severity'], message: string, evidence: Evidence) {
    let span: Span;
    let pos: number;
    if ('type' in at) {
      span = spanOf(m.path, at);
      pos = at.startIndex;
    } else {
      const ls = this.lineStarts(m);
      span = { path: m.path, startLine: at.line, endLine: at.endLine ?? at.line, startColumn: at.col, endColumn: at.endCol ?? at.col + 1 };
      pos = (ls[at.line - 1] ?? 0) + Math.max(0, at.col - 1);
    }
    let best: { id: string; start: number; end: number } | null = null;
    for (const r of this.ranges.get(m.path) ?? []) if (r.start <= pos && pos < r.end && (!best || r.end - r.start < best.end - best.start)) best = r;
    const key = `${rule}|${m.path}|${span.startLine}:${span.startColumn}`;
    this.diagnostics.push({
      id: `diag:${shortHash(key + '|' + message)}`,
      category,
      severity,
      rule,
      message,
      moduleId: m.id,
      nodeId: best?.id ?? m.id,
      span,
      evidence: [evidence],
      causeStatus: 'confirmed',
      coverageLimit: false,
      affectedNodeIds: [],
      impactPaths: [],
    });
  }

  private syntaxFindings(cpython: { path: string; line: number; col: number; endLine: number | null; endCol: number | null; msg: string; kind: string }[] | null) {
    if (cpython) {
      for (const e of cpython) {
        const m = this.mods.get(e.path);
        if (m) this.finding(m, { line: e.line, col: e.col, endLine: e.endLine, endCol: e.endCol }, 'syntax-error', 'code', 'error', `${e.kind}: ${e.msg}`, { check: 'cpython-compile', code: e.kind, message: e.msg });
      }
      return;
    }
    for (const m of this.mods.values()) {
      if (!m.root.hasError && !m.root.descendantsOfType(['print_statement', 'exec_statement']).length) continue;
      let n = 0;
      const visit = (x: Node) => {
        if (n >= 10) return;
        if (x.isError || x.isMissing) {
          n++;
          if (this.targetNewer) {
            this.unreadable++;
            return;
          }
          this.finding(m, x, 'syntax-error', 'code', 'error', x.isMissing ? `Syntax error: missing ${x.type}.` : `Syntax error near '${clip(x.text, 30)}'.`, { check: 'tree-sitter-python', code: x.isMissing ? 'MISSING' : 'ERROR', message: 'The parser could not read this code as Python 3.' });
          return;
        }
        if (x.type === 'print_statement' || x.type === 'exec_statement') {
          n++;
          this.finding(m, x, 'syntax-error', 'code', 'error', `Python 2 ${x.type === 'print_statement' ? 'print' : 'exec'} statement; Python 3 needs a function call.`, { check: 'tree-sitter-python', code: 'PY2', message: 'Python 2 syntax is not valid Python 3.' });
          return;
        }
        for (const c of x.children) if (c) visit(c);
      };
      visit(m.root);
    }
  }

  private packageNotes() {
    const declared = new Set<string>();
    let manifests = 0;
    for (const [p, content] of this.input.files) {
      if (/(^|\/)requirements[^/]*\.txt$/i.test(p)) {
        manifests++;
        for (const line of content.split('\n')) {
          const name = /^\s*([A-Za-z0-9][A-Za-z0-9._-]*)/.exec(line.replace(/#.*/, ''))?.[1];
          if (name && !line.trim().startsWith('-')) declared.add(name.toLowerCase());
        }
      } else if (/(^|\/)pyproject\.toml$/i.test(p)) {
        manifests++;
        for (const m of content.matchAll(/["']\s*([A-Za-z0-9][A-Za-z0-9._-]*)\s*(?:\[[^\]]*\])?\s*(?:[<>=!~;].*?)?["']/g)) declared.add(m[1].toLowerCase());
        for (const m of content.matchAll(/^\s*([A-Za-z0-9][A-Za-z0-9._-]*)\s*=\s*["{]/gm)) declared.add(m[1].toLowerCase());
      }
    }
    if (!manifests || !this.packages.size) return;
    const importNames = new Set([...declared].map((d) => (DIST_TO_IMPORT[d] ?? d.replace(/[-.]/g, '_')).toLowerCase()));
    const missing = [...this.packages.keys()].filter((top) => !importNames.has(top.toLowerCase()));
    if (missing.length) this.notes.push(`Imported but not declared in requirements or pyproject.toml: ${missing.slice(0, 12).join(', ')}${missing.length > 12 ? `, and ${missing.length - 12} more` : ''}.`);
  }
}

/** Newest Python syntax tree-sitter-python 0.25 reads. */
const GRAMMAR_PYTHON = '3.13';

/** The minimum Python version a project declares (pyproject requires-python, setup.cfg/setup.py python_requires, .python-version). */
function requiredPython(files: Map<string, string>): { min: string; spec: string } | null {
  for (const [p, text] of files) {
    let spec: string | undefined;
    if (/(^|\/)pyproject\.toml$/.test(p)) spec = /requires-python\s*=\s*["']([^"']+)["']/.exec(text)?.[1];
    else if (/(^|\/)setup\.(cfg|py)$/.test(p)) spec = /python_requires\s*=\s*["']?([^"'\n]+)["']?/.exec(text)?.[1];
    else if (/(^|\/)\.python-version$/.test(p)) spec = text.split('\n')[0]?.trim() ? `==${text.split('\n')[0].trim()}` : undefined;
    if (!spec) continue;
    const ge = /(>=|~=|==)\s*(\d+)\.(\d+)/.exec(spec);
    const gt = /(^|,)\s*>\s*(\d+)\.(\d+)/.exec(spec);
    if (ge) return { min: `${ge[2]}.${ge[3]}`, spec: spec.trim() };
    if (gt) return { min: `${gt[2]}.${Number(gt[3]) + 1}`, spec: spec.trim() };
  }
  return null;
}

function olderThan(version: string, min: string): boolean {
  const [a, b] = version.split('.').map(Number);
  const [c, d] = min.split('.').map(Number);
  return a < c || (a === c && b < d);
}

export const pythonAdapter: LanguageAdapter = {
  name: 'CodeGraph Python analyzer',
  languages: ['python'],
  analyze: (input) => new PythonAnalysis(input).run(),
};
