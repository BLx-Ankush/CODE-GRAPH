import { z } from 'zod';
import { config, liveConfigured } from '../config.js';
import { ApiError } from '../errors.js';
import type { Origin } from '../types.js';
import { nowIso } from '../util.js';
import { geminiJson, OutputError, ProviderError } from './gemini.js';
import { findRecording, saveRecording } from './recordings.js';

export interface AiResult<T> {
  data: T;
  origin: Origin;
  corrections: string[];
  recordedRequest?: string;
  fallbackReason?: string;
}

let primaryCooldownUntil = 0;

async function withRetry<T>(fn: () => Promise<T>): Promise<T> {
  for (let i = 0; ; i++) {
    try {
      return await fn();
    } catch (e) {
      if (!(e instanceof ProviderError) || !e.retryable || i >= 2) throw e;
      await new Promise((r) => setTimeout(r, 1500 * (i + 1)));
    }
  }
}

function toGeminiSchema(schema: any): any {
  if (Array.isArray(schema)) return schema.map(toGeminiSchema);
  if (!schema || typeof schema !== 'object') return schema;
  const out: any = {};
  for (const [k, v] of Object.entries(schema)) {
    if (k === '$schema' || k === 'additionalProperties') continue;
    out[k] = toGeminiSchema(v);
  }
  return out;
}

export async function aiCall<T>(opts: {
  op: string;
  fingerprint: string;
  target: string;
  request: string;
  system: string;
  user: string;
  schema: z.ZodType<T>;
  transform?: (d: T) => T;
  validate?: (d: T) => string[];
}): Promise<AiResult<T>> {
  let lastError = 'Live AI is not configured (add a key in Settings, or set AI_API_KEY).';
  if (liveConfigured()) {
    const jsonSchema = toGeminiSchema(z.toJSONSchema(opts.schema));
    const corrections: string[] = [];
    let user = opts.user;
    try {
      for (let attempt = 1; attempt <= 2; attempt++) {
        let problems: string[];
        let data: T | undefined;
        try {
          let raw: unknown;
          const fb = config.ai.fallbackModel;
          const canFallback = !!fb && fb !== config.ai.model;
          if (canFallback && Date.now() < primaryCooldownUntil) {
            raw = await withRetry(() => geminiJson(opts.system, user, jsonSchema, fb));
          } else {
            try {
              raw = await withRetry(() => geminiJson(opts.system, user, jsonSchema));
            } catch (e) {
              if (!(e instanceof ProviderError) || !e.fallback || !canFallback) throw e;
              if (e.cooldownMs) {
                primaryCooldownUntil = Date.now() + e.cooldownMs;
                console.warn(`[ai] ${config.ai.model} is rate-limited (${e.message.slice(0, 60)}); using ${fb} for the next ${Math.round(e.cooldownMs / 1000)} s`);
              } else console.warn(`[ai] ${opts.op}: ${config.ai.model} unavailable (${e.message.slice(0, 80)}); trying ${fb}`);
              raw = await withRetry(() => geminiJson(opts.system, user, jsonSchema, fb));
            }
          }
          const parsed = opts.schema.safeParse(raw);
          if (parsed.success) {
            data = opts.transform ? opts.transform(parsed.data) : parsed.data;
            problems = opts.validate?.(data) ?? [];
          } else problems = parsed.error.issues.slice(0, 8).map((i) => `${i.path.join('.')}: ${i.message}`);
        } catch (e) {
          if (!(e instanceof OutputError)) throw e;
          problems = [e.message];
        }
        if (!problems.length && data !== undefined) {
          await saveRecording({ op: opts.op, fingerprint: opts.fingerprint, target: opts.target, request: opts.request, response: data, recordedAt: nowIso() }).catch(() => undefined);
          return { data, origin: 'live', corrections };
        }
        corrections.push(problems.join('; '));
        user = `${opts.user}\n\n## YOUR PREVIOUS RESPONSE WAS REJECTED\n- ${problems.join('\n- ')}\nReturn a corrected JSON response that satisfies every rule.`;
      }
      lastError = `The model output was rejected twice: ${corrections.at(-1)}`;
    } catch (e: any) {
      if (!(e instanceof ProviderError)) throw e;
      lastError = e.message;
    }
    console.warn(`[ai] ${opts.op} live call failed: ${lastError}`);
  }
  const rec = await findRecording(opts.op, opts.fingerprint, opts.target);
  if (rec) {
    const parsed = opts.schema.safeParse(rec.response);
    if (parsed.success) return { data: parsed.data, origin: 'recorded', corrections: [], recordedRequest: rec.request, fallbackReason: lastError };
  }
  throw new ApiError(503, 'PROVIDER_UNAVAILABLE', `${lastError} No recorded example matches this revision and selection.`);
}
