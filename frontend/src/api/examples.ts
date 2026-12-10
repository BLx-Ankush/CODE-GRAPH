// Example data source. It replays backend/examples/*.json (the backend's own
// recorded request/response pairs) behind the same ApiClient interface as the
// live service. It never invents analysis results: anything the recordings do
// not cover fails with an explanatory error instead.
import { ApiError, type ApiClient, type ApplyBody, type ImportBody, type OptionsBody, type RefreshBody, type TransferProgress } from './client';
import type { Preview, Snapshot } from './types';
import type {
  AiSettings,
  AiSettingsResult,
  ApplyResponse,
  AskResponse,
  Health,
  HistoryResponse,
  OptionsResponse,
  PredictionResult,
  ProjectStatus,
  ProjectSummary,
  RefreshResult,
} from './routes';

interface Recorded<T = unknown> {
  request: { method: string; url: string; body: any };
  status: number;
  response: T;
}

const loaders = import.meta.glob('../../../backend/examples/*.json', { import: 'default' }) as Record<string, () => Promise<Recorded>>;

const cache = new Map<string, Recorded>();

export async function loadExample<T = unknown>(name: string): Promise<Recorded<T>> {
  const hit = cache.get(name);
  if (hit) return structuredClone(hit) as Recorded<T>;
  const key = Object.keys(loaders).find((k) => k.endsWith(`/${name}.json`));
  if (!key) throw new Error(`Missing example file backend/examples/${name}.json`);
  const data = await loaders[key]();
  cache.set(name, data);
  return structuredClone(data) as Recorded<T>;
}

export function exampleNames(): string[] {
  return Object.keys(loaders).map((k) => k.slice(k.lastIndexOf('/') + 1, -'.json'.length)).sort();
}

const unavailable = (message: string, revision: string | null = null) =>
  new ApiError(503, { code: 'EXAMPLE_UNAVAILABLE', message: `${message} (example data)`, revision });

const delay = (ms: number, signal?: AbortSignal) =>
  new Promise<void>((resolve, reject) => {
    const t = setTimeout(resolve, ms);
    signal?.addEventListener('abort', () => {
      clearTimeout(t);
      reject(new ApiError(0, { code: 'ABORTED', message: 'Request cancelled.', revision: null }));
    });
  });

/** Recorded Builder material, keyed the way the backend keys its own recordings: revision and selection. */
const OPTION_EXAMPLES: { name: string; intent: 'repair' | 'create-module'; revision: string; moduleId: string }[] = [
  { name: 'options-repair-two-architectures', intent: 'repair', revision: 'r4', moduleId: 'module:src/auth/auth.ts' },
  { name: 'options-create-module', intent: 'create-module', revision: 'r1', moduleId: 'module:src/auth/auth.ts' },
];
const PREVIEW_EXAMPLES: Record<string, string> = {
  'opt-7eb2068676': 'preview-passing-repair',
  'opt-9a4c1203ca': 'preview-passing-create-module',
  'opt-0d847e31e3': 'preview-failing-blocked',
};
const APPLY_EXAMPLES: Record<string, string> = {
  'prop-2ae7a00f4a': 'apply-repair',
  'prop-9cddd2424e': 'apply-create-module',
};
const ASK_EXAMPLES = ['ask-cited-answer', 'ask-affected-module'];
const HISTORY_EXAMPLES: Record<string, string> = { r1: 'history-shop-healthy', r4: 'history-shop-broken' };

export class ExampleClient implements ApiClient {
  readonly kind = 'example' as const;
  readonly baseUrl = 'backend/examples';
  private projects = new Map<string, Snapshot>();
  private proposals = new Map<string, Preview>();
  private applied = new Map<string, ApplyResponse>();

  constructor(private latencyMs = 450) {}

  /** Start the recorded sequence again: Shop healthy at r1, no imports, no proposals. */
  restart() {
    this.projects.clear();
    this.proposals.clear();
    this.applied.clear();
  }

  private async shop(): Promise<Snapshot> {
    let s = this.projects.get('shop');
    if (!s) {
      s = (await loadExample<Snapshot>('snapshot-shop-healthy')).response;
      this.projects.set('shop', s);
    }
    return s;
  }

  private async current(projectId: string): Promise<Snapshot> {
    if (projectId === 'shop') return this.shop();
    const s = this.projects.get(projectId);
    if (!s) throw new ApiError(404, { code: 'NOT_FOUND', message: `Unknown project ${projectId} (example data)`, revision: null });
    return s;
  }

  async health(): Promise<Health> {
    return (await loadExample<Health>('health')).response;
  }

  async listProjects(): Promise<{ projects: ProjectSummary[] }> {
    await this.shop();
    return {
      projects: [...this.projects.values()].map((s) => ({
        projectId: s.projectId,
        displayName: s.displayName,
        projectKind: s.projectKind,
        createdAt: s.publishedAt,
        activeRevision: s.revision,
      })),
    };
  }

