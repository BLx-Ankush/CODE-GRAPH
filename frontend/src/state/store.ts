// One workspace store: project, hierarchy, selection, source, diagnostics,
// AI conversation, prompt context, build session, proposed changes, terminal
// output and interaction mode. Every async workflow is bound to the project,
// revision and epoch it started from; a late response for anything else is dropped.
import { create } from 'zustand';
import { ApiError, LiveClient, type ApiClient, type TransferProgress } from '@/api/client';
import { ExampleClient } from '@/api/examples';
import type { PickedFolder } from '@/api/files';
import { withRequestLog, type RequestEvent } from '@/api/logging';
import type { AskResponse, Health, HistoryResponse, OptionsResponse, PredictionPath, PredictionResult, ProjectSummary } from '@/api/routes';
import type { BuilderOption, Diagnostic, Preview, Snapshot, Span } from '@/api/types';
import { computeConflicts, type ConflictInfo } from '@/graph/conflicts';
import { folderFor, scopeKey, type EdgeMode, type Scope } from '@/graph/layout';
import { forgetLayout, useLayout } from './positions';
import type { FocusScope } from './focusPolicy';
import { ACCESS_TEXT, entryTitle, securityIndex } from '@/graph/security';
import { buildIndex, featureOf, functionOf, labelOf, moduleForPath, moduleOf, narrowestNodeAt, qualifiedLabel, spanText, type GraphIndex } from '@/graph/model';
import { classifyPrompt, GOALS, hostCandidates, promptSignals, topicOf, wantsRepair, type Topic } from './prompt';

export type Screen = 'entry' | 'workspace';
export type InteractionMode = 'auto' | 'guided' | 'technical';
export type ChatIntent = 'explore' | 'build';
export type PatchView = 'current' | 'proposed' | 'candidate';
export type JobKind = 'connect' | 'import' | 'open' | 'refresh' | 'reset' | 'ask' | 'options' | 'preview' | 'apply' | 'predict' | 'history' | 'requirement' | 'discard';
export type StageView = 'map' | 'flow' | 'workflow';
export type TerminalTab = 'terminal' | 'output' | 'problems' | 'tests' | 'links' | 'security';
export type LegendFocus = 'direct' | 'contains' | 'affected' | 'suspected' | 'failed' | 'unchecked';

export interface JobState {
  kind: JobKind;
  stage: string;
  status: 'running' | 'succeeded' | 'failed';
  progress?: TransferProgress;
  message?: string;
  code?: string;
}

export interface Notice {
  id: number;
  tone: 'info' | 'success' | 'warning' | 'danger';
  title: string;
  body?: string;
}

export interface SourceView {
  path: string;
  range: Span | null;
  cursorLine: number;
  origin: 'issue' | 'node' | 'citation' | 'callsite' | 'line' | 'file';
  token: number;
}

export type StepStatus = 'pending' | 'running' | 'done' | 'failed' | 'skipped';
export type StepId = 'understand' | 'context' | 'plan' | 'affected' | 'generate' | 'files' | 'validate' | 'prepare' | 'graph' | 'integrate';

export interface BuildStep {
  id: StepId;
  status: StepStatus;
  detail?: string;
  at?: number;
}

export interface BuildSession {
  id: number;
  intent: 'repair' | 'create-module';
  moduleId: string;
  issueId: string | null;
  brief: string;
  baseRevision: string;
  status: 'planning' | 'choosing' | 'generating' | 'review' | 'applying' | 'integrated' | 'rejected' | 'failed';
  steps: BuildStep[];
  options: BuilderOption[];
  context: OptionsResponse['context'] | null;
  meta: Pick<OptionsResponse, 'origin' | 'recordedBrief' | 'fallbackReason'> | null;
  selectedOptionId: string | null;
  preview: Preview | null;
  applyRequestId: string | null;
  applied: { committedRevision: string; replayed: boolean; clearedIssue: string | null; findingsAfter: number; buildAfter: string } | null;
  error: { code: string; message: string; blockedReasons?: string[] } | null;
  predicted: string[];
  prediction: PredictionResult | null;
}

export type ChatMessage =
  | { id: number; role: 'user'; text: string; context: string | null; intent: ChatIntent; style: 'guided' | 'technical' }
  | { id: number; role: 'assistant'; kind: 'answer'; nodeId: string; question: string; status: 'pending' | 'done' | 'error'; answer?: AskResponse; error?: string }
  | { id: number; role: 'assistant'; kind: 'guide'; request: string; topic: Topic; goals: string[]; hosts: string[]; goal: string | null; host: string | null; details: string; started: boolean }
  | { id: number; role: 'assistant'; kind: 'build'; buildId: number }
  | { id: number; role: 'assistant'; kind: 'note'; text: string; tone: 'info' | 'warning' | 'danger' };

/** ChatMessage without its id, distributed over the union. */
type NewMessage = ChatMessage extends infer M ? (M extends ChatMessage ? Omit<M, 'id'> : never) : never;

export interface TermLine {
  id: number;
  at: number;
  route: string;
  status: 'running' | 'ok' | 'error' | 'aborted';
  ms?: number;
  summary?: string;
  abortable?: boolean;
}

export interface Camera {
  token: number;
  kind: 'fit' | 'focus' | 'restore' | 'reset';
  nodeId?: string;
}

interface State {
  client: ApiClient;
  connection: { status: 'checking' | 'online' | 'offline'; health: Health | null; message?: string };
  screen: Screen;
  recent: ProjectSummary[];
  snapshot: Snapshot | null;
  idx: GraphIndex | null;
  conflicts: Map<string, ConflictInfo>;
  epoch: number;
  scope: Scope;
  selection: { nodeId: string | null; issueId: string | null };
  source: SourceView | null;
  edgeMode: EdgeMode;
  /** Extra batches revealed per level (progressive disclosure). */
  reveal: Record<string, number>;
  /** Legend category the canvas is focused on (diagnostics popover). */
  legendFocus: LegendFocus | null;
  impact: { nodeId: string; diagnosticIds: string[] } | null;
  conflictTarget: string | null;
  /** Canvas spotlight: everything, or the selection's 1-hop neighborhood. */
  focusScope: FocusScope;
  /** Selection (node id, or '' for none) whose inspector dock the user closed. */
  dockDismissed: string | null;
  interaction: InteractionMode;
  chatIntent: ChatIntent;
  contextOverride: string | null | undefined;
  messages: ChatMessage[];
  builds: BuildSession[];
  activeBuild: number | null;
  patchView: PatchView;
  reviewOpen: boolean;
  buildPanelCollapsed: boolean;
  historyOpen: boolean;
  history: { data: HistoryResponse | null; error: string | null };
  /** The Settings drawer (AI provider key and models). */
  settingsOpen: boolean;
  learningTrace: PredictionPath[] | null;
  jobs: Partial<Record<JobKind, JobState>>;
  notices: Notice[];
  workingCopyChanged: boolean;
  announce: string;
  camera: Camera;
  sidebarOpen: boolean;
  terminalOpen: boolean;
  terminalTab: TerminalTab;
  terminal: TermLine[];
  sizes: { ai: number; terminal: number; activity: number };
  aiOpen: boolean;
  /** What the stage shows for the selection: the architecture map or its flow (inputs, outputs, simulation). */
  stageView: StageView;
  /** In the flow view the inspector dock stays hidden unless this is on or a source is open, so the flow keeps the room. */
  flowInspector: boolean;
  /** Colors routes on the map by their access rules, and rolls the counts up to modules and features. */
  securityOverlay: boolean;
}

