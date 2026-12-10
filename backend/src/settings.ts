// AI provider settings that can change while the service runs: the API key, the primary model and the
// fallback model. A saved value wins over the environment (backend/.env), so a key can be rotated from the
// app without editing files or restarting. The key is written to DATA_DIR/settings.json, readable only by
// the owner where the platform supports file modes, and never returned, logged or put in an error message:
// clients only see whether a key is set, where it came from and its last four characters.
import fs from 'node:fs/promises';
import path from 'node:path';
import { z } from 'zod';
import { config } from './config.js';
import { ApiError } from './errors.js';
import { nowIso, withLock } from './util.js';

const MODEL = /^[A-Za-z0-9][A-Za-z0-9._-]{0,99}$/;
const KEY = /^[\x21-\x7e]{8,256}$/;

const storedSchema = z.object({
  schemaVersion: z.literal(1),
  ai: z.object({
    provider: z.literal('gemini'),
    apiKey: z.string().optional(),
    keyUpdatedAt: z.string().optional(),
    model: z.string().optional(),
    fallbackModel: z.string().optional(),
  }),
});
type Stored = z.infer<typeof storedSchema>;

export const updateSchema = z
  .object({
    apiKey: z.string().trim().regex(KEY, 'An API key is 8 to 256 printable characters without spaces.').optional(),
    model: z.string().trim().regex(MODEL, 'A model name uses letters, digits, dots, dashes and underscores.').optional(),
    fallbackModel: z.union([z.literal(''), z.string().trim().regex(MODEL, 'A model name uses letters, digits, dots, dashes and underscores.')]).optional(),
    /** Test the resulting key and model against the provider before saving (default). */
    verify: z.boolean().default(true),
  })
  .refine((b) => b.apiKey !== undefined || b.model !== undefined || b.fallbackModel !== undefined, 'Send apiKey, model or fallbackModel.');

export type KeySource = 'settings' | 'environment' | 'none';

