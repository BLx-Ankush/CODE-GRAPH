import type { Confidence, DataFlow, Diagnostic, Evidence, FlowEdge, FlowKind, GraphEdge, GraphNode, Span } from '../../types.js';
import { shortHash } from '../../util.js';
import { isTestPath } from '../../project/paths.js';
import type { AdapterInput, AdapterOutput, LanguageAdapter } from '../adapter.js';
import { field, fields, named, parse, type Node, type Tree } from '../treesitter.js';
import { JavaFrameworks } from './spring.js';

const TYPE_DECLS = new Set(['class_declaration', 'interface_declaration', 'enum_declaration', 'record_declaration', 'annotation_type_declaration']);
const OBJECT_METHODS = new Set(['getClass', 'hashCode', 'equals', 'toString', 'clone', 'finalize', 'notify', 'notifyAll', 'wait']);
const LOMBOK_TYPE = /^(Data|Getter|Setter|Value|Builder|SuperBuilder|AllArgsConstructor|NoArgsConstructor|RequiredArgsConstructor|With|Slf4j|Log|Log4j|Log4j2|CommonsLog|Flogger|JBossLog|XSlf4j|ToString|EqualsAndHashCode|Accessors|FieldDefaults|Delegate)$/;
const LOMBOK_FIELD = /^(Getter|Setter|With|Delegate)$/;
const JDK_JAVAX = new Set(['swing', 'sql', 'crypto', 'net', 'naming', 'management', 'xml', 'imageio', 'sound', 'print', 'script', 'security', 'tools', 'lang', 'accessibility', 'rmi', 'smartcardio', 'annotation']);
const JAVA_LANG = new Set([
  'Object', 'String', 'StringBuilder', 'StringBuffer', 'Integer', 'Long', 'Short', 'Byte', 'Double', 'Float', 'Boolean', 'Character', 'Number', 'Math', 'System', 'Thread',
  'Runnable', 'Exception', 'RuntimeException', 'Error', 'Throwable', 'IllegalArgumentException', 'IllegalStateException', 'NullPointerException', 'UnsupportedOperationException',
  'IndexOutOfBoundsException', 'ArithmeticException', 'ClassCastException', 'Class', 'Enum', 'Record', 'Iterable', 'Comparable', 'CharSequence', 'Override', 'Deprecated',
  'SuppressWarnings', 'FunctionalInterface', 'SafeVarargs', 'Void', 'Process', 'Runtime', 'ThreadLocal', 'AutoCloseable', 'Cloneable', 'InterruptedException', 'Character',
]);
const PRIMITIVES = new Set(['int', 'long', 'short', 'byte', 'double', 'float', 'boolean', 'char', 'void']);
const BOX: Record<string, string> = { int: 'Integer', long: 'Long', short: 'Short', byte: 'Byte', double: 'Double', float: 'Float', boolean: 'Boolean', char: 'Character' };
const STEREOTYPES: [RegExp, string][] = [
  [/^(RestController|Controller)$/, 'controller'],
  [/^(RestControllerAdvice|ControllerAdvice)$/, 'controller-advice'],
  [/^Service$/, 'service'],
  [/^Repository$/, 'repository'],
  [/^(Configuration|AutoConfiguration)$/, 'configuration'],
  [/^(Entity|Embeddable|MappedSuperclass|Document)$/, 'entity'],
  [/^SpringBootApplication$/, 'application'],
  [/^Component$/, 'component'],
  [/^(Path|ApplicationPath)$/, 'controller'],
];
const REPOSITORY_BASE = /^(Repository|CrudRepository|ListCrudRepository|PagingAndSortingRepository|ListPagingAndSortingRepository|JpaRepository|MongoRepository|ReactiveCrudRepository|ReactiveMongoRepository|R2dbcRepository|ElasticsearchRepository|JpaSpecificationExecutor|QuerydslPredicateExecutor|Neo4jRepository|CassandraRepository)$/;
const SPRING_MAPPING: Record<string, string> = { GetMapping: 'GET', PostMapping: 'POST', PutMapping: 'PUT', DeleteMapping: 'DELETE', PatchMapping: 'PATCH', RequestMapping: 'REQUEST' };
const JAXRS_VERB = new Set(['GET', 'POST', 'PUT', 'DELETE', 'PATCH', 'HEAD', 'OPTIONS']);
const DISPATCH_CAP = 12;

export interface Ann {
  name: string;
  node: Node;
}

export interface JFile {
  path: string;
  id: string;
  source: string;
  tree: Tree;
  pkg: string;
  single: Map<string, string>;
  onDemand: string[];
  staticSingle: Map<string, string[]>;
  staticOnDemand: string[];
  imports: { node: Node; fqn: string; isStatic: boolean; onDemand: boolean }[];
  types: JType[];
  all: JType[];
}

export interface FieldInfo {
  type: Node | null;
  self: boolean;
  owner: JType;
}

export interface JType {
  name: string;
  qual: string;
  fqn: string;
  file: JFile;
  node: Node;
  kind: 'class' | 'interface' | 'enum' | 'record' | 'annotation';
  outer: JType | null;
  nested: Map<string, JType>;
  methods: JMethod[];
  fields: Map<string, FieldInfo>;
  annotations: Ann[];
  typeParams: Set<string>;
  superNode: Node | null;
  ifaceNodes: Node[];
  abstract: boolean;
  lombok: boolean;
  isPublic: boolean;
  init: JMethod | null;
  initItems: Node[];
  supers?: Ref[];
  externalHierarchy?: boolean;
}

interface Param {
  name: string;
  type: Node | null;
  varargs: boolean;
}

export interface JMethod {
  id: string;
  qual: string;
  label: string;
  type: JType;
  node: Node;
  name: string;
  params: Param[];
  ret: Node | null;
  isStatic: boolean;
  isAbstract: boolean;
  isPublic: boolean;
  isPrivate: boolean;
  kind: 'method' | 'ctor' | 'init';
  body: Node | null;
  annotations: Ann[];
  typeParams: Set<string>;
  locals?: Map<string, Local[]>;
}

export interface Local {
  type: Node | null;
  init: Node | null;
}

export type Ref = { k: 'type'; t: JType } | { k: 'ext'; fqn: string };
export type JVal = { k: 'inst'; t: JType; conf: Confidence; rule: string } | { k: 'static'; t: JType } | { k: 'ext'; fqn: string } | { k: 'pkg'; name: string };

export interface Ctx {
  file: JFile;
  type: JType;
  method: JMethod | null;
  extraTypeParams?: Set<string>;
}

interface Target {
  m: JMethod;
  conf: Confidence;
  rule: string;
  via: string;
}

type Outcome = { kind: 'resolved'; targets: Target[] } | { kind: 'external' } | { kind: 'unknown' } | { kind: 'missing'; message: string; severity: 'error' | 'warning'; rule: string; check: string; detail: string };

const clip = (t: string, n = 80) => {
  const s = t.replace(/\s+/g, ' ').trim();
  return s.length > n ? s.slice(0, n - 1) + '…' : s;
};
export const spanOf = (p: string, n: Node): Span => ({ path: p, startLine: n.startPosition.row + 1, endLine: n.endPosition.row + 1, startColumn: n.startPosition.column + 1, endColumn: n.endPosition.column + 1 });
export const lastSegment = (s: string) => s.slice(s.lastIndexOf('.') + 1);
const modifiersOf = (n: Node) => named(n).find((c) => c.type === 'modifiers') ?? null;
const hasModifier = (n: Node, word: string) => !!modifiersOf(n)?.children.some((c) => c?.type === word);
export const annotationsOf = (n: Node): Ann[] =>
  named(modifiersOf(n))
    .filter((a) => a.type === 'annotation' || a.type === 'marker_annotation')
    .map((a) => ({ name: lastSegment(field(a, 'name')?.text ?? ''), node: a }));
