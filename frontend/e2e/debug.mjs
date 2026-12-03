import { chromium } from 'playwright-core';
import { findChrome } from './browser.mjs';

const browser = await chromium.launch({ executablePath: findChrome(), headless: true });
const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
page.on('console', (m) => console.log('console', m.type(), m.text().slice(0, 300)));
page.on('pageerror', (e) => console.log('pageerror', e.message));
page.on('response', (r) => r.status() >= 400 && console.log('http', r.status(), r.url()));
page.on('requestfailed', (r) => console.log('failed', r.url(), r.failure()?.errorText));
await page.goto('http://localhost:5173/?source=example', { waitUntil: 'networkidle' });
const s0 = await page.evaluate(() => { const s = window.__cg.getState(); return { conn: s.connection.status, recent: s.recent.length }; });
console.log('state0', JSON.stringify(s0));
const r = await page.evaluate(async () => {
  try {
    const snap = await window.__cg.getState().client.snapshot('shop');
    return { ok: true, rev: snap.revision, nodes: snap.nodes.length };
  } catch (e) {
    return { ok: false, err: String(e), stack: e?.stack?.slice(0, 600) };
  }
});
console.log('direct', JSON.stringify(r));
await page.getByTestId('try-sample').click();
await page.waitForTimeout(3000);
console.log('after', JSON.stringify(await page.evaluate(() => { const s = window.__cg.getState(); return { screen: s.screen, jobs: s.jobs, snap: s.snapshot?.revision, epoch: s.epoch }; })));
await browser.close();
