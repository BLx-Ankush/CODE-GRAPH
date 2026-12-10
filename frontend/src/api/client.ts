// One API client for every screen. `LiveClient` talks to the backend over
// HTTP; `ExampleClient` (./examples.ts) serves the backend's recorded
// responses with the same method signatures and shapes.
import type { Preview, Snapshot, SourceFile } from './types';
import type {
  AiSettings,
  AiSettingsResult,
  AiSettingsUpdate,
  ApplyResponse,
  AskResponse,
  ErrorEnvelope,
  Health,
  HistoryResponse,
  OptionsResponse,
  PredictionResult,
  ProjectStatus,
  ProjectSummary,
  RefreshResult,
} from './routes';

export type ClientKind = 'live' | 'example';

export interface TransferProgress {
  loaded: number;
  total: number;
  /** `transfer` while bytes upload; `analysis` once the server has them and is analyzing. */
  phase: 'transfer' | 'analysis';
}

export interface ImportBody {
  displayName: string;
  files: SourceFile[];
  stripRootFolder: boolean;
}

export interface RefreshBody {
  revision: string;
  files?: SourceFile[];
  stripRootFolder?: boolean;
}

export interface OptionsBody {
  revision: string;
  moduleId: string;
  intent: 'repair' | 'create-module';
  issueId?: string | null;
  brief: string;
}

export interface ApplyBody {
  revision: string;
  proposalId: string;
  candidateDigest: string;
  requestId: string;
}

export interface ApiClient {
  readonly kind: ClientKind;
  readonly baseUrl: string;
  health(signal?: AbortSignal): Promise<Health>;
  listProjects(): Promise<{ projects: ProjectSummary[] }>;
  /** Deletes CodeGraph's data for an imported project. The user's own folder is never touched. */
  removeProject(projectId: string): Promise<void>;
  importProject(body: ImportBody, onProgress?: (p: TransferProgress) => void): Promise<Snapshot>;
  snapshot(projectId: string): Promise<Snapshot>;
  status(projectId: string): Promise<ProjectStatus>;
  refresh(projectId: string, body: RefreshBody, onProgress?: (p: TransferProgress) => void): Promise<RefreshResult>;
  history(projectId: string, revision: string): Promise<HistoryResponse>;
  addRequirement(projectId: string, body: { revision: string; text: string; kind: 'requirement' | 'decision' }): Promise<Snapshot>;
  reset(projectId: string, body: { revision: string; baseline: 'healthy' }): Promise<Snapshot>;
  ask(projectId: string, body: { revision: string; nodeId: string; question: string }, signal?: AbortSignal): Promise<AskResponse>;
  options(projectId: string, body: OptionsBody, signal?: AbortSignal): Promise<OptionsResponse>;
  preview(projectId: string, body: { revision: string; optionId: string }, signal?: AbortSignal): Promise<Preview>;
  discard(projectId: string, proposalId: string): Promise<unknown>;
  predict(projectId: string, body: { proposalId: string; predictedModuleIds: string[] }): Promise<PredictionResult>;
  apply(projectId: string, body: ApplyBody): Promise<ApplyResponse>;
  /** AI provider settings. Responses carry the key's source and last four characters, never the key. */
  aiSettings(): Promise<AiSettings>;
  /** Saves a new key or model names; by default the backend tests them first and saves nothing they fail. */
  updateAiSettings(body: AiSettingsUpdate): Promise<AiSettingsResult>;
  testAiSettings(): Promise<AiSettingsResult>;
  /** Removes the key saved in settings; the environment's key, if any, takes over. */
  removeAiKey(): Promise<AiSettings>;
}

/** Every failure surfaces as an ApiError carrying the backend's error envelope. */
export class ApiError extends Error {
  readonly status: number;
  readonly code: string;
  readonly revision: string | null;
  readonly body: ErrorEnvelope;

  constructor(status: number, body: ErrorEnvelope) {
    super(body.message);
    this.status = status;
    this.code = body.code;
    this.revision = body.revision ?? null;
    this.body = body;
  }