  async removeProject(projectId: string): Promise<void> {
    await delay(this.latencyMs / 3);
    if (projectId === 'shop') throw new ApiError(409, { code: 'SAMPLE_PROJECT', message: 'The bundled Shop sample cannot be removed. Use Reset exercise to restore it (example data).', revision: null });
    if (!this.projects.delete(projectId)) throw new ApiError(404, { code: 'NOT_FOUND', message: `Unknown project ${projectId} (example data)`, revision: null });
  }

  /** The recordings contain one import (notes-app). Whatever was selected, that recording is what comes back. */
  async importProject(_body: ImportBody, onProgress?: (p: TransferProgress) => void): Promise<Snapshot> {
    const ex = await loadExample<Snapshot>('import-partial-coverage-with-error');
    const total = new Blob([JSON.stringify(ex.request.body)]).size;
    onProgress?.({ loaded: 0, total, phase: 'transfer' });
    await delay(this.latencyMs / 2);
    onProgress?.({ loaded: total, total, phase: 'analysis' });
    await delay(this.latencyMs);
    this.projects.set(ex.response.projectId, ex.response);
    return ex.response;
  }

  async snapshot(projectId: string): Promise<Snapshot> {
    await delay(this.latencyMs / 3);
    return structuredClone(await this.current(projectId));
  }

  async status(projectId: string): Promise<ProjectStatus> {
    const s = await this.current(projectId);
    return { projectId, revision: s.revision, sourceFingerprint: s.sourceFingerprint, workingCopyChanged: false, projectKind: s.projectKind };
  }

  /**
   * Shop: the recorded refresh observes the external edit that removed verifySession (healthy → r4 broken).
   * Any later refresh is recorded as "no change". Imported projects cannot be re-analyzed from examples.
   */
  async refresh(projectId: string, body: RefreshBody): Promise<RefreshResult> {
    await delay(this.latencyMs);
    const cur = await this.current(projectId);
    if (body.revision !== cur.revision) throw this.stale(cur.revision, `Refresh was requested for ${body.revision}`);
    if (projectId !== 'shop') throw unavailable('Example data cannot analyze a reselected folder. Connect the live service to refresh an imported project', cur.revision);
    if (cur.buildStatus === 'passed' && (cur.revision === 'r1' || cur.revision === 'r3')) {
      const ex = await loadExample<RefreshResult>('refresh-shop-broken');
      this.projects.set('shop', ex.response.snapshot);
      return ex.response;
    }
    return { changed: false, snapshot: structuredClone(cur) };
  }

  async history(projectId: string, revision: string): Promise<HistoryResponse> {
    await delay(this.latencyMs / 3);
    const name = projectId === 'shop' ? HISTORY_EXAMPLES[revision] : undefined;
    if (!name) throw unavailable(`No recorded history for ${projectId} at ${revision}`, revision);
    return (await loadExample<HistoryResponse>(name)).response;
  }

  async addRequirement(projectId: string): Promise<Snapshot> {
    const cur = await this.current(projectId);
    throw unavailable('Adding a requirement publishes a new revision; that needs the live service', cur.revision);
  }

  async reset(projectId: string): Promise<Snapshot> {
    await delay(this.latencyMs);
    if (projectId !== 'shop') throw new ApiError(400, { code: 'INVALID_SELECTION', message: 'Reset is only available for the bundled sample project.', revision: null });
    const ex = await loadExample<Snapshot>('reset');
    this.projects.set('shop', ex.response);
    this.proposals.clear();
    return ex.response;
  }

  async ask(projectId: string, body: { revision: string; nodeId: string; question: string }, signal?: AbortSignal): Promise<AskResponse> {
    await delay(this.latencyMs * 2, signal);
    for (const name of ASK_EXAMPLES) {
      const ex = await loadExample<AskResponse>(name);
      if (projectId === 'shop' && ex.request.body.revision === body.revision && ex.request.body.nodeId === body.nodeId) return ex.response;
    }
    const err = await loadExample<{ message: string }>('error-provider-unavailable-503');
    throw new ApiError(503, { code: 'PROVIDER_UNAVAILABLE', message: `${err.response.message} (example data)`, revision: null });
  }

  async options(projectId: string, body: OptionsBody, signal?: AbortSignal): Promise<OptionsResponse> {
    await delay(this.latencyMs * 2, signal);
    const cur = await this.current(projectId);
    if (body.revision !== cur.revision) throw this.stale(cur.revision, `Options were requested for ${body.revision}`);
    const match = OPTION_EXAMPLES.find((o) => projectId === 'shop' && o.intent === body.intent && o.revision === body.revision && o.moduleId === body.moduleId);
    if (!match) throw new ApiError(503, { code: 'PROVIDER_UNAVAILABLE', message: `No recorded ${body.intent} options match ${projectId} at ${body.revision} for this module (example data).`, revision: null });
    return (await loadExample<OptionsResponse>(match.name)).response;
  }

