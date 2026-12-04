import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

const dataDir = await fs.mkdtemp(path.join(os.tmpdir(), 'codegraph-verify-'));
process.env.DATA_DIR = dataDir;
process.env.AI_MODE = process.env.VERIFY_LIVE ? 'live' : 'recorded';
const { buildApp } = await import('../src/app.js');
const { workingDir } = await import('../src/project/projects.js');
const { breakSample } = await import('../src/ai/seed.js');

let { app } = await buildApp();
const results: { name: string; ok: boolean; ms: number; error?: string }[] = [];
const only = process.argv.slice(2).filter((a) => a.startsWith('--only=')).map((a) => a.slice(7));

async function call(method: string, url: string, body?: unknown) {
  const res = await app.inject({ method: method as any, url, payload: body as any });
  return { status: res.statusCode, body: res.body ? JSON.parse(res.body) : null };
}
const ok = async (method: string, url: string, body?: unknown, expected = 200) => {
  const r = await call(method, url, body);
  assert.equal(r.status, expected, `${method} ${url} -> ${r.status} ${JSON.stringify(r.body).slice(0, 400)}`);
  return r.body;
};
async function step(name: string, fn: () => Promise<void>) {
  if (only.length && !only.some((o) => name.toLowerCase().includes(o.toLowerCase()))) return;
  const t = Date.now();
  try {
    await fn();
    results.push({ name, ok: true, ms: Date.now() - t });
  } catch (e: any) {
    results.push({ name, ok: false, ms: Date.now() - t, error: e.message });
  }
}
const mod = (s: any, label: string) => s.nodes.find((n: any) => n.kind === 'module' && n.label === label);
const edgeIds = (s: any) => new Set(s.edges.map((e: any) => `${e.fromId}|${e.toId}|${e.kind}`));
const SHOP = '/api/v1/projects/shop';

const unseen = [
  { path: 'notes-app/tsconfig.json', content: '{ "compilerOptions": { "strict": true, "target": "ES2022", "module": "ESNext", "moduleResolution": "Bundler" } }' },
  { path: 'notes-app/src/storage/noteStore.ts', content: 'export interface Note { id: number; text: string }\nconst notes: Note[] = [];\nexport function saveNote(text: string): Note {\n  const note = { id: notes.length + 1, text };\n  notes.push(note);\n  return note;\n}\nexport function allNotes(): Note[] {\n  return [...notes];\n}\n' },
  { path: 'notes-app/src/commands/addNote.ts', content: "import { saveNote } from '../storage/noteStore';\n\nexport function addNote(text: string) {\n  const trimmed = text.trim();\n  if (!trimmed) throw new Error('empty');\n  return saveNote(trimmed);\n}\n" },
  { path: 'notes-app/src/index.ts', content: "import { addNote } from './commands/addNote';\nimport { allNotes } from './storage/noteStore';\n\nexport function main() {\n  addNote('hello');\n  return allNotes().length;\n}\n" },
  { path: 'notes-app/node_modules/x/index.ts', content: 'export const x = 1;' },
  { path: 'notes-app/.env', content: 'SECRET=1' },
];

await step('Sample opens healthy with real modules, edges, checks and memory', async () => {
  const s = await ok('GET', `${SHOP}/snapshot`);
  assert.deepEqual(await ok('GET', '/api/health'), await ok('GET', '/health'), 'health is served under /api too (the public prefix on Vercel)');
  assert.equal(s.projectKind, 'sample');
  assert.deepEqual(s.nodes.filter((n: any) => n.kind === 'module').map((n: any) => n.label).sort(), ['Authentication', 'Cart', 'Payment', 'Products', 'User Profile']);
  assert.equal(s.buildStatus, 'passed');
  assert.equal(s.diagnostics.length, 0);
  assert.ok(edgeIds(s).has(`module:src/cart/cart.ts|module:src/auth/auth.ts|imports`));
  assert.ok(edgeIds(s).has(`fn:src/cart/cart.ts#addToCart|fn:src/auth/auth.ts#requireUser|calls`));
  for (const m of ['Authentication', 'Cart', 'Payment', 'Products', 'User Profile']) assert.equal(s.health[mod(s, m).id].label, 'Checks passed', m);
  assert.ok(s.checks.filter((c: any) => c.kind === 'behavior' && c.status === 'passed').length >= 10);
  const h = await ok('GET', `${SHOP}/history?revision=${s.revision}`);
  assert.match(h.markdown, new RegExp(`Revision \\| ${s.revision}`));
  assert.match(h.markdown, /Sessions expire 30 minutes/);
  const onDisk = await fs.readFile(path.join(workingDir('shop'), 'brain', 'history.md'), 'utf8');
  assert.equal(onDisk, h.markdown);
});