  /** The service could not be reached at all (as opposed to returning an error). */
  get isNetwork() {
    return this.code === 'NETWORK';
  }

  get isAbort() {
    return this.code === 'ABORTED';
  }
}

/**
 * Where the backend lives. `VITE_API_BASE` wins, and empty means this page's own origin (behind Vercel's
 * `/api` rewrite, and under `vercel dev`, which runs Vite in `--mode vercel`). Otherwise the dev server talks
 * to the local backend and a production build to its own origin.
 */
const configuredBase = import.meta.env.VITE_API_BASE as string | undefined;
const ownOrigin = () => (typeof window !== 'undefined' ? window.location.origin : '');
export const DEFAULT_BASE_URL = (configuredBase !== undefined ? configuredBase.trim() || ownOrigin() : import.meta.env.DEV ? 'http://127.0.0.1:8787' : ownOrigin()).replace(/\/+$/, '');

function networkError(baseUrl: string, cause: unknown): ApiError {
  return new ApiError(0, {
    code: 'NETWORK',
    message: `The live service at ${baseUrl} is unavailable (${cause instanceof Error ? cause.message : String(cause)}).`,
    revision: null,
  });
}

const abortError = () => new ApiError(0, { code: 'ABORTED', message: 'Request cancelled.', revision: null });

async function parseBody(res: Response): Promise<unknown> {
  const text = await res.text();
  if (!text) return null;
  try {
    return JSON.parse(text);
  } catch {
    return { code: 'INVALID_RESPONSE', message: text.slice(0, 300), revision: null };
  }
}

export class LiveClient implements ApiClient {
  readonly kind = 'live' as const;
  constructor(readonly baseUrl: string = DEFAULT_BASE_URL) {}

  private url(path: string) {
    // Every backend route the browser uses sits under /api, the prefix Vercel routes to the backend service.
    return path.startsWith('/health') ? `${this.baseUrl}/api${path}` : `${this.baseUrl}/api/v1${path}`;
  }

  private async request<T>(method: string, path: string, body?: unknown, signal?: AbortSignal): Promise<T> {
    let res: Response;
    try {
      res = await fetch(this.url(path), {
        method,
        headers: body === undefined ? undefined : { 'content-type': 'application/json' },
        body: body === undefined ? undefined : JSON.stringify(body),
        signal,
      });
    } catch (err) {
      if (signal?.aborted) throw abortError();
      throw networkError(this.baseUrl, err);
    }
    const data = await parseBody(res);
    if (!res.ok) {
      const env = (data && typeof data === 'object' ? data : {}) as Partial<ErrorEnvelope>;
      throw new ApiError(res.status, {
        ...env,
        code: env.code ?? `HTTP_${res.status}`,
        message: env.message ?? `Request failed with HTTP ${res.status}.`,
        revision: env.revision ?? null,
      });
    }
    return data as T;
  }

  /** XHR instead of fetch so a folder upload can report transfer progress. */
  private upload<T>(path: string, body: unknown, onProgress?: (p: TransferProgress) => void): Promise<T> {
    return new Promise<T>((resolve, reject) => {
      const xhr = new XMLHttpRequest();
      xhr.open('POST', this.url(path));
      xhr.setRequestHeader('content-type', 'application/json');
      const payload = JSON.stringify(body);
      const total = new Blob([payload]).size;
      xhr.upload.onprogress = (e) => onProgress?.({ loaded: e.loaded, total: e.lengthComputable ? e.total : total, phase: 'transfer' });
      xhr.upload.onload = () => onProgress?.({ loaded: total, total, phase: 'analysis' });
      xhr.onerror = () => reject(networkError(this.baseUrl, new Error('connection failed')));
      xhr.onload = () => {
        let data: unknown = null;
        try {
          data = xhr.responseText ? JSON.parse(xhr.responseText) : null;
        } catch {
          data = { code: 'INVALID_RESPONSE', message: xhr.responseText.slice(0, 300), revision: null };
        }
        if (xhr.status >= 200 && xhr.status < 300) return resolve(data as T);
        const env = (data && typeof data === 'object' ? data : {}) as Partial<ErrorEnvelope>;
        reject(new ApiError(xhr.status, { ...env, code: env.code ?? `HTTP_${xhr.status}`, message: env.message ?? `Request failed with HTTP ${xhr.status}.`, revision: env.revision ?? null }));
      };
      onProgress?.({ loaded: 0, total, phase: 'transfer' });
      xhr.send(payload);
    });
  }

