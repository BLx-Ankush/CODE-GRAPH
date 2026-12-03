import ts from 'typescript';
import path from 'node:path';
import type {
  BuildStatus, Coverage, DataFlow, Diagnostic, Evidence, FlowEdge, FlowKind, GraphEdge, GraphNode, SourceFile, Span,
} from '../types.js';
import { shortHash } from '../util.js';
import { isScriptPath, isSourcePath, isTestPath, isToolingConfig } from '../project/paths.js';

export const ROOT = '/project';
export const TS_VERSION = ts.version;
const libDir = path.dirname(ts.getDefaultLibFilePath({})).replace(/\\/g, '/');
const libCache = new Map<string, ts.SourceFile>();

export interface Manifest {
  name?: string;
  features?: { name: string; description?: string; paths: string[] }[];
  modules?: Record<string, { label?: string; description?: string }>;
}

export interface AnalysisResult {
  nodes: GraphNode[];
  edges: GraphEdge[];
  flowEdges: FlowEdge[];
  dataFlows: DataFlow[];
  diagnostics: Diagnostic[];
  buildStatus: BuildStatus;
  coverage: Coverage;
  checkFileImports: Record<string, string[]>;
  checkFileErrors: Record<string, string[]>;
  compilerOptions: ts.CompilerOptions;
  importStyle: 'extensionless' | 'js-extension';
  appName: string;
}

const DEFAULT_OPTIONS: ts.CompilerOptions = {
  target: ts.ScriptTarget.ES2022,
  module: ts.ModuleKind.ESNext,
  moduleResolution: ts.ModuleResolutionKind.Bundler,
  strict: true,
  esModuleInterop: true,
  skipLibCheck: true,
  jsx: ts.JsxEmit.ReactJSX,
};

const COVERAGE_CODES = new Set([7016, 2688, 7026, 2875, 2580, 2591, 2582, 2593, 2503, 2584]);
const UNRESOLVED_CODES = new Set([2304, 2552, 2662, 2663]);

const toRel = (f: string) => {
  const n = f.replace(/\\/g, '/');
  return n.startsWith(ROOT + '/') ? n.slice(ROOT.length + 1) : null;
};

/**
 * Installed npm packages (project/deps.ts), mounted read-only at <dir>/node_modules
 * inside the virtual project so module resolution finds them where the real project would.
 */
export interface PackageMount {
  dir: string;
  modulesDir: string;
}

/** Parsed declaration files of installed packages, reused across analyses (install folders never change). */
const depCache = new Map<string, ts.SourceFile>();
const DEP_CACHE_MAX = 20000;
const inPackages = (rel: string) => rel === 'node_modules' || rel.startsWith('node_modules/') || rel.includes('/node_modules/');

