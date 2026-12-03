// Copied from backend/src/types.ts. Keep in sync with the backend teammate's file.
// Route response types that the backend does not export live in ./routes.ts.

export type NodeKind = 'application' | 'feature' | 'module' | 'function' | 'statement';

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
  contentHash?: string;
  path?: string;
}

export interface GraphNode {
  id: string;
  kind: NodeKind;
  label: string;
  parentId: string | null;
  span: Span | null;
  detail?: NodeDetail;
}

export type EdgeKind = 'calls' | 'imports';

export interface GraphEdge {
  fromId: string;
  toId: string;
  kind: EdgeKind;
  span: Span | null;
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

export type BuildStatus = 'passed' | 'failed' | 'partial';

export interface Coverage {
  status: 'complete' | 'partial';
  reasons: string[];
  notes: string[];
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

/** npm packages the backend installed for analysis and checks. Absent on snapshots analyzed before installs existed. */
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
