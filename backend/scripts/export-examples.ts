import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

process.env.DATA_DIR = await fs.mkdtemp(path.join(os.tmpdir(), 'codegraph-examples-'));
process.env.AI_MODE = 'recorded';
const { buildApp } = await import('../src/app.js');
const { workingDir } = await import('../src/project/projects.js');
const { breakSample, TWOFA_BRIEF, DISCOUNT_BRIEF, REPAIR_SESSION } = await import('../src/ai/seed.js');
const { app } = await buildApp();
const out = path.resolve('examples');
await fs.rm(out, { recursive: true, force: true });
await fs.mkdir(out, { recursive: true });
const SHOP = '/api/v1/projects/shop';
const call = async (method: string, url: string, body?: unknown) => {
  const r = await app.inject({ method: method as any, url, payload: body as any });
  return { status: r.statusCode, body: JSON.parse(r.body) };
};
const save = async (name: string, method: string, url: string, body: unknown, res: { status: number; body: unknown }) =>
  fs.writeFile(path.join(out, `${name}.json`), JSON.stringify({ request: { method, url, body: body ?? null }, status: res.status, response: res.body }, null, 2));
const x = async (name: string, method: string, url: string, body?: unknown) => {
  const r = await call(method, url, body);
  await save(name, method, url, body, r);
  return r.body as any;
};

await x('health', 'GET', '/health');
let s = await x('snapshot-shop-healthy', 'GET', `${SHOP}/snapshot`);
await x('history-shop-healthy', 'GET', `${SHOP}/history?revision=${s.revision}`);
await x('ask-cited-answer', 'POST', `${SHOP}/ask`, { revision: s.revision, nodeId: 'fn:src/payment/payment.ts#checkout', question: 'Where does Payment get the amount it charges?' });
await x('feature-suggestions', 'POST', `${SHOP}/feature-suggestions`, { revision: s.revision });
const o2 = await x('options-create-module', 'POST', `${SHOP}/options`, { revision: s.revision, moduleId: 'module:src/auth/auth.ts', intent: 'create-module', brief: TWOFA_BRIEF });
const p2 = await x('preview-passing-create-module', 'POST', `${SHOP}/previews`, { revision: s.revision, optionId: o2.options[0].optionId });
await x('prediction-result', 'POST', `${SHOP}/predictions`, { proposalId: p2.proposalId, predictedModuleIds: ['module:src/cart/cart.ts', 'module:src/products/products.ts'] });
const od = await call('POST', `${SHOP}/options`, { revision: s.revision, moduleId: 'module:src/products/products.ts', intent: 'create-module', brief: DISCOUNT_BRIEF });
const pd = await x('preview-failing-blocked', 'POST', `${SHOP}/previews`, { revision: s.revision, optionId: od.body.options[0].optionId });
await x('error-apply-blocked-422', 'POST', `${SHOP}/apply`, { revision: s.revision, proposalId: pd.proposalId, candidateDigest: pd.candidateDigest, requestId: 'example-blocked' });
await x('apply-create-module', 'POST', `${SHOP}/apply`, { revision: s.revision, proposalId: p2.proposalId, candidateDigest: p2.candidateDigest, requestId: 'example-apply-2fa' });
await x('apply-replayed-same-request', 'POST', `${SHOP}/apply`, { revision: s.revision, proposalId: p2.proposalId, candidateDigest: p2.candidateDigest, requestId: 'example-apply-2fa' });
s = (await call('GET', `${SHOP}/snapshot`)).body;
s = await x('reset', 'POST', `${SHOP}/reset`, { revision: s.revision, baseline: 'healthy' });
await breakSample(workingDir('shop'));
await x('status-working-copy-changed', 'GET', `${SHOP}/status`);
s = (await x('refresh-shop-broken', 'POST', `${SHOP}/refresh`, { revision: s.revision })).snapshot;
await x('history-shop-broken', 'GET', `${SHOP}/history?revision=${s.revision}`);
const issue = s.diagnostics[0];
await x('ask-affected-module', 'POST', `${SHOP}/ask`, { revision: s.revision, nodeId: 'module:src/cart/cart.ts', question: 'Why is Cart potentially affected?' });
const o = await x('options-repair-two-architectures', 'POST', `${SHOP}/options`, { revision: s.revision, moduleId: 'module:src/auth/auth.ts', intent: 'repair', issueId: issue.id, brief: 'Fix the missing verifySession' });
const opt = o.options.find((q: any) => q.summary === REPAIR_SESSION);
const p = await x('preview-passing-repair', 'POST', `${SHOP}/previews`, { revision: s.revision, optionId: opt.optionId });
await x('error-stale-revision-409', 'POST', `${SHOP}/apply`, { revision: 'r1', proposalId: p.proposalId, candidateDigest: p.candidateDigest, requestId: 'example-stale' });
await x('apply-repair', 'POST', `${SHOP}/apply`, { revision: s.revision, proposalId: p.proposalId, candidateDigest: p.candidateDigest, requestId: 'example-apply-repair' });
const files = [
  { path: 'notes-app/tsconfig.json', content: '{ "compilerOptions": { "strict": true } }' },
  { path: 'notes-app/src/store.ts', content: 'export const notes: string[] = [];\nexport function save(t: string) {\n  notes.push(t);\n  return notes.length;\n}\n' },
  { path: 'notes-app/src/add.ts', content: "import { save } from './store';\nimport chalk from 'chalk';\nexport function add(t: string) {\n  return persist(t.trim());\n}\n" },
];
const imp = await x('import-partial-coverage-with-error', 'POST', '/api/v1/projects/import', { displayName: 'notes-app', files, stripRootFolder: true });
await x('error-import-invalid-400', 'POST', '/api/v1/projects/import', { displayName: 'bad', files: [{ path: '../escape.ts', content: '' }] });
await x('error-provider-unavailable-503', 'POST', `/api/v1/projects/${imp.projectId}/ask`, { revision: imp.revision, nodeId: 'module:src/add.ts', question: 'What does add do?' });
await x('projects-list', 'GET', '/api/v1/projects');
await app.close();
console.log('wrote', (await fs.readdir(out)).length, 'examples to', out);