export function createHost(files: Map<string, string>, mounts: PackageMount[] = []): ts.CompilerHost {
  const dirs = new Set<string>(['']);
  const addDirs = (p: string) => {
    let d = path.posix.dirname(p);
    while (d !== '.' && d !== '') {
      dirs.add(d);
      d = path.posix.dirname(d);
    }
  };
  for (const p of files.keys()) addDirs(p);
  const mnt = mounts.map((m) => ({ virt: m.dir ? `${m.dir}/node_modules` : 'node_modules', real: m.modulesDir.replace(/\\/g, '/').replace(/\/$/, '') }));
  for (const m of mnt) {
    dirs.add(m.virt);
    addDirs(m.virt);
  }
  /** Real path of a project-relative path inside a mounted node_modules, or null. */
  const realOf = (rel: string): string | null => {
    for (const m of mnt) {
      if (rel === m.virt) return m.real;
      if (rel.startsWith(m.virt + '/')) return m.real + rel.slice(m.virt.length);
    }
    return null;
  };
  const isLib = (f: string) => f.replace(/\\/g, '/').startsWith(libDir);
  const readFile = (f: string) => {
    const r = toRel(f);
    if (r !== null) {
      const real = realOf(r);
      return real ? ts.sys.readFile(real) : files.get(r);
    }
    return isLib(f) ? ts.sys.readFile(f) : undefined;
  };
  return {
    getSourceFile(fileName, lang) {
      const r = toRel(fileName);
      const real = r !== null ? realOf(r) : null;
      if (real) {
        const key = `${real}|${fileName}|${typeof lang === 'object' ? `${lang.languageVersion}|${lang.impliedNodeFormat ?? ''}` : lang}`;
        let sf = depCache.get(key);
        if (!sf) {
          const text = ts.sys.readFile(real);
          if (text === undefined) return undefined;
          sf = ts.createSourceFile(fileName, text, lang, false);
          if (/\.d\.[cm]?ts$/.test(fileName)) {
            if (depCache.size >= DEP_CACHE_MAX) depCache.clear();
            depCache.set(key, sf);
          }
        }
        return sf;
      }
      if (isLib(fileName)) {
        const key = `${fileName}|${typeof lang === 'object' ? lang.languageVersion : lang}`;
        let sf = libCache.get(key);
        if (!sf) {
          const text = ts.sys.readFile(fileName);
          if (text === undefined) return undefined;
          sf = ts.createSourceFile(fileName, text, lang, false);
          libCache.set(key, sf);
        }
        return sf;
      }
      const text = readFile(fileName);
      return text === undefined ? undefined : ts.createSourceFile(fileName, text, lang, true);
    },
    getDefaultLibFileName: (o) => ts.getDefaultLibFilePath(o).replace(/\\/g, '/'),
    writeFile: () => {},
    getCurrentDirectory: () => ROOT,
    getCanonicalFileName: (f) => f,
    useCaseSensitiveFileNames: () => true,
    getNewLine: () => '\n',
    fileExists: (f) => {
      const r = toRel(f);
      if (r !== null) {
        const real = realOf(r);
        return real ? ts.sys.fileExists(real) : files.has(r);
      }
      return isLib(f) && ts.sys.fileExists(f);
    },
    readFile,
    directoryExists: (d) => {
      const n = d.replace(/\\/g, '/').replace(/\/$/, '');
      if (n === ROOT) return true;
      const r = toRel(n + '/');
      if (r !== null) {
        const rel = r.replace(/\/$/, '');
        const real = realOf(rel);
        return real ? ts.sys.directoryExists(real) : dirs.has(rel);
      }
      return n.startsWith(libDir) || libDir.startsWith(n);
    },
    getDirectories: (d) => {
      const n = d.replace(/\\/g, '/').replace(/\/$/, '');
      const base = n === ROOT ? '' : toRel(n + '/')?.replace(/\/$/, '');
      if (base === undefined || base === null) return [];
      const real = base ? realOf(base) : null;
      if (real) return ts.sys.directoryExists(real) ? ts.sys.getDirectories(real) : [];
      const out = new Set<string>();
      for (const dir of dirs) {
        if (!dir) continue;
        const parent = path.posix.dirname(dir);
        if ((parent === '.' ? '' : parent) === base) out.add(path.posix.basename(dir));
      }
      return [...out];
    },
  };
}

function loadOptions(files: Map<string, string>, host: ts.CompilerHost) {
  const notes: string[] = [];
  const reasons: string[] = [];
  const configDiags: ts.Diagnostic[] = [];
  let options: ts.CompilerOptions = { ...DEFAULT_OPTIONS };
  const text = files.get('tsconfig.json');
  if (text === undefined) {
    notes.push('No tsconfig.json at the project root; analyzed with strict, ES2022, ESNext modules and Bundler resolution.');
  } else {
    const parsed = ts.parseConfigFileTextToJson(ROOT + '/tsconfig.json', text);
    if (parsed.error) {
      configDiags.push(parsed.error);
      reasons.push('tsconfig.json could not be parsed; default compiler options were used.');
    } else {
      const parseHost: ts.ParseConfigHost = {
        useCaseSensitiveFileNames: true,
        readDirectory: () => [],
        fileExists: (f) => host.fileExists(f),
        readFile: (f) => host.readFile(f),
      };
      const cfg = ts.parseJsonConfigFileContent(parsed.config, parseHost, ROOT, undefined, ROOT + '/tsconfig.json');
      for (const e of cfg.errors) {
        if (e.code === 18003) continue;
        if (e.code === 6053) reasons.push(`Extended configuration is outside the selected folder: ${ts.flattenDiagnosticMessageText(e.messageText, ' ')}`);
        else configDiags.push(e);
      }
      if (Array.isArray(parsed.config?.references) && parsed.config.references.length) reasons.push('Project references are not followed; only files in the selected folder are analyzed.');
      if (parsed.config?.include || parsed.config?.files || parsed.config?.exclude) notes.push('All submitted TypeScript files are analyzed; tsconfig include/exclude lists are not applied.');
      options = { ...cfg.options };
    }
  }
  for (const k of ['composite', 'incremental', 'tsBuildInfoFile', 'declaration', 'declarationMap', 'emitDeclarationOnly', 'outFile', 'outDir', 'rootDir', 'sourceMap'] as const) delete options[k];
  options.noEmit = true;
  options.skipLibCheck = true;
  // JavaScript sources join the graph; they are type-checked only if the project already asks for it.
  options.allowJs = true;
  if (options.checkJs === undefined) options.checkJs = false;
  options.maxNodeModuleJsDepth = 0;
  // A nested app (for example frontend/ with its own bundler config) still parses JSX under the root options.
  if (options.jsx === undefined) options.jsx = ts.JsxEmit.ReactJSX;
  if (!options.ignoreDeprecations) options.ignoreDeprecations = '6.0';
  return { options, notes, reasons, configDiags };
}

