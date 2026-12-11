export type NodeKind = 'application' | 'feature' | 'module' | 'function' | 'statement' | 'resource';

/** Languages CodeGraph recognizes (analysis/languages.ts). Only some have an analyzer. */
export type LanguageId =
  | 'typescript'
  | 'javascript'
  | 'java'
  | 'python'
  | 'cobol'
  | 'jcl'
  | 'kotlin'
  | 'scala'
  | 'go'
  | 'csharp'
  | 'c'
  | 'cpp'
  | 'ruby'
  | 'php'
  | 'rust'
  | 'swift'
  | 'fortran'
  | 'pli'
  | 'assembler'
  | 'bms'
  | 'sql'
  | 'proto';

/** Things the code uses but does not contain: data stores, files, queues, remote services, programs outside the folder. */
export type ResourceType = 'database' | 'table' | 'dataset' | 'file' | 'queue' | 'topic' | 'api' | 'program' | 'transaction' | 'screen' | 'cache' | 'auth-provider' | 'package' | 'service' | 'model';

/** An access rule on a route, handler or class: who may call it, and where the rule is written. */
export interface SecurityRule {
  rule: string;
  /** The construct that states it, e.g. `@PreAuthorize`, `requestMatchers("/admin/**")`, `Depends(get_current_user)`. */
  source: string;
  span: Span | null;
  confidence: Confidence;
}

export interface Span {
  path: string;
  startLine: number;
  endLine: number;
  startColumn?: number;
  endColumn?: number;
}

export interface NodeDetail {
  statementKind?: string;
  exported?: boolean;
  signature?: string;
  description?: string;
  /** Where `description` comes from; absent means codegraph.json. */
  descriptionSource?: 'manifest' | 'docstring' | 'javadoc' | 'comment';
  /** HTTP route a handler serves, e.g. `GET /owners/{ownerId}`. */
  route?: string;
  contentHash?: string;
  path?: string;
  /** Source language of a module and everything inside it. */
  language?: LanguageId;
  /** What the node is in its own language: class, method, program, paragraph, copybook, job, step, route... */
  role?: string;
  resourceType?: ResourceType;
  /** The framework that gives the node its role or route, e.g. `Spring MVC`, `FastAPI`, `Django`, `NestJS`. */
  framework?: string;
  /** Who may call a route or handler. */
  security?: SecurityRule[];
  /** The product behind a resource: `PostgreSQL`, `Kafka`, `Redis`, `Hugging Face Hub`. */
  technology?: string;
  /** An HTTP endpoint the code calls but this folder does not serve. */
  endpoint?: { method: string; path: string; host: string | null };
}

export interface GraphNode {
  id: string;
  kind: NodeKind;
  label: string;
  parentId: string | null;
  span: Span | null;
  detail?: NodeDetail;
}

export type EdgeKind = 'calls' | 'imports' | 'includes' | 'inherits' | 'reads' | 'writes' | 'executes' | 'sends' | 'receives' | 'requests' | 'maps' | 'configures' | 'stored-in';

/**
 * How an edge is known. `exact`: resolved by a compiler or stated explicitly in the source (an import, a call to a
 * declared function, a literal table name). `inferred`: matched by a documented rule (an interface call to its
 * implementations, a framework convention, a URL or name match); `rule` names it. Absent means exact.
 */
export type Confidence = 'exact' | 'inferred';

export interface GraphEdge {
  fromId: string;
  toId: string;
  kind: EdgeKind;
  span: Span | null;
  confidence?: Confidence;
  /** The analyzer rule that produced the edge, e.g. `cobol-perform` or `spring-injection`. */
  rule?: string;
  /** The construct in the source, e.g. `PERFORM`, `CALL`, `EXEC CICS LINK`, `JdbcTemplate.query`. */
  via?: string;
}

export type FlowKind = 'next' | 'then' | 'else' | 'body' | 'case' | 'catch' | 'finally';

export interface FlowEdge {
  fromId: string;
  toId: string;
  kind: FlowKind;
}