let importedId = '';
await step('Unfamiliar folder imports with its own modules, edges and zero AI calls', async () => {
  const s = await ok('POST', '/api/v1/projects/import', { displayName: 'notes-app', files: unseen, stripRootFolder: true }, 201);
  importedId = s.projectId;
  assert.equal(s.projectKind, 'imported');
  assert.ok(mod(s, 'noteStore') && mod(s, 'addNote'));
  assert.ok(edgeIds(s).has('fn:src/commands/addNote.ts#addNote|fn:src/storage/noteStore.ts#saveNote|calls'));
  assert.ok(edgeIds(s).has('module:src/index.ts|module:src/commands/addNote.ts|imports'));
  assert.equal(s.diagnostics.length, 0);
  assert.ok(!s.files.some((f: any) => f.path.includes('node_modules') || f.path.endsWith('.env')));
  assert.equal(s.health[mod(s, 'noteStore').id].label, 'Unchecked');
});

await step('Introduced missing reference appears on the right line, then clears after the fix', async () => {
  const base = await ok('GET', `/api/v1/projects/${importedId}/snapshot`);
  const broken = unseen.map((f) => (f.path.endsWith('addNote.ts') ? { ...f, content: f.content.replace('return saveNote(trimmed)', 'return persistNote(trimmed)') } : f));
  const r1 = await ok('POST', `/api/v1/projects/${importedId}/refresh`, { revision: base.revision, files: broken, stripRootFolder: true });
  assert.equal(r1.changed, true);
  const s1 = r1.snapshot;
  assert.equal(s1.projectId, importedId);
  assert.notEqual(s1.revision, base.revision);
  const d = s1.diagnostics.find((x: any) => x.rule === 'unresolved-reference');
  assert.ok(d, 'missing reference diagnostic');
  assert.equal(d.span.path, 'src/commands/addNote.ts');
  assert.equal(d.span.startLine, 6);
  assert.deepEqual(d.evidence.map((e: any) => e.check).sort(), ['reference-check', 'tsc']);
  assert.equal(d.moduleId, 'module:src/commands/addNote.ts');
  assert.ok(d.nodeId.startsWith('stmt:src/commands/addNote.ts#addNote'));
  assert.ok(d.affectedNodeIds.includes('module:src/index.ts'));
  assert.equal(s1.health['module:src/index.ts'].label, 'Potentially affected');
  assert.equal(s1.health['module:src/index.ts'].errors, 0);
  assert.equal(s1.health['app'].label, 'Build failed');
  assert.equal(s1.health['app'].errors, 1);
  const h = await ok('GET', `/api/v1/projects/${importedId}/history?revision=${s1.revision}`);
  assert.match(h.markdown, /persistNote/);
  const r2 = await ok('POST', `/api/v1/projects/${importedId}/refresh`, { revision: s1.revision, files: unseen, stripRootFolder: true });
  assert.equal(r2.snapshot.diagnostics.length, 0);
  const r3 = await ok('POST', `/api/v1/projects/${importedId}/refresh`, { revision: r2.snapshot.revision, files: unseen, stripRootFolder: true });
  assert.equal(r3.changed, false);
  assert.equal(r3.snapshot.revision, r2.snapshot.revision);
  const stale = await call('POST', `/api/v1/projects/${importedId}/refresh`, { revision: base.revision, files: unseen, stripRootFolder: true });
  assert.equal(stale.status, 409);
  assert.equal(stale.body.code, 'STALE_REVISION');
});

await step('Renamed caller label and edge follow the source', async () => {
  const s0 = await ok('GET', `/api/v1/projects/${importedId}/snapshot`);
  const renamed = unseen.map((f) => (f.path.endsWith('index.ts') ? { ...f, content: f.content.replace('export function main()', 'export function runApp()') } : f));
  const s = (await ok('POST', `/api/v1/projects/${importedId}/refresh`, { revision: s0.revision, files: renamed, stripRootFolder: true })).snapshot;
  assert.ok(s.nodes.some((n: any) => n.id === 'fn:src/index.ts#runApp'));
  assert.ok(!s.nodes.some((n: any) => n.id === 'fn:src/index.ts#main'));
  assert.ok(edgeIds(s).has('fn:src/index.ts#runApp|fn:src/commands/addNote.ts#addNote|calls'));
  assert.ok(s.nodes.some((n: any) => n.id === 'fn:src/storage/noteStore.ts#saveNote'), 'unchanged symbol id survives');
});