export const stringValue = (n: Node | null): string | null => {
  if (!n) return null;
  if (n.type === 'string_literal') return named(n).filter((c) => c.type === 'string_fragment' || c.type === 'escape_sequence').map((c) => c.text).join('');
  if (n.type === 'element_value_array_initializer') return stringValue(named(n)[0] ?? null);
  return null;
};
/** The value of an annotation attribute (`value` covers the single unnamed argument). */
export function annotationArg(a: Node, keys: string[]): Node | null {
  const args = field(a, 'arguments');
  for (const c of named(args)) {
    if (c.type === 'element_value_pair') {
      if (keys.includes(field(c, 'key')?.text ?? '')) return field(c, 'value');
    } else if (keys.includes('value')) return c;
  }
  return null;
}
export const joinPath = (a: string, b: string) => {
  const s = `${a.replace(/\/+$/, '')}/${b.replace(/^\/+/, '')}`.replace(/\/+$/, '');
  return s.startsWith('/') ? s || '/' : `/${s}`;
};
function javadoc(n: Node): string | undefined {
  const prev = n.previousNamedSibling;
  if (!prev || prev.type !== 'block_comment' || !prev.text.startsWith('/**') || prev.endPosition.row < n.startPosition.row - 1) return undefined;
  const lines = prev.text
    .replace(/^\/\*\*+/, '')
    .replace(/\*+\/$/, '')
    .split('\n')
    .map((l) => l.replace(/^\s*\*\s?/, ''));
  const body: string[] = [];
  for (const l of lines) {
    if (/^\s*@\w+/.test(l)) break;
    body.push(l);
  }
  const text = body
    .join(' ')
    .replace(/\{@(?:code|link|linkplain|literal)\s+([^}]*)\}/g, '$1')
    .replace(/<[^>]+>/g, '')
    .replace(/\s+/g, ' ')
    .trim();
  if (!text) return undefined;
  const sentence = /^(.+?[.!?])(\s|$)/.exec(text)?.[1] ?? text;
  return clip(sentence, 160);
}
function packageGroup(fqn: string): string | null {
  const parts = fqn.split('.');
  if (['java', 'jdk', 'sun'].includes(parts[0]) || (parts[0] === 'com' && parts[1] === 'sun')) return null;
  if (parts[0] === 'javax' && JDK_JAVAX.has(parts[1])) return null;
  const pkg: string[] = [];
  for (const p of parts) {
    if (/^[A-Z]/.test(p) || p === '*') break;
    pkg.push(p);
  }
  if (!pkg.length) return null;
  return pkg.slice(0, Math.min(2, pkg.length)).join('.');
}
const packageOf = (fqn: string) => fqn.split('.').filter((p) => !/^[A-Z]/.test(p) && p !== '*').join('.');

export class JavaAnalysis {
  readonly files: JFile[] = [];
  readonly byFqn = new Map<string, JType>();
  private readonly packages = new Set<string>();
  private readonly subtypes = new Map<JType, JType[]>();
  readonly nodes: GraphNode[] = [];
  readonly edges: GraphEdge[] = [];
  readonly flowEdges: FlowEdge[] = [];
  readonly dataFlows: DataFlow[] = [];
  readonly diagnostics: Diagnostic[] = [];
  readonly notes: string[] = [];
  readonly reasons: string[] = [];
  private readonly ranges = new Map<string, { id: string; start: number; end: number }[]>();
  private readonly packageNodes = new Map<string, Set<string>>();
  readonly counts = { exact: 0, inferred: 0, external: 0, unknown: 0 };
  private dispatchCapped = 0;
  private generatedMemo: string[] | null = null;
  private generatedRefs = 0;

