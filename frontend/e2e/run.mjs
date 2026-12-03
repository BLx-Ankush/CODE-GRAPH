// End-to-end checks for the architecture workspace (needs `npm run dev`).
//   node e2e/run.mjs --mode example            recorded backend/examples data
//   node e2e/run.mjs --mode offline            live client, backend stopped
//   node e2e/run.mjs --mode live --scratch DIR live backend (AI_MODE=recorded, scratch DATA_DIR) + a scratch TS folder
// Results go to stdout and e2e/artifacts/results-<mode>.json.
import fs from 'node:fs/promises';
import path from 'node:path';
import { chromium } from 'playwright-core';
import { findChrome } from './browser.mjs';

const args = Object.fromEntries(process.argv.slice(2).reduce((acc, a, i, all) => (a.startsWith('--') ? [...acc, [a.slice(2), all[i + 1]?.startsWith('--') ? 'true' : (all[i + 1] ?? 'true')]] : acc), []));
const MODE = args.mode ?? 'example';
const APP = args.app ?? 'http://localhost:5173';
const API = args.api ?? 'http://127.0.0.1:8787';
const OUT = path.resolve('e2e/artifacts');
await fs.mkdir(OUT, { recursive: true });

const results = [];
let page;
let browser;

async function check(name, fn) {
  const t0 = Date.now();
  try {
    const detail = await fn();
    results.push({ name, ok: true, ms: Date.now() - t0, detail: detail ?? '' });
    console.log(`PASS  ${name}${detail ? ` · ${detail}` : ''}`);
  } catch (err) {
    const msg = String(err?.message ?? err).split('\n')[0];
    results.push({ name, ok: false, ms: Date.now() - t0, detail: msg });
    console.log(`FAIL  ${name} · ${msg}`);
    await page?.screenshot({ path: path.join(OUT, `fail-${MODE}-${results.length}.png`) }).catch(() => {});
  }
}
const assert = (cond, msg) => {
  if (!cond) throw new Error(msg);
};

const state = () =>
  page.evaluate(() => {
    const s = window.__cg.getState();
    const b = s.builds.find((x) => x.id === s.activeBuild) ?? s.builds.at(-1);
    return {
      screen: s.screen,
      source: s.client.kind,
      projectId: s.snapshot?.projectId ?? null,
      revision: s.snapshot?.revision ?? null,
      build: s.snapshot?.buildStatus ?? null,
      coverage: s.snapshot?.coverage ?? null,
      diags: (s.snapshot?.diagnostics ?? []).map((d) => ({ id: d.id, rule: d.rule, moduleId: d.moduleId, nodeId: d.nodeId, coverageLimit: d.coverageLimit })),
      conflict: Object.fromEntries([...s.conflicts.entries()].filter(([, v]) => v.kind).map(([k, v]) => [k, v.kind])),
      scope: s.scope,
      selection: s.selection,
      sourceView: s.source && { path: s.source.path, range: s.source.range, cursorLine: s.source.cursorLine, origin: s.source.origin },
      conflictTarget: s.conflictTarget,
      patchView: s.patchView,
      activeBuild: s.activeBuild,
      build_: b && { status: b.status, intent: b.intent, options: b.options.length, origin: b.meta?.origin ?? null, steps: Object.fromEntries(b.steps.map((x) => [x.id, x.status])), preview: b.preview && { id: b.preview.proposalId, canApply: b.preview.canApply, checks: b.preview.checks.length, failed: b.preview.checks.filter((c) => c.status === 'failed').length }, applied: b.applied, error: b.error, prediction: b.prediction && { score: b.prediction.score } },
      messages: s.messages.map((m) => (m.role === 'user' ? `user:${m.intent}:${m.style}` : `ai:${m.kind}`)),
      notices: s.notices.map((n) => n.title),
      terminal: s.terminal.map((l) => `${l.status} ${l.route}`),
      trace: s.learningTrace?.length ?? 0,
      sidebar: s.sidebarOpen,
    };
  });