await step('Missing local import, external package and location-free build failure are reported honestly', async () => {
  const files = [
    { path: 'tsconfig.json', content: '{ "compilerOptions": { "strict": true, "target": "ES2022", "module": "ESNext", "moduleResolution": "Bundler", "jsx": "nonsense" } }' },
    { path: 'src/a.ts', content: "import { helper } from './missing';\nimport express from 'express';\nexport function a() {\n  return helper(express);\n}\n" },
    { path: 'src/b.ts', content: "import { a } from './a';\nexport const b = () => a();\n" },
  ];
  const s = await ok('POST', '/api/v1/projects/import', { displayName: 'variant', files }, 201);
  const dep = s.diagnostics.find((d: any) => d.rule === 'missing-module' && !d.coverageLimit);
  assert.ok(dep, 'dependency finding');
  assert.equal(dep.category, 'dependency');
  assert.equal(dep.moduleId, 'module:src/a.ts');
  assert.equal(dep.span.startLine, 1);
  const ext = s.diagnostics.find((d: any) => d.coverageLimit);
  assert.ok(ext && /express/.test(ext.message));
  assert.equal(s.coverage.status, 'partial');
  const build = s.diagnostics.find((d: any) => d.category === 'build');
  assert.ok(build, 'build-level finding');
  assert.equal(build.span, null);
  assert.equal(build.moduleId, null);
  assert.equal(s.buildStatus, 'failed');
  assert.equal(s.health['app'].label, 'Build failed');
});

await step('Mixed TypeScript and JavaScript: JS modules, route handlers as functions, tool configs hidden', async () => {
  const files = [
    { path: 'src/index.ts', content: "import { Hono } from 'hono';\nimport { listCases } from './services/cases';\nconst app = new Hono();\napp.use('*', async (c, next) => {\n  await next();\n});\napp.get('/cases', async (c) => c.json(listCases()));\napp.post('/cases/:id', async (c) => c.json({ id: c.req.param('id') }));\napp.onError((err, c) => c.json({ error: String(err) }, 500));\nexport default app;\n" },
    { path: 'src/services/cases.ts', content: 'export function listCases() {\n  return [];\n}\n' },
    { path: 'web/src/App.jsx', content: "import { api } from './api';\nexport default function App() {\n  return <button onClick={() => api.load()}>Load</button>;\n}\n" },
    { path: 'web/src/api.js', content: "export const api = { load: () => fetch('/cases').then((r) => r.json()) };\n" },
    { path: 'web/src/vendor.min.js', content: 'var a=1;' },
    { path: 'web/vite.config.js', content: 'export default { plugins: [] };\n' },
    { path: 'web/public/sw.js', content: "self.addEventListener('fetch', () => {});\n" },
  ];
  const s = await ok('POST', '/api/v1/projects/import', { displayName: 'mixed', files }, 201);
  const mods = s.nodes.filter((n: any) => n.kind === 'module').map((n: any) => n.detail.path).sort();
  assert.deepEqual(mods, ['src/index.ts', 'src/services/cases.ts', 'web/src/App.jsx', 'web/src/api.js']);
  const fns = s.nodes.filter((n: any) => n.kind === 'function' && n.parentId === 'module:src/index.ts').map((n: any) => n.label);
  assert.deepEqual(fns, ['USE *', 'GET /cases', 'POST /cases/:id', 'onError']);
  assert.ok(s.edges.some((e: any) => e.kind === 'calls' && e.fromId === 'fn:src/index.ts#GET /cases' && e.toId === 'fn:src/services/cases.ts#listCases'), 'route handler calls the service');
  assert.ok(s.edges.some((e: any) => e.kind === 'imports' && e.fromId === 'module:web/src/App.jsx' && e.toId === 'module:web/src/api.js'), 'JSX import edge');
  assert.ok(!s.diagnostics.some((d: any) => d.span?.path?.startsWith('web/') && !d.coverageLimit), 'unchecked JavaScript reports no type errors');
  assert.ok(s.coverage.notes.some((n: string) => n.includes('2 JavaScript file(s)')), JSON.stringify(s.coverage.notes));
  assert.ok(s.coverage.notes.some((n: string) => n.includes('web/vite.config.js')), 'tool config named in the notes');
});