const clip = (t: string, n = 80) => {
  const s = t.replace(/\s+/g, ' ').trim();
  return s.length > n ? s.slice(0, n - 1) + '…' : s;
};

interface Range { id: string; path: string; pos: number; end: number }
interface RawDiag {
  key: string;
  category: Diagnostic['category'];
  severity: Diagnostic['severity'];
  rule: string;
  message: string;
  path: string | null;
  pos: number;
  span: Span | null;
  evidence: Evidence[];
  coverageLimit: boolean;
}

export function analyzeProject(input: { displayName: string; files: SourceFile[]; checkFiles?: SourceFile[]; packages?: PackageMount[] }): AnalysisResult {
  const fileMap = new Map<string, string>();
  for (const f of input.files) fileMap.set(f.path, f.content);
  const checkPaths = new Set((input.checkFiles ?? []).map((f) => f.path));
  for (const f of input.checkFiles ?? []) fileMap.set(f.path, f.content);
  const host = createHost(fileMap, input.packages ?? []);
  const { options, notes, reasons, configDiags } = loadOptions(fileMap, host);
  let manifest: Manifest = {};
  const manifestText = fileMap.get('codegraph.json');
  if (manifestText) {
    try {
      manifest = JSON.parse(manifestText);
    } catch {
      reasons.push('codegraph.json could not be parsed; folder-based feature groups were used.');
    }
  }
  const sourcePaths = [...fileMap.keys()].filter(isSourcePath).sort();
  const tooling = sourcePaths.filter((p) => !checkPaths.has(p) && !isTestPath(p) && isToolingConfig(p));
  const displayed = new Set(sourcePaths.filter((p) => !checkPaths.has(p) && !isTestPath(p) && !p.endsWith('.d.ts') && !isToolingConfig(p)));
  const hiddenTests = sourcePaths.filter((p) => !checkPaths.has(p) && isTestPath(p));
  if (hiddenTests.length) notes.push(`${hiddenTests.length} project test file(s) are excluded from the map and were not executed.`);
  if (tooling.length) notes.push(`${tooling.length} build and tool config file(s) are analyzed but not shown as modules: ${tooling.slice(0, 5).join(', ')}${tooling.length > 5 ? ', …' : ''}.`);
  const scripts = [...displayed].filter(isScriptPath).length;
  if (scripts) notes.push(`${scripts} JavaScript file(s) are mapped as modules with their functions, imports and calls${options.checkJs ? ' and type-checked (checkJs)' : ', without type checking'}.`);

  const program = ts.createProgram({ rootNames: sourcePaths.map((p) => `${ROOT}/${p}`), options, host });
  const checker = program.getTypeChecker();

  const nodes: GraphNode[] = [];
  const edges: GraphEdge[] = [];
  const edgeKeys = new Set<string>();
  const flowEdges: FlowEdge[] = [];
  const dataFlows: DataFlow[] = [];
  const ranges: Range[] = [];
  const declToFn = new Map<ts.Node, string>();
  const fnOwner = new Map<ts.Node, string>();
  const classCtor = new Map<ts.Node, string>();
  const refFindings: { path: string; pos: number; name: string }[] = [];
  const checkFileImports: Record<string, string[]> = {};
  const checkFileErrors: Record<string, string[]> = {};
  let jsExt = 0;
  let extless = 0;

  const appName = manifest.name ?? input.displayName;
  nodes.push({ id: 'app', kind: 'application', label: appName, parentId: null, span: null });
  const features = new Map<string, GraphNode>();

  const spanOf = (sf: ts.SourceFile, node: ts.Node, rel: string): Span => {
    const s = sf.getLineAndCharacterOfPosition(node.getStart(sf));
    const e = sf.getLineAndCharacterOfPosition(node.getEnd());
    return { path: rel, startLine: s.line + 1, endLine: e.line + 1, startColumn: s.character + 1, endColumn: e.character + 1 };
  };

  const featureFor = (p: string) => {
    const mf = manifest.features?.find((f) => f.paths.some((pre) => p === pre || p.startsWith(pre.endsWith('/') ? pre : pre + '/')));
    let name: string;
    let description: string | undefined;
    if (mf) {
      name = mf.name;
      description = mf.description;
    } else {
      const parts = p.split('/');
      const segs = ['src', 'lib', 'app', 'source'].includes(parts[0]) && parts.length > 1 ? parts.slice(1) : parts;
      name = segs.length > 1 ? segs[0] : 'root';
    }
    const id = `feature:${name}`;
    if (!features.has(id)) {
      const n: GraphNode = { id, kind: 'feature', label: name, parentId: 'app', span: null, detail: description ? { description } : undefined };
      features.set(id, n);
      nodes.push(n);
    }
    return id;
  };

  const moduleLabel = (p: string) => {
    const m = manifest.modules?.[p]?.label;
    if (m) return m;
    const base = path.posix.basename(p).replace(/\.(d\.)?[cm]?[jt]sx?$/, '');
    return base === 'index' ? path.posix.basename(path.posix.dirname(p)) || base : base;
  };

  const isFnInit = (e: ts.Expression | undefined): e is ts.ArrowFunction | ts.FunctionExpression =>
    !!e && (ts.isArrowFunction(e) || ts.isFunctionExpression(e));
  /** `memo(() => …)`, `forwardRef(function X() {…})`, `observer(…)`, `lazy(…)`: the wrapped function is the component. */
  const unwrapFn = (e: ts.Expression | undefined): ts.ArrowFunction | ts.FunctionExpression | undefined => {
    if (isFnInit(e)) return e;
    if (e && ts.isCallExpression(e) && /(^|\.)(memo|forwardRef|observer|lazy)$/.test(e.expression.getText()) && isFnInit(e.arguments[0])) return e.arguments[0];
    return undefined;
  };
  const ROUTE_METHODS = new Set(['get', 'post', 'put', 'patch', 'delete', 'del', 'all', 'options', 'head', 'use']);
  /** App-wide handlers registered without a path. */
  const HOOK_METHODS = new Set(['onError', 'notFound', 'setErrorHandler', 'setNotFoundHandler']);

  function walkStatements(sf: ts.SourceFile, rel: string, fnName: string, stmts: readonly ts.Statement[], parentId: string, keyPrefix: string): string | null {
    let prev: string | null = null;
    let first: string | null = null;
    stmts.forEach((s, i) => {
      const key = `${keyPrefix}${i}`;
      const id = `stmt:${rel}#${fnName}/${key}`;
      nodes.push({ id, kind: 'statement', label: stmtLabel(s, sf), parentId, span: spanOf(sf, s, rel), detail: { statementKind: ts.SyntaxKind[s.kind] } });
      ranges.push({ id, path: rel, pos: s.getStart(sf), end: s.getEnd() });
      if (prev) flowEdges.push({ fromId: prev, toId: id, kind: 'next' });
      if (!first) first = id;
      const child = (list: readonly ts.Statement[], kind: FlowKind, suffix: string) => {
        const c = walkStatements(sf, rel, fnName, list, id, `${key}.${suffix}.`);
        if (c) flowEdges.push({ fromId: id, toId: c, kind });
      };
      const asList = (st: ts.Statement): readonly ts.Statement[] => (ts.isBlock(st) ? st.statements : [st]);
      if (ts.isIfStatement(s)) {
        child(asList(s.thenStatement), 'then', 'then');
        if (s.elseStatement) child(asList(s.elseStatement), 'else', 'else');
      } else if (ts.isIterationStatement(s, false)) {
        child(asList(s.statement), 'body', 'body');
      } else if (ts.isTryStatement(s)) {
        child(s.tryBlock.statements, 'body', 'try');
        if (s.catchClause) child(s.catchClause.block.statements, 'catch', 'catch');
        if (s.finallyBlock) child(s.finallyBlock.statements, 'finally', 'finally');
      } else if (ts.isSwitchStatement(s)) {
        s.caseBlock.clauses.forEach((c, ci) => child(c.statements, 'case', `case${ci}`));
      } else if (ts.isBlock(s)) {
        child(s.statements, 'body', 'block');
      } else if (ts.isLabeledStatement(s)) {
        child(asList(s.statement), 'body', 'label');
      }
      prev = ts.isReturnStatement(s) || ts.isThrowStatement(s) ? null : id;
    });
    return first;
  }

  function stmtLabel(s: ts.Statement, sf: ts.SourceFile): string {
    if (ts.isIfStatement(s)) return `if (${clip(s.expression.getText(sf), 70)})`;
    if (ts.isForOfStatement(s) || ts.isForInStatement(s) || ts.isForStatement(s) || ts.isWhileStatement(s)) {
      const t = s.getText(sf);
      const body = s.statement.getStart(sf) - s.getStart(sf);
      return clip(t.slice(0, body));
    }
    if (ts.isDoStatement(s)) return `do … while (${clip(s.expression.getText(sf), 60)})`;
    if (ts.isTryStatement(s)) return 'try';
    if (ts.isSwitchStatement(s)) return `switch (${clip(s.expression.getText(sf), 60)})`;
    if (ts.isBlock(s)) return '{ … }';
    return clip(s.getText(sf).split('\n')[0]);
  }

  const signatureOf = (sf: ts.SourceFile, decl: ts.Node, body: ts.Node | undefined) => {
    const start = decl.getStart(sf);
    const end = body ? body.getStart(sf) : decl.getEnd();
    return clip(sf.text.slice(start, end).replace(/=>\s*$/, '=>').replace(/\{\s*$/, ''), 160);
  };

  function addFunction(sf: ts.SourceFile, rel: string, moduleId: string, name: string, decl: ts.Node, fn: ts.SignatureDeclaration & { body?: ts.ConciseBody }, exported: boolean) {
    let id = `fn:${rel}#${name}`;
    if (nodes.some((n) => n.id === id)) id = `${id}@${decl.getStart(sf)}`;
    nodes.push({
      id, kind: 'function', label: name, parentId: moduleId, span: spanOf(sf, decl, rel),
      detail: { exported, signature: signatureOf(sf, decl, fn.body), contentHash: shortHash(decl.getText(sf)) },
    });
    ranges.push({ id, path: rel, pos: decl.getStart(sf), end: decl.getEnd() });
    declToFn.set(decl, id);
    fnOwner.set(fn, id);
    if (fn.body) {
      if (ts.isBlock(fn.body)) walkStatements(sf, rel, name, fn.body.statements, id, '');
      else {
        const sid = `stmt:${rel}#${name}/0`;
        nodes.push({ id: sid, kind: 'statement', label: clip(`return ${fn.body.getText(sf)}`), parentId: id, span: spanOf(sf, fn.body, rel), detail: { statementKind: 'ExpressionBody' } });
        ranges.push({ id: sid, path: rel, pos: fn.body.getStart(sf), end: fn.body.getEnd() });
      }
    }
    return id;
  }

  const hasExport = (n: ts.Node) => (ts.getCombinedModifierFlags(n as ts.Declaration) & ts.ModifierFlags.Export) !== 0;

  for (const rel of [...displayed].sort()) {
    const sf = program.getSourceFile(`${ROOT}/${rel}`);
    if (!sf) continue;
    const featureId = featureFor(rel);
    const moduleId = `module:${rel}`;
    const lines = sf.getLineAndCharacterOfPosition(sf.getEnd()).line + 1;
    nodes.push({
      id: moduleId, kind: 'module', label: moduleLabel(rel), parentId: featureId,
      span: { path: rel, startLine: 1, endLine: lines },
      detail: { path: rel, description: manifest.modules?.[rel]?.description, contentHash: shortHash(sf.text) },
    });
    ranges.push({ id: moduleId, path: rel, pos: 0, end: sf.getEnd() + 1 });
    for (const st of sf.statements) {
      if (ts.isFunctionDeclaration(st) && st.body) {
        addFunction(sf, rel, moduleId, st.name?.text ?? 'default', st, st, hasExport(st));
      } else if (ts.isVariableStatement(st)) {
        const exported = hasExport(st);
        for (const d of st.declarationList.declarations) {
          const fn = unwrapFn(d.initializer);
          if (ts.isIdentifier(d.name) && fn) addFunction(sf, rel, moduleId, d.name.text, d, fn, exported);
        }
      } else if (ts.isExportAssignment(st) && unwrapFn(st.expression)) {
        addFunction(sf, rel, moduleId, 'default', st, unwrapFn(st.expression)!, true);
      } else if (ts.isClassDeclaration(st) && st.name) {
        const cls = st.name.text;
        const exported = hasExport(st);
        for (const m of st.members) {
          if (ts.isMethodDeclaration(m) && m.body && m.name && (ts.isIdentifier(m.name) || ts.isPrivateIdentifier(m.name))) addFunction(sf, rel, moduleId, `${cls}.${m.name.text}`, m, m, exported);
          else if (ts.isConstructorDeclaration(m) && m.body) classCtor.set(st, addFunction(sf, rel, moduleId, `${cls}.constructor`, m, m, exported));
          else if (ts.isPropertyDeclaration(m) && ts.isIdentifier(m.name) && isFnInit(m.initializer)) addFunction(sf, rel, moduleId, `${cls}.${m.name.text}`, m, m.initializer, exported);
        }
      }
    }
    // HTTP route registrations (Hono, Express, Fastify, Koa routers): `router.get('/cases/:id', async (c) => …)`.
    // An API's behavior lives in these inline handlers, so each becomes a function named after its route.
    const routePathOf = (e: ts.Expression): string | null => {
      if (ts.isStringLiteral(e) || ts.isNoSubstitutionTemplateLiteral(e)) return e.text;
      return null;
    };
    const visitRoutes = (n: ts.Node) => {
      if (ts.isCallExpression(n) && ts.isPropertyAccessExpression(n.expression) && HOOK_METHODS.has(n.expression.name.text)) {
        const fn = n.arguments.find((a): a is ts.ArrowFunction | ts.FunctionExpression => isFnInit(a) && !fnOwner.has(a));
        if (fn) addFunction(sf, rel, moduleId, n.expression.name.text, n, fn, false);
      } else if (ts.isCallExpression(n) && ts.isPropertyAccessExpression(n.expression) && ROUTE_METHODS.has(n.expression.name.text)) {
        const method = n.expression.name.text;
        const target = n.expression.expression;
        // `router.route('/x').get(handler)` (Express) puts the path on the receiver.
        const chained = ts.isCallExpression(target) && ts.isPropertyAccessExpression(target.expression) && target.expression.name.text === 'route' && target.arguments[0] ? routePathOf(target.arguments[0]) : null;
        const own = n.arguments[0] ? routePathOf(n.arguments[0]) : null;
        const routePath = own ?? chained;
        const fns = n.arguments.filter((a): a is ts.ArrowFunction | ts.FunctionExpression => isFnInit(a) && !fnOwner.has(a));
        const isRoute = fns.length > 0 && (routePath !== null ? routePath === '' || /^[/*]/.test(routePath) : method === 'use');
        if (isRoute) {
          const label = `${method === 'del' ? 'DELETE' : method.toUpperCase()} ${routePath || '*'}`;
          fns.forEach((fn, i) => addFunction(sf, rel, moduleId, fns.length > 1 && i < fns.length - 1 ? `${label} · step ${i + 1}` : label, fns.length > 1 ? fn : n, fn, false));
        }
      }
      ts.forEachChild(n, visitRoutes);
    };
    visitRoutes(sf);
  }

  const moduleIds = new Set(nodes.filter((n) => n.kind === 'module').map((n) => n.id));
  const resolutionCache = ts.createModuleResolutionCache(ROOT, (f) => f, options);
  const resolveSpec = (spec: string, fromRel: string) => {
    const r = ts.resolveModuleName(spec, `${ROOT}/${fromRel}`, options, host, resolutionCache).resolvedModule;
    if (!r) return null;
    const rel = toRel(r.resolvedFileName);
    return rel && moduleIds.has(`module:${rel}`) ? `module:${rel}` : null;
  };
  const addEdge = (e: GraphEdge) => {
    const k = `${e.fromId}|${e.toId}|${e.kind}`;
    if (edgeKeys.has(k) || e.fromId === e.toId) return;
    edgeKeys.add(k);
    edges.push(e);
  };

  function resolveCallee(expr: ts.Expression): { fnId?: string; decl?: ts.SignatureDeclaration; unresolved?: string } {
    let nameNode: ts.Node;
    if (ts.isIdentifier(expr)) nameNode = expr;
    else if (ts.isPropertyAccessExpression(expr)) nameNode = expr.name;
    else return {};
    let sym = checker.getSymbolAtLocation(nameNode);
    if (!sym) return ts.isIdentifier(expr) ? { unresolved: expr.text } : {};
    if (sym.flags & ts.SymbolFlags.Alias) {
      try {
        sym = checker.getAliasedSymbol(sym);
      } catch {
        return {};
      }
    }
    for (const d of sym.declarations ?? []) {
      const id = declToFn.get(d);
      if (id) {
        const fn = ts.isVariableDeclaration(d) || ts.isPropertyDeclaration(d) ? (d.initializer as ts.SignatureDeclaration) : (d as ts.SignatureDeclaration);
        return { fnId: id, decl: fn };
      }
      if (ts.isClassDeclaration(d)) {
        const c = classCtor.get(d);
        if (c) return { fnId: c, decl: d.members.find(ts.isConstructorDeclaration) };
      }
    }
    return {};
  }

  const visibleOrCheck = [...displayed, ...checkPaths, ...hiddenTests];
  for (const rel of visibleOrCheck) {
    const sf = program.getSourceFile(`${ROOT}/${rel}`);
    if (!sf) continue;
    const isVisible = displayed.has(rel);
    const moduleId = `module:${rel}`;
    const imported = new Set<string>();
    const noteImport = (spec: string, node: ts.Node) => {
      if (spec.startsWith('.')) spec.endsWith('.js') ? jsExt++ : extless++;
      const target = resolveSpec(spec, rel);
      if (!target) return;
      imported.add(target);
      if (isVisible) addEdge({ fromId: moduleId, toId: target, kind: 'imports', span: spanOf(sf, node, rel) });
    };
    for (const st of sf.statements) {
      if ((ts.isImportDeclaration(st) || ts.isExportDeclaration(st)) && st.moduleSpecifier && ts.isStringLiteral(st.moduleSpecifier)) noteImport(st.moduleSpecifier.text, st);
    }
    const visit = (node: ts.Node, owner: string) => {
      const own = fnOwner.get(node) ?? owner;
      if (ts.isCallExpression(node) && node.expression.kind === ts.SyntaxKind.ImportKeyword) {
        const a = node.arguments[0];
        if (a && ts.isStringLiteralLike(a)) noteImport(a.text, node);
        else if (isVisible) reasons.push(`Computed dynamic import at ${rel}:${sf.getLineAndCharacterOfPosition(node.getStart(sf)).line + 1} cannot be resolved statically.`);
      } else if (isVisible && (ts.isCallExpression(node) || ts.isNewExpression(node))) {
        const r = resolveCallee(node.expression);
        if (r.fnId) {
          const span = spanOf(sf, node, rel);
          addEdge({ fromId: own, toId: r.fnId, kind: 'calls', span });
          const params = r.decl?.parameters ?? ([] as unknown as ts.NodeArray<ts.ParameterDeclaration>);
          const args = node.arguments ?? [];
          const p = node.parent;
          let resultBinding: string | null = null;
          if (ts.isVariableDeclaration(p)) resultBinding = p.name.getText(sf);
          else if (ts.isReturnStatement(p)) resultBinding = 'return';
          else if (ts.isBinaryExpression(p) && p.operatorToken.kind === ts.SyntaxKind.EqualsToken) resultBinding = clip(p.left.getText(sf), 40);
          dataFlows.push({
            fromId: own, toId: r.fnId, span,
            bindings: params.map((pd, i) => ({ parameter: pd.name.getText(sf), argument: args[i] ? clip(args[i].getText(sf), 60) : '(default)' })),
            resultBinding,
          });
        } else if (r.unresolved && (!isScriptPath(rel) || options.checkJs)) {
          // Unchecked JavaScript has no declared globals (window, document, require …) to resolve against.
          refFindings.push({ path: rel, pos: node.expression.getStart(sf), name: r.unresolved });
        }
      }
      ts.forEachChild(node, (c) => visit(c, own));
    };
    ts.forEachChild(sf, (c) => visit(c, moduleId));
    if (!isVisible) checkFileImports[rel] = [...imported];
  }

  const raw = new Map<string, RawDiag>();
  const coverageAt = new Set<string>();
  const addRaw = (d: RawDiag) => {
    const ex = raw.get(d.key);
    if (ex) ex.evidence.push(...d.evidence);
    else raw.set(d.key, d);
  };
  const tsDiags: ts.Diagnostic[] = [...configDiags, ...program.getOptionsDiagnostics(), ...program.getGlobalDiagnostics()];
  for (const p of sourcePaths) {
    const sf = program.getSourceFile(`${ROOT}/${p}`);
    if (sf) tsDiags.push(...program.getSyntacticDiagnostics(sf), ...program.getSemanticDiagnostics(sf));
  }
  let hiddenDiagCount = 0;
  let packageDiagCount = 0;
  for (const d of tsDiags) {
    if (d.category === ts.DiagnosticCategory.Message || d.category === ts.DiagnosticCategory.Suggestion) continue;
    const message = ts.flattenDiagnosticMessageText(d.messageText, '\n');
    const severity = d.category === ts.DiagnosticCategory.Error ? 'error' : 'warning';
    const evidence: Evidence[] = [{ check: 'tsc', code: `TS${d.code}`, message }];
    if (!d.file || d.start === undefined) {
      addRaw({ key: `TS${d.code}|project|${message}`, category: 'build', severity, rule: `TS${d.code}`, message, path: null, pos: 0, span: null, evidence, coverageLimit: false });
      continue;
    }
    const rel = toRel(d.file.fileName);
    if (!rel) continue;
    if (inPackages(rel)) {
      packageDiagCount++;
      continue;
    }
    if (checkPaths.has(rel)) {
      (checkFileErrors[rel] ??= []).push(`${rel}:${d.file.getLineAndCharacterOfPosition(d.start).line + 1} TS${d.code}: ${message}`);
      continue;
    }
    if (isTestPath(rel)) {
      hiddenDiagCount++;
      continue;
    }
    const s = d.file.getLineAndCharacterOfPosition(d.start);
    const e = d.file.getLineAndCharacterOfPosition(d.start + (d.length ?? 0));
    const span: Span = { path: rel, startLine: s.line + 1, endLine: e.line + 1, startColumn: s.character + 1, endColumn: e.character + 1 };
    let category: Diagnostic['category'] = 'code';
    let rule = UNRESOLVED_CODES.has(d.code) ? 'unresolved-reference' : `TS${d.code}`;
    let coverageLimit = false;
    let sev: Diagnostic['severity'] = severity;
    if (d.code === 2307 || d.code === 2792) {
      const spec = /'([^']+)'/.exec(message)?.[1] ?? '';
      category = 'dependency';
      rule = 'missing-module';
      if (!spec.startsWith('.')) {
        coverageLimit = true;
        sev = 'warning';
        reasons.push(`Missing declarations for external package '${spec}'.`);
      }
    } else if (COVERAGE_CODES.has(d.code)) {
      category = 'dependency';
      coverageLimit = true;
      sev = 'warning';
      reasons.push(message.split('\n')[0]);
    } else if (d.code === 2305 || d.code === 2614 || d.code === 2724) {
      category = 'dependency';
      rule = 'missing-export';
    }
    const key = `${rule}|${rel}|${s.line + 1}:${s.character + 1}`;
    if (coverageLimit) coverageAt.add(`${rel}|${s.line + 1}:${s.character + 1}`);
    addRaw({ key, category, severity: sev, rule, message, path: rel, pos: d.start, span, evidence, coverageLimit });
  }
  if (hiddenDiagCount) notes.push(`${hiddenDiagCount} compiler message(s) in excluded test files were not reported.`);
  if (packageDiagCount) notes.push(`${packageDiagCount} compiler message(s) inside installed npm packages were not reported.`);
  for (const f of refFindings) {
    const sf = program.getSourceFile(`${ROOT}/${f.path}`)!;
    const s = sf.getLineAndCharacterOfPosition(f.pos);
    const loc = `${f.path}|${s.line + 1}:${s.character + 1}`;
    if (coverageAt.has(loc)) continue;
    const ev: Evidence = { check: 'reference-check', code: null, message: `Call target '${f.name}' does not resolve to any declaration in scope.` };
    const key = `unresolved-reference|${loc}`;
    const ex = raw.get(key);
    if (ex) ex.evidence.push(ev);
    else {
      const span: Span = { path: f.path, startLine: s.line + 1, endLine: s.line + 1, startColumn: s.character + 1, endColumn: s.character + 1 + f.name.length };
      addRaw({ key, category: 'code', severity: 'error', rule: 'unresolved-reference', message: `Cannot find name '${f.name}'.`, path: f.path, pos: f.pos, span, evidence: [ev], coverageLimit: false });
    }
  }

  const rangesByPath = new Map<string, Range[]>();
  for (const r of ranges) (rangesByPath.get(r.path) ?? rangesByPath.set(r.path, []).get(r.path)!).push(r);
  const diagnostics: Diagnostic[] = [...raw.values()].map((d) => {
    let nodeId: string | null = null;
    let moduleId: string | null = null;
    if (d.path) {
      if (moduleIds.has(`module:${d.path}`)) moduleId = `module:${d.path}`;
      let best: Range | null = null;
      for (const r of rangesByPath.get(d.path) ?? []) {
        if (r.pos <= d.pos && d.pos < r.end && (!best || r.end - r.pos < best.end - best.pos)) best = r;
      }
      nodeId = best?.id ?? null;
    }
    return {
      id: `diag:${shortHash(d.key + '|' + d.message)}`,
      category: d.category, severity: d.severity, rule: d.rule, message: d.message,
      moduleId, nodeId, span: d.span, evidence: d.evidence,
      causeStatus: 'confirmed', coverageLimit: d.coverageLimit, affectedNodeIds: [], impactPaths: [],
    };
  });

  const hasRealError = diagnostics.some((d) => d.severity === 'error' && !d.coverageLimit);
  const uniqueReasons = [...new Set(reasons)];
  return {
    nodes, edges, flowEdges, dataFlows, diagnostics,
    buildStatus: hasRealError ? 'failed' : uniqueReasons.length ? 'partial' : 'passed',
    coverage: { status: uniqueReasons.length ? 'partial' : 'complete', reasons: uniqueReasons, notes },
    checkFileImports, checkFileErrors, compilerOptions: options,
    importStyle: jsExt > extless ? 'js-extension' : 'extensionless',
    appName,
  };
}