async function waitFor(pred, what, timeout = 15000) {
  const t0 = Date.now();
  let last;
  while (Date.now() - t0 < timeout) {
    last = await state();
    if (pred(last)) return last;
    await page.waitForTimeout(150);
  }
  throw new Error(`Timed out waiting for ${what}. Last: ${JSON.stringify({ rev: last?.revision, scope: last?.scope, sel: last?.selection, build: last?.build_, notices: last?.notices })}`);
}

const activeInfo = () =>
  page.evaluate(() => {
    const a = document.activeElement;
    return { tag: a?.tagName, testid: a?.getAttribute('data-testid'), node: a?.closest('.react-flow__node')?.getAttribute('data-id') ?? null, file: a?.getAttribute('data-file'), text: a?.textContent?.slice(0, 60) };
  });

async function tabTo(pred, what, max = 90) {
  for (let i = 0; i < max; i++) {
    await page.keyboard.press('Tab');
    if (pred(await activeInfo())) return;
  }
  throw new Error(`Tab never reached ${what}`);
}

const node = (id) => page.locator(`.react-flow__node[data-id="${id}"]`);
const q = (id) => node(id).locator('[data-testid="conflict-indicator"]');

async function newPage(query, opts = {}) {
  await page?.context().close().catch(() => {});
  const ctx = await browser.newContext({ viewport: opts.viewport ?? { width: 1600, height: 960 }, reducedMotion: opts.reducedMotion ?? 'no-preference', acceptDownloads: true });
  page = await ctx.newPage();
  page.on('pageerror', (e) => console.log('  pageerror:', e.message));
  await page.goto(`${APP}/?devtools=0&${query}`, { waitUntil: 'domcontentloaded' });
  await page.waitForFunction(() => !!window.__cg);
  await page.evaluate(() => localStorage.clear());
}
const shot = async (name) => {
  await page.waitForTimeout(450);
  await page.screenshot({ path: path.join(OUT, `${MODE}-${name}.png`) });
};

/** Acceptance 3–6: ? on a feature → popover → drill feature → module → function → statement. */
async function drillToStatement({ featureId, moduleId, functionId, statementId, path: p, line, mark }) {
  await waitFor((s) => s.scope.level === 'application', 'application level');
  const fq = await q(featureId).getAttribute('data-kind');
  assert(fq === 'contains', `feature ? kind ${fq}`);
  await q(featureId).click();
  await page.getByTestId('conflict-popover').waitFor();
  const pop = await page.getByTestId('conflict-popover').textContent();
  for (const h of ['What is intended?', 'What is happening instead?', 'Why is this a problem?', 'Where is it happening?', 'What else is affected?', 'What evidence supports this finding?']) assert(pop.includes(h), `popover missing "${h}"`);
  await page.keyboard.press('Escape');
  await node(featureId).dblclick();
  await waitFor((s) => s.scope.level === 'feature' && s.scope.featureId === featureId, 'feature level');
  assert((await q(moduleId).getAttribute('data-kind')) === 'contains', 'module ? missing');
  await node(moduleId).dblclick();
  await waitFor((s) => s.scope.level === 'module' && s.scope.moduleId === moduleId, 'module level');
  await node(functionId).dblclick();
  await waitFor((s) => s.scope.level === 'function' && s.scope.functionId === functionId, 'function level');
  assert((await q(statementId).getAttribute('data-kind')) === 'direct', 'statement ? is not direct');
  await node(statementId).click();
  const s = await waitFor((x) => x.selection.nodeId === statementId && x.sourceView?.range, 'statement selected with source');
  assert(s.sourceView.path === p && s.sourceView.range.startLine === line, `source ${s.sourceView.path}:${s.sourceView.range?.startLine}`);
  const m = await page.getByTestId('source-mark').textContent();
  assert(m === mark, `marked "${m}"`);
  await page.getByTestId('statement-inspector').waitFor();
  const loc = await page.getByTestId('statement-location').textContent();
  assert(loc.includes(`${p} · line ${line}`), loc);
  const crumbs = await page.getByTestId('breadcrumbs').textContent();
  return `? contains on feature and module, direct on the statement; popover has all six sections; breadcrumbs "${crumbs.replace(/\?/g, '').replace(/\s+/g, ' ').trim()}"; ${p}:${line} "${m}" highlighted`;
}