interface Actions {
  init(): Promise<void>;
  checkConnection(): Promise<void>;
  useExamples(): void;
  useLive(): void;
  restartExamples(): void;
  openProject(projectId: string): Promise<void>;
  /** Removes an imported project from the service: `gone` when it had already been removed elsewhere. */
  removeProject(projectId: string): Promise<{ status: 'removed' | 'gone' } | { status: 'failed'; message: string }>;
  importFolder(picked: PickedFolder | null): Promise<void>;
  importExample(): Promise<void>;
  /** `reanalyze`: an imported project is re-analyzed from the backend's managed copy (no folder upload), e.g. to pick up its npm packages. */
  refresh(picked?: PickedFolder | null, opts?: { reanalyze?: boolean }): Promise<void>;
  resetSample(): Promise<void>;
  closeProject(): void;
  selectNode(nodeId: string, opts?: { openSource?: boolean }): void;
  drillInto(nodeId: string): void;
  goTo(nodeId: string): void;
  back(): void;
  selectIssue(issueId: string): void;
  selectSourceLine(path: string, line: number): void;
  openSpan(span: Span, origin: SourceView['origin'], nodeId?: string | null): void;
  openFile(path: string): void;
  closeSource(): void;
  setEdgeMode(mode: EdgeMode): void;
  revealMore(viewKey: string): void;
  drillFolder(featureId: string, folder: string): void;
  setLegendFocus(focus: LegendFocus | null): void;
  newConversation(): void;
  stopActive(): void;
  openConflict(nodeId: string | null): void;
  traceConflict(nodeId: string): void;
  clearTrace(): void;
  investigateRootCause(nodeId: string): void;
  inspectSource(nodeId: string): void;
  explainWithAI(nodeId: string): void;
  /** Asks the Explorer how two components in different languages or services connect, with the link's evidence. */
  explainLink(linkId: string): void;
  /** Asks the Explorer who may call an entry point and what it reaches, with the access rules the analysis found. */
  explainAccess(nodeId: string): void;
  fixWithAI(nodeId: string): void;
  setInteraction(mode: InteractionMode): void;
  setChatIntent(intent: ChatIntent): void;
  setContext(nodeId: string | null | undefined): void;
  sendPrompt(text: string): Promise<void>;
  updateGuide(id: number, patch: Partial<Extract<ChatMessage, { kind: 'guide' }>>): void;
  startGuidedBuild(id: number): Promise<void>;
  chooseOption(optionId: string): void;
  previewOption(optionId: string): Promise<void>;
  openRecordedFailingCandidate(): Promise<void>;
  setPredicted(ids: string[]): void;
  submitPrediction(): Promise<void>;
  apply(): Promise<void>;
  discard(): Promise<void>;
  closeBuild(): void;
  setPatchView(view: PatchView): void;
  setReviewOpen(open: boolean): void;
  setBuildPanelCollapsed(c: boolean): void;
  openHistory(): Promise<void>;
  closeHistory(): void;
  openSettings(): void;
  closeSettings(): void;
  /** After a key or model change: refreshes the service status and the open snapshot's AI capabilities in place. */
  aiSettingsChanged(): Promise<void>;
  addRequirement(text: string, kind: 'requirement' | 'decision'): Promise<boolean>;
  pollStatus(): Promise<void>;
  dismissNotice(id: number): void;
  setSidebarOpen(open: boolean): void;
  setTerminal(patch: Partial<Pick<State, 'terminalOpen' | 'terminalTab'>>): void;
  clearTerminal(): void;
  stopRequest(lineId: number): void;
  setSizes(patch: Partial<State['sizes']>): void;
  setAiOpen(open: boolean): void;
  setStageView(view: StageView): void;
  setFlowInspector(on: boolean): void;
  setSecurityOverlay(on: boolean): void;
  setFocusScope(scope: FocusScope): void;
  /** Closes (true) or reopens (false) the inspector dock for the current selection. */
  dismissDock(on: boolean): void;
  requestCamera(kind: Camera['kind'], nodeId?: string): void;
  traceLearningPath(on: boolean): void;
}

export type Store = State & Actions;

const SOURCE_KEY = 'codegraph.source';
const SIZES_KEY = 'codegraph.sizes';
let noticeSeq = 1;
let cameraSeq = 1;
let sourceSeq = 1;
let msgSeq = 1;
let buildSeq = 1;
const reqSeq: Partial<Record<JobKind, number>> = {};
const aborts: Partial<Record<JobKind, AbortController>> = {};
const lineKinds = new Map<number, JobKind>();
let initStarted = false;

const STEPS: StepId[] = ['understand', 'context', 'plan', 'affected', 'generate', 'files', 'validate', 'prepare', 'graph', 'integrate'];
export const STEP_TEXT: Record<StepId, string> = {
  understand: 'Understanding the request',
  context: 'Retrieving architectural context',
  plan: 'Creating an implementation plan',
  affected: 'Identifying affected components',
  generate: 'Generating source code',
  files: 'Creating or modifying files',
  validate: 'Running validation',
  prepare: 'Preparing proposed integration',
  graph: 'Updating architectural representation',
  integrate: 'Integration',
};

const errorInfo = (err: unknown) =>
  err instanceof ApiError ? { code: err.code, message: err.message, blockedReasons: err.body.blockedReasons } : { code: 'CLIENT', message: err instanceof Error ? err.message : String(err) };

function loadSizes(): State['sizes'] {
  try {
    const s = JSON.parse(localStorage.getItem(SIZES_KEY) ?? '');
    if (typeof s.ai === 'number' && typeof s.terminal === 'number' && typeof s.activity === 'number') return s;
  } catch {
    /* defaults */
  }
  return { ai: 0.27, terminal: 0.2, activity: 0.52 };
}

/** The level that shows a node, and the node to select there. */
function levelFor(idx: GraphIndex, nodeId: string): Scope {
  const n = idx.byId.get(nodeId);
  if (!n || n.kind === 'application') return { level: 'application' };
  if (n.kind === 'feature') return { level: 'application' };
  const mod = moduleOf(idx, nodeId);
  if (n.kind === 'module' || n.kind === 'resource') {
    const group = folderFor(idx, nodeId);
    if (group) return { level: 'feature', featureId: group.featureId, folder: group.folder };
    const f = featureOf(idx, nodeId);
    return f ? { level: 'feature', featureId: f } : { level: 'application' };
  }
  if (n.kind === 'function') return mod ? { level: 'module', moduleId: mod } : { level: 'application' };
  const fn = functionOf(idx, nodeId);
  return mod && fn ? { level: 'function', moduleId: mod, functionId: fn } : mod ? { level: 'module', moduleId: mod } : { level: 'application' };
}

function validScope(idx: GraphIndex, scope: Scope): Scope {
  if (scope.level === 'application') return scope;
  if (scope.level === 'feature') return idx.byId.has(scope.featureId) ? scope : { level: 'application' };
  if (!idx.byId.has(scope.moduleId)) return { level: 'application' };
  if (scope.level === 'function' && !idx.byId.has(scope.functionId)) return { level: 'module', moduleId: scope.moduleId };
  return scope;
}

export const scopeNode = (s: Scope) => (s.level === 'application' ? 'app' : s.level === 'feature' ? s.featureId : s.level === 'module' ? s.moduleId : s.functionId);

function initialClient(): ApiClient {
  const param = new URLSearchParams(window.location.search).get('source');
  const saved = window.localStorage.getItem(SOURCE_KEY);
  const choice = param ?? saved ?? import.meta.env.VITE_DATA_SOURCE ?? 'live';
  return choice === 'example' ? new ExampleClient() : new LiveClient();
}

