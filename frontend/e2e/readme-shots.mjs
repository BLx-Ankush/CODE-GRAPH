// Screenshots for the repository README (docs/images). Real UI, real backend, recorded AI.
// It breaks and repairs the Shop sample and imports a copy of backend/, so run it against a
// scratch backend, never your demo data:
//   cd backend;  $env:AI_MODE='recorded'; $env:DATA_DIR="$env:TEMP\cg-readme"; npm run demo
//   cd frontend; npm run dev; node e2e/readme-shots.mjs
// `--banner-only` rebuilds docs/images/banner.png from the screenshots already captured.
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { chromium } from 'playwright-core';
import { findChrome } from './browser.mjs';

const APP = 'http://localhost:5173';
const API = 'http://127.0.0.1:8787';
const OUT = path.resolve('../docs/images');
const BACKEND = path.resolve('../backend');
const BANNER_ONLY = process.argv.includes('--banner-only');
await fs.mkdir(OUT, { recursive: true });

const browser = await chromium.launch({ executablePath: findChrome(), headless: true });
let page;
async function open() {
  await page?.context().close().catch(() => {});
  const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 }, deviceScaleFactor: 2 });
  page = await ctx.newPage();
  page.on('pageerror', (e) => console.log('  pageerror:', e.message));
  await page.goto(`${APP}/?devtools=0&source=live`, { waitUntil: 'domcontentloaded' });
  await page.waitForFunction(() => !!window.__cg);
  await page.evaluate(() => localStorage.clear());
}
const st = () => page.evaluate(() => {
  const s = window.__cg.getState();
  const b = s.builds.find((x) => x.id === s.activeBuild) ?? s.builds.at(-1);
  return { projectId: s.snapshot?.projectId, revision: s.snapshot?.revision, build: s.snapshot?.buildStatus, level: s.scope.level, source: s.source?.path, line: s.source?.range?.startLine, status: b?.status, score: b?.prediction?.score };
});
async function until(pred, what, timeout = 30000) {
  const t0 = Date.now();
  for (;;) {
    const s = await st();
    if (pred(s)) return s;
    if (Date.now() - t0 > timeout) throw new Error(`timed out waiting for ${what}: ${JSON.stringify(s)}`);
    await page.waitForTimeout(150);
  }
}
const node = (id) => page.locator(`.react-flow__node[data-id="${id}"]`);
const marker = (id) => node(id).locator('[data-testid="conflict-indicator"]');
/** Full window, or the union of the given elements plus padding. */
async function shot(name, ...around) {
  await page.waitForTimeout(700);
  let clip;
  if (around.length) {
    const boxes = (await Promise.all(around.map((l) => l.boundingBox()))).filter(Boolean);
    const pad = 28;
    const x = Math.max(0, Math.min(...boxes.map((b) => b.x)) - pad);
    const y = Math.max(0, Math.min(...boxes.map((b) => b.y)) - pad);
    const r = Math.min(1440, Math.max(...boxes.map((b) => b.x + b.width)) + pad);
    const btm = Math.min(900, Math.max(...boxes.map((b) => b.y + b.height)) + pad);
    clip = { x, y, width: r - x, height: btm - y };
  }
  await page.screenshot({ path: path.join(OUT, `${name}.png`), clip });
  console.log('shot', name);
}