async function keyboard({ featureId, moduleId }) {
  for (let i = 0; i < 4; i++) await page.evaluate(() => window.__cg.getState().back());
  await waitFor((s) => s.scope.level === 'application', 'application');
  await page.evaluate(() => document.activeElement?.blur());
  await tabTo((a) => a.node === featureId, 'feature node');
  await page.keyboard.press('Enter');
  await waitFor((s) => s.scope.level === 'feature', 'feature via Enter');
  await page.waitForTimeout(300);
  await tabTo((a) => a.node === moduleId, 'module node');
  await page.keyboard.press('?');
  await waitFor((s) => s.conflictTarget === moduleId, 'popover via ? key');
  await page.waitForTimeout(100);
  await page.keyboard.press('Escape');
  let s = await waitFor((x) => x.conflictTarget === null, 'popover closed');
  let a = await activeInfo();
  assert(a.node === moduleId, `focus after closing popover: ${JSON.stringify(a)}`);
  await page.keyboard.press('Escape');
  s = await waitFor((x) => x.scope.level === 'application', 'Esc = up one level');
  return `Tab to nodes, Enter drills in, ? opens the conflict popover, Esc closes it with focus back on the node, Esc again goes up a level`;
}

async function runExample() {
  await newPage('source=example');
  await check('Example data is labeled', async () => {
    await page.getByTestId('example-callout').waitFor();
    return 'entry callout';
  });
  await check('1–2 Open Shop: application level with features', async () => {
    await page.getByTestId('try-sample').click();
    await waitFor((s) => s.revision === 'r1', 'r1');
    await page.getByTestId('example-pill').waitFor();
    assert(!(await page.getByTestId('file-sidebar').count()), 'file sidebar open by default');
    await page.getByTestId('run').click();
    const s = await waitFor((x) => x.revision === 'r4', 'r4 after Run analysis');
    const feats = await page.locator('.cg-node--feature').count();
    assert(feats === 3, `features ${feats}`);
    assert(!s.conflict['feature:Catalog'], 'Catalog should have no ?');
    assert(s.conflict['feature:Checkout'] === 'affected', `Checkout ${s.conflict['feature:Checkout']}`);
    await shot('application');
    return `r1 → r4 via Run analysis; 3 features; Identity ?=${s.conflict['feature:Identity']}, Checkout ?=affected, Catalog none; file structure collapsed`;
  });
  await check('3–6 Question marks, popover, drill-down to the statement', () =>
    drillToStatement({ featureId: 'feature:Identity', moduleId: 'module:src/auth/auth.ts', functionId: 'fn:src/auth/auth.ts#requireUser', statementId: 'stmt:src/auth/auth.ts#requireUser/0', path: 'src/auth/auth.ts', line: 46, mark: 'verifySession' }),
  );
  await check('Context-aware chat and the Explorer recorded example', async () => {
    const ctx = await page.getByTestId('chat-context').textContent();
    assert(ctx.includes('Authentication / requireUser / line 46'), ctx);
    await page.getByTestId('remove-context').click();
    assert((await page.getByTestId('chat-context').textContent()).includes('whole application'), 'context not removed');
    await page.evaluate(() => window.__cg.getState().setContext(undefined));
    await page.evaluate(() => window.__cg.getState().openConflict('module:src/cart/cart.ts'));
    await page.evaluate(() => window.__cg.getState().goTo('feature:Checkout'));
    await waitFor((s) => s.scope.level === 'feature', 'Checkout');
    await q('module:src/cart/cart.ts').click();
    await page.getByTestId('pop-explain').click();
    await page.getByTestId('explorer-answer').waitFor({ timeout: 10000 });
    const ans = await page.getByTestId('explorer-answer').textContent();
    assert(ans.includes('Recorded example'), 'origin label missing');
    await page.getByTestId('citation').first().click();
    const s = await waitFor((x) => x.sourceView?.origin === 'citation', 'citation opens source');
    return `context chip follows selection and can be removed; Explain with AI on Cart → recorded answer with ${await page.getByTestId('citation').count()} citations; citation opened ${s.sourceView.path}:${s.sourceView.range.startLine}`;
  });
  await check('Trace conflict highlights the impact and lists problems', async () => {
    await page.evaluate(() => window.__cg.getState().goTo('feature:Identity'));
    await waitFor((s) => s.scope.level === 'feature', 'Identity');
    await q('module:src/auth/auth.ts').click();
    await page.getByTestId('pop-trace').click();
    await page.waitForTimeout(400);
    const hi = await page.locator('.cg-node.is-hi').count();
    assert(hi >= 2, `highlighted ${hi}`);
    await page.getByTestId('problem-row').first().waitFor();
    await page.getByTestId('clear-trace').click();
    return `${hi} components highlighted on the impact path; Problems tab opened`;
  });
  await check('7–9 Fix with AI: chat docks under build activity, Proposed overlay', async () => {
    await page.evaluate(() => window.__cg.getState().goTo('module:src/auth/auth.ts'));
    await waitFor((s) => s.scope.level === 'module', 'module');
    await q('module:src/auth/auth.ts').first().click().catch(async () => page.getByTestId('frame-conflict').click());
    await page.getByTestId('conflict-popover').waitFor();
    await page.getByTestId('pop-fix').click();
    await page.getByTestId('build-activity').waitFor();
    const docked = await page.getByTestId('ai-workspace').getAttribute('data-docked');
    assert(docked === 'true', 'chat not docked');
    assert((await page.getByTestId('ai-chat').count()) === 1, 'chat duplicated');
    const s = await waitFor((x) => x.build_?.status === 'choosing', 'options', 15000);
    assert(s.build_.options === 2 && s.patchView === 'proposed', `options ${s.build_.options}, view ${s.patchView}`);
    assert(s.messages.includes('user:build:technical') && s.messages.includes('ai:build'), JSON.stringify(s.messages));
    await page.getByTestId('option-card').nth(1).locator('.cg-option__pick').click();
    await page.waitForTimeout(400);
    const added = await page.locator('.cg-node.is-added').count();
    assert(added >= 1, 'no proposed-new node');
    await shot('proposed');
    return `activity panel above the same chat; steps ${Object.entries(s.build_.steps).filter(([, v]) => v === 'done').map(([k]) => k).join(', ')}; 2 options; Proposed overlay with ${added} new component(s)`;
  });
  await check('10–11 Generate and validate: review, candidate graph, Tests output', async () => {
    await page.getByTestId('preview-option').nth(1).click();
    const s = await waitFor((x) => x.build_?.status === 'review', 'review', 20000);
    assert(s.build_.preview.canApply && s.patchView === 'candidate', JSON.stringify(s.build_.preview));
    await page.getByTestId('tests').waitFor();
    const tests = await page.getByTestId('test-row').count();
    await page.getByTestId('inspect-changes').click();
    await page.getByTestId('build-review').waitFor();
    const files = await page.locator('[data-diff-file]').count();
    const checks = await page.getByTestId('review-checks').locator('li').count();
    await shot('review');
    return `candidate passed ${s.build_.preview.checks} checks; Tests tab lists ${tests} rows; review shows ${files} diffs and ${checks} results`;
  });
  await check('12–14 Accept and integrate: graph updates, ? disappears', async () => {
    await page.getByTestId('review-accept').click();
    const s = await waitFor((x) => x.revision === 'r5', 'r5', 15000);
    assert(!s.diags.length, `findings left: ${s.diags.length}`);
    assert(!Object.keys(s.conflict).length, `? left on ${Object.keys(s.conflict).join(', ')}`);
    assert(s.build_.status === 'integrated' && s.build_.steps.integrate === 'done', JSON.stringify(s.build_.steps));
    assert(s.notices.some((n) => n.startsWith('Issue cleared in r5')), JSON.stringify(s.notices));
    await page.getByTestId('build-review').locator('button', { hasText: 'Close' }).click();
    await page.evaluate(() => window.__cg.getState().goTo('feature:Identity'));
    await page.waitForTimeout(400);
    const session = await node('module:src/auth/session.ts').count();
    assert(session === 1, 'session module not in the committed graph');
    await shot('integrated');
    return `r4 → r5; 0 findings; no ? anywhere; new session module in Identity; integrate step done`;
  });
  await check('Terminal shows only real requests', async () => {
    const s = await state();
    const routes = s.terminal.join('\n');
    for (const r of ['/options', '/previews', '/apply', '/refresh']) assert(routes.includes(r), `missing ${r}`);
    assert(s.terminal.every((l) => l.startsWith('ok') || l.startsWith('error') || l.startsWith('aborted') || l.startsWith('running')), 'unknown status');
    return `${s.terminal.length} logged requests, all from the client (options, previews, apply, refresh)`;
  });
  await check('File structure: open, search, select a file', async () => {
    await page.getByTestId('toggle-sidebar').click();
    await page.getByTestId('file-sidebar').waitFor();
    await page.getByTestId('file-search').fill('cart');
    const rows = await page.getByTestId('file-row').count();
    await page.getByTestId('file-row').first().click();
    const s = await waitFor((x) => x.sourceView?.path === 'src/cart/cart.ts', 'file opened');
    assert(s.selection.nodeId === 'module:src/cart/cart.ts', `selected ${s.selection.nodeId}`);
    await page.getByTestId('toggle-sidebar').click();
    return `search "cart" → ${rows} file; opening it selects module ${s.selection.nodeId}`;
  });

  await newPage('source=example');
  await check('Guided prompt: clarifies, then builds; failing candidate blocks Accept', async () => {
    await page.getByTestId('try-sample').click();
    await waitFor((s) => s.revision === 'r1', 'r1');
    await page.getByTestId('intent-build').click();
    await page.getByTestId('prompt-input').fill('Build a login system');
    const hint = await page.getByTestId('prompt-hint').textContent();
    assert(hint.includes('guided'), hint);
    await page.getByTestId('send-prompt').click();
    await page.getByTestId('guide-card').waitFor();
    await page.getByTestId('guide-card').getByRole('button', { name: 'Add email-based two-factor authentication', exact: true }).click();
    await page.getByTestId('guide-card').getByRole('button', { name: /Authentication/ }).first().click();
    await page.getByTestId('guide-summary').waitFor();
    await page.getByTestId('guide-start').click();
    const s = await waitFor((x) => x.build_?.status === 'choosing', 'create-module option', 15000);
    assert(s.build_.intent === 'create-module' && s.build_.options === 1, JSON.stringify(s.build_));
    await page.getByTestId('close-activity').click();
    await page.getByTestId('project-actions').click();
    await page.getByTestId('open-failing').click();
    await page.getByTestId('build-review-summary').waitFor();
    assert(await page.getByTestId('accept-integrate').isDisabled(), 'Accept enabled for a failing candidate');
    const reason = await page.getByTestId('apply-reason').textContent();
    await page.getByTestId('tab-tests').click();
    const ea = await page.locator('.cg-term__ea').first().textContent();
    assert(ea.includes('95') && ea.includes('94'), ea);
    return `"Build a login system" → guided card → create-module build; failing candidate: "${reason.trim()}", Tests: ${ea.trim()}`;
  });

  await newPage('source=example');
  await check('15 Learning mode: predict before the measured graph, then integrate', async () => {
    await page.getByTestId('try-sample').click();
    await waitFor((s) => s.revision === 'r1', 'r1');
    await page.getByTestId('interaction-guided').click();
    await page.evaluate(() => window.__cg.getState().goTo('feature:Identity'));
    await node('module:src/auth/auth.ts').click();
    await page.getByTestId('intent-build').click();
    await page.getByTestId('prompt-input').fill('Add email-based two-factor authentication without breaking the existing login');
    await page.getByTestId('send-prompt').click();
    await page.getByTestId('guide-card').waitFor();
    await page.getByTestId('guide-start').click();
    await waitFor((x) => x.build_?.status === 'choosing', 'option', 15000);
    await page.getByTestId('preview-option').first().click();
    let s = await waitFor((x) => x.build_?.status === 'review', 'review', 20000);
    assert(s.patchView === 'proposed', `measured view shown before prediction (${s.patchView})`);
    assert(await page.getByTestId('view-candidate').isDisabled(), 'Candidate toggle enabled before prediction');
    assert(await page.getByTestId('accept-integrate').isDisabled(), 'Accept enabled before prediction');
    await page.getByTestId('prediction').getByText('Cart', { exact: true }).click();
    await page.getByTestId('submit-prediction').click();
    s = await waitFor((x) => x.build_?.prediction, 'prediction');
    assert(s.patchView === 'candidate' && s.trace > 0, 'trace not shown');
    await page.getByTestId('inspect-changes').click();
    await page.getByTestId('review-plain').waitFor();
    await page.getByTestId('review-accept').click();
    s = await waitFor((x) => x.revision === 'r2', 'r2', 15000);
    await shot('learning');
    return `guided mode: prediction ${Math.round(s.build_.prediction.score * 100)}% before the measured graph; plain-language review; integrated r2`;
  });

  await newPage('source=example', { reducedMotion: 'reduce' });
  await check('Reduced motion: same drill-down', async () => {
    await page.getByTestId('try-sample').click();
    await waitFor((s) => s.revision === 'r1', 'r1');
    await page.getByTestId('run').click();
    await waitFor((s) => s.revision === 'r4', 'r4');
    return drillToStatement({ featureId: 'feature:Identity', moduleId: 'module:src/auth/auth.ts', functionId: 'fn:src/auth/auth.ts#requireUser', statementId: 'stmt:src/auth/auth.ts#requireUser/0', path: 'src/auth/auth.ts', line: 46, mark: 'verifySession' });
  });
  await check('Keyboard: nodes, ? popover, Escape', () => keyboard({ featureId: 'feature:Identity', moduleId: 'module:src/auth/auth.ts' }));

  await newPage('source=example');
  await check('Imported example: partial coverage is not a conflict', async () => {
    await page.getByTestId('open-folder').click();
    const s = await waitFor((x) => x.screen === 'workspace' && x.projectId, 'notes-app');
    assert(s.coverage.status === 'partial', s.coverage.status);
    await page.getByTestId('coverage-status').waitFor();
    assert(s.conflict['module:src/add.ts'] === 'contains', `add.ts ?=${s.conflict['module:src/add.ts']}`);
    assert(!s.conflict['module:src/store.ts'], 'store should have no ?');
    return `coverage partial (${s.coverage.reasons[0]}); add.ts ? from the unresolved reference only; store neutral`;
  });
}

