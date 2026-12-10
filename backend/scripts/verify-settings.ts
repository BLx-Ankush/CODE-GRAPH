// Verifies AI key settings end to end against a local stand-in for the Gemini API: test-before-save,
// rotation without restart, persistence across restarts, fallback to the environment key, the origin
// policy, read-only mode on Vercel, and that no response ever contains a key.
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';

const GOOD = ['good-key-1234', 'good-key-5678'];
const LIMITED = 'limited-key-0000';
const ENV_KEY = 'env-key-9999';
const usedKeys: string[] = [];

const fake = http.createServer((req, res) => {
  const key = String(req.headers['x-goog-api-key'] ?? '');
  const send = (status: number, body: unknown) => {
    res.writeHead(status, { 'content-type': 'application/json' });
    res.end(JSON.stringify(body));
  };
  const m = /^\/v1beta\/models\/([^/:]+)(:generateContent)?$/.exec(req.url ?? '');
  if (!m) return send(404, { error: { message: 'no route' } });
  const valid = GOOD.includes(key) || key === ENV_KEY;
  if (key === LIMITED) return send(429, { error: { message: 'Resource exhausted' } });
  // A provider that echoes the key back must not leak it through our messages.
  if (!valid) return send(400, { error: { message: `API key not valid: ${key}` } });
  if (decodeURIComponent(m[1]) === 'missing-model') return send(404, { error: { message: 'models/missing-model is not found' } });
  if (!m[2]) return send(200, { name: `models/${m[1]}`, displayName: m[1] });
  usedKeys.push(key);
  req.resume();
  req.on('end', () => send(200, { candidates: [{ content: { parts: [{ text: JSON.stringify({ answer: 'Stand-in answer.', citations: [], missingEvidence: ['stand-in'] }) }] } }] }));
});
await new Promise<void>((r) => fake.listen(0, '127.0.0.1', () => r()));
const port = (fake.address() as { port: number }).port;

const dataDir = await fs.mkdtemp(path.join(os.tmpdir(), 'codegraph-settings-'));
process.env.DATA_DIR = dataDir;
process.env.AI_MODE = 'live';
process.env.AI_API_KEY = ENV_KEY;
delete process.env.GEMINI_API_KEY;
process.env.AI_BASE_URL = `http://127.0.0.1:${port}/v1beta`;
process.env.AI_MODEL = 'gemini-test';
process.env.AI_FALLBACK_MODEL = '';
const { buildApp } = await import('../src/app.js');
const { config } = await import('../src/config.js');

let { app } = await buildApp();
const bodies: string[] = [];
async function call(method: string, url: string, payload?: unknown, headers: Record<string, string> = {}) {
  const res = await app.inject({ method: method as any, url, payload: payload as any, headers });
  bodies.push(res.body);
  return { status: res.statusCode, body: res.body ? JSON.parse(res.body) : null, headers: res.headers };
}
const S = '/api/v1/settings/ai';
const results: { name: string; ok: boolean; error?: string }[] = [];
async function step(name: string, fn: () => Promise<void>) {
  try {
    await fn();
    results.push({ name, ok: true });
  } catch (e: any) {
    results.push({ name, ok: false, error: e.message });
  }
}
const ask = async () => {
  const s = (await call('GET', '/api/v1/projects/shop/snapshot')).body;
  const r = await call('POST', '/api/v1/projects/shop/ask', { revision: s.revision, nodeId: 'fn:src/payment/payment.ts#checkout', question: 'What does checkout charge?' });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.equal(r.body.origin, 'live');
  return usedKeys.at(-1);
};

await step('Starts from the environment key and shows only its last four characters', async () => {
  const r = await call('GET', S);
  assert.equal(r.status, 200);
  assert.equal(r.body.key.source, 'environment');
  assert.equal(r.body.key.hint, '…9999');
  assert.equal(r.body.liveConfigured, true);
  assert.equal(r.body.editable, true);
  assert.equal(await ask(), ENV_KEY);
});

await step('A rejected key is not saved and the working key stays in use', async () => {
  const r = await call('PUT', S, { apiKey: 'wrong-key-1111' });
  assert.equal(r.status, 422);
  assert.equal(r.body.code, 'KEY_REJECTED');
  assert.match(r.body.message, /Nothing was saved/);
  assert.ok(!r.body.message.includes('wrong-key-1111'), 'the provider echoed the key, the message must not');
  await assert.rejects(fs.access(path.join(dataDir, 'settings.json')));
  assert.equal(await ask(), ENV_KEY);
});

await step('A valid key is tested, saved, and used by the next AI call without a restart', async () => {
  const r = await call('PUT', S, { apiKey: GOOD[0] });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.equal(r.body.test.status, 'valid');
  assert.equal(r.body.settings.key.source, 'settings');
  assert.equal(r.body.settings.key.hint, '…1234');
  assert.ok(r.body.settings.key.updatedAt);
  const saved = JSON.parse(await fs.readFile(path.join(dataDir, 'settings.json'), 'utf8'));
  assert.equal(saved.ai.apiKey, GOOD[0]);
  assert.equal(await ask(), GOOD[0]);
});

await step('Rotating to a second key takes effect immediately', async () => {
  const r = await call('PUT', S, { apiKey: `  ${GOOD[1]}  ` });
  assert.equal(r.status, 200);
  assert.equal(r.body.settings.key.hint, '…5678');
  assert.equal(await ask(), GOOD[1]);
});

