// Quick visual smoke run: opens a URL, reports console errors and saves a screenshot.
// Usage: node e2e/smoke.mjs <url> <out.png> [clickTestId...]
import { chromium } from 'playwright-core';
import { findChrome } from './browser.mjs';

const [url, out, ...clicks] = process.argv.slice(2);
const browser = await chromium.launch({ executablePath: findChrome(), headless: true });
const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
const errors = [];
page.on('console', (m) => m.type() === 'error' && errors.push(m.text()));
page.on('pageerror', (e) => errors.push(`pageerror: ${e.message}`));
await page.goto(url, { waitUntil: 'networkidle' });
for (const c of clicks) {
  const [id, n] = c.split('#');
  await page.getByTestId(id).nth(Number(n ?? 0)).click();
  await page.waitForTimeout(Number(process.env.WAIT ?? 4000));
}
await page.waitForTimeout(800);
await page.screenshot({ path: out });
console.log(JSON.stringify({ errors: errors.slice(0, 10), title: await page.title() }, null, 1));
await browser.close();
