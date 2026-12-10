// Response shapes for routes whose types backend/src/types.ts does not export.
// Each one is taken from backend/src/app.ts, routes-ai.ts and the recorded
// examples in backend/examples. See CONTRACT_NOTES.md (item 1).
import type {
  ActivityEntry,
  BuilderOption,
  EdgeKind,
  HistoryEntry,
  LanguageId,
  Origin,
  Preview,
  ProjectKind,
  Requirement,
  Snapshot,
  SourceFile,
  Span,
} from './types';

export interface ErrorEnvelope {
  code: string;
  message: string;
  revision: string | null;
  blockedReasons?: string[];
  [extra: string]: unknown;
}

export interface Health {
  status: 'ok';
  compiler: string;
  node: string;
  sample: { projectId: string; activeRevision: string | null; workingCopyPath: string };
  ai: { mode: 'live' | 'recorded'; provider: string; model: string; liveConfigured: boolean };
  /** Recognized languages and whether an analyzer maps them. Absent from older services and recorded examples. */
  languages?: { id: LanguageId; name: string; extensions: string[]; analyzed: boolean }[];
  limits?: { maxFiles: number; maxBytes: number };
  dataDir: string;
}

export interface ProjectSummary {
  projectId: string;
  displayName: string;
  projectKind: ProjectKind;
  createdAt: string;
  activeRevision: string | null;
}

export interface ProjectStatus {
  projectId: string;
  revision: string;
  sourceFingerprint: string;
  workingCopyChanged: boolean;
  projectKind: ProjectKind;
}

export interface RefreshResult {
  changed: boolean;
  snapshot: Snapshot;
}

export interface HistoryResponse {
  revision: string;
  path: 'brain/history.md';
  markdown: string;
  requirements: Requirement[];
  entries: HistoryEntry[];
}

export interface Citation {
  nodeId: string;
  label: string;
  kind: string;
  span: Span | null;
  reason: string;
}

export interface AskResponse {
  revision: string;
  nodeId: string;
  question: string;
  answer: string;
  citations: Citation[];
  droppedCitations: string[];
  missingEvidence: string[];
  origin: Origin;
  recordedQuestion?: string;
  fallbackReason?: string;
}

export interface OptionsResponse {
  revision: string;
  origin: Origin;
  recordedBrief?: string;
  fallbackReason?: string;
  options: BuilderOption[];
  context?: { moduleId: string; neighborModuleIds: string[]; requirements: number; issueId?: string | null };
}

export interface PredictionPath {
  moduleId: string;
  label: string;
  edges: { fromId: string; toId: string; kind: EdgeKind }[];
}

export interface PredictionResult {
  proposalId: string;
  newModuleIds: string[];
  actualModuleIds: string[];
  predictedModuleIds: string[];
  correct: string[];
  missed: string[];
  extra: string[];
  score: number;
  paths: PredictionPath[];
}

export interface ApplyReceipt {
  requestId: string;
  payloadHash: string;
  proposalId: string;
  baseRevision: string;
  committedRevision: string;
  at: string;
}

export interface ApplyResponse {
  replayed: boolean;
  proposalId: string;
  committedRevision: string;
  receipt: ApplyReceipt;
  activity?: ActivityEntry[];
  snapshot: Snapshot;
}

export interface FeatureSuggestions {
  revision: string;
  origin: Origin;
  fallbackReason?: string;
  note: string;
  features: { name: string; description: string; moduleIds: string[] }[];
}

/** GET /api/v1/settings/ai (backend/src/settings.ts). The key itself is never sent, only its source and last four characters. */
export interface AiSettings {
  provider: 'gemini';
  mode: 'live' | 'recorded';
  model: string;
  fallbackModel: string;
  key: { configured: boolean; source: 'settings' | 'environment' | 'none'; hint: string | null; updatedAt: string | null };
  liveConfigured: boolean;
  editable: boolean;
  readOnlyReason: string | null;
  storage: string;
}

export interface KeyTestResult {
  ok: boolean;
  status: 'valid' | 'rate-limited' | 'rejected' | 'model-not-found' | 'unreachable' | 'no-key';
  message: string;
  model: string;
  latencyMs: number | null;
}

export interface AiSettingsUpdate {
  apiKey?: string;
  model?: string;
  fallbackModel?: string;
  /** Test the resulting key and model with the provider first (default true). */
  verify?: boolean;
}

export interface AiSettingsResult {
  settings: AiSettings;
  test: KeyTestResult | null;
}

export type { Preview, SourceFile };