async function captureFlows() {
  const health = await (await fetch(`${API}/health`)).json();
  if (health.ai.mode !== 'recorded') throw new Error('Start the backend with AI_MODE=recorded and a scratch DATA_DIR (see the header).');
  const post = (url, body) => fetch(`${API}${url}`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) }).then((r) => r.json());
  const resetShop = async () => post('/api/v1/projects/shop/reset', { revision: (await (await fetch(`${API}/api/v1/projects/shop/snapshot`)).json()).revision, baseline: 'healthy' });
  await resetShop();
  const authFile = path.join(health.sample.workingCopyPath, 'src', 'auth', 'auth.ts');
  const authHealthy = (await fs.readFile(authFile, 'utf8')).replace(/\r\n/g, '\n');

  // 1. Shop with a broken Authentication module: the root cause and its callers on the map.
  await open();
  await page.getByTestId('try-sample').click();
  const s0 = await until((s) => s.projectId === 'shop', 'shop');
  await fs.writeFile(authFile, authHealthy.replace(/export function verifySession[\s\S]*?\n}\n\n/, ''));
  await page.getByTestId('source-changed').waitFor({ timeout: 15000 });
  await page.getByTestId('run').click();
  await until((s) => s.revision !== s0.revision && s.build === 'failed', 'broken revision');
  await page.waitForTimeout(3200); // the "Analyzed" pill clears after 2.5 s
  await page.getByTestId('fit-view').click().catch(() => {});
  await shot('workspace');

  // 2. The conflict popover: intended, observed, why, where, affected, evidence.
  await marker('feature:Identity').click();
  await page.getByTestId('conflict-popover').waitFor();
  await shot('conflict-popover', page.getByTestId('conflict-popover'), node('feature:Identity'));
  await page.keyboard.press('Escape');

  // 3. Drill down to the statement; the source opens at the line.
  await node('feature:Identity').dblclick();
  await until((s) => s.level === 'feature', 'feature level');
  await node('module:src/auth/auth.ts').dblclick();
  await until((s) => s.level === 'module', 'module level');
  await node('fn:src/auth/auth.ts#requireUser').dblclick();
  await until((s) => s.level === 'function', 'function level');
  await node('stmt:src/auth/auth.ts#requireUser/0').click();
  await until((s) => s.line === 46, 'source line 46');
  await shot('statement-source');

  // 4. Fix with AI: two architectures, the chosen one drawn on the map before any code exists.
  await page.evaluate(() => { window.__cg.getState().closeSource(); window.__cg.getState().goTo('module:src/auth/auth.ts'); });
  await until((s) => s.level === 'module', 'module');
  await page.waitForTimeout(500);
  if (await marker('module:src/auth/auth.ts').count()) await marker('module:src/auth/auth.ts').first().click();
  else await page.getByTestId('frame-conflict').click();
  await page.getByTestId('pop-fix').click();
  await until((s) => s.status === 'choosing', 'options', 60000);
  await page.getByTestId('option-card').nth(1).locator('.cg-option__pick').click();
  await shot('builder-options');

  // 5. The generated candidate, validated by the compiler and real behavior checks before Apply.
  await page.getByTestId('preview-option').nth(1).click();
  await until((s) => s.status === 'review', 'review', 120000);
  await page.getByTestId('inspect-changes').click();
  await page.getByTestId('build-review').waitFor();
  await shot('candidate-review');

  // 6. Integrated: a new revision, the session module on the map, no conflict left.
  await page.getByTestId('review-accept').click();
  await until((s) => s.status === 'integrated', 'integrated', 60000);
  await page.getByTestId('build-review').locator('button', { hasText: 'Close' }).click().catch(() => {});
  await page.evaluate(() => { window.__cg.getState().closeSource(); window.__cg.getState().goTo('feature:Identity'); });
  await page.waitForTimeout(600);
  await shot('integrated');
  await fs.writeFile(authFile, authHealthy);

  // 7. Learning mode: predict which modules will reach the new module, then see the measured graph.
  await resetShop();
  await open();
  await page.getByTestId('try-sample').click();
  await until((s) => s.projectId === 'shop' && s.build === 'passed', 'healthy shop');
  await page.getByTestId('interaction-mode').selectOption('guided');
  await page.evaluate(() => window.__cg.getState().goTo('feature:Identity'));
  await node('module:src/auth/auth.ts').click();
  await page.getByTestId('intent-build').click();
  await page.getByTestId('prompt-input').fill('Add email-based two-factor authentication without breaking the existing login');
  await page.getByTestId('send-prompt').click();
  await page.getByTestId('guide-card').waitFor();
  await page.getByTestId('guide-start').click();
  await until((s) => s.status === 'choosing', 'create-module option', 60000);
  await page.getByTestId('preview-option').first().click();
  await until((s) => s.status === 'review', 'review', 120000);
  await page.getByTestId('prediction').getByText('Cart', { exact: true }).click();
  await page.getByTestId('prediction').getByText('Payment', { exact: true }).click();
  await shot('learning-predict');
  await page.getByTestId('submit-prediction').click();
  const learned = await until((s) => s.score !== undefined, 'prediction score', 30000);
  await shot('learning-result');

  // 8. CodeGraph on its own backend (src/, package.json, tsconfig.json), imported through the folder picker like any project.
  const copy = path.join(await fs.mkdtemp(path.join(os.tmpdir(), 'cg-self-')), 'codegraph-backend');
  await fs.mkdir(copy, { recursive: true });
  for (const f of ['package.json', 'tsconfig.json']) await fs.copyFile(path.join(BACKEND, f), path.join(copy, f));
  await fs.cp(path.join(BACKEND, 'src'), path.join(copy, 'src'), { recursive: true });
  await open();
  const t0 = Date.now();
  await page.getByTestId('folder-input').setInputFiles(copy);
  const self = await until((s) => s.projectId && s.projectId !== 'shop', 'self import', 600000);
  const importMs = Date.now() - t0;
  await page.waitForTimeout(800);
  await shot('self-analysis');
  const snap = await (await fetch(`${API}/api/v1/projects/${self.projectId}/snapshot`)).json();
  const count = (k) => snap.nodes.filter((n) => n.kind === k).length;
  console.log(JSON.stringify({
    learningScore: learned.score,
    self: {
      files: snap.files.length, features: count('feature'), modules: count('module'), functions: count('function'), statements: count('statement'),
      imports: snap.edges.filter((e) => e.kind === 'imports').length, calls: snap.edges.filter((e) => e.kind === 'calls').length,
      errors: snap.diagnostics.filter((d) => d.severity === 'error' && !d.coverageLimit).length, coverageNotes: snap.diagnostics.filter((d) => d.coverageLimit).length,
      build: snap.buildStatus, coverage: snap.coverage.status, dependencies: snap.dependencies?.status, packages: snap.dependencies?.roots.reduce((n, r) => n + r.packages, 0), importMs,
    },
  }, null, 1));
  await fs.rm(path.dirname(copy), { recursive: true, force: true });
}