await step('A rate-limited key counts as valid', async () => {
  const r = await call('PUT', S, { apiKey: LIMITED });
  assert.equal(r.status, 200);
  assert.equal(r.body.test.status, 'rate-limited');
  const back = await call('PUT', S, { apiKey: GOOD[1] });
  assert.equal(back.status, 200);
});

await step('Model names are checked against the provider', async () => {
  const bad = await call('PUT', S, { model: 'missing-model' });
  assert.equal(bad.status, 422);
  assert.equal(bad.body.code, 'MODEL_NOT_FOUND');
  assert.equal(config.ai.model, 'gemini-test');
  const good = await call('PUT', S, { model: 'gemini-other', fallbackModel: 'gemini-test' });
  assert.equal(good.status, 200);
  assert.equal(config.ai.model, 'gemini-other');
  assert.equal(good.body.settings.fallbackModel, 'gemini-test');
  const inj = await call('PUT', S, { model: '../../evil' });
  assert.equal(inj.status, 400);
});

await step('When the provider is unreachable, nothing is saved unless verification is skipped', async () => {
  const base = config.ai.baseUrl;
  config.ai.baseUrl = 'http://127.0.0.1:9/v1beta';
  try {
    const r = await call('PUT', S, { apiKey: GOOD[0] });
    assert.equal(r.status, 502);
    assert.equal(r.body.code, 'KEY_TEST_UNREACHABLE');
    assert.equal((await call('GET', S)).body.key.hint, '…5678');
    const skip = await call('PUT', S, { apiKey: GOOD[0], verify: false });
    assert.equal(skip.status, 200);
    assert.equal(skip.body.test, null);
    assert.equal(skip.body.settings.key.hint, '…1234');
  } finally {
    config.ai.baseUrl = base;
  }
  const t = await call('POST', `${S}/test`, {});
  assert.equal(t.status, 200);
  assert.equal(t.body.test.ok, true);
});

await step('Saved settings survive a restart', async () => {
  await app.close();
  ({ app } = await buildApp());
  const r = await call('GET', S);
  assert.equal(r.body.key.source, 'settings');
  assert.equal(r.body.key.hint, '…1234');
  assert.equal(r.body.model, 'gemini-other');
  assert.equal(await ask(), GOOD[0]);
});

await step('Removing the saved key falls back to the environment key', async () => {
  const r = await call('DELETE', `${S}/key`);
  assert.equal(r.status, 200);
  assert.equal(r.body.key.source, 'environment');
  assert.equal(r.body.key.hint, '…9999');
  assert.equal(r.body.model, 'gemini-other', 'the saved model stays');
  assert.equal(await ask(), ENV_KEY);
});

await step('Invalid bodies are rejected without echoing the value', async () => {
  const empty = await call('PUT', S, {});
  assert.equal(empty.status, 400);
  const spaced = await call('PUT', S, { apiKey: 'has a space-key-77' });
  assert.equal(spaced.status, 400);
  assert.ok(!spaced.body.message.includes('space-key-77'));
});

await step('Other web origins cannot change settings; the app and same-origin pages can', async () => {
  const evil = await call('PUT', S, { apiKey: GOOD[1] }, { origin: 'https://evil.example' });
  assert.equal(evil.status, 403);
  assert.equal(evil.body.code, 'ORIGIN_NOT_ALLOWED');
  assert.equal((await call('GET', S)).body.key.source, 'environment');
  const evilDelete = await call('DELETE', '/api/v1/projects/shop', undefined, { origin: 'https://evil.example' });
  assert.equal(evilDelete.status, 403);
  const read = await call('GET', S, undefined, { origin: 'https://evil.example' });
  assert.equal(read.headers['access-control-allow-origin'], undefined, 'no CORS grant for other origins');
  const dev = await call('PUT', S, { apiKey: GOOD[1] }, { origin: 'http://localhost:5173' });
  assert.equal(dev.status, 200);
  const pre = await call('OPTIONS', S, undefined, { origin: 'http://localhost:5173', 'access-control-request-method': 'PUT' });
  assert.equal(pre.headers['access-control-allow-origin'], 'http://localhost:5173');
  assert.match(String(pre.headers['access-control-allow-methods']), /PUT/);
  const same = await call('DELETE', `${S}/key`, undefined, { origin: 'http://codegraph.local:3000', host: 'codegraph.local:3000' });
  assert.equal(same.status, 200);
});

await step('On Vercel the settings are read-only', async () => {
  process.env.VERCEL = '1';
  try {
    const v = await call('GET', S);
    assert.equal(v.body.editable, false);
    assert.ok(v.body.readOnlyReason);
    const put = await call('PUT', S, { apiKey: GOOD[0] });
    assert.equal(put.status, 403);
    assert.equal(put.body.code, 'SETTINGS_READ_ONLY');
    const del = await call('DELETE', `${S}/key`);
    assert.equal(del.status, 403);
  } finally {
    delete process.env.VERCEL;
  }
});

await step('No response body ever contained a key', async () => {
  for (const b of bodies) for (const k of [...GOOD, LIMITED, ENV_KEY, 'wrong-key-1111']) assert.ok(!b.includes(k), `a response contained ${k.slice(0, 4)}…`);
});

await app.close();
fake.close();
await fs.rm(dataDir, { recursive: true, force: true }).catch(() => undefined);
for (const r of results) console.log(`${r.ok ? 'PASS' : 'FAIL'}  ${r.name}${r.error ? `\n      ${r.error}` : ''}`);
const failed = results.filter((r) => !r.ok).length;
console.log(`\n${results.length - failed}/${results.length} checks passed`);
process.exit(failed ? 1 : 0);