export const useStore = create<Store>()((set, get) => {
  const notify = (tone: Notice['tone'], title: string, body?: string) => {
    const n: Notice = { id: noticeSeq++, tone, title, body };
    set((s) => ({ notices: [...s.notices.slice(-2), n], announce: `${title}${body ? `. ${body}` : ''}` }));
    setTimeout(() => set((s) => ({ notices: s.notices.filter((x) => x.id !== n.id) })), tone === 'danger' ? 15000 : 9000);
    return n.id;
  };

  const onRequest = (e: RequestEvent) => {
    set((s) => {
      if (e.phase === 'start') return { terminal: [...s.terminal.slice(-300), { id: e.id, at: Date.now(), route: e.route, status: 'running', abortable: e.abortable }] };
      return { terminal: s.terminal.map((l) => (l.id === e.id ? { ...l, status: e.ok ? 'ok' : /ABORTED/.test(e.summary ?? '') ? 'aborted' : 'error', ms: e.ms, summary: e.summary } : l)) };
    });
  };
  const wrap = (c: ApiClient) => withRequestLog(c, onRequest);

  const job = (kind: JobKind, patch: Partial<JobState> | null) => {
    set((s) => {
      const jobs = { ...s.jobs };
      if (patch === null) delete jobs[kind];
      else jobs[kind] = { ...(jobs[kind] ?? { kind, stage: '', status: 'running' }), ...patch, kind };
      const announce = patch?.stage && patch.stage !== s.jobs[kind]?.stage ? patch.stage : s.announce;
      return { jobs, announce };
    });
  };

  const bind = (kind?: JobKind) => {
    const s = get();
    const seq = kind ? (reqSeq[kind] = (reqSeq[kind] ?? 0) + 1) : 0;
    const ctx = { projectId: s.snapshot?.projectId ?? null, revision: s.snapshot?.revision ?? null, epoch: s.epoch };
    return () => {
      const t = get();
      return (t.snapshot?.projectId ?? null) === ctx.projectId && (t.snapshot?.revision ?? null) === ctx.revision && t.epoch === ctx.epoch && (!kind || reqSeq[kind] === seq);
    };
  };

  const camera = (kind: Camera['kind'], nodeId?: string) => set({ camera: { token: cameraSeq++, kind, nodeId } });
  const addMessage = (m: NewMessage) => {
    const id = msgSeq++;
    set((s) => ({ messages: [...s.messages, { ...m, id } as ChatMessage] }));
    return id;
  };
  const patchMessage = (id: number, patch: Record<string, unknown>) => set((s) => ({ messages: s.messages.map((m) => (m.id === id ? ({ ...m, ...patch } as ChatMessage) : m)) }));

  const build = () => {
    const s = get();
    return s.builds.find((b) => b.id === s.activeBuild) ?? null;
  };
  const patchBuild = (id: number, patch: Partial<BuildSession> | ((b: BuildSession) => Partial<BuildSession>)) =>
    set((s) => ({ builds: s.builds.map((b) => (b.id === id ? { ...b, ...(typeof patch === 'function' ? patch(b) : patch) } : b)) }));
  const step = (id: number, stepId: StepId, status: StepStatus, detail?: string) =>
    patchBuild(id, (b) => ({ steps: b.steps.map((x) => (x.id === stepId ? { ...x, status, detail: detail ?? x.detail, at: Date.now() } : x)) }));

  const setSnapshot = (next: Snapshot, reason: 'open' | 'import' | 'refresh' | 'apply' | 'reset' | 'requirement' | 'stale') => {
    const s = get();
    const idx = buildIndex(next);
    const conflicts = computeConflicts(idx);
    const sameProject = s.snapshot?.projectId === next.projectId;
    const revisionChanged = !sameProject || s.snapshot?.revision !== next.revision;
    let scope: Scope = sameProject ? validScope(idx, s.scope) : { level: 'application' };
    let selection = { nodeId: null as string | null, issueId: null as string | null };
    let source: SourceView | null = null;
    let impact = s.impact;
    let clearedIssue: string | null = null;

    if (sameProject) {
      const prevIssue = s.selection.issueId ? s.idx?.diagById.get(s.selection.issueId) : undefined;
      selection.nodeId = s.selection.nodeId && idx.byId.has(s.selection.nodeId) ? s.selection.nodeId : null;
      selection.issueId = s.selection.issueId && idx.diagById.has(s.selection.issueId) ? s.selection.issueId : null;
      if (prevIssue && !selection.issueId) {
        const mod = prevIssue.moduleId && idx.byId.has(prevIssue.moduleId) ? prevIssue.moduleId : null;
        clearedIssue = prevIssue.id;
        notify('success', `Issue cleared in ${next.revision}`, `${prevIssue.message} (${spanText(prevIssue.span)}) no longer appears after reanalysis.${mod ? ` Focus returned to ${labelOf(idx, mod)}.` : ''}`);
        selection = { nodeId: mod, issueId: null };
        scope = mod ? { level: 'module', moduleId: mod } : { level: 'application' };
      }
      if (s.source && next.files.some((f) => f.path === s.source!.path)) {
        const keep = selection.issueId !== null && s.source.origin === 'issue';
        source = { ...s.source, range: keep ? (idx.diagById.get(selection.issueId!)?.span ?? null) : null, token: sourceSeq++ };
      }
      if (impact && !impact.diagnosticIds.some((id) => idx.diagById.has(id))) impact = null;
    } else impact = null;

    // Switch the position store first, so the canvas never commits this project's layout under another project's key.
    if (!sameProject) useLayout.getState().load(next.projectId);
    const active = build();
    set({
      snapshot: next,
      idx,
      conflicts,
      epoch: s.epoch + 1,
      screen: 'workspace',
      scope,
      selection,
      source,
      impact,
      conflictTarget: s.conflictTarget && idx.byId.has(s.conflictTarget) && sameProject ? s.conflictTarget : null,
      patchView: 'current',
      reviewOpen: reason === 'apply' ? s.reviewOpen : false,
      learningTrace: reason === 'apply' ? s.learningTrace : null,
      workingCopyChanged: false,
      history: revisionChanged ? { data: null, error: null } : s.history,
      contextOverride: sameProject ? (s.contextOverride === null ? null : s.contextOverride && idx.byId.has(s.contextOverride) ? s.contextOverride : undefined) : undefined,
      messages: sameProject ? s.messages : [],
      builds: sameProject ? s.builds : [],
      activeBuild: sameProject ? s.activeBuild : null,
      announce: `${next.displayName} ${next.revision}: ${next.diagnostics.length} finding${next.diagnostics.length === 1 ? '' : 's'}, build ${next.buildStatus}.`,
    });
    // A build that has not been integrated was validated against the old revision: it is now obsolete.
    if (sameProject && active && revisionChanged && reason !== 'apply' && active.status !== 'integrated' && active.status !== 'rejected') {
      patchBuild(active.id, { status: 'failed', error: { code: 'STALE_REVISION', message: `The source changed to ${next.revision}; this proposal was for ${active.baseRevision}. Start a new build to review a fresh preview.` } });
    }
    if (reason === 'apply' && active) {
      patchBuild(active.id, (b) => ({ applied: b.applied ? { ...b.applied, clearedIssue, findingsAfter: next.diagnostics.length, buildAfter: next.buildStatus } : null }));
    }
    if (!sameProject) {
      aborts.ask?.abort();
      set({ reveal: {}, edgeMode: 'architecture', legendFocus: null });
      camera('fit');
    } else if (scopeKey(scope) !== scopeKey(s.scope)) {
      // Reanalysis moved the view (a cleared issue returns focus to its module): that is navigation.
      camera('fit');
    }
    if (get().historyOpen && revisionChanged) void get().openHistory();
  };

  const handleError = async (err: unknown): Promise<boolean> => {
    if (!(err instanceof ApiError)) return false;
    if (err.isAbort) return true;
    if (err.isNetwork) {
      set({ connection: { status: 'offline', health: null, message: err.message } });
      notify('danger', 'Live service unavailable', `${err.message} The last view stays open. Use Try example to keep working with example data.`);
      return true;
    }
    if (['STALE_REVISION', 'NOT_FOUND', 'ALREADY_APPLIED', 'REQUEST_CONFLICT'].includes(err.code)) {
      const s = get();
      if (!s.snapshot) return false;
      try {
        const fresh = await s.client.snapshot(s.snapshot.projectId);
        set({ patchView: 'current', impact: null, learningTrace: null, reviewOpen: false });
        setSnapshot(fresh, 'stale');
        set({ selection: { nodeId: null, issueId: null }, source: null, scope: { level: 'application' } });
        const b = build();
        if (b && b.status !== 'integrated') patchBuild(b.id, { status: 'failed', error: { code: err.code, message: `${err.message} Start a new build to review a fresh preview.` } });
        notify('warning', err.code === 'STALE_REVISION' ? 'Source changed, review a fresh preview' : 'Reloaded the project', `${err.message} Now showing ${fresh.revision}.`);
      } catch (inner) {
        await handleError(inner);
      }
      return true;
    }
    return false;
  };

  /** Starts a build session: the chat docks below the activity panel. */
  const runBuild = async (body: { intent: 'repair' | 'create-module'; moduleId: string; issueId: string | null; brief: string }) => {
    const s = get();
    const snap = s.snapshot;
    if (!snap || !s.idx) return;
    // The same request again (a second click, or the popover and the chat both asking) reuses the open build.
    const same = s.builds.find(
      (b) => b.intent === body.intent && b.moduleId === body.moduleId && b.issueId === body.issueId && b.baseRevision === snap.revision && ['planning', 'choosing', 'generating', 'review', 'applying'].includes(b.status) && (body.intent === 'repair' || b.brief === body.brief),
    );
    if (same) {
      set({ activeBuild: same.id, buildPanelCollapsed: false, patchView: same.preview ? 'candidate' : same.options.length ? 'proposed' : 'current' });
      return;
    }
    // A different build replaces one still waiting for options; that one is marked stopped, not left running.
    const waiting = s.builds.find((b) => b.status === 'planning');
    if (waiting) {
      aborts.options?.abort();
      patchBuild(waiting.id, (b) => ({ status: 'failed', error: { code: 'CANCELLED', message: 'Stopped before options arrived: a newer build request replaced it.' }, steps: b.steps.map((x) => (x.status === 'running' ? { ...x, status: 'skipped' } : x)) }));
    }
    const ctrl = (aborts.options = new AbortController());
    const fresh = bind('options');
    const id = buildSeq++;
    const session: BuildSession = {
      id,
      ...body,
      baseRevision: snap.revision,
      status: 'planning',
      steps: STEPS.map((x) => ({ id: x, status: 'pending' })),
      options: [],
      context: null,
      meta: null,
      selectedOptionId: null,
      preview: null,
      applyRequestId: null,
      applied: null,
      error: null,
      predicted: [],
      prediction: null,
    };
    set((t) => ({ builds: [...t.builds, session], activeBuild: id, buildPanelCollapsed: false, patchView: 'current', learningTrace: null, impact: null, conflictTarget: null }));
    addMessage({ role: 'assistant', kind: 'build', buildId: id });
    const issue = body.issueId ? s.idx.diagById.get(body.issueId) : null;
    step(id, 'understand', 'done', `${body.intent === 'repair' ? 'Repair' : 'New connected module'} in ${labelOf(s.idx, body.moduleId)}${issue ? ` for "${issue.message}"` : ''}: "${body.brief}"`);
    step(id, 'context', 'running', `POST /options with revision ${snap.revision}, host ${labelOf(s.idx, body.moduleId)}${issue ? ` and issue ${issue.id}` : ''}`);
    step(id, 'plan', 'running');
    job('options', { status: 'running', stage: body.intent === 'repair' ? 'Builder is comparing repairs…' : 'Builder is planning the connected module…', message: undefined });
    try {
      const res = await s.client.options(snap.projectId, { revision: snap.revision, ...body }, ctrl.signal);
      if (!fresh() || res.revision !== snap.revision) return;
      const ctx = res.context;
      step(id, 'context', 'done', ctx ? `Host ${labelOf(s.idx, ctx.moduleId)}, ${ctx.neighborModuleIds.length} neighbor module(s) (${ctx.neighborModuleIds.map((m) => labelOf(s.idx!, m)).join(', ') || 'none'}), ${ctx.requirements} requirement(s)` : 'Context assembled by the backend');
      step(id, 'plan', res.options.length ? 'done' : 'failed', res.options.length ? res.options.map((o, i) => `${i + 1}. ${o.summary}`).join('\n') : 'No options returned');
      const paths = [...new Set(res.options.flatMap((o) => o.affectedPaths))];
      step(id, 'affected', 'done', `${paths.join(', ')}${res.options[0] ? ` · ${res.options[0].graphChanges.nodes.filter((n) => n.change !== 'existing').length} component change(s) proposed` : ''}`);
      patchBuild(id, { options: res.options, context: ctx ?? null, meta: { origin: res.origin, recordedBrief: res.recordedBrief, fallbackReason: res.fallbackReason }, selectedOptionId: res.options[0]?.optionId ?? null, status: 'choosing' });
      set({ patchView: res.options.length ? 'proposed' : 'current' });
      job('options', null);
    } catch (err) {
      if (err instanceof ApiError && err.isAbort) {
        // Stopped by the user (or replaced): the card says so instead of spinning forever.
        patchBuild(id, (b) => (b.status === 'planning' ? { status: 'failed', error: { code: 'CANCELLED', message: 'Stopped before options arrived.' }, steps: b.steps.map((x) => (x.status === 'running' ? { ...x, status: 'skipped' as const } : x)) } : {}));
        return job('options', null);
      }
      if (!fresh()) return;
      if (await handleError(err)) return job('options', null);
      const info = errorInfo(err);
      step(id, 'context', 'failed', info.message);
      step(id, 'plan', 'skipped');
      patchBuild(id, { status: 'failed', error: info });
      job('options', null);
    }
  };

  const ask = async (nodeId: string, question: string) => {
    const s = get();
    const snap = s.snapshot;
    if (!snap) return;
    aborts.ask?.abort();
    const ctrl = (aborts.ask = new AbortController());
    const fresh = bind('ask');
    const msg = addMessage({ role: 'assistant', kind: 'answer', nodeId, question, status: 'pending' });
    job('ask', { status: 'running', stage: 'Explorer is reading the selected source…' });
    try {
      const res = await s.client.ask(snap.projectId, { revision: snap.revision, nodeId, question }, ctrl.signal);
      if (!fresh() || res.revision !== snap.revision) return patchMessage(msg, { status: 'error', error: 'The project changed before the answer arrived; ask again for the current revision.' });
      patchMessage(msg, { status: 'done', answer: res });
    } catch (err) {
      if (err instanceof ApiError && err.isAbort) return patchMessage(msg, { status: 'error', error: 'Stopped.' });
      if (!fresh()) return;
      if (await handleError(err)) return patchMessage(msg, { status: 'error', error: errorInfo(err).message });
      patchMessage(msg, { status: 'error', error: errorInfo(err).message });
    } finally {
      job('ask', null);
    }
  };

  const contextNode = () => {
    const s = get();
    if (s.contextOverride === null) return null;
    return s.contextOverride ?? s.selection.nodeId ?? (s.scope.level === 'application' ? null : scopeNode(s.scope));
  };

  /** Errors (not warnings) inside a node's subtree, nearest first. */
  const issuesWithin = (nodeId: string): Diagnostic[] => {
    const s = get();
    const c = s.conflicts.get(nodeId);
    return (c?.diagnostics ?? []).filter((d) => !d.coverageLimit && d.moduleId).sort((a, b) => (a.severity === b.severity ? 0 : a.severity === 'error' ? -1 : 1));
  };

  return {
    client: wrap(initialClient()),
    connection: { status: 'checking', health: null },
    screen: 'entry',
    recent: [],
    snapshot: null,
    idx: null,
    conflicts: new Map(),
    epoch: 0,
    scope: { level: 'application' },
    selection: { nodeId: null, issueId: null },
    source: null,
    edgeMode: 'architecture',
    reveal: {},
    legendFocus: null,
    impact: null,
    conflictTarget: null,
    focusScope: 'all',
    dockDismissed: null,
    interaction: 'auto',
    chatIntent: 'explore',
    contextOverride: undefined,
    messages: [],
    builds: [],
    activeBuild: null,
    patchView: 'current',
    reviewOpen: false,
    buildPanelCollapsed: false,
    historyOpen: false,
    history: { data: null, error: null },
    settingsOpen: false,
    learningTrace: null,
    jobs: {},
    notices: [],
    workingCopyChanged: false,
    announce: '',
    camera: { token: 0, kind: 'fit' },
    sidebarOpen: false,
    // The bottom pane starts as a slim status bar; tabs, Ctrl+` and actions that need it open it.
    terminalOpen: false,
    terminalTab: 'terminal',
    terminal: [],
    sizes: loadSizes(),
    aiOpen: true,
    stageView: 'map',
    flowInspector: false,
    securityOverlay: false,

    async init() {
      // React StrictMode runs mount effects twice in development; connect once.
      if (initStarted) return;
      initStarted = true;
      await get().checkConnection();
    },

    async checkConnection() {
      const { client } = get();
      set({ connection: { status: 'checking', health: null } });
      const ctrl = new AbortController();
      const timer = setTimeout(() => ctrl.abort(), 4000);
      try {
        const health = await client.health(ctrl.signal);
        const recent = await client.listProjects().then((r) => r.projects).catch(() => []);
        if (get().client !== client) return;
        set({ connection: { status: 'online', health }, recent });
      } catch (err) {
        if (get().client !== client) return;
        const message = err instanceof ApiError && !err.isAbort ? err.message : `The live service at ${client.baseUrl} did not answer within 4 seconds.`;
        set({ connection: { status: 'offline', health: null, message } });
      } finally {
        clearTimeout(timer);
      }
    },

    useExamples() {
      window.localStorage.setItem(SOURCE_KEY, 'example');
      set({ client: wrap(new ExampleClient()), screen: 'entry', snapshot: null, idx: null, epoch: get().epoch + 1, builds: [], activeBuild: null, messages: [], jobs: {}, notices: [], historyOpen: false });
      void get().checkConnection();
    },

    useLive() {
      window.localStorage.setItem(SOURCE_KEY, 'live');
      set({ client: wrap(new LiveClient()), screen: 'entry', snapshot: null, idx: null, epoch: get().epoch + 1, builds: [], activeBuild: null, messages: [], jobs: {}, notices: [], historyOpen: false });
      void get().checkConnection();
    },

    restartExamples() {
      const c = get().client;
      if (c instanceof ExampleClient) c.restart();
      set({ screen: 'entry', snapshot: null, idx: null, epoch: get().epoch + 1, builds: [], activeBuild: null, messages: [], jobs: {}, notices: [], historyOpen: false });
      void get().checkConnection();
    },

    async openProject(projectId) {
      const { client } = get();
      const fresh = bind('open');
      job('open', { status: 'running', stage: 'Loading the analyzed snapshot…', message: undefined });
      try {
        const snap = await client.snapshot(projectId);
        if (!fresh()) return;
        setSnapshot(snap, 'open');
        job('open', null);
      } catch (err) {
        if (!fresh()) return;
        if (await handleError(err)) return job('open', null);
        job('open', { status: 'failed', stage: 'Could not open the project', message: errorInfo(err).message });
      }
    },

    async removeProject(projectId) {
      const { client } = get();
      const drop = () => {
        forgetLayout(projectId);
        set((s) => ({ recent: s.recent.filter((p) => p.projectId !== projectId) }));
      };
      try {
        await client.removeProject(projectId);
        if (get().client === client) drop();
        return { status: 'removed' };
      } catch (err) {
        if (get().client !== client) return { status: 'failed', message: errorInfo(err).message };
        // Already removed on the service (another tab, or a restart that finished an earlier removal).
        if (err instanceof ApiError && err.status === 404) {
          drop();
          return { status: 'gone' };
        }
        if (err instanceof ApiError && err.isNetwork) set({ connection: { status: 'offline', health: null, message: err.message } });
        return { status: 'failed', message: errorInfo(err).message };
      }
    },

    async importFolder(picked) {
      if (!picked) return;
      const { client } = get();
      const fresh = bind('import');
      job('import', { status: 'running', stage: `Reading ${picked.files.length} source and project files from ${picked.rootName}…`, progress: undefined, message: undefined });
      try {
        const snap = await client.importProject({ displayName: picked.rootName, files: picked.files, stripRootFolder: true }, (p) => {
          job('import', { progress: p, stage: p.phase === 'transfer' ? `Transferring ${picked.rootName}` : `Analyzing ${picked.rootName}: npm packages it declares are installed the first time, then each language's analyzer maps it…` });
        });
        if (!fresh()) return;
        setSnapshot(snap, 'import');
        job('import', { status: 'succeeded', stage: `Analysis complete: ${snap.nodes.filter((n) => n.kind === 'module').length} modules, ${snap.diagnostics.length} findings` });
        setTimeout(() => get().jobs.import?.status === 'succeeded' && job('import', null), 2500);
      } catch (err) {
        if (!fresh()) return;
        const info = errorInfo(err);
        if (err instanceof ApiError && err.isNetwork) set({ connection: { status: 'offline', health: null, message: err.message } });
        job('import', { status: 'failed', stage: 'The import was rejected', message: info.message, code: info.code });
      }
    },

    async importExample() {
      await get().importFolder({ rootName: 'notes-app', files: [], seen: 0, skipped: 0, bytes: 0 });
    },

    async refresh(picked, opts) {
      const s = get();
      const snap = s.snapshot;
      if (!snap) return;
      if (snap.projectKind === 'imported' && !picked && !opts?.reanalyze) return;
      const fresh = bind('refresh');
      job('refresh', { status: 'running', stage: picked ? `Re-analyzing ${picked.rootName}…` : opts?.reanalyze ? "Installing the project's npm packages if needed, then re-analyzing…" : 'Re-analyzing the working copy…', progress: undefined, message: undefined });
      try {
        const res = await s.client.refresh(snap.projectId, picked ? { revision: snap.revision, files: picked.files, stripRootFolder: true } : { revision: snap.revision }, (p) =>
          job('refresh', { progress: p, stage: p.phase === 'transfer' ? 'Transferring the reselected folder' : 'Analyzing the reselected folder…' }),
        );
        if (!fresh()) return;
        if (!res.changed) {
          job('refresh', { status: 'succeeded', stage: `No source changes; still ${res.snapshot.revision}` });
          notify('info', 'No source changes', `The analyzed inputs are identical, so ${res.snapshot.revision} stays active.`);
          set({ workingCopyChanged: false });
        } else {
          setSnapshot(res.snapshot, 'refresh');
          job('refresh', { status: 'succeeded', stage: `Analyzed ${res.snapshot.revision}` });
        }
        setTimeout(() => get().jobs.refresh?.status === 'succeeded' && job('refresh', null), 2500);
      } catch (err) {
        if (!fresh()) return;
        if (await handleError(err)) return job('refresh', null);
        job('refresh', { status: 'failed', stage: 'Analysis failed; the last good view is kept', message: errorInfo(err).message });
      }
    },

    async resetSample() {
      const s = get();
      const snap = s.snapshot;
      if (!snap || !snap.capabilities.reset) return;
      const fresh = bind('reset');
      job('reset', { status: 'running', stage: 'Resetting the exercise…' });
      try {
        const next = await s.client.reset(snap.projectId, { revision: snap.revision, baseline: 'healthy' });
        if (!fresh()) return;
        set({ activeBuild: null, learningTrace: null, selection: { nodeId: null, issueId: null }, source: null, scope: { level: 'application' } });
        setSnapshot(next, 'reset');
        job('reset', null);
        notify('info', `Reset to the healthy exercise (${next.revision})`);
      } catch (err) {
        if (!fresh()) return;
        if (await handleError(err)) return job('reset', null);
        job('reset', { status: 'failed', stage: 'Reset failed', message: errorInfo(err).message });
      }
    },

    closeProject() {
      Object.values(aborts).forEach((a) => a?.abort());
      set({ screen: 'entry', snapshot: null, idx: null, conflicts: new Map(), epoch: get().epoch + 1, builds: [], activeBuild: null, messages: [], source: null, selection: { nodeId: null, issueId: null }, scope: { level: 'application' }, historyOpen: false, jobs: {}, impact: null, learningTrace: null, conflictTarget: null, reviewOpen: false });
      void get().checkConnection();
    },

    selectNode(nodeId, opts) {
      const { idx } = get();
      const n = idx?.byId.get(nodeId);
      if (!idx || !n) return;
      const issue = n.kind === 'statement' ? idx.snap.diagnostics.find((d) => d.nodeId === nodeId) : undefined;
      set({ selection: { nodeId, issueId: issue?.id ?? null }, contextOverride: undefined, dockDismissed: null, announce: `Selected ${n.kind} ${n.label}` });
      if ((opts?.openSource || n.kind === 'statement') && n.span) get().openSpan(issue?.span ?? n.span, issue ? 'issue' : 'node');
    },

    drillInto(nodeId) {
      const { idx } = get();
      const n = idx?.byId.get(nodeId);
      if (!idx || !n) return;
      let scope: Scope | null = null;
      if (n.kind === 'application') scope = { level: 'application' };
      else if (n.kind === 'feature') scope = { level: 'feature', featureId: n.id };
      else if (n.kind === 'module') scope = { level: 'module', moduleId: n.id };
      else if (n.kind === 'function') {
        const m = moduleOf(idx, n.id);
        if (m) scope = { level: 'function', moduleId: m, functionId: n.id };
      } else if (n.kind === 'statement') {
        get().selectNode(nodeId, { openSource: true });
        return camera('focus', nodeId);
      }
      if (!scope) return;
      set({ scope, selection: { nodeId: n.id, issueId: null }, conflictTarget: null, contextOverride: undefined, announce: `Opened ${n.kind} ${n.label}` });
      camera('fit');
    },

    goTo(nodeId) {
      const { idx } = get();
      if (!idx) return;
      if (nodeId === 'app') {
        set({ scope: { level: 'application' }, conflictTarget: null });
        return camera('restore');
      }
      get().drillInto(nodeId);
    },

    back() {
      const s = get();
      if (s.settingsOpen) return get().closeSettings();
      if (s.historyOpen) return get().closeHistory();
      if (s.reviewOpen) return set({ reviewOpen: false });
      if (s.conflictTarget) return set({ conflictTarget: null });
      const idx = s.idx;
      if (!idx) return;
      const from = scopeNode(s.scope);
      let to: Scope | null = null;
      if (s.scope.level === 'function') to = { level: 'module', moduleId: s.scope.moduleId };
      else if (s.scope.level === 'module') to = levelFor(idx, s.scope.moduleId);
      else if (s.scope.level === 'feature') to = s.scope.folder ? { level: 'feature', featureId: s.scope.featureId } : { level: 'application' };
      if (!to) return;
      set({ scope: to, selection: { nodeId: from === 'app' ? null : from, issueId: null }, impact: null, edgeMode: s.edgeMode === 'impact' ? 'architecture' : s.edgeMode, announce: `Back to ${to.level === 'feature' && to.folder ? to.folder : labelOf(idx, scopeNode(to))}` });
      camera('restore', from);
    },

    selectIssue(issueId) {
      const { idx } = get();
      const d = idx?.diagById.get(issueId);
      if (!idx || !d) return;
      const target = d.nodeId && idx.byId.has(d.nodeId) ? d.nodeId : d.moduleId;
      const scope = target ? levelFor(idx, target) : { level: 'application' as const };
      const n = target ? idx.byId.get(target) : undefined;
      const finalScope: Scope = n?.kind === 'module' ? { level: 'module', moduleId: n.id } : scope;
      set({ scope: finalScope, selection: { nodeId: target ?? null, issueId }, conflictTarget: null, contextOverride: undefined, announce: `Selected ${d.severity}: ${d.message} at ${spanText(d.span)}` });
      if (d.span) set({ source: { path: d.span.path, range: d.span, cursorLine: d.span.startLine, origin: 'issue', token: sourceSeq++ } });
      camera('focus', target ?? undefined);
    },

    selectSourceLine(path, line) {
      const { idx } = get();
      if (!idx) return;
      const n = narrowestNodeAt(idx, path, line);
      if (!n) {
        set((s) => ({ source: s.source && { ...s.source, cursorLine: line } }));
        return;
      }
      const issue = idx.snap.diagnostics.find((d) => d.nodeId === n.id);
      const scope: Scope = n.kind === 'module' ? levelFor(idx, n.id) : n.kind === 'function' ? { level: 'function', moduleId: moduleOf(idx, n.id)!, functionId: n.id } : levelFor(idx, n.id);
      set({ scope, selection: { nodeId: n.id, issueId: issue?.id ?? null }, source: { path, range: n.span, cursorLine: line, origin: 'line', token: sourceSeq++ }, announce: `Line ${line} maps to ${n.kind} ${n.label}` });
      camera('focus', n.id);
    },

    openSpan(span, origin, nodeId) {
      set({ source: { path: span.path, range: span, cursorLine: span.startLine, origin, token: sourceSeq++ } });
      if (nodeId && origin !== 'node') {
        const { idx } = get();
        if (idx?.byId.has(nodeId)) {
          set({ scope: levelFor(idx, nodeId), selection: { nodeId, issueId: null } });
          camera('focus', nodeId);
        }
      }
    },

    openFile(path) {
      const { idx } = get();
      if (!idx) return;
      set({ source: { path, range: null, cursorLine: 1, origin: 'file', token: sourceSeq++ } });
      const m = moduleForPath(idx, path);
      if (m) {
        set({ scope: levelFor(idx, m.id), selection: { nodeId: m.id, issueId: null }, contextOverride: undefined });
        camera('focus', m.id);
      }
    },

    closeSource() {
      set({ source: null });
    },

    setEdgeMode(mode) {
      set({ edgeMode: mode });
    },

    revealMore(viewKey) {
      set((s) => ({ reveal: { ...s.reveal, [viewKey]: (s.reveal[viewKey] ?? 0) + 1 } }));
    },

    drillFolder(featureId, folder) {
      set({ scope: { level: 'feature', featureId, folder }, conflictTarget: null, announce: `Opened folder ${folder}` });
      camera('fit');
    },

    setLegendFocus(focus) {
      set({ legendFocus: focus });
    },

    newConversation() {
      aborts.ask?.abort();
      const s = get();
      const keep = s.builds.filter((b) => b.id === s.activeBuild && !['integrated', 'rejected', 'failed'].includes(b.status));
      set({ messages: keep.map((b) => ({ id: msgSeq++, role: 'assistant' as const, kind: 'build' as const, buildId: b.id })), contextOverride: undefined });
    },

    stopActive() {
      for (const k of ['ask', 'options', 'preview'] as JobKind[]) aborts[k]?.abort();
    },

    openConflict(nodeId) {
      set({ conflictTarget: nodeId });
      if (nodeId) set({ selection: { ...get().selection, nodeId }, contextOverride: undefined });
    },

    traceConflict(nodeId) {
      const { idx, conflicts } = get();
      const c = conflicts.get(nodeId);
      if (!idx || !c) return;
      const ds = c.kind === 'affected' ? c.affectedBy : c.diagnostics;
      set({ impact: { nodeId, diagnosticIds: ds.map((d) => d.id) }, conflictTarget: null, edgeMode: 'impact' });
      const holder = ds[0]?.moduleId;
      const n = idx.byId.get(nodeId);
      if (n?.kind === 'application' || n?.kind === 'feature') set({ scope: { level: 'application' } });
      else if (holder && idx.byId.has(holder)) set({ scope: levelFor(idx, holder) });
      set({ terminalOpen: true, terminalTab: 'problems' });
      camera('fit');
    },

    clearTrace() {
      set((s) => ({ impact: null, edgeMode: s.edgeMode === 'impact' ? 'architecture' : s.edgeMode }));
    },

    investigateRootCause(nodeId) {
      const ds = issuesWithin(nodeId);
      const c = get().conflicts.get(nodeId);
      const d = ds[0] ?? c?.affectedBy[0];
      if (d) get().selectIssue(d.id);
    },

    inspectSource(nodeId) {
      const { idx, conflicts } = get();
      const n = idx?.byId.get(nodeId);
      if (!idx || !n) return;
      const d = conflicts.get(nodeId)?.diagnostics.find((x) => x.span);
      const span = d?.span ?? n.span;
      if (span) get().openSpan(span, d ? 'issue' : 'node');
      set({ conflictTarget: null });
    },

    explainWithAI(nodeId) {
      const { idx, conflicts } = get();
      if (!idx) return;
      const c = conflicts.get(nodeId);
      const label = labelOf(idx, nodeId);
      const q = c?.kind === 'affected' ? `Why is ${label} potentially affected?` : c?.kind ? `Why is ${label} flagged, and what should it do instead?` : `What does ${label} do?`;
      set({ conflictTarget: null, chatIntent: 'explore', contextOverride: nodeId, aiOpen: true });
      addMessage({ role: 'user', text: q, context: nodeId, intent: 'explore', style: 'technical' });
      void ask(nodeId, q);
    },

    explainAccess(nodeId) {
      const { idx } = get();
      const e = idx ? securityIndex(idx).byId.get(nodeId) : undefined;
      if (!idx || !e) return;
      const rules = e.rules.length ? e.rules.map((r) => `${r.rule} (${r.source}, ${r.confidence})`).join('; ') : 'no access rule';
      const q = `Who can call ${entryTitle(e)} in ${qualifiedLabel(idx, e.id)}? The analysis marks it "${ACCESS_TEXT[e.state].label}" and found: ${rules}.${e.notes.length ? ` Notes: ${e.notes.join('; ')}.` : ''}${e.review ? ` Review flag: ${e.review.reason}` : ''} Explain how a request reaches it, what it can read or change, and what a reviewer should check, citing the source lines.`;
      set({ conflictTarget: null, chatIntent: 'explore', contextOverride: e.id, aiOpen: true });
      addMessage({ role: 'user', text: q, context: e.id, intent: 'explore', style: 'technical' });
      void ask(e.id, q);
    },

    explainLink(linkId) {
      const { idx } = get();
      const l = idx?.snap.links?.find((x) => x.id === linkId);
      if (!idx || !l) return;
      const lang = (x: string | null) => x ?? 'unknown language';
      const q = `How does ${qualifiedLabel(idx, l.fromId)} (${lang(l.fromLanguage)}) connect to ${qualifiedLabel(idx, l.toId)} (${lang(l.toLanguage)})${l.viaId ? ` through ${labelOf(idx, l.viaId)}` : ''}? The analysis matched it by rule ${l.rule} (${l.confidence}): ${l.evidence}. Explain what data or request flows, and what would break if either side changed.`;
      set({ conflictTarget: null, chatIntent: 'explore', contextOverride: l.fromId, aiOpen: true });
      addMessage({ role: 'user', text: q, context: l.fromId, intent: 'explore', style: 'technical' });
      void ask(l.fromId, q);
    },

    fixWithAI(nodeId) {
      const { idx } = get();
      if (!idx) return;
      const d = issuesWithin(nodeId)[0] ?? get().conflicts.get(nodeId)?.affectedBy[0];
      if (!d?.moduleId) return;
      const text = `Fix: ${d.message}`;
      set({ conflictTarget: null, chatIntent: 'build', contextOverride: d.nodeId ?? d.moduleId, aiOpen: true, selection: { nodeId: d.nodeId ?? d.moduleId, issueId: d.id } });
      addMessage({ role: 'user', text, context: d.nodeId ?? d.moduleId, intent: 'build', style: 'technical' });
      void runBuild({ intent: 'repair', moduleId: d.moduleId, issueId: d.id, brief: text });
    },

    setInteraction(mode) {
      set({ interaction: mode, announce: `Interaction mode ${mode}` });
    },

    setChatIntent(intent) {
      set({ chatIntent: intent });
    },

    setContext(nodeId) {
      set({ contextOverride: nodeId });
    },

    async sendPrompt(text) {
      const s = get();
      const idx = s.idx;
      const t = text.trim();
      if (!idx || !s.snapshot || !t) return;
      const ctx = contextNode();
      const style = s.interaction === 'auto' ? classifyPrompt(t, idx) : s.interaction === 'guided' ? 'guided' : 'technical';
      addMessage({ role: 'user', text: t, context: ctx, intent: s.chatIntent, style });
      if (s.chatIntent === 'explore') return ask(ctx ?? 'app', t);

      // Build: a repair when the request asks for one and the context holds a finding.
      const issue = ctx ? issuesWithin(ctx)[0] : undefined;
      if (wantsRepair(t) && issue?.moduleId) return runBuild({ intent: 'repair', moduleId: issue.moduleId, issueId: issue.id, brief: t });
      const ctxModule = ctx ? (idx.byId.get(ctx)?.kind === 'module' ? ctx : moduleOf(idx, ctx)) : null;
      if (style === 'technical' && ctxModule) return runBuild({ intent: 'create-module', moduleId: ctxModule, issueId: null, brief: t });
      // Guided: clarify the goal and the host module from the project's own structure.
      const topic = topicOf(t);
      const sig = promptSignals(t, idx);
      addMessage({
        role: 'assistant',
        kind: 'guide',
        request: t,
        topic,
        goals: GOALS[topic],
        hosts: hostCandidates(idx, topic, ctxModule),
        goal: sig.score >= 4 ? t : null,
        host: ctxModule,
        details: '',
        started: false,
      });
    },

    updateGuide(id, patch) {
      patchMessage(id, patch);
    },

    async startGuidedBuild(id) {
      const m = get().messages.find((x) => x.id === id);
      if (!m || m.role !== 'assistant' || m.kind !== 'guide' || !m.host) return;
      const brief = [m.goal ?? m.request, m.details.trim()].filter(Boolean).join('. ');
      patchMessage(id, { started: true });
      await runBuild({ intent: 'create-module', moduleId: m.host, issueId: null, brief });
    },

    chooseOption(optionId) {
      const b = build();
      if (!b) return;
      patchBuild(b.id, { selectedOptionId: optionId });
      set({ patchView: 'proposed' });
    },

    async previewOption(optionId) {
      const s = get();
      const snap = s.snapshot;
      const b = build();
      if (!snap || !b || !s.idx) return;
      aborts.preview?.abort();
      const ctrl = (aborts.preview = new AbortController());
      const fresh = bind('preview');
      const opt = b.options.find((o) => o.optionId === optionId);
      patchBuild(b.id, { selectedOptionId: optionId, preview: null, error: null, applyRequestId: null, predicted: [], prediction: null, status: 'generating' });
      for (const x of ['generate', 'files', 'validate', 'prepare', 'graph'] as StepId[]) step(b.id, x, 'pending');
      step(b.id, 'generate', 'running', `POST /previews for "${opt?.summary ?? optionId}": generate in a disposable copy, compile, run checks, re-analyze`);
      set({ patchView: 'proposed' });
      job('preview', { status: 'running', stage: 'Generating the candidate, compiling and running checks…', message: undefined });
      try {
        const p = await s.client.preview(snap.projectId, { revision: snap.revision, optionId }, ctrl.signal);
        if (!fresh() || p.baseRevision !== snap.revision) return;
        const gen = p.activity.filter((a) => a.stage === 'generate').map((a) => a.summary);
        step(b.id, 'generate', p.activity.some((a) => a.stage === 'generate' && a.status === 'failed') ? 'failed' : 'done', gen.join('\n') || 'Candidate generated');
        step(b.id, 'files', 'done', p.files.map((f) => `${f.status} ${f.path}`).join('\n'));
        const failed = p.checks.filter((c) => c.status === 'failed');
        const skipped = p.checks.filter((c) => c.status === 'skipped');
        step(b.id, 'validate', failed.length ? 'failed' : 'done', `${p.checks.length} checks: ${p.checks.length - failed.length - skipped.length} passed, ${failed.length} failed, ${skipped.length} skipped${failed[0] ? `\nFailed: ${failed[0].name}${failed[0].expected !== undefined ? ` (expected ${JSON.stringify(failed[0].expected)}, actual ${JSON.stringify(failed[0].actual)})` : ''}` : ''}`);
        step(b.id, 'prepare', p.canApply ? 'done' : 'failed', p.canApply ? `Ready to integrate: candidate ${p.proposalId}, digest ${p.candidateDigest.slice(0, 12)}…` : `Apply blocked: ${p.blockedReasons.join(' ')}`);
        const an = p.activity.find((a) => a.stage === 'analyze');
        step(b.id, 'graph', 'done', an?.summary ?? 'Candidate re-analyzed');
        const hold = !!p.prediction && get().interaction === 'guided';
        patchBuild(b.id, { preview: p, status: 'review' });
        set({ patchView: hold ? 'proposed' : 'candidate', terminalOpen: true, terminalTab: 'tests' });
        job('preview', null);
      } catch (err) {
        if (err instanceof ApiError && err.isAbort) {
          step(b.id, 'generate', 'skipped', 'Stopped before the candidate was generated.');
          patchBuild(b.id, { error: { code: 'CANCELLED', message: 'Validation stopped. Choose an option to try again.' }, status: 'choosing' });
          return job('preview', null);
        }
        if (!fresh()) return;
        if (await handleError(err)) return job('preview', null);
        const info = errorInfo(err);
        step(b.id, 'generate', 'failed', info.message);
        patchBuild(b.id, { error: info, status: 'choosing' });
        job('preview', null);
      }
    },

    async openRecordedFailingCandidate() {
      const s = get();
      if (!(s.client instanceof ExampleClient) || !s.snapshot) return;
      const p = await s.client.recordedFailingPreview();
      const id = buildSeq++;
      const failed = p.checks.filter((c) => c.status === 'failed');
      const session: BuildSession = {
        id,
        intent: 'create-module',
        moduleId: 'module:src/products/products.ts',
        issueId: null,
        brief: 'Recorded failing candidate (Products discount)',
        baseRevision: p.baseRevision,
        status: 'review',
        steps: STEPS.map((x) => ({ id: x, status: x === 'integrate' ? 'pending' : x === 'validate' || x === 'prepare' ? 'failed' : 'done', detail: x === 'validate' ? `${p.checks.length} checks: ${failed.length} failed\nFailed: ${failed[0]?.name} (expected ${JSON.stringify(failed[0]?.expected)}, actual ${JSON.stringify(failed[0]?.actual)})` : x === 'prepare' ? `Apply blocked: ${p.blockedReasons.join(' ')}` : x === 'files' ? p.files.map((f) => `${f.status} ${f.path}`).join('\n') : undefined })),
        options: [],
        context: null,
        meta: { origin: p.origin },
        selectedOptionId: p.optionId,
        preview: p,
        applyRequestId: null,
        applied: null,
        error: null,
        predicted: [],
        prediction: null,
      };
      set((t) => ({ builds: [...t.builds, session], activeBuild: id, patchView: 'candidate', terminalOpen: true, terminalTab: 'tests' }));
      addMessage({ role: 'assistant', kind: 'build', buildId: id });
    },

    setPredicted(ids) {
      const b = build();
      if (b) patchBuild(b.id, { predicted: ids });
    },

    async submitPrediction() {
      const s = get();
      const snap = s.snapshot;
      const b = build();
      const p = b?.preview;
      if (!snap || !b || !p) return;
      const fresh = bind('predict');
      job('predict', { status: 'running', stage: 'Comparing your prediction with the measured graph…' });
      try {
        const res = await s.client.predict(snap.projectId, { proposalId: p.proposalId, predictedModuleIds: b.predicted });
        if (!fresh()) return;
        patchBuild(b.id, { prediction: res });
        set({ learningTrace: res.paths, patchView: 'candidate' });
        job('predict', null);
      } catch (err) {
        if (!fresh()) return;
        if (await handleError(err)) return job('predict', null);
        job('predict', { status: 'failed', stage: 'Prediction could not be scored', message: errorInfo(err).message });
      }
    },

    async apply() {
      const s = get();
      const snap = s.snapshot;
      const b = build();
      const p = b?.preview;
      if (!snap || !b || !p || s.jobs.apply?.status === 'running') return;
      if (!p.canApply || p.baseRevision !== snap.revision || !snap.capabilities.apply || b.applied) return;
      const requestId = b.applyRequestId ?? crypto.randomUUID();
      patchBuild(b.id, { applyRequestId: requestId, error: null, status: 'applying' });
      step(b.id, 'integrate', 'running', `POST /apply proposal ${p.proposalId} (request ${requestId.slice(0, 8)}…)`);
      job('apply', { status: 'running', stage: 'Integrating the reviewed candidate…', message: undefined });
      try {
        const res = await s.client.apply(snap.projectId, { revision: snap.revision, proposalId: p.proposalId, candidateDigest: p.candidateDigest, requestId });
        if (get().snapshot?.projectId !== snap.projectId) return;
        patchBuild(b.id, { applyRequestId: null, status: 'integrated', applied: { committedRevision: res.committedRevision, replayed: res.replayed, clearedIssue: null, findingsAfter: res.snapshot.diagnostics.length, buildAfter: res.snapshot.buildStatus } });
        step(b.id, 'integrate', 'done', `${res.replayed ? 'Replayed' : 'Committed'} ${res.committedRevision}; reanalysis: build ${res.snapshot.buildStatus}, ${res.snapshot.diagnostics.length} finding(s)`);
        setSnapshot(res.snapshot, 'apply');
        notify('success', `${res.replayed ? 'Already integrated' : 'Integrated'} as ${res.committedRevision}`, `Reanalysis: build ${res.snapshot.buildStatus}, ${res.snapshot.diagnostics.length} finding(s).`);
        job('apply', null);
      } catch (err) {
        if (await handleError(err)) return job('apply', null);
        const info = errorInfo(err);
        const uncertain = err instanceof ApiError && (err.status === 0 || err.status >= 500);
        patchBuild(b.id, { error: info, applyRequestId: uncertain ? requestId : null, status: 'review' });
        step(b.id, 'integrate', 'failed', uncertain ? `Result uncertain (${info.message}); retry reuses request ${requestId.slice(0, 8)}…` : info.message);
        job('apply', null);
      }
    },

    async discard() {
      const s = get();
      const b = build();
      const p = b?.preview;
      if (s.snapshot && p && p.status === 'ready' && !b?.applied) {
        try {
          await s.client.discard(s.snapshot.projectId, p.proposalId);
        } catch (err) {
          await handleError(err);
        }
      }
      if (b) {
        patchBuild(b.id, { status: 'rejected' });
        step(b.id, 'integrate', 'skipped', 'Rejected: the proposal was discarded and nothing was written.');
      }
      set({ patchView: 'current', reviewOpen: false, learningTrace: null });
    },

    closeBuild() {
      const b = build();
      if (b && (b.status === 'planning' || b.status === 'generating')) {
        aborts.options?.abort();
        aborts.preview?.abort();
      }
      set({ activeBuild: null, patchView: 'current', learningTrace: null, reviewOpen: false });
      job('options', null);
      job('preview', null);
    },

    setPatchView(view) {
      const b = build();
      if (view === 'proposed' && !b?.selectedOptionId) return;
      if (view === 'candidate' && !b?.preview) return;
      if (view === 'candidate' && b?.preview?.prediction && !b.prediction && get().interaction === 'guided') return;
      set({ patchView: view });
    },

    setReviewOpen(open) {
      set({ reviewOpen: open });
    },

    setBuildPanelCollapsed(c) {
      set({ buildPanelCollapsed: c });
    },

    async openHistory() {
      const s = get();
      const snap = s.snapshot;
      if (!snap) return;
      set({ historyOpen: true, history: { data: s.history.data?.revision === snap.revision ? s.history.data : null, error: null } });
      const fresh = bind('history');
      job('history', { status: 'running', stage: `Loading brain/history.md for ${snap.revision}…` });
      try {
        const res = await s.client.history(snap.projectId, snap.revision);
        if (!fresh()) return;
        set({ history: { data: res, error: null } });
      } catch (err) {
        if (!fresh()) return;
        if (!(await handleError(err))) set({ history: { data: null, error: errorInfo(err).message } });
      } finally {
        job('history', null);
      }
    },

    closeHistory() {
      set({ historyOpen: false });
    },

    openSettings() {
      set({ settingsOpen: true });
    },

    closeSettings() {
      set({ settingsOpen: false });
    },

    async aiSettingsChanged() {
      const { client } = get();
      try {
        const health = await client.health();
        if (get().client === client) set((s) => ({ connection: { ...s.connection, status: 'online', health } }));
      } catch {
        // The drawer shows the settings it got back; the entry status updates at the next connection check.
      }
      const snap = get().snapshot;
      if (!snap) return;
      try {
        const fresh = await client.snapshot(snap.projectId);
        const cur = get().snapshot;
        // Only the AI flags change with a key; nodes, findings and the revision on screen stay as they are.
        if (cur && cur.projectId === fresh.projectId && cur.revision === fresh.revision) set({ snapshot: { ...cur, ai: fresh.ai, capabilities: fresh.capabilities } });
      } catch {
        // A failed refresh leaves the previous capabilities; the next snapshot load corrects them.
      }
    },

    async addRequirement(text, kind) {
      const s = get();
      const snap = s.snapshot;
      if (!snap) return false;
      const fresh = bind('requirement');
      job('requirement', { status: 'running', stage: 'Recording the requirement…', message: undefined });
      try {
        const next = await s.client.addRequirement(snap.projectId, { revision: snap.revision, text, kind });
        if (!fresh()) return false;
        setSnapshot(next, 'requirement');
        job('requirement', null);
        notify('success', `Recorded in ${next.revision}`, 'Builder and Explorer receive it as a constraint.');
        return true;
      } catch (err) {
        if (!fresh()) return false;
        if (await handleError(err)) {
          job('requirement', null);
          return false;
        }
        job('requirement', { status: 'failed', stage: 'Could not record the requirement', message: errorInfo(err).message });
        return false;
      }
    },

    async pollStatus() {
      const s = get();
      const snap = s.snapshot;
      if (!snap || s.client.kind !== 'live' || snap.projectKind !== 'sample' || s.connection.status !== 'online') return;
      try {
        const st = await s.client.status(snap.projectId);
        if (get().snapshot?.revision === st.revision) set({ workingCopyChanged: st.workingCopyChanged });
      } catch (err) {
        if (err instanceof ApiError && err.isNetwork) set({ connection: { status: 'offline', health: null, message: err.message } });
      }
    },

    dismissNotice(id) {
      set((s) => ({ notices: s.notices.filter((n) => n.id !== id) }));
    },

    setSidebarOpen(open) {
      set({ sidebarOpen: open });
    },

    setTerminal(patch) {
      set(patch);
    },

    clearTerminal() {
      set((s) => ({ terminal: s.terminal.filter((l) => l.status === 'running') }));
    },

    stopRequest(lineId) {
      const line = get().terminal.find((l) => l.id === lineId);
      if (!line) return;
      const kind = lineKinds.get(lineId) ?? (/\/ask/.test(line.route) ? 'ask' : /\/options/.test(line.route) ? 'options' : /\/previews/.test(line.route) ? 'preview' : null);
      if (kind) aborts[kind]?.abort();
    },

    setSizes(patch) {
      const sizes = { ...get().sizes, ...patch };
      set({ sizes });
      localStorage.setItem(SIZES_KEY, JSON.stringify(sizes));
    },

    setAiOpen(open) {
      set({ aiOpen: open });
    },

    setStageView(view) {
      set({ stageView: view, announce: view === 'flow' ? 'Flow view' : view === 'workflow' ? 'Workflow view' : 'Architecture map' });
    },

    setSecurityOverlay(on) {
      set({ securityOverlay: on, announce: on ? 'Security overlay on' : 'Security overlay off' });
    },

    setFlowInspector(on) {
      set({ flowInspector: on });
    },

    setFocusScope(scope) {
      set({ focusScope: scope, announce: scope === 'all' ? 'Focus: all components' : 'Focus: the selection and its direct dependencies' });
    },

    dismissDock(on) {
      set({ dockDismissed: on ? (get().selection.nodeId ?? '') : null });
    },

    requestCamera(kind, nodeId) {
      camera(kind, nodeId);
    },

    traceLearningPath(on) {
      const b = build();
      set({ learningTrace: on ? (b?.prediction?.paths ?? null) : null, patchView: on ? get().patchView : 'current' });
    },
  };
});

export const useActiveBuild = () => useStore((s) => s.builds.find((b) => b.id === s.activeBuild) ?? null);

// Dev builds expose the store so e2e checks can assert on state as well as the DOM.
if (import.meta.env.DEV) (window as unknown as { __cg: typeof useStore }).__cg = useStore;