await step('Bad imports are rejected with actionable errors', async () => {
  for (const files of [[{ path: '../evil.ts', content: '' }], [{ path: 'C:/abs.ts', content: '' }], [{ path: 'a.ts', content: '' }, { path: './a.ts', content: '' }], [{ path: 'readme.md', content: '' }], []]) {
    const r = await call('POST', '/api/v1/projects/import', { displayName: 'x', files });
    assert.equal(r.status, 400, JSON.stringify(files));
    assert.ok(r.body.code && r.body.message);
  }
});

await step('Removing an imported project deletes only its data, stays removed after a restart and spares the sample', async () => {
  const s = await ok('POST', '/api/v1/projects/import', { displayName: 'to-remove', files: unseen, stripRootFolder: true }, 201);
  const id = s.projectId;
  const kept = await ok('POST', '/api/v1/projects/import', { displayName: 'stays', files: unseen, stripRootFolder: true }, 201);
  await ok('POST', `/api/v1/projects/${id}/requirements`, { revision: s.revision, text: 'Notes keep their order', kind: 'requirement' });
  const dir = path.join(dataDir, 'projects', id);
  await fs.access(path.join(workingDir(id), 'src/index.ts'));
  assert.ok((await ok('GET', '/api/v1/projects')).projects.some((p: any) => p.projectId === id));
  const pre = await app.inject({ method: 'OPTIONS', url: `/api/v1/projects/${id}`, headers: { origin: 'http://localhost:5173', 'access-control-request-method': 'DELETE' } });
  assert.match(String(pre.headers['access-control-allow-methods']), /DELETE/, 'the CORS preflight allows DELETE');
  const del = await call('DELETE', `/api/v1/projects/${id}`);
  assert.equal(del.status, 204);
  assert.equal(del.body, null);
  assert.ok(!(await ok('GET', '/api/v1/projects')).projects.some((p: any) => p.projectId === id), 'gone from the list');
  assert.equal((await call('GET', `/api/v1/projects/${id}/snapshot`)).status, 404);
  assert.equal((await call('DELETE', `/api/v1/projects/${id}`)).status, 404, 'a second removal is 404');
  await assert.rejects(fs.access(dir), 'the project folder is deleted');
  assert.deepEqual((await fs.readdir(path.join(dataDir, 'tmp')).catch(() => [] as string[])).filter((d) => d.startsWith('removed-')), [], 'nothing left in tmp');
  const sample = await call('DELETE', SHOP);
  assert.equal(sample.status, 409);
  assert.equal(sample.body.code, 'SAMPLE_PROJECT');
  await ok('GET', `${SHOP}/snapshot`);
  assert.equal((await call('DELETE', '/api/v1/projects/p-doesnotexist')).status, 404);
  // After a restart nothing is cached: the removed project stays gone, and the list reads each active revision from disk.
  await app.close();
  ({ app } = await buildApp());
  const after = (await ok('GET', '/api/v1/projects')).projects;
  assert.ok(!after.some((p: any) => p.projectId === id), 'not back after a restart');
  assert.equal(after.find((p: any) => p.projectId === kept.projectId)?.activeRevision, kept.revision, 'the other import is listed with its revision');
  assert.ok(after.every((p: any) => typeof p.activeRevision === 'string'), `every project lists its revision: ${JSON.stringify(after)}`);
});

