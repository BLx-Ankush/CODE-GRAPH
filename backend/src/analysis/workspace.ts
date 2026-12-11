// Whole-project analysis: runs every language's analyzer over its files, groups all modules into one set of
// features under one application, and reports what was and was not analyzed. The graph only holds what an
// analyzer found in the source; an edge whose ends are not both in the graph is dropped and counted.
import type { BuildStatus, Coverage, CrossLink, DataFlow, Diagnostic, FlowEdge, FrameworkUse, GraphEdge, GraphNode, LanguageId, LanguageSummary, SourceFile } from '../types.js';
import { isTestPath } from '../project/paths.js';
import type { AdapterOutput, CompileResult, Manifest } from './adapter.js';
import { analyzeTypeScript, TS_VERSION, type PackageMount, type TypeScriptAnalysis } from './analyze.js';
import { FeatureGroups } from './groups.js';
import { languageInfo, languageOf } from './languages.js';
import { prepareParsers } from './treesitter.js';
import { isAnalyzablePath, registeredAdapters, TS_LANGUAGES } from './registry.js';
import { ProjectConfig } from './frameworks/config.js';
import { resolveLinks } from './frameworks/links.js';

/** The group that holds databases, files, queues and other systems the code uses but does not contain. */
export const EXTERNAL_FEATURE = 'feature:@external';
const externalFeature = (): GraphNode => ({ id: EXTERNAL_FEATURE, kind: 'feature', label: 'External systems and data', parentId: 'app', span: null, detail: { description: 'Databases, files, queues, services and programs the code uses but this folder does not contain.', role: 'external' } });

/** One entry per framework and language: uses summed, the first place it was seen kept. */
function mergeFrameworks(lists: FrameworkUse[][]): FrameworkUse[] {
  const out = new Map<string, FrameworkUse>();
  for (const list of lists) for (const f of list) {
    const k = `${f.name}|${f.language ?? ''}`;
    const prev = out.get(k);
    if (prev) prev.uses += f.uses;
    else out.set(k, { ...f });
  }
  return [...out.values()].sort((a, b) => a.category.localeCompare(b.category) || b.uses - a.uses || a.name.localeCompare(b.name));
}

export interface LanguageCompile extends CompileResult {
  languages: LanguageId[];
}

export interface AnalysisResult {
  nodes: GraphNode[];
  edges: GraphEdge[];
  flowEdges: FlowEdge[];
  dataFlows: DataFlow[];
  diagnostics: Diagnostic[];
  buildStatus: BuildStatus;
  coverage: Coverage;
  languages: LanguageSummary[];
  frameworks: FrameworkUse[];
  links: CrossLink[];
  /** One entry per analyzer that ran: whether a compiler ran and what it found. */
  compiles: LanguageCompile[];
  /** TypeScript only: the modules each behavior-check file imports, and its compile errors. */
  checkFileImports: Record<string, string[]>;
  checkFileErrors: Record<string, string[]>;
  compilerOptions: TypeScriptAnalysis['compilerOptions'];
  importStyle: TypeScriptAnalysis['importStyle'];
  appName: string;
}

export { TS_VERSION, type PackageMount };

const isTsSource = (p: string) => {
  const l = languageOf(p);
  return !!l && TS_LANGUAGES.includes(l.id);
};