  /** Packages a code generator writes during the build (DGS, OpenAPI, jOOQ, protobuf): their types are not in the folder. */
  private generatedPackages(): string[] {
    if (this.generatedMemo) return this.generatedMemo;
    const out = new Set<string>();
    for (const [p, text] of this.input.files) {
      if (/(^|\/)(build\.gradle(\.kts)?|pom\.xml)$/.test(p) && /dgs\.codegen|generateJava|openapi-generator|openApiGenerate|swagger-codegen|jooq|protobuf|avro|jsonschema2pojo|xjc|wsimport/i.test(text)) {
        for (const m of text.matchAll(/\b(packageName|apiPackage|modelPackage|invokerPackage|basePackage|targetPackage|generatePackage)\b\s*(?:=|:|>)\s*["']?([a-z_]\w*(?:\.[a-z_]\w*)+)/gi)) out.add(m[2]);
      }
      if (p.endsWith('.proto')) for (const m of text.matchAll(/option\s+java_package\s*=\s*"([\w.]+)"/g)) out.add(m[1]);
    }
    return (this.generatedMemo = [...out]);
  }

  constructor(readonly input: AdapterInput) {}

  run(): AdapterOutput {
    const visible = this.input.sources.filter((f) => !isTestPath(f.path));
    const hidden = this.input.sources.length - visible.length;
    let descriptors = 0;
    let fw: JavaFrameworks | null = null;
    try {
      for (const f of visible) this.load(f.path, f.content);
      for (const f of this.files) for (const t of f.all) this.byFqn.set(t.fqn, t);
      for (const f of this.files) if (f.types.length) this.packages.add(f.pkg);
      for (const f of this.files) for (const t of f.all) for (const s of this.supers(t)) if (s.k === 'type') (this.subtypes.get(s.t) ?? this.subtypes.set(s.t, []).get(s.t)!).push(t);
      for (const f of this.files) {
        if (!f.types.length) {
          descriptors++;
          continue;
        }
        this.emitModule(f);
        for (const t of f.all) for (const m of t.methods) this.emitMethod(m);
      }
      for (const f of this.files) {
        if (!f.types.length) continue;
        this.emitImports(f);
        for (const t of f.all) {
          this.emitInheritance(t);
          for (const m of t.methods) this.emitCalls(m);
        }
        this.syntaxFindings(f);
      }
      this.emitPackages();
      try {
        fw = new JavaFrameworks(this).run();
      } catch (e: any) {
        this.reasons.push(`The Java framework catalog stopped: ${String(e?.message ?? e).slice(0, 160)}; tables, messaging, HTTP calls and access rules are not shown for Java.`);
      }
    } finally {
      for (const f of this.files) f.tree.delete();
    }
    if (hidden) this.notes.push(`${hidden} Java test file(s) are excluded from the map.`);
    if (descriptors) this.notes.push(`${descriptors} Java file(s) without a type declaration (package-info.java, module-info.java) are not shown as modules.`);
    if (this.dispatchCapped) this.notes.push(`${this.dispatchCapped} interface or abstract call(s) have more than ${DISPATCH_CAP} implementations; only the first ${DISPATCH_CAP} are drawn.`);
    if (this.generatedRefs) this.notes.push(`${this.generatedRefs} import(s) name types generated during the build (${this.generatedPackages().join(', ')}); generated code is not in the folder, so those imports are not checked.`);
    if ([...this.input.files.keys()].some((p) => /(^|\/)(pom\.xml|build\.gradle(\.kts)?)$/.test(p))) this.notes.push('Java dependencies declared in Maven or Gradle are not downloaded; calls into them are counted as external and shown through their packages.');
    const c = this.counts;
    this.notes.push(`Java calls: ${c.exact} resolved exactly, ${c.inferred} inferred (interface dispatch, overloads, method references), ${c.external} into the JDK or external libraries, ${c.unknown} not resolvable statically.`);
    const syntax = this.diagnostics.filter((d) => d.rule === 'syntax-error').length;
    if (fw) this.notes.push(...fw.notes);
    return {
      nodes: [...this.nodes, ...(fw?.catalog.nodes.values() ?? [])],
      edges: [...this.edges, ...(fw?.catalog.edges ?? [])],
      links: fw?.catalog.links ?? [],
      frameworks: fw?.catalog.frameworks() ?? [],
      flowEdges: this.flowEdges,
      dataFlows: this.dataFlows,
      diagnostics: this.diagnostics,
      compile: {
        ran: false,
        tool: 'tree-sitter Java parser',
        status: syntax ? 'failed' : 'unchecked',
        detail: 'parsed and resolved by CodeGraph; javac did not run (it needs a JDK and the downloaded dependencies)',
      },
      reasons: this.reasons,
      notes: this.notes,
    };
  }

  // ----- collection -----

  private load(p: string, content: string) {
    const tree = parse('java', content);
    const root = tree.rootNode;
    const file: JFile = { path: p, id: `module:${p}`, source: content, tree, pkg: '', single: new Map(), onDemand: [], staticSingle: new Map(), staticOnDemand: [], imports: [], types: [], all: [] };
    for (const c of named(root)) {
      if (c.type === 'package_declaration') file.pkg = named(c).find((x) => x.type === 'scoped_identifier' || x.type === 'identifier')?.text ?? '';
      else if (c.type === 'import_declaration') {
        const isStatic = c.children.some((x) => x?.type === 'static');
        const onDemand = named(c).some((x) => x.type === 'asterisk');
        const fqn = named(c).find((x) => x.type === 'scoped_identifier' || x.type === 'identifier')?.text ?? '';
        file.imports.push({ node: c, fqn, isStatic, onDemand });
        if (isStatic && onDemand) file.staticOnDemand.push(fqn);
        else if (isStatic) {
          const owner = fqn.slice(0, fqn.lastIndexOf('.'));
          const member = lastSegment(fqn);
          (file.staticSingle.get(member) ?? file.staticSingle.set(member, []).get(member)!).push(owner);
        } else if (onDemand) file.onDemand.push(fqn);
        else file.single.set(lastSegment(fqn), fqn);
      } else if (TYPE_DECLS.has(c.type)) file.types.push(this.collectType(file, c, null));
    }
    this.files.push(file);
  }

  private collectType(file: JFile, node: Node, outer: JType | null): JType {
    const name = field(node, 'name')?.text ?? '?';
    const kind = node.type === 'interface_declaration' ? 'interface' : node.type === 'enum_declaration' ? 'enum' : node.type === 'record_declaration' ? 'record' : node.type === 'annotation_type_declaration' ? 'annotation' : 'class';
    const t: JType = {
      name,
      qual: outer ? `${outer.qual}.${name}` : name,
      fqn: outer ? `${outer.fqn}.${name}` : file.pkg ? `${file.pkg}.${name}` : name,
      file,
      node,
      kind,
      outer,
      nested: new Map(),
      methods: [],
      fields: new Map(),
      annotations: annotationsOf(node),
      typeParams: new Set(named(field(node, 'type_parameters')).map((tp) => named(tp)[0]?.text ?? '')),
      superNode: named(field(node, 'superclass'))[0] ?? null,
      ifaceNodes: [
        ...named(named(field(node, 'interfaces'))[0] ?? null),
        ...named(named(named(node).find((c) => c.type === 'extends_interfaces') ?? null)[0] ?? null),
      ],
      abstract: kind === 'interface' || hasModifier(node, 'abstract'),
      lombok: false,
      isPublic: hasModifier(node, 'public') || (!!outer && outer.kind === 'interface'),
      init: null,
      initItems: [],
    };
    t.lombok = t.annotations.some((a) => LOMBOK_TYPE.test(a.name));
    file.all.push(t);
    const body = field(node, 'body');
    const members = body ? [...named(body), ...named(named(body).find((c) => c.type === 'enum_body_declarations') ?? null)] : [];
    if (kind === 'record') {
      for (const p of named(field(node, 'parameters'))) {
        const pn = field(p, 'name')?.text;
        if (pn) t.fields.set(pn, { type: field(p, 'type'), self: false, owner: t });
      }
    }
    const raw: { node: Node; kind: 'method' | 'ctor' }[] = [];
    for (const m of members) {
      if (TYPE_DECLS.has(m.type)) {
        const inner = this.collectType(file, m, t);
        t.nested.set(inner.name, inner);
      } else if (m.type === 'method_declaration' || m.type === 'annotation_type_element_declaration') raw.push({ node: m, kind: 'method' });
      else if (m.type === 'constructor_declaration' || m.type === 'compact_constructor_declaration') raw.push({ node: m, kind: 'ctor' });
      else if (m.type === 'field_declaration' || m.type === 'constant_declaration') {
        if (annotationsOf(m).some((a) => LOMBOK_FIELD.test(a.name))) t.lombok = true;
        for (const d of fields(m, 'declarator')) {
          const fn = field(d, 'name')?.text;
          if (fn) t.fields.set(fn, { type: field(m, 'type'), self: false, owner: t });
          if (field(d, 'value') && this.hasCalls(field(d, 'value')!)) t.initItems.push(m);
        }
      } else if (m.type === 'enum_constant') {
        const cn = field(m, 'name')?.text;
        if (cn) t.fields.set(cn, { type: null, self: true, owner: t });
        if (field(m, 'arguments') && named(field(m, 'arguments')).length) t.initItems.push(m);
      } else if (m.type === 'static_initializer' || m.type === 'block') t.initItems.push(m);
    }
    t.initItems = [...new Set(t.initItems)];
    const counts = new Map<string, number>();
    for (const r of raw) {
      const key = r.kind === 'ctor' ? '<init>' : (field(r.node, 'name')?.text ?? '?');
      counts.set(key, (counts.get(key) ?? 0) + 1);
    }
    for (const r of raw) t.methods.push(this.newMethod(t, r.node, r.kind, (counts.get(r.kind === 'ctor' ? '<init>' : (field(r.node, 'name')?.text ?? '?')) ?? 0) > 1));
    if (t.initItems.length) {
      const id = `fn:${file.path}#${t.qual}.<initializers>`;
      t.init = { id, qual: `${t.qual}.<initializers>`, label: `${t.qual} initializers`, type: t, node: t.initItems[0], name: '<initializers>', params: [], ret: null, isStatic: false, isAbstract: false, isPublic: false, isPrivate: true, kind: 'init', body: null, annotations: [], typeParams: new Set() };
      t.methods.push(t.init);
    }
    return t;
  }

  private hasCalls(n: Node): boolean {
    return n.descendantsOfType(['method_invocation', 'object_creation_expression']).length > 0;
  }

  private newMethod(t: JType, node: Node, kind: 'method' | 'ctor', overloaded: boolean): JMethod {
    const name = kind === 'ctor' ? t.name : (field(node, 'name')?.text ?? '?');
    const params: Param[] = [];
    if (node.type === 'compact_constructor_declaration') {
      for (const p of named(field(t.node, 'parameters'))) params.push({ name: field(p, 'name')?.text ?? '?', type: field(p, 'type'), varargs: false });
    } else {
      for (const p of named(field(node, 'parameters'))) {
        if (p.type === 'formal_parameter') params.push({ name: field(p, 'name')?.text ?? '?', type: field(p, 'type'), varargs: false });
        else if (p.type === 'spread_parameter') {
          const decl = named(p).find((c) => c.type === 'variable_declarator');
          params.push({ name: field(decl, 'name')?.text ?? '?', type: named(p).find((c) => c.type !== 'modifiers' && c.type !== 'variable_declarator') ?? null, varargs: true });
        }
      }
    }
    const sig = params.map((p) => `${(p.type?.text ?? '?').replace(/\s+/g, '')}${p.varargs ? '...' : ''}`).join(',');
    const base = kind === 'ctor' ? `${t.qual}.<init>` : `${t.qual}.${name}`;
    const qual = overloaded ? `${base}(${sig})` : base;
    const shown = params.map((p) => `${(p.type?.text ?? '?').replace(/\s+/g, ' ')}${p.varargs ? '...' : ''}`).join(', ');
    const label = kind === 'ctor' ? `${t.qual}(${shown})` : overloaded ? `${t.qual}.${name}(${shown})` : `${t.qual}.${name}`;
    const body = field(node, 'body');
    const inInterface = t.kind === 'interface' || t.kind === 'annotation';
    return {
      id: `fn:${t.file.path}#${qual}`,
      qual,
      label,
      type: t,
      node,
      name,
      params,
      ret: kind === 'method' ? field(node, 'type') : null,
      isStatic: hasModifier(node, 'static'),
      isAbstract: kind === 'method' && !body,
      isPublic: hasModifier(node, 'public') || (inInterface && !hasModifier(node, 'private')),
      isPrivate: hasModifier(node, 'private'),
      kind,
      body,
      annotations: annotationsOf(node),
      typeParams: new Set(named(field(node, 'type_parameters')).map((tp) => named(tp)[0]?.text ?? '')),
    };
  }

  // ----- types -----

  private isTypeParam(name: string, ctx: Ctx): boolean {
    if (ctx.extraTypeParams?.has(name) || ctx.method?.typeParams.has(name)) return true;
    for (let t: JType | null = ctx.type; t; t = t.outer) if (t.typeParams.has(name)) return true;
    return false;
  }

  private memberType(t: JType, name: string, seen = new Set<JType>()): JType | null {
    if (seen.has(t)) return null;
    seen.add(t);
    const own = t.nested.get(name);
    if (own) return own;
    for (const s of this.supers(t)) if (s.k === 'type') {
      const m = this.memberType(s.t, name, seen);
      if (m) return m;
    }
    return null;
  }

  private resolveSimple(name: string, ctx: Ctx): Ref | null {
    if (this.isTypeParam(name, ctx)) return null;
    for (let t: JType | null = ctx.type; t; t = t.outer) {
      if (t.name === name && !t.outer) return { k: 'type', t };
      const m = this.memberType(t, name);
      if (m) return { k: 'type', t: m };
    }
    const f = ctx.file;
    for (const t of f.types) if (t.name === name) return { k: 'type', t };
    const single = f.single.get(name);
    if (single) return this.byFqn.has(single) ? { k: 'type', t: this.byFqn.get(single)! } : { k: 'ext', fqn: single };
    const same = this.byFqn.get(f.pkg ? `${f.pkg}.${name}` : name);
    if (same) return { k: 'type', t: same };
    let ext: string | null = null;
    for (const prefix of f.onDemand) {
      const hit = this.byFqn.get(`${prefix}.${name}`);
      if (hit) return { k: 'type', t: hit };
      if (!this.packages.has(prefix) && !this.byFqn.has(prefix)) ext ??= `${prefix}.${name}`;
    }
    if (JAVA_LANG.has(name)) return { k: 'ext', fqn: `java.lang.${name}` };
    return { k: 'ext', fqn: ext ?? `?.${name}` };
  }

  private resolveDotted(parts: string[], ctx: Ctx): Ref | null {
    const head = this.resolveSimple(parts[0], ctx);
    if (head?.k === 'type') {
      let t: JType | null = head.t;
      for (const p of parts.slice(1)) t = t ? this.memberType(t, p) : null;
      if (t) return { k: 'type', t };
    }
    for (let i = parts.length; i > 0; i--) {
      const t = this.byFqn.get(parts.slice(0, i).join('.'));
      if (!t) continue;
      let cur: JType | null = t;
      for (const p of parts.slice(i)) cur = cur ? this.memberType(cur, p) : null;
      if (cur) return { k: 'type', t: cur };
    }
    if (head?.k === 'ext' && !head.fqn.startsWith('?.')) return { k: 'ext', fqn: [head.fqn, ...parts.slice(1)].join('.') };
    return { k: 'ext', fqn: parts.join('.') };
  }

  resolveType(n: Node | null, ctx: Ctx): Ref | null {
    if (!n) return null;
    switch (n.type) {
      case 'type_identifier':
        return n.text === 'var' ? null : this.resolveSimple(n.text, ctx);
      case 'generic_type':
        return this.resolveType(named(n)[0] ?? null, ctx);
      case 'scoped_type_identifier':
        return this.resolveDotted(n.text.replace(/<[^>]*>/g, '').replace(/\s+/g, '').split('.'), ctx);
      case 'annotated_type':
        return this.resolveType(named(n).filter((c) => c.type !== 'annotation' && c.type !== 'marker_annotation').pop() ?? null, ctx);
      default:
        return null;
    }
  }

  supers(t: JType): Ref[] {
    if (t.supers) return t.supers;
    t.supers = [];
    const ctx: Ctx = { file: t.file, type: t.outer ?? t, method: null, extraTypeParams: t.typeParams };
    const out: Ref[] = [];
    if (t.kind === 'enum') out.push({ k: 'ext', fqn: 'java.lang.Enum' });
    if (t.kind === 'record') out.push({ k: 'ext', fqn: 'java.lang.Record' });
    if (t.kind === 'annotation') out.push({ k: 'ext', fqn: 'java.lang.annotation.Annotation' });
    for (const n of [t.superNode, ...t.ifaceNodes]) {
      if (!n) continue;
      const r = t.outer ? this.resolveType(n, ctx) : this.resolveType(n, { ...ctx, type: t });
      out.push(r && !(r.k === 'type' && r.t === t) ? r : { k: 'ext', fqn: `?.${n.text}` });
    }
    t.supers = out;
    return out;
  }

  /** Whether the type or any supertype comes from outside the project, so members may exist that CodeGraph cannot see. */
  private openHierarchy(t: JType, seen = new Set<JType>()): boolean {
    if (t.externalHierarchy !== undefined) return t.externalHierarchy;
    if (seen.has(t)) return false;
    seen.add(t);
    const open = t.lombok || this.supers(t).some((s) => s.k === 'ext' || this.openHierarchy(s.t, seen));
    t.externalHierarchy = open;
    return open;
  }

  isSubtype(t: JType, name: string, seen = new Set<JType>()): boolean {
    if (t.name === name || t.qual === name) return true;
    if (seen.has(t)) return false;
    seen.add(t);
    return this.supers(t).some((s) => (s.k === 'type' ? this.isSubtype(s.t, name, seen) : lastSegment(s.fqn) === name));
  }

  fieldOf(t: JType, name: string, seen = new Set<JType>()): FieldInfo | null {
    if (seen.has(t)) return null;
    seen.add(t);
    const own = t.fields.get(name);
    if (own) return own;
    for (const s of this.supers(t)) if (s.k === 'type') {
      const f = this.fieldOf(s.t, name, seen);
      if (f) return f;
    }
    return null;
  }

  /** Methods named `name` visible on `t`: the class chain first, then interfaces. `external` when part of the hierarchy is not in the project. */
  private lookup(t: JType, name: string, includeSelf = true): { methods: JMethod[]; external: boolean } {
    const seen = new Set<JType>();
    let external = false;
    const chain: JType[] = [];
    let cur: JType | null = t;
    while (cur && !seen.has(cur)) {
      seen.add(cur);
      chain.push(cur);
      const cls: Ref | undefined = cur.kind === 'class' && cur.superNode ? this.supers(cur)[0] : undefined;
      if (cur.kind === 'enum' || cur.kind === 'record' || cur.kind === 'annotation') external = true;
      if (cls?.k === 'ext') external = true;
      cur = cls?.k === 'type' ? cls.t : null;
    }
    for (const c of includeSelf ? chain : chain.slice(1)) {
      const ms = c.methods.filter((m) => m.kind === 'method' && m.name === name);
      if (ms.length) return { methods: ms, external };
    }
    const queue = chain.flatMap((c) => this.supers(c).slice(c.kind === 'class' && c.superNode ? 1 : 0));
    const iseen = new Set<JType>();
    const found: JMethod[] = [];
    while (queue.length) {
      const r = queue.shift()!;
      if (r.k === 'ext') {
        external = true;
        continue;
      }
      if (iseen.has(r.t)) continue;
      iseen.add(r.t);
      const ms = r.t.methods.filter((m) => m.kind === 'method' && m.name === name);
      if (ms.length) found.push(...ms);
      else queue.push(...this.supers(r.t));
    }
    if (t.lombok || chain.some((c) => c.lombok)) external = true;
    return { methods: found, external };
  }

  // ----- values -----

  ctxOf(m: JMethod): Ctx {
    return { file: m.type.file, type: m.type, method: m };
  }

  locals(m: JMethod): Map<string, Local[]> {
    if (m.locals) return m.locals;
    const out = new Map<string, Local[]>();
    const add = (name: string | undefined, type: Node | null, init: Node | null) => {
      if (name) (out.get(name) ?? out.set(name, []).get(name)!).push({ type, init });
    };
    for (const p of m.params) add(p.name, p.varargs ? null : p.type, null);
    const visit = (n: Node) => {
      for (const c of named(n)) {
        switch (c.type) {
          case 'local_variable_declaration':
            for (const d of fields(c, 'declarator')) add(field(d, 'name')?.text, field(c, 'type'), field(d, 'value'));
            break;
          case 'enhanced_for_statement':
            add(field(c, 'name')?.text, field(c, 'type'), null);
            break;
          case 'catch_formal_parameter': {
            const types = named(named(c).find((x) => x.type === 'catch_type') ?? null);
            add(field(c, 'name')?.text, types.length === 1 ? types[0] : null, null);
            break;
          }
          case 'resource':
            add(field(c, 'name')?.text, field(c, 'type'), field(c, 'value'));
            break;
          case 'instanceof_expression':
            add(field(c, 'name')?.text, field(c, 'right'), null);
            break;
          case 'lambda_expression': {
            const ps = field(c, 'parameters');
            if (ps?.type === 'identifier') add(ps.text, null, null);
            else for (const p of named(ps)) p.type === 'identifier' ? add(p.text, null, null) : add(field(p, 'name')?.text, field(p, 'type'), null);
            break;
          }
        }
        if (!TYPE_DECLS.has(c.type)) visit(c);
      }
    };
    if (m.body) visit(m.body);
    m.locals = out;
    return out;
  }

  private anonAt(n: Node, m: JMethod): { inside: boolean; base: JType | null } {
    for (let p = n.parent; p && p.id !== m.node.id; p = p.parent) {
      if (p.type !== 'class_body') continue;
      const owner = p.parent;
      if (owner?.type === 'object_creation_expression') {
        const r = this.resolveType(field(owner, 'type'), this.ctxOf(m));
        return { inside: true, base: r?.k === 'type' ? r.t : null };
      }
      if (owner && (TYPE_DECLS.has(owner.type) || owner.type === 'enum_constant')) return { inside: true, base: null };
    }
    return { inside: false, base: null };
  }

  private refToVal(r: Ref | null, conf: Confidence, rule: string): JVal | null {
    if (!r) return null;
    return r.k === 'type' ? { k: 'inst', t: r.t, conf, rule } : { k: 'ext', fqn: r.fqn };
  }

  private localValue(l: Local, m: JMethod, depth: number): JVal | null {
    if (l.type && !(l.type.type === 'type_identifier' && l.type.text === 'var')) return this.refToVal(this.resolveType(l.type, this.ctxOf(m)), 'exact', 'java-declared-type');
    return l.init ? this.valueOf(l.init, m, depth + 1) : null;
  }

  valueOf(e: Node, m: JMethod, depth = 0): JVal | null {
    if (depth > 20) return null;
    const ctx = this.ctxOf(m);
    switch (e.type) {
      case 'identifier': {
        const ls = this.locals(m).get(e.text);
        if (ls?.length) {
          const vals = ls.map((l) => this.localValue(l, m, depth));
          const first = vals[0];
          return vals.every((v) => v && first && v.k === first.k && (v.k !== 'inst' || (first.k === 'inst' && v.t === first.t))) ? first : null;
        }
        for (let t: JType | null = m.type; t; t = t.outer) {
          const f = this.fieldOf(t, e.text);
          if (f) return f.self ? { k: 'inst', t: f.owner, conf: 'exact', rule: 'java-enum-constant' } : this.refToVal(this.resolveType(f.type, { file: f.owner.file, type: f.owner, method: null }), 'exact', 'java-field-type');
        }
        const sf = ctx.file.staticSingle.get(e.text);
        if (sf) {
          const owner = this.byFqn.get(sf[0]);
          const f = owner ? this.fieldOf(owner, e.text) : null;
          if (f) return f.self ? { k: 'inst', t: f.owner, conf: 'exact', rule: 'java-enum-constant' } : this.refToVal(this.resolveType(f.type, { file: f.owner.file, type: f.owner, method: null }), 'exact', 'java-field-type');
          return { k: 'ext', fqn: `${sf[0]}.${e.text}` };
        }
        const r = this.resolveSimple(e.text, ctx);
        if (r?.k === 'type') return { k: 'static', t: r.t };
        if ([...this.packages].some((p) => p === e.text || p.startsWith(`${e.text}.`))) return { k: 'pkg', name: e.text };
        return r && !r.fqn.startsWith('?.') ? { k: 'ext', fqn: r.fqn } : null;
      }
      case 'this': {
        const a = this.anonAt(e, m);
        if (a.inside) return a.base ? { k: 'inst', t: a.base, conf: 'inferred', rule: 'java-anonymous-class' } : null;
        return { k: 'inst', t: m.type, conf: 'exact', rule: 'java-this' };
      }
      case 'parenthesized_expression':
        return named(e)[0] ? this.valueOf(named(e)[0], m, depth + 1) : null;
      case 'object_creation_expression':
        return this.refToVal(this.resolveType(field(e, 'type'), ctx), 'exact', 'java-new');
      case 'cast_expression':
        return this.refToVal(this.resolveType(field(e, 'type'), ctx), 'exact', 'java-cast');
      case 'string_literal':
      case 'text_block':
        return { k: 'ext', fqn: 'java.lang.String' };
      case 'class_literal':
        return { k: 'ext', fqn: 'java.lang.Class' };
      case 'ternary_expression': {
        const a = field(e, 'consequence');
        const b = field(e, 'alternative');
        const va = a ? this.valueOf(a, m, depth + 1) : null;
        const vb = b ? this.valueOf(b, m, depth + 1) : null;
        if (va?.k === 'inst' && vb?.k === 'inst' && va.t === vb.t) return { ...va, conf: 'inferred', rule: 'java-ternary' };
        return va && vb && va.k === 'ext' && vb.k === 'ext' && va.fqn === vb.fqn ? va : null;
      }
      case 'field_access': {
        const obj = field(e, 'object');
        const name = field(e, 'field')?.text;
        if (!obj || !name) return null;
        if (field(e, 'field')?.type === 'this') {
          const r = obj.type === 'identifier' ? this.resolveSimple(obj.text, ctx) : null;
          return r?.k === 'type' ? { k: 'inst', t: r.t, conf: 'exact', rule: 'java-outer-this' } : null;
        }
        const base = this.valueOf(obj, m, depth + 1);
        if (!base) return null;
        if (base.k === 'pkg') {
          const fq = `${base.name}.${name}`;
          const t = this.byFqn.get(fq);
          return t ? { k: 'static', t } : { k: 'pkg', name: fq };
        }
        if (base.k === 'ext') return { k: 'ext', fqn: `${base.fqn}.${name}` };
        if (base.k === 'static') {
          const nt = this.memberType(base.t, name);
          if (nt) return { k: 'static', t: nt };
        }
        const f = this.fieldOf(base.t, name);
        if (!f) return null;
        return f.self ? { k: 'inst', t: f.owner, conf: 'exact', rule: 'java-enum-constant' } : this.refToVal(this.resolveType(f.type, { file: f.owner.file, type: f.owner, method: null }), base.k === 'inst' ? base.conf : 'exact', 'java-field-type');
      }
      case 'method_invocation': {
        const o = this.resolveCall(e, m, depth + 1);
        if (o.kind === 'external') return { k: 'ext', fqn: '?' };
        if (o.kind !== 'resolved' || !o.targets.length) return null;
        const primary = o.targets.filter((t) => t.rule !== 'java-dynamic-dispatch');
        const rets = (primary.length ? primary : o.targets).map((t) => this.resolveType(t.m.ret, this.ctxOf(t.m)));
        const first = rets[0];
        if (!first || !rets.every((r) => r && r.k === first.k && (r.k === 'type' ? first.k === 'type' && r.t === first.t : first.k === 'ext' && r.fqn === first.fqn))) return null;
        const conf: Confidence = o.targets.every((t) => t.conf === 'exact') ? 'exact' : 'inferred';
        return this.refToVal(first, conf, 'java-return-type');
      }
      default:
        return null;
    }
  }

  private argType(a: Node, m: JMethod): { name: string; t?: JType } | null {
    switch (a.type) {
      case 'string_literal':
      case 'text_block':
        return { name: 'String' };
      case 'decimal_integer_literal':
      case 'hex_integer_literal':
      case 'octal_integer_literal':
      case 'binary_integer_literal':
        return { name: /[lL]$/.test(a.text) ? 'long' : 'int' };
      case 'decimal_floating_point_literal':
      case 'hex_floating_point_literal':
        return { name: /[fF]$/.test(a.text) ? 'float' : 'double' };
      case 'true':
      case 'false':
        return { name: 'boolean' };
      case 'character_literal':
        return { name: 'char' };
      case 'null_literal':
        return { name: '*null' };
    }
    if (a.type === 'identifier') {
      const declared = this.locals(m).get(a.text)?.[0]?.type ?? (this.locals(m).has(a.text) ? null : this.fieldOf(m.type, a.text)?.type ?? null);
      if (declared && (declared.type === 'integral_type' || declared.type === 'floating_point_type' || declared.type === 'boolean_type')) return { name: declared.text };
    }
    const v = this.valueOf(a, m, 18);
    if (v?.k === 'inst') return { name: v.t.name, t: v.t };
    if (v?.k === 'ext' && !v.fqn.startsWith('?.')) return { name: lastSegment(v.fqn) };
    return null;
  }

  private paramTypeName(p: Param, m: JMethod): string | null {
    if (!p.type) return null;
    if (p.type.type === 'integral_type' || p.type.type === 'floating_point_type' || p.type.type === 'boolean_type') return p.type.text;
    if (p.type.type === 'array_type') return `${p.type.text.replace(/\s+/g, '')}`;
    const r = this.resolveType(p.type, this.ctxOf(m));
    return r ? (r.k === 'type' ? r.t.name : lastSegment(r.fqn)) : null;
  }

  private compatible(a: { name: string; t?: JType }, p: string): boolean {
    if (a.name === p || BOX[a.name] === p || BOX[p] === a.name || p === 'Object') return true;
    if (a.name === '*null') return !PRIMITIVES.has(p);
    if (a.t) return this.isSubtype(a.t, p);
    if (['int', 'short', 'byte', 'char'].includes(a.name) && ['long', 'float', 'double', 'int'].includes(p)) return true;
    return false;
  }

  /** Overloads that accept the call's arguments: by count, then by the argument types that are known. */
  private choose(cands: JMethod[], args: Node[], caller: JMethod): { ms: JMethod[]; exact: boolean } {
    const arity = cands.filter((c) => c.params.length === args.length || (c.params.at(-1)?.varargs && args.length >= c.params.length - 1));
    if (arity.length <= 1) return { ms: arity, exact: true };
    const types = args.map((a) => this.argType(a, caller));
    const fit = arity.filter((c) =>
      types.every((t, i) => {
        const p = c.params[Math.min(i, c.params.length - 1)];
        const pn = p ? this.paramTypeName(p, c) : null;
        if (!t || !pn) return true;
        return this.compatible(t, p.varargs && i >= c.params.length - 1 ? pn.replace(/\[\]$/, '').replace(/\.\.\.$/, '') : pn);
      }),
    );
    if (fit.length === 1) return { ms: fit, exact: true };
    return { ms: fit.length ? fit : arity, exact: false };
  }

  private dispatch(base: JType, target: JMethod): JMethod[] {
    const out: JMethod[] = [];
    const seen = new Set<JType>([base]);
    const queue = [...(this.subtypes.get(base) ?? [])];
    while (queue.length) {
      const s = queue.shift()!;
      if (seen.has(s)) continue;
      seen.add(s);
      const impl = s.methods.find((x) => x.kind === 'method' && x.name === target.name && x.params.length === target.params.length && !x.isAbstract);
      if (impl && impl !== target) out.push(impl);
      queue.push(...(this.subtypes.get(s) ?? []));
    }
    if (out.length > DISPATCH_CAP) this.dispatchCapped++;
    return out.slice(0, DISPATCH_CAP);
  }

  private targetsOn(recv: JType, name: string, args: Node[], caller: JMethod, conf: Confidence, rule: string, staticOnly: boolean, includeSelf = true): Outcome {
    const found = this.lookup(recv, name, includeSelf);
    const cands = staticOnly ? found.methods.filter((x) => x.isStatic) : found.methods;
    if (!cands.length) {
      if (found.external || OBJECT_METHODS.has(name)) return { kind: 'external' };
      return { kind: 'missing', rule: 'unresolved-method', severity: 'warning', check: 'java-method-check', message: `'${recv.qual}' has no method '${name}'.`, detail: `No class or interface in ${recv.qual}'s hierarchy declares '${name}', and all of them are in this project.` };
    }
    const { ms, exact } = this.choose(cands, args, caller);
    if (!ms.length) return found.external ? { kind: 'external' } : { kind: 'unknown' };
    const c: Confidence = exact && conf === 'exact' ? 'exact' : 'inferred';
    const targets: Target[] = ms.map((x) => ({ m: x, conf: c, rule: exact ? rule : 'java-overload', via: `${name}()` }));
    for (const x of ms) {
      if (x.isStatic || x.isPrivate) continue;
      if (x.isAbstract || recv.kind === 'interface' || recv.abstract) for (const impl of this.dispatch(recv, x)) targets.push({ m: impl, conf: 'inferred', rule: 'java-dynamic-dispatch', via: `${recv.name}.${name}() implemented by ${impl.type.qual}` });
    }
    return { kind: 'resolved', targets };
  }

  private resolveCall(call: Node, m: JMethod, depth = 0): Outcome {
    if (depth > 20) return { kind: 'unknown' };
    const ctx = this.ctxOf(m);
    if (call.type === 'object_creation_expression') {
      const r = this.resolveType(field(call, 'type'), ctx);
      if (r?.k !== 'type') return r ? { kind: 'external' } : { kind: 'unknown' };
      const ctors = r.t.methods.filter((x) => x.kind === 'ctor');
      if (!ctors.length) return { kind: 'resolved', targets: [] };
      const { ms, exact } = this.choose(ctors, named(field(call, 'arguments')), m);
      return { kind: 'resolved', targets: ms.map((x) => ({ m: x, conf: exact ? 'exact' : 'inferred', rule: exact ? 'java-constructor' : 'java-overload', via: `new ${r.t.name}()` })) };
    }
    if (call.type === 'explicit_constructor_invocation') {
      const which = field(call, 'constructor')?.type;
      const args = named(field(call, 'arguments'));
      const owner = which === 'super' ? this.supers(m.type).find((s, i) => i === 0 && m.type.kind === 'class' && m.type.superNode) : ({ k: 'type', t: m.type } as Ref);
      if (!owner) return { kind: 'external' };
      if (owner.k === 'ext') return { kind: 'external' };
      const ctors = owner.t.methods.filter((x) => x.kind === 'ctor');
      if (!ctors.length) return { kind: 'resolved', targets: [] };
      const { ms, exact } = this.choose(ctors, args, m);
      return { kind: 'resolved', targets: ms.map((x) => ({ m: x, conf: exact ? 'exact' : 'inferred', rule: exact ? (which === 'super' ? 'java-super-constructor' : 'java-this-constructor') : 'java-overload', via: `${which}()` })) };
    }
    if (call.type === 'method_reference') {
      const parts = named(call);
      const nameNode = parts[parts.length - 1];
      const isNew = call.children.some((c) => c?.type === 'new');
      const target = parts[0];
      let recv: JType | null = null;
      if (target.type === 'this') recv = m.type;
      else if (target.type === 'super') {
        const s = this.supers(m.type)[0];
        recv = s?.k === 'type' ? s.t : null;
      } else {
        const v = this.valueOf(target, m, depth + 1) ?? this.refToVal(this.resolveType(target, ctx), 'exact', 'java-method-reference');
        if (v?.k === 'ext') return { kind: 'external' };
        recv = v && (v.k === 'inst' || v.k === 'static') ? v.t : null;
      }
      if (!recv) return { kind: 'unknown' };
      const ms = isNew ? recv.methods.filter((x) => x.kind === 'ctor') : this.lookup(recv, nameNode.text).methods;
      if (!ms.length) return isNew || this.openHierarchy(recv) ? { kind: 'external' } : { kind: 'unknown' };
      return { kind: 'resolved', targets: ms.map((x) => ({ m: x, conf: 'inferred' as const, rule: 'java-method-reference', via: `${recv!.name}::${isNew ? 'new' : nameNode.text}` })) };
    }
    const obj = field(call, 'object');
    const name = field(call, 'name')?.text ?? '';
    const args = named(field(call, 'arguments'));
    if (!obj) return this.unqualified(call, name, args, m);
    if (obj.type === 'super') {
      const out = this.targetsOn(m.type, name, args, m, 'exact', 'java-super-call', false, false);
      return out.kind === 'missing' ? { kind: 'external' } : out;
    }
    if (obj.type === 'this') {
      const a = this.anonAt(call, m);
      if (a.inside) return a.base ? this.targetsOn(a.base, name, args, m, 'inferred', 'java-anonymous-class', false) : { kind: 'unknown' };
      const out = this.targetsOn(m.type, name, args, m, 'exact', 'java-this-call', false);
      return out.kind === 'missing' ? { ...out, rule: 'unresolved-reference', severity: 'error', check: 'java-name-check', message: `Cannot find method '${name}' in ${m.type.qual}.` } : out;
    }
    const v = this.valueOf(obj, m, depth + 1);
    if (!v) return { kind: 'unknown' };
    if (v.k === 'ext') return { kind: 'external' };
    if (v.k === 'pkg') return { kind: 'unknown' };
    if (v.k === 'static') return this.targetsOn(v.t, name, args, m, 'exact', 'java-static-call', true);
    const out = this.targetsOn(v.t, name, args, m, v.conf, v.conf === 'exact' ? 'java-method' : v.rule, false);
    return out.kind === 'missing' && v.conf !== 'exact' ? { kind: 'unknown' } : out;
  }

  private unqualified(call: Node, name: string, args: Node[], m: JMethod): Outcome {
    const anon = this.anonAt(call, m);
    const scopes: JType[] = [];
    if (anon.base) scopes.push(anon.base);
    for (let t: JType | null = m.type; t; t = t.outer) scopes.push(t);
    let open = anon.inside && !anon.base;
    for (const [i, t] of scopes.entries()) {
      const found = this.lookup(t, name);
      if (found.methods.length) {
        const viaAnon = !!anon.base && i === 0;
        const out = this.targetsOn(t, name, args, m, viaAnon ? 'inferred' : 'exact', viaAnon ? 'java-anonymous-class' : t === m.type ? 'java-call' : 'java-outer-call', false);
        if (out.kind !== 'missing') return out;
      }
      if (found.external) open = true;
    }
    const owners = m.type.file.staticSingle.get(name);
    if (owners) {
      for (const o of owners) {
        const t = this.byFqn.get(o);
        if (t) return this.targetsOn(t, name, args, m, 'exact', 'java-static-import', true);
      }
      return { kind: 'external' };
    }
    for (const o of m.type.file.staticOnDemand) {
      const t = this.byFqn.get(o);
      if (!t) {
        open = true;
        continue;
      }
      const out = this.targetsOn(t, name, args, m, 'exact', 'java-static-import', true);
      if (out.kind === 'resolved') return out;
    }
    if (open || OBJECT_METHODS.has(name)) return { kind: 'external' };
    return { kind: 'missing', rule: 'unresolved-reference', severity: 'error', check: 'java-name-check', message: `Cannot find method '${name}' in ${m.type.qual}.`, detail: `'${name}' is not declared in ${m.type.qual}, its project supertypes, its enclosing classes or a static import, and none of them extends a class from outside the project.` };
  }

  // ----- emission -----

  private addNode(n: GraphNode, f: JFile, at: Node | null) {
    this.nodes.push(n);
    if (at) (this.ranges.get(f.path) ?? this.ranges.set(f.path, []).get(f.path)!).push({ id: n.id, start: at.startIndex, end: at.endIndex });
  }

  private stereotype(t: JType): string | null {
    if (t.annotations.some((a) => /^(EnableWebSecurity|EnableWebFluxSecurity|EnableMethodSecurity|EnableGlobalMethodSecurity|EnableReactiveMethodSecurity)$/.test(a.name))) return 'security-config';
    if (t.annotations.some((a) => a.name === 'FeignClient' || a.name === 'HttpExchange')) return 'http-client';
    if (t.annotations.some((a) => a.name === 'Mapper') && t.kind === 'interface') return 'repository';
    for (const a of t.annotations) for (const [re, role] of STEREOTYPES) if (re.test(a.name)) return role;
    if (t.kind === 'interface' && t.ifaceNodes.some((n) => REPOSITORY_BASE.test(lastSegment((n.type === 'generic_type' ? named(n)[0]?.text : n.text) ?? '')))) return 'repository';
    return null;
  }

  private emitModule(f: JFile) {
    const primary = f.types.find((t) => t.isPublic) ?? f.types[0];
    const lines = f.source.split('\n').length;
    const doc = javadoc(primary.node);
    const manifest = this.input.groups.moduleDescription(f.path);
    this.addNode(
      {
        id: f.id,
        kind: 'module',
        label: this.input.groups.moduleLabel(f.path) ?? primary.name,
        parentId: this.input.groups.featureFor(f.path),
        span: { path: f.path, startLine: 1, endLine: lines },
        detail: {
          path: f.path,
          language: 'java',
          role: this.stereotype(primary) ?? primary.kind,
          ...(manifest ? { description: manifest, descriptionSource: 'manifest' as const } : doc ? { description: doc, descriptionSource: 'javadoc' as const } : {}),
          contentHash: shortHash(f.source),
        },
      },
      f,
      f.tree.rootNode,
    );
  }

  private route(m: JMethod): string | undefined {
    // Declarative HTTP clients use the same mapping annotations to describe the requests they send.
    for (let t: JType | null = m.type; t; t = t.outer) if (t.annotations.some((a) => a.name === 'FeignClient' || a.name === 'HttpExchange')) return undefined;
    const prefixOf = (t: JType): string => {
      const outer = t.outer ? prefixOf(t.outer) : '';
      for (const a of t.annotations) {
        if (a.name === 'RequestMapping' || a.name === 'Path') return joinPath(outer, stringValue(annotationArg(a.node, a.name === 'Path' ? ['value'] : ['value', 'path'])) ?? '');
      }
      return outer;
    };
    for (const a of m.annotations) {
      const verb = SPRING_MAPPING[a.name];
      if (!verb) continue;
      let v = verb;
      if (verb === 'REQUEST') {
        const methodArg = annotationArg(a.node, ['method'])?.text ?? '';
        v = /RequestMethod\.(\w+)/.exec(methodArg)?.[1] ?? 'ANY';
      }
      const raw = annotationArg(a.node, ['value', 'path']);
      const paths = raw?.type === 'element_value_array_initializer' ? named(raw).map((x) => stringValue(x) ?? '…') : [stringValue(raw) ?? (raw ? '…' : '')];
      return `${v} ${joinPath(prefixOf(m.type), paths[0])}${paths.length > 1 ? ` (+${paths.length - 1})` : ''}`;
    }
    const verb = m.annotations.find((a) => JAXRS_VERB.has(a.name));
    if (verb) {
      const p = m.annotations.find((a) => a.name === 'Path');
      return `${verb.name} ${joinPath(prefixOf(m.type), p ? (stringValue(annotationArg(p.node, ['value'])) ?? '…') : '')}`;
    }
    return undefined;
  }

  private signature(m: JMethod): string {
    const f = m.type.file;
    if (m.kind === 'init') return `field initializers and initializer blocks of ${m.type.qual}`;
    const mods = modifiersOf(m.node);
    let start = m.node.startIndex;
    if (mods) {
      const first = mods.children.find((c) => c && c.type !== 'annotation' && c.type !== 'marker_annotation' && c.type !== 'line_comment' && c.type !== 'block_comment');
      start = first ? first.startIndex : (named(m.node).find((c) => c.type !== 'modifiers')?.startIndex ?? m.node.startIndex);
    }
    const end = m.body ? m.body.startIndex : m.node.endIndex;
    return clip(f.source.slice(start, end).replace(/;\s*$/, ''), 160);
  }

  private emitMethod(m: JMethod) {
    const f = m.type.file;
    const route = this.route(m);
    const role =
      m.kind === 'init' ? 'initializer'
      : m.kind === 'ctor' ? 'constructor'
      : route ? 'route'
      : m.isStatic && m.name === 'main' && m.params.length === 1 ? 'entry'
      : m.isAbstract ? (m.type.kind === 'interface' ? 'interface method' : 'abstract method')
      : 'method';
    const doc = m.kind === 'init' ? undefined : javadoc(m.node);
    let span: Span;
    if (m.kind === 'init') {
      const first = m.type.initItems[0];
      const last = m.type.initItems[m.type.initItems.length - 1];
      span = { path: f.path, startLine: first.startPosition.row + 1, endLine: last.endPosition.row + 1 };
      for (const it of m.type.initItems) (this.ranges.get(f.path) ?? this.ranges.set(f.path, []).get(f.path)!).push({ id: m.id, start: it.startIndex, end: it.endIndex });
    } else span = spanOf(f.path, m.node);
    this.addNode(
      {
        id: m.id,
        kind: 'function',
        label: m.label,
        parentId: f.id,
        span,
        detail: {
          exported: m.isPublic && m.type.isPublic,
          signature: this.signature(m),
          contentHash: shortHash(m.kind === 'init' ? m.type.initItems.map((x) => x.text).join('\n') : m.node.text),
          language: 'java',
          role,
          ...(route ? { route } : {}),
          ...(doc ? { description: doc, descriptionSource: 'javadoc' as const } : route ? { description: route } : {}),
        },
      },
      f,
      m.kind === 'init' ? null : m.node,
    );
    if (m.kind === 'init') this.walk(m, m.type.initItems, m.id, '');
    else if (m.body) this.walk(m, named(m.body), m.id, '');
  }

  private stmtLabel(s: Node, src: string): string {
    const t = (n: Node | null) => clip(n?.text ?? '', 70);
    const head = (n: Node, body: Node | null) => clip(src.slice(n.startIndex, body ? body.startIndex : n.endIndex), 80);
    switch (s.type) {
      case 'if_statement':
        return `if ${t(field(s, 'condition'))}`;
      case 'for_statement':
      case 'enhanced_for_statement':
      case 'while_statement':
      case 'synchronized_statement':
        return head(s, field(s, 'body') ?? named(s).find((c) => c.type === 'block') ?? null);
      case 'do_statement':
        return `do … while ${t(field(s, 'condition'))}`;
      case 'try_statement':
        return 'try';
      case 'try_with_resources_statement':
        return `try ${t(field(s, 'resources'))}`;
      case 'catch_clause':
        return head(s, field(s, 'body'));
      case 'switch_expression':
      case 'switch_statement':
        return `switch ${t(field(s, 'condition'))}`;
      case 'switch_block_statement_group':
        return clip(named(s).filter((c) => c.type === 'switch_label').map((c) => (c.text.startsWith('default') ? 'default:' : `${c.text}:`)).join(' '), 80);
      case 'switch_rule': {
        const l = named(s).find((c) => c.type === 'switch_label');
        return `${l?.text ?? 'case'} ->`;
      }
      case 'field_declaration':
      case 'enum_constant':
        return clip(s.text.split('\n')[0]);
      case 'static_initializer':
        return 'static { … }';
      case 'block':
        return '{ … }';
      default:
        return clip(s.text.split('\n')[0]);
    }
  }

  private walk(m: JMethod, stmts: Node[], parentId: string, prefix: string): string | null {
    let prev: string | null = null;
    let first: string | null = null;
    const list = stmts.filter((s) => s.type !== 'line_comment' && s.type !== 'block_comment');
    list.forEach((s, i) => {
      const key = `${prefix}${i}`;
      const id = this.stmtNode(m, s, parentId, key);
      if (prev) this.flowEdges.push({ fromId: prev, toId: id, kind: 'next' });
      first ??= id;
      const child = (nodes: Node[], kind: FlowKind, suffix: string, from = id) => {
        const c = this.walk(m, nodes, from, `${key}.${suffix}.`);
        if (c) this.flowEdges.push({ fromId: from, toId: c, kind });
      };
      const asList = (n: Node | null): Node[] => (!n ? [] : n.type === 'block' || n.type === 'constructor_body' ? named(n) : [n]);
      const clause = (c: Node, kind: FlowKind, suffix: string, body: Node[]) => {
        const cid = this.stmtNode(m, c, id, `${key}.${suffix}`);
        this.flowEdges.push({ fromId: id, toId: cid, kind });
        const b = this.walk(m, body, cid, `${key}.${suffix}.`);
        if (b) this.flowEdges.push({ fromId: cid, toId: b, kind: 'body' });
      };
      switch (s.type) {
        case 'if_statement':
          child(asList(field(s, 'consequence')), 'then', 'then');
          if (field(s, 'alternative')) child(asList(field(s, 'alternative')), 'else', 'else');
          break;
        case 'for_statement':
        case 'enhanced_for_statement':
        case 'while_statement':
        case 'do_statement':
          child(asList(field(s, 'body')), 'body', 'body');
          break;
        case 'synchronized_statement':
          child(asList(field(s, 'body') ?? named(s).find((c) => c.type === 'block') ?? null), 'body', 'body');
          break;
        case 'labeled_statement':
          child(named(s).filter((c) => c.type !== 'identifier'), 'body', 'label');
          break;
        case 'block':
        case 'static_initializer':
          child(s.type === 'block' ? named(s) : named(named(s).find((c) => c.type === 'block') ?? null), 'body', 'block');
          break;
        case 'try_statement':
        case 'try_with_resources_statement': {
          child(asList(field(s, 'body')), 'body', 'try');
          let ci = 0;
          for (const c of named(s)) {
            if (c.type === 'catch_clause') clause(c, 'catch', `catch${ci++}`, asList(field(c, 'body')));
            else if (c.type === 'finally_clause') child(asList(named(c).find((x) => x.type === 'block') ?? null), 'finally', 'finally');
          }
          break;
        }
        case 'switch_expression':
        case 'switch_statement':
          named(field(s, 'body')).forEach((g, gi) => {
            if (g.type === 'switch_block_statement_group') clause(g, 'case', `case${gi}`, named(g).filter((c) => c.type !== 'switch_label'));
            else if (g.type === 'switch_rule') clause(g, 'case', `case${gi}`, named(g).filter((c) => c.type !== 'switch_label').flatMap((c) => asList(c)));
          });
          break;
      }
      prev = ['return_statement', 'throw_statement', 'break_statement', 'continue_statement', 'yield_statement'].includes(s.type) ? null : id;
    });
    return first;
  }

  private stmtNode(m: JMethod, s: Node, parentId: string, key: string): string {
    const id = `stmt:${m.type.file.path}#${m.qual}/${key}`;
    this.addNode({ id, kind: 'statement', label: this.stmtLabel(s, m.type.file.source), parentId, span: spanOf(m.type.file.path, s), detail: { statementKind: s.type } }, m.type.file, s);
    return id;
  }

  private emitInheritance(t: JType) {
    const sup = this.supers(t);
    const declared = [t.superNode, ...t.ifaceNodes].filter((n): n is Node => !!n);
    const offset = sup.length - declared.length;
    declared.forEach((n, i) => {
      const r = sup[offset + i];
      if (r?.k !== 'type' || r.t.file === t.file) return;
      const isExtends = n === t.superNode || t.kind === 'interface';
      this.edges.push({ fromId: t.file.id, toId: r.t.file.id, kind: 'inherits', span: spanOf(t.file.path, n), confidence: 'exact', rule: isExtends ? 'java-extends' : 'java-implements', via: `${t.name} ${isExtends ? 'extends' : 'implements'} ${r.t.name}` });
    });
  }

  private packageNode(group: string, fqn: string): string {
    const id = `res:package:java/${group}`;
    const used = this.packageNodes.get(group) ?? this.packageNodes.set(group, new Set()).get(group)!;
    used.add(packageOf(fqn) || fqn);
    return id;
  }

  private emitPackages() {
    for (const [group, used] of this.packageNodes) {
      const list = [...used].sort();
      this.nodes.push({
        id: `res:package:java/${group}`,
        kind: 'resource',
        label: group,
        parentId: null,
        span: null,
        detail: { resourceType: 'package', language: 'java', description: `External Java packages: ${list.slice(0, 4).join(', ')}${list.length > 4 ? `, and ${list.length - 4} more` : ''}` },
      });
    }
  }

  private emitImports(f: JFile) {
    const seen = new Set<string>();
    const link = (to: string, node: Node) => {
      if (to === f.id || seen.has(to)) return;
      seen.add(to);
      this.edges.push({ fromId: f.id, toId: to, kind: 'imports', span: spanOf(f.path, node), confidence: 'exact', rule: 'java-import' });
    };
    const referenced = new Set(f.tree.rootNode.descendantsOfType(['type_identifier', 'identifier']).map((n) => n?.text ?? ''));
    for (const imp of f.imports) {
      const ownerFqn = imp.isStatic && !imp.onDemand ? imp.fqn.slice(0, imp.fqn.lastIndexOf('.')) : imp.fqn;
      if (imp.onDemand && !imp.isStatic) {
        if (this.packages.has(imp.fqn) || this.byFqn.has(imp.fqn)) {
          for (const t of this.byFqn.values()) {
            const inPkg = t.fqn.slice(0, t.fqn.lastIndexOf('.')) === imp.fqn;
            if (inPkg && referenced.has(t.name) && t.file !== f) link(t.file.id, imp.node);
          }
          continue;
        }
        const g = packageGroup(imp.fqn + '.X');
        if (g) link(this.packageNode(g, imp.fqn), imp.node);
        continue;
      }
      const resolved = this.resolveDotted(ownerFqn.split('.'), { file: f, type: f.types[0], method: null });
      if (resolved?.k === 'type' && this.byFqn.has(ownerFqn)) {
        link(resolved.t.file.id, imp.node);
        continue;
      }
      const pkg = packageOf(ownerFqn);
      const projectPrefix = [...this.byFqn.keys()].find((k) => ownerFqn.startsWith(`${k}.`));
      if (this.generatedPackages().some((g) => ownerFqn === g || ownerFqn.startsWith(`${g}.`))) {
        this.generatedRefs++;
        continue;
      }
      if (this.packages.has(pkg) || projectPrefix) {
        this.finding(f, imp.node, 'missing-module', 'dependency', 'error', `Cannot find ${imp.isStatic ? 'the class of the static import' : 'type'} '${ownerFqn}'.`, { check: 'java-import-check', code: null, message: `The project has package '${projectPrefix ? packageOf(projectPrefix) : pkg}' but no type ${ownerFqn}.` });
        continue;
      }
      const g = packageGroup(ownerFqn);
      if (g) link(this.packageNode(g, ownerFqn), imp.node);
    }
  }

  private callsIn(m: JMethod): Node[] {
    const out: Node[] = [];
    const visit = (n: Node) => {
      if (n.type === 'method_invocation' || n.type === 'object_creation_expression' || n.type === 'explicit_constructor_invocation' || n.type === 'method_reference') out.push(n);
      for (const c of named(n)) visit(c);
    };
    if (m.kind === 'init') {
      for (const it of m.type.initItems) {
        if (it.type === 'enum_constant') {
          const args = field(it, 'arguments');
          if (args) {
            out.push(it);
            visit(args);
          }
        } else visit(it);
      }
    } else if (m.body) visit(m.body);
    return out;
  }

  private emitCalls(m: JMethod) {
    const f = m.type.file;
    const seen = new Set<string>();
    for (const call of this.callsIn(m)) {
      let o: Outcome;
      if (call.type === 'enum_constant') {
        const ctors = m.type.methods.filter((x) => x.kind === 'ctor');
        const { ms, exact } = this.choose(ctors, named(field(call, 'arguments')), m);
        o = { kind: 'resolved', targets: ms.map((x) => ({ m: x, conf: exact ? 'exact' : 'inferred', rule: exact ? 'java-enum-constant' : 'java-overload', via: `${field(call, 'name')?.text}(…)` })) };
      } else o = this.resolveCall(call, m);
      if (o.kind === 'external') this.counts.external++;
      else if (o.kind === 'unknown') this.counts.unknown++;
      else if (o.kind === 'missing') {
        this.counts.unknown++;
        const at = call.type === 'method_invocation' ? (field(call, 'name') ?? call) : call;
        this.finding(f, at, o.rule, 'code', o.severity, o.message, { check: o.check, code: null, message: o.detail });
      } else {
        if (!o.targets.length) continue;
        if (o.targets.every((t) => t.conf === 'exact')) this.counts.exact++;
        else this.counts.inferred++;
        for (const t of o.targets) {
          const key = `${t.m.id}|${call.startIndex}`;
          if (seen.has(key) || (t.m.id === m.id && call.type === 'method_reference')) continue;
          seen.add(key);
          this.edges.push({ fromId: m.id, toId: t.m.id, kind: 'calls', span: spanOf(f.path, call), confidence: t.conf, rule: t.rule, via: t.via });
          if (call.type !== 'method_reference') this.dataFlow(m, call, t.m);
        }
      }
    }
  }

  private dataFlow(m: JMethod, call: Node, target: JMethod) {
    const args = named(field(call, 'arguments'));
    const bindings = args.map((a, i) => {
      const p = target.params[Math.min(i, target.params.length - 1)];
      return { parameter: p ? (p.varargs && i >= target.params.length - 1 ? `${p.name}...` : p.name) : `(extra ${i + 1})`, argument: clip(a.text, 60) };
    });
    let resultBinding: string | null = null;
    const p = call.parent;
    if (p?.type === 'variable_declarator' && field(p, 'value')?.id === call.id) resultBinding = field(p, 'name')?.text ?? null;
    else if (p?.type === 'assignment_expression' && field(p, 'right')?.id === call.id) resultBinding = clip(field(p, 'left')?.text ?? '', 40);
    else if (p?.type === 'return_statement') resultBinding = 'return';
    this.dataFlows.push({ fromId: m.id, toId: target.id, span: spanOf(m.type.file.path, call), bindings, resultBinding });
  }

  private finding(f: JFile, at: Node, rule: string, category: Diagnostic['category'], severity: Diagnostic['severity'], message: string, evidence: Evidence) {
    const span = spanOf(f.path, at);
    let best: { id: string; start: number; end: number } | null = null;
    for (const r of this.ranges.get(f.path) ?? []) if (r.start <= at.startIndex && at.startIndex < r.end && (!best || r.end - r.start < best.end - best.start)) best = r;
    const key = `${rule}|${f.path}|${span.startLine}:${span.startColumn}`;
    if (this.diagnostics.some((d) => d.id === `diag:${shortHash(key + '|' + message)}`)) return;
    this.diagnostics.push({
      id: `diag:${shortHash(key + '|' + message)}`,
      category,
      severity,
      rule,
      message,
      moduleId: f.id,
      nodeId: best?.id ?? f.id,
      span,
      evidence: [evidence],
      causeStatus: 'confirmed',
      coverageLimit: false,
      affectedNodeIds: [],
      impactPaths: [],
    });
  }

  private syntaxFindings(f: JFile) {
    if (!f.tree.rootNode.hasError) return;
    let n = 0;
    const visit = (x: Node) => {
      if (n >= 10) return;
      if (x.isError || x.isMissing) {
        n++;
        this.finding(f, x, 'syntax-error', 'code', 'error', x.isMissing ? `Syntax error: missing '${x.type}'.` : `Syntax error near '${clip(x.text, 30)}'.`, { check: 'tree-sitter-java', code: x.isMissing ? 'MISSING' : 'ERROR', message: 'The parser could not read this code as Java.' });
        return;
      }
      for (const c of x.children) if (c) visit(c);
    };
    visit(f.tree.rootNode);
  }
}

export const javaAdapter: LanguageAdapter = {
  name: 'CodeGraph Java analyzer',
  languages: ['java'],
  analyze: (input) => new JavaAnalysis(input).run(),
};