/** The README banner: the product name and promise beside a real screenshot that runs off the edges. */
async function banner() {
  const shotUrl = `data:image/png;base64,${(await fs.readFile(path.join(OUT, 'builder-options.png'))).toString('base64')}`;
  const ctx = await browser.newContext({ viewport: { width: 1600, height: 600 }, deviceScaleFactor: 2 });
  const p = await ctx.newPage();
  await p.setContent(`<!doctype html><html><head><style>
    * { box-sizing: border-box; }
    body { margin: 0; width: 1600px; height: 600px; overflow: hidden; position: relative; color: #e4e8ef;
      font-family: Inter, 'Segoe UI', system-ui, sans-serif; background-color: #0c0e12;
      background-image: radial-gradient(#1e2128 1px, transparent 1px); background-size: 24px 24px; }
    .copy { position: absolute; left: 72px; top: 0; bottom: 0; width: 590px; display: flex; flex-direction: column; justify-content: center; gap: 20px; }
    .brand { display: flex; align-items: center; gap: 10px; font-size: 22px; font-weight: 650; color: #83a6d3; letter-spacing: -0.01em; }
    h1 { margin: 0; font-size: 42px; line-height: 1.12; font-weight: 700; letter-spacing: -0.02em; }
    p { margin: 0; font-size: 19px; line-height: 1.5; color: #9299a5; max-width: 520px; }
    ul { list-style: none; margin: 4px 0 0; padding: 0; display: flex; flex-direction: column; gap: 10px; }
    li { display: flex; align-items: center; gap: 10px; font-size: 16px; color: #c8ced8; }
    .team { margin-top: 10px; font-size: 14px; color: #737d8d; letter-spacing: 0.01em; }
    .team b { color: #9299a5; font-weight: 600; }
    li::before { content: ''; width: 8px; height: 8px; border-radius: 50%; background: var(--c); flex: none; }
    .shot { position: absolute; left: 676px; top: 58px; width: 1120px; border-radius: 10px; overflow: hidden;
      border: 1px solid #30343c; box-shadow: 0 24px 64px rgba(0, 0, 0, 0.55); }
    .shot img { display: block; width: 100%; }
  </style></head><body>
    <div class="copy">
      <div class="brand">CodeGraph</div>
      <h1>See the architecture.<br>Follow every issue to its line.</h1>
      <p>A graph-first workspace for TypeScript and JavaScript projects. The map comes from the TypeScript compiler, and an AI change is applied only after the type check and behavior checks pass.</p>
      <ul>
        <li style="--c:#83a6d3">Application, feature, module, function and statement levels</li>
        <li style="--c:#e15c65">Every finding pinned to its source line, with its impact paths</li>
        <li style="--c:#4ade80">AI candidates validated in a sandbox before you approve them</li>
      </ul>
      <div class="team">Built by <b>The Honoured Ones</b> · Team QQ-60</div>
    </div>
    <div class="shot"><img src="${shotUrl}"></div>
  </body></html>`);
  await p.waitForTimeout(300);
  await p.screenshot({ path: path.join(OUT, 'banner.png') });
  await ctx.close();
  console.log('shot banner');
}

if (!BANNER_ONLY) await captureFlows();
await banner();
await browser.close();