await step('Behavior checks run sandboxed: no file writes, processes or reads outside the candidate, and no secrets', async () => {
  const { evaluate } = await import('../src/project/evaluate.js');
  process.env.CODEGRAPH_PROBE_SECRET = 'must-not-reach-checks';
  const outside = path.resolve('package.json');
  // Typed for the checks' own environment, which declares only node:test and node:assert: Node built-ins are reached the way untrusted code would.
  const probe = `import { test } from 'node:test';
import assert from 'node:assert/strict';
import { a } from '../../src/a';
const g = globalThis as any;
const fs = g.process.getBuiltinModule('node:fs');
const cp = g.process.getBuiltinModule('node:child_process');
const denied = (fn: () => unknown): string => {
  try {
    fn();
    return 'allowed';
  } catch (e: any) {
    return e.code;
  }
};
test('the candidate can be imported', () => assert.equal(a, 1));
test('writing a file is denied', () => assert.equal(denied(() => fs.writeFileSync('x.txt', 'x')), 'ERR_ACCESS_DENIED'));
test('reading outside the candidate is denied', () => assert.equal(denied(() => fs.readFileSync(${JSON.stringify(outside)})), 'ERR_ACCESS_DENIED'));
test('starting a process is denied', () => assert.equal(denied(() => cp.spawnSync(g.process.execPath, ['-v'])), 'ERR_ACCESS_DENIED'));
test('no secrets in the environment', () => {
  assert.equal(g.process.env.CODEGRAPH_PROBE_SECRET, undefined);
  assert.equal(g.process.env.AI_API_KEY, undefined);
  assert.equal(g.process.env.GEMINI_API_KEY, undefined);
});
`;
  const workDir = path.join(dataDir, 'tmp', `sandbox-probe-${Date.now()}`);
  const ev = await evaluate('probe', [{ path: 'src/a.ts', content: 'export const a = 1;\n' }], [{ path: '__checks__/baseline/sandbox.test.ts', content: probe, origin: 'sample-suite' }], workDir);
  await fs.rm(workDir, { recursive: true, force: true });
  delete process.env.CODEGRAPH_PROBE_SECRET;
  const behavior = ev.checks.filter((c: any) => c.kind === 'behavior');
  assert.deepEqual(behavior.map((c: any) => `${c.status} ${c.name}`), [
    'passed the candidate can be imported',
    'passed writing a file is denied',
    'passed reading outside the candidate is denied',
    'passed starting a process is denied',
    'passed no secrets in the environment',
  ], JSON.stringify(behavior.map((c: any) => [c.name, c.status, c.detail])));
});

await step('Breaking Authentication in the working copy marks the root cause and affected callers', async () => {
  const s0 = await ok('GET', `${SHOP}/snapshot`);
  await breakSample(workingDir('shop'));
  const st = await ok('GET', `${SHOP}/status`);
  assert.equal(st.workingCopyChanged, true);
  const s = (await ok('POST', `${SHOP}/refresh`, { revision: s0.revision })).snapshot;
  const auth = mod(s, 'Authentication').id;
  assert.equal(s.health[auth].label, 'Error');
  assert.equal(s.health[auth].errors, 1);
  for (const m of ['Cart', 'Payment', 'User Profile']) {
    const h = s.health[mod(s, m).id];
    assert.equal(h.label, 'Potentially affected', m);
    assert.equal(h.errors, 0);
  }
  assert.equal(s.health[mod(s, 'Products').id].label, 'Checks passed');
  assert.equal(s.health['app'].errors, 1);
  const d = s.diagnostics.find((x: any) => x.moduleId === auth);
  const edges = edgeIds(s);
  for (const p of d.impactPaths) {
    assert.ok(p.edges.length > 0);
    assert.equal(p.edges[p.edges.length - 1].toId, 'fn:src/auth/auth.ts#requireUser');
    for (const e of p.edges) assert.ok(edges.has(`${e.fromId}|${e.toId}|${e.kind}`), 'impact path uses real edges');
    for (let i = 1; i < p.edges.length; i++) assert.equal(p.edges[i - 1].toId, p.edges[i].fromId);
  }
  const h = await ok('GET', `${SHOP}/history`);
  assert.match(h.markdown, /observed-edit/);
  assert.match(h.markdown, /Sessions expire 30 minutes/);
});

await step('Reset restores the healthy baseline with a fresh revision', async () => {
  const s0 = await ok('GET', `${SHOP}/snapshot`);
  const s = await ok('POST', `${SHOP}/reset`, { revision: s0.revision, baseline: 'healthy' });
  assert.notEqual(s.revision, s0.revision);
  assert.equal(s.diagnostics.length, 0);
  const st = await ok('GET', `${SHOP}/status`);
  assert.equal(st.workingCopyChanged, false);
});

const extra = await import('./verify-builder.js').catch((e) => (e.code === 'ERR_MODULE_NOT_FOUND' ? null : Promise.reject(e)));
if (extra) await extra.run({ step, ok, call, mod, edgeIds, SHOP, workingDir, breakSample, getApp: () => app, setApp: (a: any) => (app = a), buildApp });

await app.close();
for (const r of results) console.log(`${r.ok ? 'PASS' : 'FAIL'}  ${r.name} (${r.ms} ms)${r.error ? `\n      ${r.error}` : ''}`);
const failed = results.filter((r) => !r.ok).length;
console.log(`\n${results.length - failed}/${results.length} checks passed · data dir ${dataDir}`);
if (!process.env.KEEP_DATA) await fs.rm(dataDir, { recursive: true, force: true }).catch(() => undefined);
process.exit(failed ? 1 : 0);