async function runOffline() {
  await newPage('source=live');
  await check('Live service unavailable: Retry and Try example', async () => {
    await page.getByTestId('offline-callout').waitFor({ timeout: 10000 });
    assert(await page.getByTestId('open-folder').isDisabled(), 'Open enabled while offline');
    await page.getByTestId('try-example').click();
    await page.getByTestId('example-callout').waitFor();
    return 'offline callout → Try example switches to labeled example data';
  });
}

async function runLive() {
  const scratch = args.scratch;
  assert(scratch, '--scratch is required');
  const health = await (await fetch(`${API}/health`)).json();
  const working = health.sample.workingCopyPath;
  const cur = await (await fetch(`${API}/api/v1/projects/shop/snapshot`)).json();
  await fetch(`${API}/api/v1/projects/shop/reset`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ revision: cur.revision, baseline: 'healthy' }) });
  const authFile = path.join(working, 'src', 'auth', 'auth.ts');
  const authHealthy = (await fs.readFile(authFile, 'utf8')).replace(/\r\n/g, '\n');
  const addFile = path.join(scratch, 'src', 'notes', 'addNote.ts');
  const addSrc = await fs.readFile(addFile, 'utf8');
  await fs.writeFile(addFile, addSrc.replace('saveNote(trimmed)', 'persistNote(trimmed)'));

  await newPage('source=live');
  await check('Live service connected with AI off', async () => {
    await page.getByTestId('live-status').waitFor({ timeout: 10000 });
    const t = await page.getByTestId('live-status').textContent();
    assert(t.includes('AI off'), t);
    return t.trim();
  });
  await check('Import an unseen folder (live): drill to the statement', async () => {
    await page.getByTestId('folder-input').setInputFiles(scratch);
    const s = await waitFor((x) => x.screen === 'workspace' && x.projectId, 'imported', 30000);
    assert(s.coverage.status === 'partial', 'coverage');
    await page.evaluate(() => window.__cg.getState().goTo('module:src/notes/addNote.ts'));
    await waitFor((x) => x.scope.level === 'module', 'module');
    await node('fn:src/notes/addNote.ts#addNote').dblclick();
    await waitFor((x) => x.scope.level === 'function', 'function');
    const stmt = s.diags.find((d) => d.rule === 'unresolved-reference').nodeId;
    assert((await q(stmt).getAttribute('data-kind')) === 'direct', 'statement ?');
    await node(stmt).click();
    const t = await waitFor((x) => x.sourceView?.range?.startLine === 6, 'line 6');
    return `${s.projectId}: ? on feature → module → function → statement; ${t.sourceView.path}:6 highlighted; coverage partial`;
  });
  await check('Analyze folder after a fix clears the ? (live)', async () => {
    const before = await state();
    await fs.writeFile(addFile, addSrc.replace('persistNote(trimmed)', 'saveNote(trimmed)'));
    await page.getByTestId('folder-input').setInputFiles(scratch);
    const s = await waitFor((x) => x.revision !== before.revision, 'new revision', 30000);
    assert(!s.diags.some((d) => d.rule === 'unresolved-reference'), 'finding still present');
    assert(!Object.keys(s.conflict).length, `? left: ${Object.keys(s.conflict).join(', ')}`);
    assert(s.notices.some((n) => n.startsWith('Issue cleared')), JSON.stringify(s.notices));
    return `${before.revision} → ${s.revision}; no ? left (coverage limit stays a coverage note); notice shown`;
  });

  await newPage('source=live');
  await check('Shop (live): edit, Run analysis, ? appears; Fix with AI → integrate → ? gone', async () => {
    await page.getByTestId('try-sample').click();
    const s0 = await waitFor((x) => x.projectId === 'shop', 'shop');
    await fs.writeFile(authFile, authHealthy.replace(/export function verifySession[\s\S]*?\n}\n\n/, ''));
    await page.getByTestId('source-changed').waitFor({ timeout: 15000 });
    await page.getByTestId('run').click();
    let s = await waitFor((x) => x.revision !== s0.revision && x.build === 'failed', 'broken', 30000);
    assert(s.conflict['feature:Identity'] === 'contains', 'Identity ?');
    await q('feature:Identity').click();
    await page.getByTestId('pop-fix').click();
    s = await waitFor((x) => x.build_?.status === 'choosing', 'options', 60000);
    assert(s.build_.origin === 'recorded', s.build_.origin);
    await page.getByTestId('preview-option').nth(1).click();
    s = await waitFor((x) => x.build_?.status === 'review', 'review', 90000);
    assert(s.build_.preview.canApply, 'canApply');
    const base = s.revision;
    await page.getByTestId('accept-integrate').click();
    s = await waitFor((x) => x.revision !== base && x.build_?.status === 'integrated', 'integrated', 60000);
    assert(!Object.keys(s.conflict).length, `? left: ${Object.keys(s.conflict).join(', ')}`);
    await shot('shop-integrated');
    return `${s0.revision} → ${base} (? on Identity) → ${s.revision} integrated; ${s.build_.preview.checks} checks; no ? left`;
  });
  await fs.writeFile(authFile, authHealthy);
}

browser = await chromium.launch({ executablePath: findChrome(), headless: true });
try {
  if (MODE === 'example') await runExample();
  else if (MODE === 'offline') await runOffline();
  else if (MODE === 'live') await runLive();
} finally {
  await browser.close();
  await fs.writeFile(path.join(OUT, `results-${MODE}.json`), JSON.stringify(results, null, 2));
  const failed = results.filter((r) => !r.ok).length;
  console.log(`\n${MODE}: ${results.length - failed}/${results.length} passed`);
  process.exitCode = failed ? 1 : 0;
}
