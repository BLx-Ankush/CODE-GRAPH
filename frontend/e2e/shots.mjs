// Screenshots of the main workspace states for visual review.
//   node e2e/shots.mjs [--app URL] [--api URL] [--real PROJECT_ID]
// Example data (Shop) always; with --real, also a real analyzed repository on
// the running backend (read-only: nothing is refreshed, built or applied).
import path from 'node:path';
import { chromium } from 'playwright-core';
import { findChrome } from './browser.mjs';

const args = Object.fromEntries(process.argv.slice(2).reduce((acc, a, i, all) => (a.startsWith('--') ? [...acc, [a.slice(2), all[i + 1]?.startsWith('--') ? 'true' : (all[i + 1] ?? 'true')]] : acc), []));
const APP = args.app ?? 'http://localhost:5173';
const OUT = path.resolve('e2e/artifacts');
const browser = await chromium.launch({ executablePath: findChrome(), headless: true });
const errors = [];
let page;
const open = async (query) => {
  await page?.context().close().catch(() => {});
  const ctx = await browser.newContext({ viewport: { width: 1600, height: 960 } });
  page = await ctx.newPage();
  page.on('pageerror', (e) => errors.push(e.message));
  page.on('console', (m) => m.type() === 'error' && errors.push(m.text()));
  await page.goto(`${APP}/?devtools=0&${query}`);
  await page.waitForFunction(() => !!window.__cg);
  await page.evaluate(() => localStorage.clear());
};
const shot = async (n) => {
  await page.waitForTimeout(700);
  await page.screenshot({ path: path.join(OUT, `${n}.png`) });
  console.log('shot', n);
};
const until = (fn, arg, timeout = 20000) => page.waitForFunction(fn, arg, { timeout });
const node = (id) => page.locator(`.react-flow__node[data-id="${id}"]`);
async function drag(id, dx, dy) {
  const b = await node(id).boundingBox();
  await page.mouse.move(b.x + 28, b.y + b.height / 2);
  await page.mouse.down();
  for (let i = 1; i <= 10; i++) await page.mouse.move(b.x + 28 + (dx * i) / 10, b.y + b.height / 2 + (dy * i) / 10);
  await page.mouse.up();
}

// ---- example data (Shop)
await open('source=example');
await page.getByTestId('try-sample').click();
await until(() => window.__cg.getState().snapshot?.revision === 'r1');
await page.getByTestId('run').click();
await until(() => window.__cg.getState().snapshot?.revision === 'r4');
await shot('ui-1-application');
await page.getByTestId('status-details').click();
await shot('ui-2-header-status');
await page.keyboard.press('Escape');
await page.getByTestId('diagnostics-button').click();
await shot('ui-3-diagnostics-popover');
await page.keyboard.press('Escape');
await page.locator('.react-flow__node[data-id="feature:Identity"] [data-testid="conflict-indicator"]').click();
await shot('ui-4-conflict-popover');
await page.keyboard.press('Escape');
await node('feature:Identity').dblclick();
await page.waitForTimeout(500);
await drag('module:src/auth/auth.ts', 150, 110);
await shot('ui-5-feature-manual-layout');
await page.evaluate(() => window.__cg.getState().goTo('feature:Checkout'));
await page.locator('.react-flow__node[data-id="module:src/cart/cart.ts"] [data-testid="conflict-indicator"]').click();
await page.getByTestId('pop-explain').click();
await page.getByTestId('explorer-answer').waitFor({ timeout: 10000 });
await shot('ui-6-chat-answer');
await page.getByTestId('intent-build').click();
await page.getByTestId('prompt-input').fill('Add rate limiting to login attempts\nKeep the existing session handling');
await shot('ui-7-composer-builder');
await page.getByTestId('prompt-input').fill('');
await page.getByTestId('intent-explore').click();
await page.evaluate(() => window.__cg.getState().goTo('module:src/auth/auth.ts'));
await page.waitForTimeout(500);
await page.getByTestId('frame-conflict').click();
await page.getByTestId('pop-fix').click();
await until(() => window.__cg.getState().builds.at(-1)?.status === 'choosing');
await shot('ui-8-build-card-and-options');
await page.getByTestId('preview-option').nth(1).click();
await until(() => window.__cg.getState().builds.at(-1)?.status === 'review');
await shot('ui-9-candidate');
await page.getByTestId('inspect-changes').click();
await shot('ui-10-review');
await page.getByTestId('review-accept').click();
await until(() => window.__cg.getState().snapshot?.revision === 'r5');
await page.getByTestId('build-review').locator('button', { hasText: 'Close' }).click();
await page.evaluate(() => window.__cg.getState().goTo('feature:Identity'));
await shot('ui-11-integrated');

// ---- a real analyzed repository
if (args.real) {
  await open('source=live');
  await until(() => window.__cg.getState().connection.status === 'online', null, 15000);
  await page.evaluate((id) => window.__cg.getState().openProject(id), args.real);
  await until((id) => window.__cg.getState().snapshot?.projectId === id && document.querySelector('.react-flow__node-cgNode'), args.real, 60000);
  await shot('real-1-application');
  await page.getByTestId('diagnostics-button').click();
  await shot('real-2-diagnostics');
  await page.keyboard.press('Escape');
  const feature = await page.evaluate(() => {
    const s = window.__cg.getState();
    const fs = s.idx.snap.nodes.filter((n) => n.kind === 'feature');
    return fs.map((f) => ({ id: f.id, n: s.idx.snap.nodes.filter((m) => m.kind === 'module' && m.parentId === f.id).length })).sort((a, b) => b.n - a.n)[0].id;
  });
  await node(feature).dblclick();
  await page.waitForTimeout(600);
  await shot('real-3-feature-folders');
  const folder = await page.evaluate(() => [...document.querySelectorAll('.react-flow__node-cgNode')].map((e) => ({ id: e.getAttribute('data-id'), n: parseInt(e.querySelector('.cg-node--folder .cg-node__meta')?.textContent ?? '0', 10) })).sort((a, b) => b.n - a.n)[0].id);
  await drag(folder, 90, 110);
  await shot('real-4-manual-layout');
  await node(folder).dblclick();
  await page.waitForTimeout(600);
  await shot('real-5-folder');
  const target = await page.evaluate(() => {
    const m = new Map();
    for (const d of window.__cg.getState().snapshot.diagnostics) if (!d.coverageLimit && d.moduleId) m.set(d.moduleId, (m.get(d.moduleId) ?? 0) + 1);
    return [...m.entries()].sort((a, b) => b[1] - a[1])[0][0];
  });
  await page.evaluate((id) => window.__cg.getState().goTo(id), target);
  await page.waitForTimeout(500);
  await page.getByTestId('edges-dependencies').click();
  await shot('real-6-dependencies');
  await page.getByTestId('edges-architecture').click();
  await page.getByTestId('tab-problems').click();
  await page.getByTestId('problem-group').first().click();
  await shot('real-7-problems-grouped');
  await page.getByTestId('problems-coverage').click();
  await shot('real-8-coverage-notes');
  await page.getByTestId('status-details').click();
  await shot('real-9-header-status');
}
console.log('errors:', errors.slice(0, 5));
await browser.close();