  health(signal?: AbortSignal) {
    return this.request<Health>('GET', '/health', undefined, signal);
  }
  listProjects() {
    return this.request<{ projects: ProjectSummary[] }>('GET', '/projects');
  }
  async removeProject(projectId: string) {
    await this.request<null>('DELETE', `/projects/${encodeURIComponent(projectId)}`);
  }
  importProject(body: ImportBody, onProgress?: (p: TransferProgress) => void) {
    return this.upload<Snapshot>('/projects/import', body, onProgress);
  }
  snapshot(projectId: string) {
    return this.request<Snapshot>('GET', `/projects/${encodeURIComponent(projectId)}/snapshot`);
  }
  status(projectId: string) {
    return this.request<ProjectStatus>('GET', `/projects/${encodeURIComponent(projectId)}/status`);
  }
  refresh(projectId: string, body: RefreshBody, onProgress?: (p: TransferProgress) => void) {
    const path = `/projects/${encodeURIComponent(projectId)}/refresh`;
    return body.files ? this.upload<RefreshResult>(path, body, onProgress) : this.request<RefreshResult>('POST', path, body);
  }
  history(projectId: string, revision: string) {
    return this.request<HistoryResponse>('GET', `/projects/${encodeURIComponent(projectId)}/history?revision=${encodeURIComponent(revision)}`);
  }
  addRequirement(projectId: string, body: { revision: string; text: string; kind: 'requirement' | 'decision' }) {
    return this.request<Snapshot>('POST', `/projects/${encodeURIComponent(projectId)}/requirements`, body);
  }
  reset(projectId: string, body: { revision: string; baseline: 'healthy' }) {
    return this.request<Snapshot>('POST', `/projects/${encodeURIComponent(projectId)}/reset`, body);
  }
  ask(projectId: string, body: { revision: string; nodeId: string; question: string }, signal?: AbortSignal) {
    return this.request<AskResponse>('POST', `/projects/${encodeURIComponent(projectId)}/ask`, body, signal);
  }
  options(projectId: string, body: OptionsBody, signal?: AbortSignal) {
    return this.request<OptionsResponse>('POST', `/projects/${encodeURIComponent(projectId)}/options`, body, signal);
  }
  preview(projectId: string, body: { revision: string; optionId: string }, signal?: AbortSignal) {
    return this.request<Preview>('POST', `/projects/${encodeURIComponent(projectId)}/previews`, body, signal);
  }
  discard(projectId: string, proposalId: string) {
    return this.request<unknown>('DELETE', `/projects/${encodeURIComponent(projectId)}/proposals/${encodeURIComponent(proposalId)}`);
  }
  predict(projectId: string, body: { proposalId: string; predictedModuleIds: string[] }) {
    return this.request<PredictionResult>('POST', `/projects/${encodeURIComponent(projectId)}/predictions`, body);
  }
  apply(projectId: string, body: ApplyBody) {
    return this.request<ApplyResponse>('POST', `/projects/${encodeURIComponent(projectId)}/apply`, body);
  }
  aiSettings() {
    return this.request<AiSettings>('GET', '/settings/ai');
  }
  updateAiSettings(body: AiSettingsUpdate) {
    return this.request<AiSettingsResult>('PUT', '/settings/ai', body);
  }
  testAiSettings() {
    return this.request<AiSettingsResult>('POST', '/settings/ai/test', {});
  }
  removeAiKey() {
    return this.request<AiSettings>('DELETE', '/settings/ai/key');
  }
}