export interface DataFlow {
  fromId: string;
  toId: string;
  span: Span | null;
  bindings: { parameter: string; argument: string }[];
  resultBinding: string | null;
}

export interface Evidence {
  check: string;
  code: string | null;
  message: string;
}

export interface PathEdge {
  fromId: string;
  toId: string;
  kind: EdgeKind;
}

export interface ImpactPath {
  affectedNodeId: string;
  edges: PathEdge[];
}

export type DiagnosticCategory = 'code' | 'dependency' | 'build';
export type CauseStatus = 'confirmed' | 'suspected' | 'unknown';

export interface Diagnostic {
  id: string;
  category: DiagnosticCategory;
  severity: 'error' | 'warning';
  rule: string;
  message: string;
  moduleId: string | null;
  nodeId: string | null;
  span: Span | null;
  evidence: Evidence[];
  causeStatus: CauseStatus;
  coverageLimit: boolean;
  affectedNodeIds: string[];
  impactPaths: ImpactPath[];
}

export type CheckStatus = 'passed' | 'failed' | 'skipped' | 'pending';

export interface Check {
  id: string;
  name: string;
  kind: 'compile' | 'behavior';
  scope: 'project' | 'node';
  nodeIds: string[];
  status: CheckStatus;
  detail: string;
  expected?: unknown;
  actual?: unknown;
  origin: 'compiler' | 'sample-suite' | 'generated';
  file?: string;
}

export type HealthLabel =
  | 'Error'
  | 'Potentially affected'
  | 'Checks passed'
  | 'Unchecked'
  | 'Checking'
  | 'Build failed'
  | 'Checks unavailable';

export interface NodeHealth {
  label: HealthLabel;
  errors: number;
  warnings: number;
  diagnosticIds: string[];
  affectedBy: string[];
}

/** `unchecked`: no compiler ran for any analyzed language, so a passing build is not claimed. */
export type BuildStatus = 'passed' | 'failed' | 'partial' | 'unchecked';

export interface Coverage {
  status: 'complete' | 'partial';
  reasons: string[];
  notes: string[];
}

/** One language present in the project, and what CodeGraph did with it. */
export interface LanguageSummary {
  id: LanguageId;
  name: string;
  files: number;
  modules: number;
  /** The analyzer that mapped it, or null when CodeGraph has none for this language yet. */
  analyzer: string | null;
  /** Whether a real compiler or type checker ran over it (as opposed to parsing and name resolution only). */
  compiled: boolean;
}

/** A framework, library or platform the analysis recognized, with where it is first seen. */
export interface FrameworkUse {
  name: string;
  category: 'web' | 'data' | 'messaging' | 'security' | 'cache' | 'http-client' | 'ml' | 'platform' | 'scheduling' | 'rpc';
  language: LanguageId | null;
  uses: number;
  evidence: Span | null;
}

/**
 * A connection between components written in different languages: an HTTP call matched to a route, two programs
 * using the same table, queue, topic or file, or one program starting another.
 */
export interface CrossLink {
  id: string;
  kind: 'http' | 'table' | 'queue' | 'topic' | 'file' | 'dataset' | 'cache' | 'process' | 'rpc' | 'model';
  fromId: string;
  fromLanguage: LanguageId | null;
  toId: string;
  toLanguage: LanguageId | null;
  /** The shared resource both sides use, when the link goes through one. */
  viaId: string | null;
  confidence: Confidence;
  rule: string;
  /** What the source says on each side, e.g. `axios.get('/api/v1/items/{id}')` → `@router.get("/{id}")`. */
  evidence: string;
  spans: Span[];
}

export interface Capabilities {
  analyze: boolean;
  navigate: boolean;
  explore: boolean;
  suggest: boolean;
  preview: boolean;
  apply: boolean;
  reset: boolean;
  createModule: boolean;
}

export interface SourceFile {
  path: string;
  content: string;
}

export type ProjectKind = 'imported' | 'sample';

