// Wraps an ApiClient so every request it actually makes is recorded for the
// Terminal tab: the route, the outcome and a one-line summary of the response.
// Nothing here simulates execution; it only reports what happened.
import { ApiError, type ApiClient } from './client';
import type { Preview, Snapshot } from './types';
import type { AiSettings, AiSettingsResult, ApplyResponse, AskResponse, HistoryResponse, OptionsResponse, PredictionResult, RefreshResult } from './routes';

export interface RequestEvent {
  phase: 'start' | 'end';
  id: number;
  route: string;
  ok?: boolean;
  ms?: number;
  summary?: string;
  abortable?: boolean;
}

type Describe = (args: unknown[]) => string;

const ROUTES: Record<string, Describe> = {
  health: () => 'GET /api/health',
  listProjects: () => 'GET /api/v1/projects',
  removeProject: (a) => `DELETE /api/v1/projects/${a[0]}`,
  importProject: (a) => `POST /api/v1/projects/import  (${(a[0] as { files: unknown[] }).files.length} files)`,
  snapshot: (a) => `GET /api/v1/projects/${a[0]}/snapshot`,
  status: (a) => `GET /api/v1/projects/${a[0]}/status`,
  refresh: (a) => `POST /api/v1/projects/${a[0]}/refresh  revision=${(a[1] as { revision: string }).revision}${(a[1] as { files?: unknown[] }).files ? ` files=${(a[1] as { files: unknown[] }).files.length}` : ''}`,
  history: (a) => `GET /api/v1/projects/${a[0]}/history?revision=${a[1]}`,
  addRequirement: (a) => `POST /api/v1/projects/${a[0]}/requirements`,
  reset: (a) => `POST /api/v1/projects/${a[0]}/reset  baseline=healthy`,
  ask: (a) => `POST /api/v1/projects/${a[0]}/ask  node=${(a[1] as { nodeId: string }).nodeId}`,
  options: (a) => `POST /api/v1/projects/${a[0]}/options  intent=${(a[1] as { intent: string }).intent} module=${(a[1] as { moduleId: string }).moduleId}`,
  preview: (a) => `POST /api/v1/projects/${a[0]}/previews  option=${(a[1] as { optionId: string }).optionId}`,
  discard: (a) => `DELETE /api/v1/projects/${a[0]}/proposals/${a[1]}`,
  predict: (a) => `POST /api/v1/projects/${a[0]}/predictions  proposal=${(a[1] as { proposalId: string }).proposalId}`,
  apply: (a) => `POST /api/v1/projects/${a[0]}/apply  proposal=${(a[1] as { proposalId: string }).proposalId}`,
  // The key is never part of the logged route or summary.
  aiSettings: () => 'GET /api/v1/settings/ai',
  updateAiSettings: (a) => `PUT /api/v1/settings/ai  ${Object.keys(a[0] as object).filter((k) => k !== 'verify').map((k) => (k === 'apiKey' ? 'key' : k)).join(', ')}`,
  testAiSettings: () => 'POST /api/v1/settings/ai/test',
  removeAiKey: () => 'DELETE /api/v1/settings/ai/key',
};

const ABORTABLE = new Set(['ask', 'options', 'preview']);

function summarize(method: string, res: unknown): string {
  const snap = (s: Snapshot) => `${s.revision} · build ${s.buildStatus} · ${s.diagnostics.length} finding${s.diagnostics.length === 1 ? '' : 's'} · ${s.checks.filter((c) => c.status === 'passed').length}/${s.checks.length} checks passed`;
  switch (method) {
    case 'snapshot':
    case 'importProject':
    case 'reset':
    case 'addRequirement':
      return snap(res as Snapshot);
    case 'refresh': {
      const r = res as RefreshResult;
      return r.changed ? `changed → ${snap(r.snapshot)}` : `no source changes · ${r.snapshot.revision} unchanged`;
    }
    case 'ask': {
      const r = res as AskResponse;
      return `answer (${r.origin}) · ${r.citations.length} citations`;
    }
    case 'options': {
      const r = res as OptionsResponse;
      return `${r.options.length} option${r.options.length === 1 ? '' : 's'} (${r.origin})`;
    }
    case 'preview': {
      const p = res as Preview;
      const failed = p.checks.filter((c) => c.status === 'failed').length;
      return `candidate ${p.proposalId} · ${p.checks.length} checks, ${failed} failed · canApply=${p.canApply}`;
    }
    case 'predict':
      return `score ${Math.round((res as PredictionResult).score * 100)}%`;
    case 'apply': {
      const r = res as ApplyResponse;
      return `${r.replayed ? 'replayed' : 'committed'} ${r.committedRevision}`;
    }
    case 'history':
      return `brain/history.md for ${(res as HistoryResponse).revision}`;
    case 'removeProject':
      return 'removed';
    case 'aiSettings':
    case 'removeAiKey': {
      const s = res as AiSettings;
      return s.key.configured ? `key ${s.key.hint} from ${s.key.source} · ${s.model}` : `no key · ${s.model}`;
    }
    case 'updateAiSettings':
    case 'testAiSettings': {
      const r = res as AiSettingsResult;
      return `${r.test ? `${r.test.status} · ` : ''}key ${r.settings.key.hint ?? 'none'} · ${r.settings.model}`;
    }
    default:
      return 'ok';
  }
}

let seq = 1;

export function withRequestLog<T extends ApiClient>(client: T, emit: (e: RequestEvent) => void): T {
  return new Proxy(client, {
    get(target, prop, receiver) {
      const value = Reflect.get(target, prop, receiver);
      if (typeof value !== 'function') return value;
      const name = String(prop);
      const describe = ROUTES[name];
      if (!describe) return value.bind(target);
      return async (...args: unknown[]) => {
        const id = seq++;
        const route = `${client.kind === 'example' ? '[example] ' : ''}${describe(args)}`;
        const t0 = performance.now();
        if (name !== 'status') emit({ phase: 'start', id, route, abortable: ABORTABLE.has(name) });
        try {
          const res = await value.apply(target, args);
          if (name !== 'status') emit({ phase: 'end', id, route, ok: true, ms: Math.round(performance.now() - t0), summary: summarize(name, res) });
          return res;
        } catch (err) {
          const e = err instanceof ApiError ? `${err.status || ''} ${err.code}: ${err.message}`.trim() : String(err);
          if (name !== 'status' || !(err instanceof ApiError && err.isNetwork)) emit({ phase: 'end', id, route, ok: false, ms: Math.round(performance.now() - t0), summary: e });
          throw err;
        }
      };
    },
  });
}