export interface AiSettingsView {
  provider: 'gemini';
  mode: 'live' | 'recorded';
  model: string;
  fallbackModel: string;
  key: { configured: boolean; source: KeySource; hint: string | null; updatedAt: string | null };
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

const file = () => path.join(config.dataDir, 'settings.json');
/** The values from the environment at startup, restored when a saved value is removed. */
let fromEnv: { apiKey: string; model: string; fallbackModel: string } | null = null;
let stored: Stored = { schemaVersion: 1, ai: { provider: 'gemini' } };

const editable = () => !process.env.VERCEL;
const hint = (key: string) => (key ? `…${key.slice(-4)}` : null);

/** Replaces any occurrence of a secret in text that may reach a client or a log. */
export function redact(text: string, ...secrets: string[]) {
  let out = text;
  for (const s of secrets) if (s && s.length >= 4) out = out.split(s).join('[redacted]');
  return out;
}

function apply() {
  const env = fromEnv!;
  config.ai.apiKey = stored.ai.apiKey ?? env.apiKey;
  config.ai.model = stored.ai.model ?? env.model;
  config.ai.fallbackModel = stored.ai.fallbackModel ?? env.fallbackModel;
}

/** Reads DATA_DIR/settings.json and applies it over the environment. A missing or damaged file leaves the environment in charge. */
export async function loadSettings() {
  if (!fromEnv) fromEnv = { apiKey: config.ai.apiKey, model: config.ai.model, fallbackModel: config.ai.fallbackModel };
  stored = { schemaVersion: 1, ai: { provider: 'gemini' } };
  try {
    const parsed = storedSchema.safeParse(JSON.parse(await fs.readFile(file(), 'utf8')));
    if (parsed.success) stored = parsed.data;
    else console.warn(`[settings] ${file()} is not a valid settings file; using the environment.`);
  } catch (e: any) {
    if (e.code !== 'ENOENT') console.warn(`[settings] could not read ${file()} (${e.code ?? e.message}); using the environment.`);
  }
  apply();
}

async function persist(next: Stored) {
  await fs.mkdir(config.dataDir, { recursive: true });
  const tmp = `${file()}.${process.pid}.tmp`;
  await fs.writeFile(tmp, JSON.stringify(next, null, 2), { encoding: 'utf8', mode: 0o600 });
  await fs.rename(tmp, file());
  await fs.chmod(file(), 0o600).catch(() => undefined);
  stored = next;
  apply();
}

export function aiSettingsView(): AiSettingsView {
  const source: KeySource = stored.ai.apiKey ? 'settings' : fromEnv?.apiKey ? 'environment' : 'none';
  return {
    provider: 'gemini',
    mode: config.ai.mode,
    model: config.ai.model,
    fallbackModel: config.ai.fallbackModel,
    key: { configured: config.ai.apiKey.length > 0, source, hint: hint(config.ai.apiKey), updatedAt: source === 'settings' ? (stored.ai.keyUpdatedAt ?? null) : null },
    liveConfigured: config.ai.mode === 'live' && config.ai.apiKey.length > 0,
    editable: editable(),
    readOnlyReason: editable() ? null : 'On Vercel the service has no lasting storage and no authentication. Set AI_API_KEY in the project environment variables instead.',
    storage: file(),
  };
}

/**
 * Checks a key and model with a metadata request (models.get). It costs no generation quota.
 * 429 still proves the key is valid; only 400, 401 and 403 mean the provider refused it.
 */
export async function testKey(apiKey: string, model: string): Promise<KeyTestResult> {
  if (!apiKey) return { ok: false, status: 'no-key', message: 'No API key is set.', model, latencyMs: null };
  const url = `${config.ai.baseUrl.replace(/\/$/, '')}/models/${encodeURIComponent(model)}`;
  const t0 = Date.now();
  let res: Response;
  try {
    res = await fetch(url, { headers: { 'x-goog-api-key': apiKey }, signal: AbortSignal.timeout(Math.min(config.ai.timeoutMs, 15000)) });
  } catch (e: any) {
    const why = e?.name === 'TimeoutError' ? 'the request timed out' : (e?.cause?.code ?? e?.message ?? 'the connection failed');
    return { ok: false, status: 'unreachable', message: redact(`Could not reach the provider: ${why}.`, apiKey), model, latencyMs: null };
  }
  const latencyMs = Date.now() - t0;
  const body = await res.text().catch(() => '');
  let detail = '';
  try {
    detail = String(JSON.parse(body)?.error?.message ?? '');
  } catch {}
  detail = redact(detail.replace(/\s+/g, ' ').slice(0, 240), apiKey);
  if (res.ok) return { ok: true, status: 'valid', message: `The key works with ${model}.`, model, latencyMs };
  if (res.status === 429) return { ok: true, status: 'rate-limited', message: `The key is valid, but ${model} is rate-limited right now.`, model, latencyMs };
  if (res.status === 404) return { ok: false, status: 'model-not-found', message: `The provider has no model named ${model}.${detail ? ` ${detail}` : ''}`, model, latencyMs };
  if ([400, 401, 403].includes(res.status)) return { ok: false, status: 'rejected', message: `The provider rejected the key (HTTP ${res.status}).${detail ? ` ${detail}` : ''}`, model, latencyMs };
  return { ok: false, status: 'unreachable', message: `The provider returned HTTP ${res.status}.${detail ? ` ${detail}` : ''}`, model, latencyMs };
}

function requireEditable() {
  if (!editable()) throw new ApiError(403, 'SETTINGS_READ_ONLY', aiSettingsView().readOnlyReason!);
}

/**
 * Saves a new key and/or model names. With `verify` (the default) the resulting key and model are tested
 * first, and nothing changes unless the provider accepts them, so a mistyped key never replaces a working one.
 */
export async function updateAiSettings(input: z.infer<typeof updateSchema>): Promise<{ settings: AiSettingsView; test: KeyTestResult | null }> {
  requireEditable();
  return withLock('settings', async () => {
    const key = input.apiKey ?? config.ai.apiKey;
    const model = input.model ?? config.ai.model;
    let test: KeyTestResult | null = null;
    if (input.verify) {
      test = await testKey(key, model);
      if (!test.ok) {
        const code = test.status === 'unreachable' ? 'KEY_TEST_UNREACHABLE' : test.status === 'no-key' ? 'NO_KEY' : test.status === 'model-not-found' ? 'MODEL_NOT_FOUND' : 'KEY_REJECTED';
        throw new ApiError(test.status === 'unreachable' ? 502 : 422, code, `${test.message} Nothing was saved.`, null, { test });
      }
    }
    const ai = { ...stored.ai };
    if (input.apiKey !== undefined) {
      ai.apiKey = input.apiKey;
      ai.keyUpdatedAt = nowIso();
    }
    if (input.model !== undefined) ai.model = input.model;
    if (input.fallbackModel !== undefined) ai.fallbackModel = input.fallbackModel;
    await persist({ schemaVersion: 1, ai });
    return { settings: aiSettingsView(), test };
  });
}

/** Removes the saved key. The environment's key, if any, takes over again. */
export async function removeSavedKey(): Promise<AiSettingsView> {
  requireEditable();
  return withLock('settings', async () => {
    const { apiKey: _k, keyUpdatedAt: _t, ...rest } = stored.ai;
    await persist({ schemaVersion: 1, ai: rest });
    return aiSettingsView();
  });
}