/** npm packages the analysis could use (see project/deps.ts). Absent on snapshots analyzed before installs existed. */
export interface DependencySummary {
  status: 'installed' | 'cached' | 'none' | 'partial' | 'failed' | 'disabled';
  key: string;
  roots: { dir: string; packages: number }[];
  ms: number;
  message?: string;
}

export interface Snapshot {
  schemaVersion: 1;
  projectId: string;
  displayName: string;
  revision: string;
  sourceFingerprint: string;
  publishedAt: string;
  projectKind: ProjectKind;
  nodes: GraphNode[];
  edges: GraphEdge[];
  flowEdges: FlowEdge[];
  dataFlows: DataFlow[];
  files: SourceFile[];
  diagnostics: Diagnostic[];
  buildStatus: BuildStatus;
  checks: Check[];
  health: Record<string, NodeHealth>;
  historyPath: 'brain/history.md';
  coverage: Coverage;
  capabilities: Capabilities;
  ai: { mode: 'live' | 'recorded'; liveConfigured: boolean; recordedAvailable: boolean };
  dependencies?: DependencySummary;
  /** Absent on snapshots analyzed before language adapters existed (TypeScript and JavaScript only). */
  languages?: LanguageSummary[];
  /** Absent on snapshots analyzed before the framework catalog existed. */
  frameworks?: FrameworkUse[];
  links?: CrossLink[];
}

export interface Requirement {
  id: string;
  kind: 'requirement' | 'decision';
  text: string;
  origin: 'sample' | 'user' | 'builder';
  revision: string;
  at: string;
}

export interface HistoryEntry {
  at: string;
  kind: 'import' | 'observed-edit' | 'apply' | 'reset' | 'requirement' | 'recovery';
  fromRevision: string | null;
  toRevision: string;
  summary: string;
  request?: string;
  optionSummary?: string;
  proposalId?: string;
  changedPaths: string[];
  changedModules: string[];
  checks: { name: string; status: CheckStatus }[];
}

export interface RevisionRecord {
  revision: string;
  parentRevision: string | null;
  fingerprint: string;
  publishedAt: string;
  requirements: Requirement[];
  history: HistoryEntry[];
}

export interface GraphChangeNode {
  id: string;
  kind: 'module' | 'function';
  label: string;
  parentId: string | null;
  path?: string;
  change: 'added' | 'modified' | 'removed' | 'existing';
}

export interface GraphChangeEdge {
  fromId: string;
  toId: string;
  kind: EdgeKind;
  change: 'added' | 'removed' | 'existing';
}

export interface GraphChanges {
  nodes: GraphChangeNode[];
  edges: GraphChangeEdge[];
}

export type Origin = 'live' | 'recorded';

export interface BuilderOption {
  optionId: string;
  baseRevision: string;
  intent: 'repair' | 'create-module';
  moduleId: string;
  issueId: string | null;
  brief: string;
  summary: string;
  rationale: string;
  tradeoff: string;
  affectedPaths: string[];
  graphChanges: GraphChanges;
  suggestedChecks: string[];
  origin: Origin;
}

export interface ActivityEntry {
  stage: 'context' | 'plan' | 'generate' | 'validate' | 'correct' | 'analyze' | 'approve' | 'integrate';
  status: 'planned' | 'completed' | 'failed';
  summary: string;
  fileRef?: string;
  checkRef?: string;
}

export interface FileDiff {
  path: string;
  status: 'added' | 'modified' | 'deleted';
  patch: string;
}

export interface Preview {
  proposalId: string;
  optionId: string;
  baseRevision: string;
  candidateDigest: string;
  diff: string;
  files: FileDiff[];
  tests: SourceFile[];
  proposedGraphChanges: GraphChanges;
  actualGraphChanges: GraphChanges;
  discrepancies: string[];
  candidateDiagnostics: Diagnostic[];
  checks: Check[];
  activity: ActivityEntry[];
  canApply: boolean;
  blockedReasons: string[];
  prediction: { question: string; candidateModuleIds: string[] } | null;
  origin: Origin;
  status: 'ready' | 'applied' | 'discarded';
}