export async function analyzeProject(input: { displayName: string; files: SourceFile[]; checkFiles?: SourceFile[]; packages?: PackageMount[] }): Promise<AnalysisResult> {
  const files = new Map<string, string>();
  for (const f of input.files) files.set(f.path, f.content);
  const checkPaths = new Set((input.checkFiles ?? []).map((f) => f.path));
  const withChecks = new Map(files);
  for (const f of input.checkFiles ?? []) withChecks.set(f.path, f.content);

  const reasons: string[] = [];
  const notes: string[] = [];
  let manifest: Manifest = {};
  const manifestText = files.get('codegraph.json');
  if (manifestText) {
    try {
      manifest = JSON.parse(manifestText);
    } catch {
      reasons.push('codegraph.json could not be parsed; folder-based feature groups were used.');
    }
  }
  const appName = manifest.name ?? input.displayName;
  const groups = new FeatureGroups(manifest, [...files.keys()], (p) => languageOf(p)?.id ?? null);
  const config = new ProjectConfig(files, groups, [...files.keys()].filter((p) => isAnalyzablePath(p) && !isTestPath(p) && languageOf(p)?.id !== 'sql')).run();

  // Source files by language, test files included: each analyzer decides what it shows.
  const byLanguage = new Map<LanguageId, SourceFile[]>();
  for (const f of input.files) {
    const l = languageOf(f.path);
    if (!l) continue;
    (byLanguage.get(l.id) ?? byLanguage.set(l.id, []).get(l.id)!).push(f);
  }

  const outputs: { name: string; languages: LanguageId[]; out: AdapterOutput }[] = [];
  let ts: TypeScriptAnalysis | null = null;
  if (input.files.some((f) => isTsSource(f.path) && !f.path.endsWith('.d.ts')) || checkPaths.size) {
    ts = analyzeTypeScript({ files: withChecks, checkPaths, packages: input.packages, manifest, groups, config });
    outputs.push({ name: `TypeScript ${TS_VERSION} compiler`, languages: TS_LANGUAGES, out: ts });
  }
  const handled = new Set<LanguageId>(TS_LANGUAGES);
  for (const adapter of registeredAdapters()) {
    const langs = adapter.languages.filter((l) => !handled.has(l));
    langs.forEach((l) => handled.add(l));
    const sources = langs.flatMap((l) => byLanguage.get(l) ?? []).sort((a, b) => (a.path < b.path ? -1 : 1));
    if (!sources.length) continue;
    try {
      await prepareParsers();
      outputs.push({ name: adapter.name, languages: langs, out: await adapter.analyze({ files, sources, manifest, groups, config }) });
    } catch (e: any) {
      // One analyzer failing must not take the rest of the map with it.
      reasons.push(`The ${adapter.name} failed on ${sources.length} file(s) and they are not mapped: ${String(e?.message ?? e).slice(0, 200)}`);
    }
  }

  // Recognized languages nobody analyzes are listed, never silently dropped.
  const unanalyzed = [...byLanguage.entries()].filter(([l]) => !handled.has(l));
  if (unanalyzed.length) {
    const list = unanalyzed.map(([l, fs]) => `${fs.length} ${languageInfo(l).name}`).join(', ');
    reasons.push(`Not analyzed: ${list} file(s). CodeGraph has no analyzer for ${unanalyzed.length === 1 ? 'this language' : 'these languages'} yet; the files are in the file tree but not on the map.`);
  }

  // Merge. Features are placed just before their first module, in analyzer order, so a TypeScript-only
  // project keeps the node order it always had; the external group comes last.
  const nodes: GraphNode[] = [{ id: 'app', kind: 'application', label: appName, parentId: null, span: null }];
  const ids = new Set<string>(['app']);
  const featureNodes = new Map(groups.nodes().map((f) => [f.id, f]));
  const resources = new Map<string, GraphNode>();
  const configOut = { nodes: [...config.nodes, ...config.catalog.nodes.values()], edges: config.catalog.edges };
  for (const out of [...outputs.map((o) => o.out), configOut]) {
    for (const n of out.nodes) {
      if (n.kind === 'resource') {
        const prev = resources.get(n.id);
        if (prev) prev.detail = { ...n.detail, ...prev.detail };
        else resources.set(n.id, { ...n, parentId: EXTERNAL_FEATURE });
        continue;
      }
      if (ids.has(n.id)) continue;
      if (n.kind === 'module' && n.parentId && !ids.has(n.parentId)) {
        const f = featureNodes.get(n.parentId);
        if (f) {
          nodes.push(f);
          ids.add(f.id);
        }
      }
      nodes.push(n);
      ids.add(n.id);
    }
  }
  if (resources.size) {
    nodes.push(externalFeature());
    ids.add(EXTERNAL_FEATURE);
    for (const r of resources.values()) {
      nodes.push(r);
      ids.add(r.id);
    }
  }

  const edges: GraphEdge[] = [];
  const edgeKeys = new Set<string>();
  let dangling = 0;
  for (const out of [...outputs.map((o) => o.out), configOut]) {
    for (const e of out.edges) {
      if (!ids.has(e.fromId) || !ids.has(e.toId)) {
        dangling++;
        continue;
      }
      const k = `${e.fromId}|${e.toId}|${e.kind}`;
      if (edgeKeys.has(k) || e.fromId === e.toId) continue;
      edgeKeys.add(k);
      edges.push(e);
    }
  }
  if (dangling) notes.push(`${dangling} relationship(s) pointed at components that are not on the map and were left out.`);

  // Calls between languages and services, and resources several languages share.
  const linked = resolveLinks({ nodes, edges, facts: outputs.flatMap(({ out }) => out.links ?? []), config, files });
  for (const n of linked.nodes) {
    nodes.push({ ...n, parentId: n.kind === 'resource' ? EXTERNAL_FEATURE : n.parentId });
    ids.add(n.id);
  }
  if (linked.nodes.some((n) => n.kind === 'resource') && !ids.has(EXTERNAL_FEATURE)) {
    nodes.push(externalFeature());
    ids.add(EXTERNAL_FEATURE);
  }
  edges.push(...linked.edges);
  if (linked.removed.length) {
    const gone = new Set(linked.removed);
    for (let i = nodes.length - 1; i >= 0; i--) if (gone.has(nodes[i].id)) nodes.splice(i, 1);
    for (const id of gone) ids.delete(id);
  }
  const deduped = new Map<string, GraphEdge>();
  for (const e of edges) if (e.fromId !== e.toId && !deduped.has(`${e.fromId}|${e.toId}|${e.kind}`)) deduped.set(`${e.fromId}|${e.toId}|${e.kind}`, e);
  edges.length = 0;
  edges.push(...deduped.values());
  notes.push(...linked.notes);
  reasons.push(...config.reasons);
  notes.push(...config.notes);

  const flowEdges = outputs.flatMap(({ out }) => out.flowEdges).filter((e) => ids.has(e.fromId) && ids.has(e.toId));
  const dataFlows = outputs.flatMap(({ out }) => out.dataFlows).filter((d) => ids.has(d.fromId) && ids.has(d.toId));
  const diagnostics = outputs.flatMap(({ out }) => out.diagnostics);
  for (const { out } of outputs) {
    reasons.push(...out.reasons);
    notes.push(...out.notes);
  }
  const compiles: LanguageCompile[] = outputs.map(({ out, languages }) => ({ ...out.compile, languages }));
  for (const c of compiles) if (!c.ran) notes.push(`${c.languages.map((l) => languageInfo(l).name).join(' and ')}: ${c.detail}`);

  const uniqueReasons = [...new Set(reasons)];
  const hasRealError = diagnostics.some((d) => d.severity === 'error' && !d.coverageLimit);
  // A build passes only when a compiler checked every analyzed language; with none it is not claimed at all.
  const anyCompiled = compiles.some((c) => c.ran);
  const allCompiled = compiles.length > 0 && compiles.every((c) => c.ran);
  const buildStatus: BuildStatus =
    hasRealError || compiles.some((c) => c.status === 'failed') ? 'failed' : !anyCompiled ? 'unchecked' : !allCompiled || uniqueReasons.length || compiles.some((c) => c.status === 'partial') ? 'partial' : 'passed';

  const moduleCount = new Map<LanguageId, number>();
  for (const n of nodes) if (n.kind === 'module' && n.detail?.language) moduleCount.set(n.detail.language, (moduleCount.get(n.detail.language) ?? 0) + 1);
  const languages: LanguageSummary[] = [...byLanguage.entries()]
    .map(([id, fs]) => {
      const run = outputs.find((o) => o.languages.includes(id));
      const compiled = !!run?.out.compile.ran && (id !== 'javascript' || !!ts?.compilerOptions.checkJs);
      return { id, name: languageInfo(id).name, files: fs.filter((f) => !isTestPath(f.path)).length, modules: moduleCount.get(id) ?? 0, analyzer: run ? run.name : null, compiled };
    })
    .sort((a, b) => b.files - a.files || a.name.localeCompare(b.name));

  return {
    nodes, edges, flowEdges, dataFlows, diagnostics, buildStatus,
    coverage: { status: uniqueReasons.length ? 'partial' : 'complete', reasons: uniqueReasons, notes: [...new Set(notes)] },
    languages,
    frameworks: mergeFrameworks([config.catalog.frameworks(), ...outputs.map(({ out }) => out.frameworks ?? [])]),
    links: linked.links,
    compiles,
    checkFileImports: ts?.checkFileImports ?? {},
    checkFileErrors: ts?.checkFileErrors ?? {},
    compilerOptions: ts?.compilerOptions ?? {},
    importStyle: ts?.importStyle ?? 'extensionless',
    appName,
  };
}