  async preview(projectId: string, body: { revision: string; optionId: string }, signal?: AbortSignal): Promise<Preview> {
    await delay(this.latencyMs * 3, signal);
    const cur = await this.current(projectId);
    const name = PREVIEW_EXAMPLES[body.optionId];
    if (!name) throw new ApiError(503, { code: 'PROVIDER_UNAVAILABLE', message: 'No recorded candidate exists for this option. Choose the other option, or connect the live service (example data).', revision: null });
    const ex = await loadExample<Preview>(name);
    if (ex.response.baseRevision !== cur.revision) throw this.stale(cur.revision, `The recorded candidate was validated against ${ex.response.baseRevision}`);
    this.proposals.set(ex.response.proposalId, ex.response);
    return ex.response;
  }

  /** Not a route: lets the example banner open the recorded failing candidate, which has no matching options recording. */
  async recordedFailingPreview(): Promise<Preview> {
    const ex = await loadExample<Preview>('preview-failing-blocked');
    this.proposals.set(ex.response.proposalId, ex.response);
    return ex.response;
  }

  async discard(_projectId: string, proposalId: string) {
    await delay(this.latencyMs / 3);
    const p = this.proposals.get(proposalId);
    if (p) p.status = 'discarded';
    return { proposalId, status: 'discarded' };
  }

  /**
   * The recording holds the measured reachability for one proposal. The score for the
   * student's own selection is computed here from that recorded answer (the backend
   * scores live predictions itself).
   */
  async predict(_projectId: string, body: { proposalId: string; predictedModuleIds: string[] }): Promise<PredictionResult> {
    await delay(this.latencyMs);
    const ex = await loadExample<PredictionResult>('prediction-result');
    if (ex.response.proposalId !== body.proposalId) throw unavailable('No recorded prediction answer for this proposal');
    const actual = new Set(ex.response.actualModuleIds);
    const predicted = new Set(body.predictedModuleIds);
    const correct = [...predicted].filter((m) => actual.has(m));
    const missed = [...actual].filter((m) => !predicted.has(m));
    const extra = [...predicted].filter((m) => !actual.has(m));
    const union = new Set([...actual, ...predicted]).size;
    return { ...ex.response, predictedModuleIds: [...predicted], correct, missed, extra, score: union ? correct.length / union : 1 };
  }

  async apply(projectId: string, body: ApplyBody): Promise<ApplyResponse> {
    await delay(this.latencyMs * 2);
    const prior = this.applied.get(body.requestId);
    if (prior) return { ...structuredClone(prior), replayed: true };
    const cur = await this.current(projectId);
    const p = this.proposals.get(body.proposalId);
    if (!p) throw new ApiError(404, { code: 'NOT_FOUND', message: `Unknown proposal ${body.proposalId} (example data)`, revision: cur.revision });
    if (p.baseRevision !== cur.revision || body.revision !== cur.revision) {
      throw this.stale(cur.revision, `Proposal ${body.proposalId} was validated against ${p.baseRevision}`);
    }
    if (p.status === 'discarded') throw new ApiError(422, { code: 'BLOCKED_APPROVAL', message: 'The proposal was discarded.', revision: cur.revision });
    if (body.candidateDigest !== p.candidateDigest) throw new ApiError(422, { code: 'BLOCKED_APPROVAL', message: 'candidateDigest does not match the tested candidate.', revision: cur.revision });
    if (!p.canApply) {
      throw new ApiError(422, { code: 'BLOCKED_APPROVAL', message: `The candidate cannot be applied: ${p.blockedReasons.join(' ')}`, revision: cur.revision, blockedReasons: p.blockedReasons });
    }
    const name = APPLY_EXAMPLES[body.proposalId];
    if (!name) throw unavailable('No recorded Apply result for this proposal', cur.revision);
    const ex = await loadExample<ApplyResponse>(name);
    p.status = 'applied';
    this.projects.set(projectId, ex.response.snapshot);
    this.applied.set(body.requestId, ex.response);
    return ex.response;
  }

  private stale(revision: string, detail: string) {
    return new ApiError(409, { code: 'STALE_REVISION', message: `${detail}; the active revision is ${revision} (example data).`, revision });
  }

  /** Example data has no service behind it, so there is nothing to configure. */
  async aiSettings(): Promise<AiSettings> {
    const h = await this.health();
    return {
      provider: 'gemini',
      mode: h.ai.mode,
      model: h.ai.model,
      fallbackModel: '',
      key: { configured: false, source: 'none', hint: null, updatedAt: null },
      liveConfigured: false,
      editable: false,
      readOnlyReason: 'Example data replays recorded responses and has no service to configure. Switch to the live service to manage API keys.',
      storage: '',
    };
  }
  async updateAiSettings(): Promise<AiSettingsResult> {
    throw new ApiError(403, { code: 'SETTINGS_READ_ONLY', message: 'Settings cannot be changed in example data.', revision: null });
  }
  async testAiSettings(): Promise<AiSettingsResult> {
    return { settings: await this.aiSettings(), test: { ok: false, status: 'no-key', message: 'Example data has no API key.', model: '', latencyMs: null } };
  }
  async removeAiKey(): Promise<AiSettings> {
    throw new ApiError(403, { code: 'SETTINGS_READ_ONLY', message: 'Settings cannot be changed in example data.', revision: null });
  }
}
