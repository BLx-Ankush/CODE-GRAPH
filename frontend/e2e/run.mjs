// End-to-end checks for the architecture workspace (needs `npm run dev`).
//   node e2e/run.mjs --mode example            recorded backend/examples data
//   node e2e/run.mjs --mode offline            live client, backend stopped
//   node e2e/run.mjs --mode live --scratch DIR live backend (AI_MODE=recorded, scratch DATA_DIR) + a scratch TS folder
//   node e2e/run.mjs --mode real [--project ID] an already analyzed repository on the running backend, read-only
//   node e2e/run.mjs --mode settings           AI key settings against a Gemini stand-in (see runSettings)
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
      dependencies: s.snapshot?.dependencies ?? null,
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

async function waitFor(pred, what, timeout = 15000, read = state) {
  const t0 = Date.now();
  let last;
  while (Date.now() - t0 < timeout) {
    last = await read();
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

// ------------------------------------------------------------ graph probes
/** A node's graph position, read from React Flow's own transform. */
const nodePos = (id) =>
  page.evaluate((id) => {
    const el = document.querySelector(`.react-flow__node[data-id="${CSS.escape(id)}"]`);
    const m = el && /translate\(([-\d.]+)px,\s*([-\d.]+)px\)/.exec(el.style.transform);
    return m ? { x: +m[1], y: +m[2] } : null;
  }, id);
const allPos = () =>
  page.evaluate(() =>
    Object.fromEntries(
      [...document.querySelectorAll('.react-flow__node-cgNode')].map((el) => {
        const m = /translate\(([-\d.]+)px,\s*([-\d.]+)px\)/.exec(el.style.transform);
        return [el.getAttribute('data-id'), m ? { x: +m[1], y: +m[2] } : null];
      }),
    ),
  );
const viewport = () =>
  page.evaluate(() => {
    const raw = document.querySelector('.react-flow__viewport')?.style.transform ?? '';
    const m = /translate\(([-\d.]+)px,\s*([-\d.]+)px\)\s*scale\(([-\d.]+)\)/.exec(raw);
    return m ? { x: +m[1], y: +m[2], zoom: +m[3], raw } : { raw };
  });
/** Paths of the edges attached to a node, keyed by edge id. */
const edgePaths = (id) =>
  page.evaluate(
    (id) =>
      Object.fromEntries(
        [...document.querySelectorAll('.react-flow__edge')]
          .filter((e) => {
            const t = e.getAttribute('data-testid') ?? '';
            return t.startsWith(`rf__edge-${id}->`) || t.endsWith(`->${id}`);
          })
          .map((e) => [e.getAttribute('data-testid'), e.querySelector('.react-flow__edge-path')?.getAttribute('d')]),
      ),
    id,
  );
/** Pairs of architectural nodes whose on-screen boxes intersect. */
const overlaps = () =>
  page.evaluate(() => {
    const boxes = [...document.querySelectorAll('.react-flow__node-cgNode')].map((e) => ({ id: e.getAttribute('data-id'), r: e.getBoundingClientRect() }));
    const bad = [];
    for (let i = 0; i < boxes.length; i++)
      for (let j = i + 1; j < boxes.length; j++) {
        const a = boxes[i].r;
        const b = boxes[j].r;
        if (a.left < b.right - 1 && b.left < a.right - 1 && a.top < b.bottom - 1 && b.top < a.bottom - 1) bad.push(`${boxes[i].id} × ${boxes[j].id}`);
      }
    return { n: boxes.length, bad };
  });
const near = (a, b, tol = 0.5) => !!a && !!b && Math.abs(a.x - b.x) <= tol && Math.abs(a.y - b.y) <= tol;
const fmt = (p) => (p ? `(${Math.round(p.x)}, ${Math.round(p.y)})` : 'missing');

/**
 * Drags a node by its body (away from the drill chevron and the ? marker) the way a hand does:
 * a few pixels first, then the rest. React Flow starts the drag where the 4 px threshold is
 * crossed (here after 6, 4), so the node moves by the rest of the way: (dx - 6, dy - 4).
 */
const LEAD = { x: 6, y: 4 };
async function dragNode(id, dx, dy, { hold } = {}) {
  const box = await node(id).boundingBox();
  assert(box, `${id} not on screen`);
  const x = box.x + 28;
  const y = box.y + box.height / 2;
  await page.mouse.move(x, y);
  await page.mouse.down();
  await page.mouse.move(x + 3, y + 2);
  await page.mouse.move(x + LEAD.x, y + LEAD.y);
  for (let i = 1; i <= 10; i++) {
    await page.mouse.move(x + LEAD.x + ((dx - LEAD.x) * i) / 10, y + LEAD.y + ((dy - LEAD.y) * i) / 10);
    if (hold && i === 6) await hold();
  }
  await page.mouse.up();
  await page.waitForTimeout(300);
}
/** A screen offset that drops the node on empty canvas: inside the view and clear of every other node. */
async function freeOffset(id) {
  const off = await page.evaluate((id) => {
    const c = document.querySelector('.cg-canvas').getBoundingClientRect();
    const me = document.querySelector(`.react-flow__node[data-id="${CSS.escape(id)}"]`).getBoundingClientRect();
    const others = [...document.querySelectorAll('.react-flow__node-cgNode')].filter((e) => e.getAttribute('data-id') !== id).map((e) => e.getBoundingClientRect());
    const pad = 12;
    for (let r = 120; r <= 900; r += 40)
      for (let a = 0; a < 360; a += 30) {
        const dx = Math.round(r * Math.cos((a * Math.PI) / 180));
        const dy = Math.round(r * Math.sin((a * Math.PI) / 180));
        const box = { l: me.left + dx, t: me.top + dy, r: me.right + dx, b: me.bottom + dy };
        if (box.l < c.left + 20 || box.r > c.right - 20 || box.t < c.top + 70 || box.b > c.bottom - 60) continue;
        if (others.every((o) => box.r + pad < o.left || box.l - pad > o.right || box.b + pad < o.top || box.t - pad > o.bottom)) return { dx, dy };
      }
    return null;
  }, id);
  assert(off, `no free spot to drop ${id}`);
  return off;
}
/** A point on the empty pane (not a node, frame header or overlay). */
async function emptyPanePoint() {
  const pt = await page.evaluate(() => {
    const c = document.querySelector('.cg-canvas').getBoundingClientRect();
    for (let fy = 0.2; fy <= 0.85; fy += 0.05)
      for (let fx = 0.1; fx <= 0.9; fx += 0.05) {
        const x = c.left + c.width * fx;
        const y = c.top + c.height * fy;
        if (document.elementFromPoint(x, y)?.classList.contains('react-flow__pane')) return { x, y };
      }
    return null;
  });
  assert(pt, 'no empty pane area found');
  return pt;
}
const storedLayout = (projectId) => page.evaluate((k) => JSON.parse(localStorage.getItem(k) ?? '{}'), `codegraph.layout.v1:${projectId}`);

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
const settle = () => page.waitForTimeout(650);
const crumbText = () => page.locator('[data-testid="breadcrumbs"] li').evaluateAll((els) => els.map((li) => li.firstElementChild?.textContent?.trim()).join(' / '));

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
  const crumbs = await crumbText();
  return `? contains on feature and module, direct on the statement; popover has all six sections; breadcrumbs "${crumbs}"; ${p}:${line} "${m}" highlighted`;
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

/** The single diagnostics control: real counts per category at this level, focus filter, Escape and outside click. */
async function diagnosticsLegend() {
  assert((await page.locator('.cg-legend').count()) === 0, 'the old horizontal legend is still rendered');
  assert((await page.getByTestId('diagnostics-button').count()) === 1, 'expected exactly one diagnostics control');
  const title = await page.getByTestId('diagnostics-button').getAttribute('title');
  assert(title === 'Diagnostics and graph legend', `tooltip "${title}"`);
  await page.getByTestId('diagnostics-button').click();
  await page.getByTestId('diagnostics-popover').waitFor();
  const rows = await page.locator('.cg-diag__row').evaluateAll((els) => els.map((e) => ({ id: e.getAttribute('data-testid').slice(7), n: +e.querySelector('.cg-diag__count').textContent })));
  assert(rows.map((r) => r.id).join() === 'direct,contains,affected,suspected,failed,unchecked', `rows ${rows.map((r) => r.id).join()}`);
  const dom = await page.evaluate(() => {
    const k = (kind) => document.querySelectorAll(`.react-flow__node-cgNode [data-testid="conflict-indicator"][data-kind="${kind}"]`).length;
    return { direct: k('direct'), contains: k('contains'), affected: k('affected'), failed: document.querySelectorAll('.react-flow__node-cgNode .cg-val.is-failed').length };
  });
  for (const kind of ['direct', 'contains', 'affected']) assert(rows.find((r) => r.id === kind).n === dom[kind], `${kind}: legend ${rows.find((r) => r.id === kind).n}, graph ${dom[kind]}`);
  const pick = rows.find((r) => r.n > 0 && ['direct', 'contains', 'affected'].includes(r.id));
  let focusNote = 'no flagged component at this level';
  if (pick) {
    const total = await page.locator('.react-flow__node-cgNode').count();
    await page.getByTestId(`legend-${pick.id}`).click();
    await page.waitForTimeout(250);
    const dim = await page.locator('.react-flow__node-cgNode .cg-node.is-dim').count();
    assert(dim === total - pick.n, `focus on ${pick.id}: ${dim} dimmed of ${total}, expected ${total - pick.n}`);
    await page.getByTestId('legend-clear').click();
    await page.waitForTimeout(200);
    assert((await page.locator('.cg-node.is-dim').count()) === 0, 'focus not cleared');
    focusNote = `focus "${pick.id}" dims the other ${total - pick.n} of ${total}`;
  }
  const foot = (await page.locator('.cg-diag__pop footer').textContent()).trim();
  await page.keyboard.press('Escape');
  await page.getByTestId('diagnostics-popover').waitFor({ state: 'detached' });
  await page.getByTestId('diagnostics-button').click();
  await page.getByTestId('diagnostics-popover').waitFor();
  const pt = await emptyPanePoint();
  await page.mouse.click(pt.x, pt.y);
  await page.getByTestId('diagnostics-popover').waitFor({ state: 'detached' });
  return { rows, foot, focusNote };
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
  await check('Header: one status control keeps Build failed visible, details on demand', async () => {
    const build = (await page.getByTestId('build-status-pill').textContent()).trim();
    const rev = (await page.getByTestId('revision').textContent()).trim();
    assert(build === 'Build failed' && rev === 'r4', `${rev} ${build}`);
    assert((await page.locator('.cg-header .cg-pill.tone-muted').count()) === 0, 'secondary AI pill still in the header');
    await page.getByTestId('status-details').click();
    const pop = await page.getByTestId('status-popover').textContent();
    for (const k of ['Published', 'Build', 'Findings', 'Coverage', 'Source', 'AI']) assert(pop.includes(k), `status details missing ${k}`);
    await page.keyboard.press('Escape');
    await page.getByTestId('status-popover').waitFor({ state: 'detached' });
    return `"${rev} · ${build}" stays in the header; publish time, checks, findings, coverage, data source and AI are in the details popover`;
  });
  await check('Diagnostics: one red icon, real counts, filters, closes on Escape and outside click', async () => {
    const r = await diagnosticsLegend();
    await q('feature:Identity').click();
    await page.getByTestId('conflict-popover').waitFor();
    await page.keyboard.press('Escape');
    return `no persistent legend; 6 categories (${r.rows.map((x) => `${x.id} ${x.n}`).join(', ')}) match the graph; ${r.focusNote}; "${r.foot}"; node ? still opens its popover`;
  });
  await check('3–6 Question marks, popover, drill-down to the statement', () =>
    drillToStatement({ featureId: 'feature:Identity', moduleId: 'module:src/auth/auth.ts', functionId: 'fn:src/auth/auth.ts#requireUser', statementId: 'stmt:src/auth/auth.ts#requireUser/0', path: 'src/auth/auth.ts', line: 46, mark: 'verifySession' }),
  );
  await check('Context-aware chat and the Explorer recorded example', async () => {
    const chip = page.getByTestId('chat-context');
    const full = await chip.getAttribute('title');
    const shown = (await chip.textContent()).trim();
    assert(full.includes('Authentication / requireUser / line 46'), full);
    assert(shown.length <= full.length, 'context chip longer than its path');
    await page.getByTestId('remove-context').click();
    assert((await chip.textContent()).includes('Whole application'), 'context not removed');
    await page.evaluate(() => window.__cg.getState().setContext(undefined));
    await page.evaluate(() => window.__cg.getState().openConflict('module:src/cart/cart.ts'));
    await page.evaluate(() => window.__cg.getState().goTo('feature:Checkout'));
    await waitFor((s) => s.scope.level === 'feature', 'Checkout');
    await q('module:src/cart/cart.ts').click();
    await page.getByTestId('pop-explain').click();
    await page.getByTestId('explorer-answer').waitFor({ timeout: 10000 });
    const ans = page.getByTestId('explorer-answer');
    assert(await ans.evaluate((e) => e.classList.contains('cg-reply') && !e.closest('.cg-bcard, .cg-plan')), 'answer rendered as a card');
    assert((await ans.textContent()).includes('Recorded example'), 'origin label missing');
    await page.getByTestId('citation').first().click();
    const s = await waitFor((x) => x.sourceView?.origin === 'citation', 'citation opens source');
    await shot('chat-answer');
    return `chip "${shown}" (full path in its tooltip) follows selection and can be removed; Explain with AI on Cart → text reply with ${await page.getByTestId('citation').count()} citations; citation opened ${s.sourceView.path}:${s.sourceView.range.startLine}`;
  });
  await check('Trace conflict highlights the impact and lists grouped problems', async () => {
    await page.evaluate(() => window.__cg.getState().goTo('feature:Identity'));
    await waitFor((s) => s.scope.level === 'feature', 'Identity');
    await q('module:src/auth/auth.ts').click();
    await page.getByTestId('pop-trace').click();
    await page.waitForTimeout(400);
    const hi = await page.locator('.cg-node.is-hi').count();
    assert(hi >= 2, `highlighted ${hi}`);
    assert((await page.getByTestId('edges-impact').getAttribute('aria-pressed')) === 'true', 'Impact mode not active');
    await page.getByTestId('problem-row').first().waitFor();
    const s = await state();
    const issues = s.diags.filter((d) => !d.coverageLimit).length;
    const rows = await page.getByTestId('problem-row').count();
    const groups = await page.getByTestId('problem-group').count();
    assert(rows === issues, `${rows} rows for ${issues} findings`);
    await page.getByTestId('clear-trace').click();
    assert((await page.getByTestId('edges-architecture').getAttribute('aria-pressed')) === 'true', 'Clear trace did not return to Architecture');
    return `${hi} components highlighted on the impact path; Problems lists ${rows} findings in ${groups} file group(s); Clear trace returns to Architecture`;
  });
  await check('7–9 Fix with AI: chat docks under build activity, Proposed overlay, camera and positions untouched', async () => {
    await page.evaluate(() => window.__cg.getState().goTo('module:src/auth/auth.ts'));
    await waitFor((s) => s.scope.level === 'module', 'module');
    await settle();
    const vp0 = await viewport();
    const pos0 = await allPos();
    const direct = q('module:src/auth/auth.ts');
    if (await direct.count()) await direct.first().click();
    else await page.getByTestId('frame-conflict').click();
    await page.getByTestId('conflict-popover').waitFor();
    await page.getByTestId('pop-fix').click();
    await page.getByTestId('build-activity').waitFor();
    const docked = await page.getByTestId('ai-workspace').getAttribute('data-docked');
    assert(docked === 'true', 'chat not docked');
    assert((await page.getByTestId('ai-chat').count()) === 1, 'chat duplicated');
    const s = await waitFor((x) => x.build_?.status === 'choosing', 'options', 15000);
    assert(s.build_.options === 2 && s.patchView === 'proposed', `options ${s.build_.options}, view ${s.patchView}`);
    assert(s.messages.includes('user:build:technical') && s.messages.includes('ai:build'), JSON.stringify(s.messages));
    assert((await page.getByTestId('build-card').count()) === 1, 'expected one build card');
    await page.getByTestId('option-card').nth(1).locator('.cg-option__pick').click();
    await page.waitForTimeout(400);
    const added = await page.locator('.cg-node.is-added').count();
    assert(added >= 1, 'no proposed-new node');
    const vp1 = await viewport();
    const pos1 = await allPos();
    assert(vp1.raw === vp0.raw, `viewport moved during the build: ${vp0.raw} → ${vp1.raw}`);
    const moved = Object.keys(pos0).filter((id) => pos1[id] && !near(pos0[id], pos1[id]));
    assert(!moved.length, `existing nodes moved: ${moved.join(', ')}`);
    const ov = await overlaps();
    assert(!ov.bad.length, `overlap after proposed nodes appeared: ${ov.bad.join('; ')}`);
    await shot('proposed');
    return `activity panel above the same chat, one build card; steps ${Object.entries(s.build_.steps).filter(([, v]) => v === 'done').map(([k]) => k).join(', ')}; 2 options; Proposed overlay with ${added} new component(s) placed without overlap; viewport and ${Object.keys(pos0).length} existing positions unchanged`;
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
    const ov = await overlaps();
    assert(!ov.bad.length, `overlap after integration: ${ov.bad.join('; ')}`);
    await shot('integrated');
    return `r4 → r5; 0 findings; no ? anywhere; new session module placed in Identity without overlap; integrate step done`;
  });
  await check('Terminal shows only real requests', async () => {
    const s = await state();
    const routes = s.terminal.join('\n');
    for (const r of ['/options', '/previews', '/apply', '/refresh']) assert(routes.includes(r), `missing ${r}`);
    assert(s.terminal.every((l) => l.startsWith('ok') || l.startsWith('error') || l.startsWith('aborted') || l.startsWith('running')), 'unknown status');
    const health = s.terminal.filter((l) => l.endsWith('/api/health')).length;
    assert(health === 1, `/api/health requested ${health} times at startup`);
    return `${s.terminal.length} logged requests, all from the client (options, previews, apply, refresh); one startup health check`;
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
  const DRAGGED = 'module:src/auth/auth.ts';
  let manual = null;
  let auto0 = null;
  await check('Drag a node: it follows the pointer, its edges follow live, the position is persisted', async () => {
    await page.getByTestId('try-sample').click();
    await waitFor((s) => s.revision === 'r1', 'r1');
    await page.getByTestId('run').click();
    await waitFor((s) => s.revision === 'r4', 'r4');
    await page.evaluate(() => window.__cg.getState().goTo('feature:Identity'));
    await waitFor((s) => s.scope.level === 'feature' && s.scope.featureId === 'feature:Identity', 'Identity');
    await settle();
    auto0 = await nodePos(DRAGGED);
    const e0 = await edgePaths(DRAGGED);
    const vp = await viewport();
    assert(Object.keys(e0).length > 0, `no edges attached to ${DRAGGED}`);
    // Mid-drag (before the drop) the node and its edges have already moved.
    let mid = null;
    let eMid = {};
    await dragNode(DRAGGED, 140, 90, {
      hold: async () => {
        mid = await nodePos(DRAGGED);
        eMid = await edgePaths(DRAGGED);
      },
    });
    manual = await nodePos(DRAGGED);
    const e1 = await edgePaths(DRAGGED);
    assert(!near(mid, auto0, 2) && Object.keys(eMid).some((k) => eMid[k] !== e0[k]), 'node or edges did not move during the drag');
    const want = { x: auto0.x + (140 - LEAD.x) / vp.zoom, y: auto0.y + (90 - LEAD.y) / vp.zoom };
    assert(near(manual, want, 1.5), `dropped at ${fmt(manual)}, expected ${fmt(want)} at zoom ${vp.zoom}`);
    const followed = Object.keys(e0).filter((k) => e1[k] && e1[k] !== e0[k]).length;
    assert(followed === Object.keys(e0).length, `${followed}/${Object.keys(e0).length} edges followed`);
    await page.waitForTimeout(300);
    const stored = await storedLayout('shop');
    const m = stored['f:feature:Identity']?.manual?.[DRAGGED];
    assert(m && near(m, manual, 1), `stored ${JSON.stringify(m)}`);
    assert((await page.locator('.cg-viewlabel__manual').count()) === 1, 'manual layout label missing');
    assert(!(await page.getByTestId('reset-layout').isDisabled()), 'Reset manual layout disabled after a drag');
    const ov = await overlaps();
    await shot('manual-layout');
    return `${DRAGGED} ${fmt(auto0)} → ${fmt(manual)}; ${followed} attached edge paths updated during and after the drag; saved under codegraph.layout.v1:shop / f:feature:Identity${ov.bad.length ? `; overlaps by choice: ${ov.bad.length}` : ''}`;
  });
  await check('Manual position survives selection, popover, Explorer/Builder, a chat answer, navigation and reload', async () => {
    assert(manual, 'no manual position from the previous check');
    const steps = [];
    const same = async (what) => {
      const p = await nodePos(DRAGGED);
      assert(near(p, manual), `${what} moved it to ${fmt(p)}`);
      steps.push(what);
    };
    const vp0 = await viewport();
    const other = (await page.locator('.react-flow__node-cgNode').evaluateAll((els) => els.map((e) => e.getAttribute('data-id')))).find((id) => id !== DRAGGED);
    await node(other).click();
    await waitFor((s) => s.selection.nodeId === other, 'other node selected');
    await same('selecting another node');
    await q(DRAGGED).click();
    await page.getByTestId('conflict-popover').waitFor();
    await same('opening its popover');
    await page.keyboard.press('Escape');
    await page.getByTestId('intent-build').click();
    await page.getByTestId('intent-explore').click();
    await same('switching Explorer/Builder');
    await page.evaluate(() => window.__cg.getState().setContext('module:src/cart/cart.ts'));
    await page.getByTestId('prompt-input').fill('Why is Cart potentially affected?');
    await page.getByTestId('prompt-input').press('Enter');
    await page.getByTestId('explorer-answer').waitFor({ timeout: 10000 });
    await same('a chat answer');
    const vp1 = await viewport();
    assert(vp1.raw === vp0.raw, `camera moved without a request: ${vp0.raw} → ${vp1.raw}`);
    await page.evaluate(() => window.__cg.getState().goTo('feature:Checkout'));
    await waitFor((s) => s.scope.level === 'feature' && s.scope.featureId === 'feature:Checkout', 'Checkout');
    await page.evaluate(() => window.__cg.getState().goTo('feature:Identity'));
    await waitFor((s) => s.scope.level === 'feature' && s.scope.featureId === 'feature:Identity', 'Identity again');
    await page.waitForTimeout(300);
    await same('leaving and returning to the view');
    await page.reload({ waitUntil: 'domcontentloaded' });
    await page.waitForFunction(() => !!window.__cg);
    await page.getByTestId('try-sample').click();
    await waitFor((s) => s.revision === 'r1', 'r1 after reload');
    await page.evaluate(() => window.__cg.getState().goTo('feature:Identity'));
    await waitFor((s) => s.scope.level === 'feature' && s.scope.featureId === 'feature:Identity', 'Identity after reload');
    await page.waitForTimeout(300);
    await same('a page reload');
    return `${fmt(manual)} kept after ${steps.join(', ')}; camera unchanged by selection, popover, mode switch and chat`;
  });
  await check('Pane drag pans the camera and moves no node', async () => {
    const before = await allPos();
    const vp0 = await viewport();
    const pt = await emptyPanePoint();
    await page.mouse.move(pt.x, pt.y);
    await page.mouse.down();
    for (let i = 1; i <= 8; i++) await page.mouse.move(pt.x + 15 * i, pt.y + 8 * i);
    await page.mouse.up();
    await page.waitForTimeout(250);
    const vp1 = await viewport();
    const after = await allPos();
    assert(Math.abs(vp1.x - vp0.x - 120) < 2 && Math.abs(vp1.y - vp0.y - 64) < 2, `viewport ${vp0.raw} → ${vp1.raw}`);
    const moved = Object.keys(before).filter((id) => !near(before[id], after[id]));
    assert(!moved.length, `nodes moved: ${moved.join(', ')}`);
    return `viewport panned by (120, 64); ${Object.keys(before).length} node positions unchanged`;
  });
  await check('Reset manual layout and Auto-arrange happen only on request', async () => {
    await page.getByTestId('reset-layout').click();
    await page.waitForTimeout(300);
    const back = await nodePos(DRAGGED);
    assert(near(back, auto0), `reset returned it to ${fmt(back)}, automatic position was ${fmt(auto0)}`);
    assert(await page.getByTestId('reset-layout').isDisabled(), 'Reset still enabled with no manual positions');
    await dragNode(DRAGGED, -120, 140);
    const moved = await nodePos(DRAGGED);
    assert(!near(moved, auto0, 4), 'second drag did not move the node');
    await page.getByTestId('auto-arrange').click();
    await page.waitForTimeout(500);
    const arranged = await nodePos(DRAGGED);
    assert(!near(arranged, moved, 4), 'Auto-arrange kept the manual position');
    assert(await page.getByTestId('reset-layout').isDisabled(), 'manual positions left after Auto-arrange');
    const ov = await overlaps();
    assert(!ov.bad.length, `overlap after Auto-arrange: ${ov.bad.join('; ')}`);
    const stored = await storedLayout('shop');
    assert(!Object.keys(stored['f:feature:Identity']?.manual ?? {}).length, 'manual positions still stored');
    return `Reset → ${fmt(back)} (the automatic position); drag → ${fmt(moved)}; Auto-arrange → ${fmt(arranged)} with no overlap among ${ov.n} nodes`;
  });
  await check('Composer: Enter sends, Shift+Enter adds a line, context chip and mode shown', async () => {
    const input = page.getByTestId('prompt-input');
    await input.fill('line one');
    await input.press('Shift+Enter');
    await page.keyboard.type('line two');
    const v = await input.inputValue();
    assert(v === 'line one\nline two', JSON.stringify(v));
    const before = (await state()).messages.length;
    await input.press('Enter');
    await waitFor((s) => s.messages.length > before, 'message sent');
    assert((await input.inputValue()) === '', 'input not cleared after sending');
    const hint = (await page.getByTestId('prompt-hint').textContent()).trim();
    await page.getByTestId('chat-context').waitFor();
    return `multi-line draft kept, Enter sent it; mode line "${hint}"`;
  });
  await check('Stop, New conversation, Zoom, Fit and dragging the parent frame by its header', async () => {
    const input = page.getByTestId('prompt-input');
    // The previous check's question is still being answered (or failing); wait until the composer is idle.
    await page.getByTestId('send-prompt').waitFor({ timeout: 10000 });
    await input.fill('What does this feature do?');
    await input.press('Enter');
    await page.getByTestId('stop-prompt').click();
    await page.locator('.cg-reply.is-error', { hasText: 'Stopped' }).waitFor({ timeout: 5000 });
    await page.getByTestId('send-prompt').waitFor();
    await page.getByTestId('new-conversation').click();
    assert((await state()).messages.length === 0, 'New conversation kept the messages');
    const z0 = (await viewport()).zoom;
    await page.getByTestId('zoom-in').click();
    await page.waitForTimeout(350);
    const z1 = (await viewport()).zoom;
    await page.getByTestId('zoom-out').click();
    await page.getByTestId('zoom-out').click();
    await page.waitForTimeout(350);
    const z2 = (await viewport()).zoom;
    assert(z1 > z0 && z2 < z1, `zoom ${z0} → in ${z1} → out ${z2}`);
    const pt = await emptyPanePoint();
    await page.mouse.move(pt.x, pt.y);
    await page.mouse.down();
    for (let i = 1; i <= 8; i++) await page.mouse.move(pt.x - 90 * i, pt.y - 50 * i);
    await page.mouse.up();
    await page.getByTestId('fit-view').click();
    await page.waitForTimeout(450);
    const outside = await page.evaluate(() => {
      const c = document.querySelector('.cg-canvas').getBoundingClientRect();
      return [...document.querySelectorAll('.react-flow__node')].filter((e) => {
        const r = e.getBoundingClientRect();
        return r.left < c.left || r.right > c.right || r.top < c.top || r.bottom > c.bottom;
      }).length;
    });
    assert(outside === 0, `${outside} nodes outside the view after Fit`);
    const vp = await viewport();
    const before = await allPos();
    const head = await page.locator('.react-flow__node.cg-rf-frame .cg-frame__head').boundingBox();
    const hx = head.x + head.width - 40;
    const hy = head.y + head.height / 2;
    await page.mouse.move(hx, hy);
    await page.mouse.down();
    await page.mouse.move(hx + 3, hy + 2);
    await page.mouse.move(hx + LEAD.x, hy + LEAD.y);
    for (let i = 1; i <= 10; i++) await page.mouse.move(hx + LEAD.x + 7.4 * i, hy + LEAD.y + 4.6 * i);
    await page.mouse.up();
    await page.waitForTimeout(350);
    const after = await allPos();
    const d = { x: 74 / vp.zoom, y: 46 / vp.zoom };
    const wrong = Object.keys(before).filter((id) => !near(after[id], { x: before[id].x + d.x, y: before[id].y + d.y }, 1.5));
    assert(!wrong.length, `members not moved with the frame: ${wrong.map((id) => `${id} ${fmt(before[id])} → ${fmt(after[id])}`).join('; ')}`);
    await page.waitForTimeout(250);
    const stored = (await storedLayout('shop'))['f:feature:Identity']?.manual ?? {};
    assert(Object.keys(before).every((id) => stored[id]), 'frame drag not persisted for every member');
    return `Stop ends the request ("Stopped."), New conversation clears the thread; zoom ${z0.toFixed(2)} → ${z1.toFixed(2)} → ${z2.toFixed(2)}; Fit brings all nodes back; dragging the Identity frame header moved its ${Object.keys(before).length} members together and saved them`;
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
    await page.getByTestId('interaction-mode').selectOption('guided');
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
  await check('Flow tab: inputs, outputs and a simulation for a module, a function and a line', async () => {
    const sel = (id) => page.evaluate((i) => window.__cg.getState().selectNode(i), id);
    const scope = () => page.getByTestId('flow-view').getAttribute('data-scope');
    await sel('module:src/auth/auth.ts');
    await page.getByTestId('stage-flow').click();
    await page.getByTestId('flow-view').waitFor();
    assert((await scope()) === 'module', 'module scope');
    const units = await page.getByTestId('flow-unit').count();
    assert(units >= 2, `units ${units}`);
    await page.getByTestId('flow-interface').waitFor();
    const rows = await page.getByTestId('flow-row').count();
    assert(rows >= 1, 'no input or output rows');
    await page.getByTestId('flow-simulate').click();
    await page.getByTestId('sim-now').waitFor();
    await page.getByTestId('sim-pause').click();
    const count = (await page.getByTestId('sim-count').textContent()).trim();
    assert(!count.startsWith('0 /'), `count ${count}`);
    await page.getByTestId('sim-step').click();
    assert((await page.getByTestId('flow-checks').locator('li').count()) >= 2, 'contract checks missing');
    await shot('flow-module');
    await sel('fn:src/auth/auth.ts#requireUser');
    await page.waitForFunction(() => document.querySelector('[data-testid=flow-view]')?.getAttribute('data-scope') === 'function');
    await page.getByTestId('flow-lines').click();
    assert((await page.locator('[data-testid=flow-unit][data-id^="stmt:"]').count()) >= 1, 'no code lines when Code lines is on');
    await sel('stmt:src/auth/auth.ts#requireUser/0');
    await page.waitForFunction(() => document.querySelector('[data-testid=flow-view]')?.getAttribute('data-scope') === 'statement');
    await page.getByTestId('flow-view').getByTestId('stage-map').click();
    assert((await page.getByTestId('flow-view').count()) === 0, 'flow still showing on the map');
    return `module: ${units} components, ${rows} rows, simulation at ${count}; function, code lines and line scopes follow the selection; Map restores`;
  });

  await check('Security overlay on a project without routes: says so, and the Security tab lists nothing', async () => {
    await page.getByTestId('security-overlay').click();
    const legend = await page.getByTestId('security-legend').innerText();
    assert(/No routes, listeners, jobs or transactions/.test(legend), legend);
    await page.getByTestId('tab-security').click();
    await page.getByTestId('security-panel').waitFor();
    assert((await page.getByTestId('security-row').count()) === 0, 'rows on a project without entry points');
    await page.getByTestId('security-overlay').click();
    assert((await page.getByTestId('security-legend').count()) === 0, 'legend stayed after the overlay was turned off');
    return 'legend states that no entry points exist; Security tab empty; toggling off removes the legend';
  });

  await check('Workflow tab: inputs with sources, a flowchart with decisions, outputs with destinations, and a run that stops at the error', async () => {
    const sel = (id) => page.evaluate((i) => window.__cg.getState().selectNode(i), id);
    const attr = (a) => page.getByTestId('workflow-view').getAttribute(a);
    await sel('fn:src/auth/auth.ts#requireUser');
    await page.getByTestId('stage-switch').first().getByTestId('stage-workflow').click();
    await page.getByTestId('workflow-view').waitFor();
    assert((await attr('data-scope')) === 'function' && (await attr('data-level')) === 'function', 'function scope, Function level');
    const decisions = await page.locator('[data-testid=wf-node][data-shape=decision]').count();
    assert(decisions === 2, `decisions ${decisions}`);
    const inputs = await page.getByTestId('wf-input').count();
    const outputs = await page.getByTestId('wf-output').count();
    assert(inputs === 2, `inputs ${inputs}`);
    assert(outputs >= 3, `outputs ${outputs}`);
    assert((await page.getByTestId('wf-source').count()) >= 1, 'no input sources drawn');
    assert((await page.getByTestId('wf-destination').count()) >= 1, 'no output destinations drawn');
    assert((await page.getByTestId('wf-io-row').count()) === inputs + outputs, 'side panel does not list every input and output');
    await page.getByTestId('wf-simulate').click();
    await page.getByTestId('wf-sim-pause').click();
    let stopped = '';
    for (let k = 0; k < 12; k++) {
      const now = await page.getByTestId('wf-sim-now').innerText();
      if (/cannot go on/.test(now)) {
        stopped = now;
        break;
      }
      await page.getByTestId('wf-sim-step').click();
    }
    assert(/verifySession/.test(stopped), 'the run does not stop at the line with the error');
    const result = await page.getByTestId('wf-result').innerText();
    assert(/stops at/.test(result) && /never produced/.test(result), `result: ${result}`);
    await shot('workflow-function');
    await page.getByTestId('wf-level-line').click();
    await page.waitForFunction(() => document.querySelector('[data-testid=workflow-view]')?.getAttribute('data-level') === 'line');
    assert((await page.getByTestId('wf-node').count()) >= 9, 'Line level draws every line');
    await page.getByTestId('wf-level-function').click();
    await page.getByTestId('wf-open-call').first().click();
    await page.waitForFunction(() => [...document.querySelectorAll('.cg-wfn.is-inner')].length > 0);
    await sel('module:src/auth/auth.ts');
    await page.waitForFunction(() => document.querySelector('[data-testid=workflow-view]')?.getAttribute('data-scope') === 'module');
    assert((await page.locator('[data-testid=wf-node][data-shape=subroutine]').count()) >= 2, 'module process shows its functions');
    assert((await page.getByTestId('wf-input').count()) >= 1, 'module takes no input');
    await page.getByTestId('workflow-view').getByTestId('stage-map').click();
    assert((await page.getByTestId('workflow-view').count()) === 0, 'workflow still showing on the map');
    return `requireUser: ${decisions} decisions, ${inputs} inputs, ${outputs} outputs; run stops at line 46; Line level, a call opened in place, module process; Map restores`;
  });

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

// Settings: AI keys are tested, saved, rotated and removed from the UI. This mode starts a stand-in for the
// Gemini API on --fake-port (default 8799); start the backend against it with no key of its own:
//   AI_BASE_URL=http://127.0.0.1:8799/v1beta AI_API_KEY= DATA_DIR=<scratch> npm run demo
async function runSettings() {
  const http = await import('node:http');
  const GOOD = ['e2e-good-key-1234', 'e2e-good-key-5678'];
  const fakePort = Number(args['fake-port'] ?? 8799);
  const fake = http.createServer((req, res) => {
    const key = String(req.headers['x-goog-api-key'] ?? '');
    res.writeHead(GOOD.includes(key) ? 200 : 400, { 'content-type': 'application/json' });
    res.end(JSON.stringify(GOOD.includes(key) ? { name: 'models/x' } : { error: { message: 'API key not valid. Please pass a valid API key.' } }));
  });
  await new Promise((r) => fake.listen(fakePort, '127.0.0.1', r));
  const keyInDom = () => page.evaluate((keys) => keys.some((k) => document.body.innerHTML.includes(k)), GOOD);
  const status = () => page.getByTestId('settings-key-status').textContent();
  try {
    const before = await (await fetch(`${API}/api/v1/settings/ai`)).json();
    assert(!before.key.configured, `the backend for this mode must start without a key (found one from ${before.key.source})`);
    await newPage('source=live');
    await check('Settings opens from the entry screen and shows that no key is set', async () => {
      await page.getByTestId('live-status').waitFor({ timeout: 10000 });
      await page.getByTestId('status-add-key').click();
      await page.getByTestId('settings').waitFor();
      await page.waitForFunction(() => document.querySelector('[data-testid="settings-key-status"]'));
      const t = await status();
      assert(t.includes('No key'), t);
      return t.trim();
    });
    await check('A rejected key is not saved', async () => {
      await page.getByTestId('settings-key-input').fill('wrong-key-0000');
      await page.getByTestId('settings-save-key').click();
      await page.getByTestId('settings-result').waitFor();
      const msg = await page.getByTestId('settings-result').textContent();
      assert(/rejected/i.test(msg) && /Nothing was saved/.test(msg), msg);
      assert((await status()).includes('No key'), 'status changed');
      assert((await page.getByTestId('settings-key-input').inputValue()) === 'wrong-key-0000', 'typed key should stay for correction');
      return msg.trim();
    });
    await check('A valid key is tested and saved; only its last four characters are shown', async () => {
      await page.getByTestId('settings-key-input').fill(GOOD[0]);
      await page.getByTestId('settings-save-key').click();
      await page.waitForFunction(() => document.querySelector('[data-testid="settings-key-status"]')?.textContent?.includes('AI live'));
      const t = await status();
      assert(t.includes('Key ending 1234'), t);
      assert((await page.getByTestId('settings-key-input').inputValue()) === '', 'input not cleared');
      assert(!(await keyInDom()), 'the key is in the page');
      const terminal = await page.evaluate(() => window.__cg.getState().terminal.map((l) => `${l.route} ${l.summary ?? ''}`).join('\n'));
      assert(!GOOD.some((k) => terminal.includes(k)), 'the key is in the request log');
      const live = await page.evaluate(() => window.__cg.getState().connection.health?.ai.liveConfigured);
      assert(live === true, 'health not refreshed');
      return t.trim();
    });
    await check('Rotating the key from the workspace takes effect without a restart', async () => {
      await page.getByTestId('settings-close').click();
      await page.getByTestId('try-sample').click();
      await waitFor((x) => x.projectId === 'shop', 'shop');
      await page.getByTestId('nav-settings').click();
      await page.waitForFunction(() => document.querySelector('[data-testid="settings-key-status"]')?.textContent?.includes('1234'));
      await page.getByTestId('settings-key-input').fill(GOOD[1]);
      await page.getByTestId('settings-save-key').click();
      await page.waitForFunction(() => document.querySelector('[data-testid="settings-key-status"]')?.textContent?.includes('5678'));
      const api = await (await fetch(`${API}/api/v1/settings/ai`)).json();
      assert(api.key.hint === '…5678' && api.key.source === 'settings', JSON.stringify(api.key));
      const ai = await page.evaluate(() => window.__cg.getState().snapshot.ai);
      assert(ai.liveConfigured === true, JSON.stringify(ai));
      return `service now uses …5678; open snapshot reports live AI`;
    });
    await check('An unreachable provider offers Save without testing', async () => {
      await new Promise((r) => fake.close(r));
      await page.getByTestId('settings-key-input').fill(GOOD[0]);
      await page.getByTestId('settings-save-key').click();
      await page.getByTestId('settings-save-untested').waitFor({ timeout: 20000 });
      assert((await status()).includes('5678'), 'key replaced although untested');
      await page.getByTestId('settings-save-untested').click();
      await page.waitForFunction(() => document.querySelector('[data-testid="settings-key-status"]')?.textContent?.includes('1234'));
      return (await page.getByTestId('settings-result').textContent()).trim();
    });
    await check('Removing the saved key turns live AI off; Escape closes Settings', async () => {
      await page.getByTestId('settings-remove-key').click();
      await page.getByTestId('settings-remove-confirm').click();
      await page.waitForFunction(() => document.querySelector('[data-testid="settings-key-status"]')?.textContent?.includes('No key'));
      const ai = await page.evaluate(() => window.__cg.getState().snapshot.ai);
      assert(ai.liveConfigured === false, JSON.stringify(ai));
      await page.keyboard.press('Escape');
      await page.getByTestId('settings').waitFor({ state: 'detached' });
      const open = await page.evaluate(() => window.__cg.getState().settingsOpen);
      assert(open === false, 'still open');
      return 'saved key removed; snapshot AI off; drawer closed with Escape';
    });
  } finally {
    fake.close();
  }
}

async function runLive() {
  const scratch = args.scratch;
  assert(scratch, '--scratch is required');
  let importedId = null;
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
    const s = await waitFor((x) => x.screen === 'workspace' && x.projectId, 'imported', 300000);
    importedId = s.projectId;
    // notes-cli declares chalk: the backend installs it, so the package is no longer a coverage gap.
    // Offline, the install fails and the snapshot says so; either way it is reported, never silent.
    const installed = ['installed', 'cached'].includes(s.dependencies?.status);
    assert(installed ? s.coverage.status === 'complete' : s.coverage.status === 'partial' && s.coverage.reasons.some((r) => r.includes('could not be installed')), `dependencies ${JSON.stringify(s.dependencies)}, coverage ${s.coverage.status}`);
    await page.evaluate(() => window.__cg.getState().goTo('module:src/notes/addNote.ts'));
    await waitFor((x) => x.scope.level === 'module', 'module');
    await node('fn:src/notes/addNote.ts#addNote').dblclick();
    await waitFor((x) => x.scope.level === 'function', 'function');
    const stmt = s.diags.find((d) => d.rule === 'unresolved-reference').nodeId;
    assert((await q(stmt).getAttribute('data-kind')) === 'direct', 'statement ?');
    await node(stmt).click();
    const t = await waitFor((x) => x.sourceView?.range?.startLine === 6, 'line 6');
    return `${s.projectId}: ? on feature → module → function → statement; ${t.sourceView.path}:6 highlighted; npm packages ${s.dependencies?.status} (${s.dependencies?.roots.reduce((n, r) => n + r.packages, 0) ?? 0} package(s)), coverage ${s.coverage.status}`;
  });
  await check('Analyze folder after a fix clears the ? (live)', async () => {
    const before = await state();
    await fs.writeFile(addFile, addSrc.replace('persistNote(trimmed)', 'saveNote(trimmed)'));
    await page.getByTestId('folder-input').setInputFiles(scratch);
    const s = await waitFor((x) => x.revision !== before.revision, 'new revision', 30000);
    assert(!s.diags.some((d) => d.rule === 'unresolved-reference'), 'finding still present');
    assert(!Object.keys(s.conflict).length, `? left: ${Object.keys(s.conflict).join(', ')}`);
    assert(s.notices.some((n) => n.startsWith('Issue cleared')), JSON.stringify(s.notices));
    return `${before.revision} → ${s.revision}; no ? left; notice shown`;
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

  await newPage('source=live');
  await check('Remove the imported folder from the entry screen (live): confirm, failure keeps it, folder untouched', async () => {
    assert(importedId, 'nothing was imported');
    const row = page.locator(`[data-testid="recent-project"][data-project="${importedId}"]`);
    await row.waitFor({ timeout: 10000 });
    assert((await page.locator('[data-testid="recent-project"][data-project="shop"] [data-testid="remove-project"]').count()) === 0, 'the sample offers a remove button');
    const key = `codegraph.layout.v1:${importedId}`;
    await page.evaluate((k) => localStorage.setItem(k, JSON.stringify({ app: { auto: { 'feature:x': { x: 1, y: 2 } }, manual: {} } })), key);
    const focused = () =>
      page.evaluate(() => {
        const a = document.activeElement;
        return a ? `${a.getAttribute('data-testid') ?? a.className}|${a.closest('[data-project]')?.getAttribute('data-project') ?? ''}` : '';
      });

    // Escape closes the confirmation and puts focus back on the trash button.
    await row.getByTestId('remove-project').click();
    await row.getByTestId('confirm-remove').waitFor();
    await page.waitForFunction(() => document.activeElement?.getAttribute('data-testid') === 'cancel-remove', null, { timeout: 3000 });
    await page.keyboard.press('Escape');
    await row.getByTestId('confirm-remove').waitFor({ state: 'detached' });
    assert((await focused()) === `remove-project|${importedId}`, `focus after Escape: ${await focused()}`);

    // A failed removal keeps the project and shows the service's reason.
    const url = `${API}/api/v1/projects/${importedId}`;
    await page.route(url, (route) =>
      route.request().method() === 'DELETE'
        ? route.fulfill({ status: 409, contentType: 'application/json', headers: { 'access-control-allow-origin': '*' }, body: JSON.stringify({ code: 'PROJECT_BUSY', message: 'CodeGraph could not remove it: EBUSY (simulated).', revision: null }) })
        : route.continue(),
    );
    await row.getByTestId('remove-project').click();
    await row.getByTestId('confirm-remove').click();
    const err = await row.getByTestId('remove-error').textContent({ timeout: 10000 });
    assert(err.includes('EBUSY'), err);
    assert((await (await fetch(`${API}/api/v1/projects`)).json()).projects.some((p) => p.projectId === importedId), 'gone from the service after a failed removal');
    await page.unroute(url);

    await row.getByTestId('confirm-remove').click();
    await row.waitFor({ state: 'detached', timeout: 15000 });
    const status = await page.getByTestId('remove-status').textContent();
    assert(status.includes('Removed') && status.includes('your folder was not changed'), status);
    const list = (await (await fetch(`${API}/api/v1/projects`)).json()).projects;
    assert(!list.some((p) => p.projectId === importedId), 'still listed by the service');
    assert((await fetch(`${API}/api/v1/projects/${importedId}/snapshot`)).status === 404, 'snapshot still served');
    assert((await page.evaluate((k) => localStorage.getItem(k), key)) === null, 'saved positions kept');
    await fs.access(path.join(scratch, 'src', 'notes', 'addNote.ts'));
    const focus = await focused();
    assert(focus.startsWith('cg-row|'), `focus after removal: ${focus}`);
    await shot('entry-after-remove');
    return `${importedId} kept after a simulated EBUSY, then removed; the service lists ${list.map((p) => p.projectId).join(', ')}; the scratch folder is untouched; focus on ${focus.split('|')[1]}`;
  });
}

/** A large, already analyzed repository on the running backend. Read-only: nothing is refreshed, built or applied. */
async function runReal() {
  const PID = args.project ?? 'p-9b18811b69';
  const list = await (await fetch(`${API}/api/v1/projects`)).json();
  const meta = list.projects.find((p) => p.projectId === PID);
  assert(meta, `${PID} is not imported on ${API}`);
  const snap = await (await fetch(`${API}/api/v1/projects/${PID}/snapshot`)).json();
  const ds = snap.diagnostics;
  const issues = ds.filter((d) => !d.coverageLimit);
  const notes = ds.filter((d) => d.coverageLimit);
  const issueFiles = new Set(issues.map((d) => d.span?.path ?? d.moduleId ?? 'project')).size;
  const noteRules = new Set(notes.map((d) => d.rule)).size;
  const features = snap.nodes.filter((n) => n.kind === 'feature');
  const light = () =>
    page.evaluate(() => {
      const s = window.__cg.getState();
      return { screen: s.screen, projectId: s.snapshot?.projectId ?? null, revision: s.snapshot?.revision ?? null, scope: s.scope, selection: s.selection };
    });
  const readable = async (what) => {
    await settle();
    const ov = await overlaps();
    const vp = await viewport();
    assert(!ov.bad.length, `${what}: ${ov.bad.length} overlapping pairs, e.g. ${ov.bad.slice(0, 3).join('; ')}`);
    assert(vp.zoom >= 0.6, `${what}: zoom ${vp.zoom}`);
    assert(ov.n <= 46, `${what}: ${ov.n} nodes on one level`);
    return { ...ov, zoom: vp.zoom };
  };

  await newPage('source=live');
  await check(`Open ${meta.displayName} (${PID}) from the recent list`, async () => {
    // Read-only look at the list first: every project shows its revision, and only imports offer Remove.
    const rows = page.getByTestId('recent-project');
    await rows.first().waitFor({ timeout: 15000 });
    const listed = await rows.evaluateAll((els) => els.map((li) => ({ id: li.getAttribute('data-project'), text: li.textContent ?? '', remove: !!li.querySelector('[data-testid="remove-project"]') })));
    assert(listed.length === list.projects.length, `${listed.length} rows for ${list.projects.length} projects`);
    for (const r of listed) {
      const p = list.projects.find((x) => x.projectId === r.id);
      assert(p && p.activeRevision && r.text.includes(p.activeRevision), `row ${r.id}: "${r.text}"`);
      assert(r.remove === (p.projectKind !== 'sample'), `row ${r.id}: remove button ${r.remove}`);
    }
    await page.locator(`[data-testid="recent-project"][data-project="${PID}"] .cg-row`).click({ timeout: 15000 });
    const t0 = Date.now();
    await waitFor((x) => x.projectId === PID && x.screen === 'workspace', 'workspace', 60000, light);
    await page.locator('.react-flow__node-cgNode').first().waitFor({ timeout: 30000 });
    const ms = Date.now() - t0;
    const r = await readable('application level');
    const feats = await page.locator('.cg-node--feature').count();
    assert(feats === features.length, `${feats} feature nodes for ${features.length} features`);
    const build = (await page.getByTestId('build-status-pill').textContent()).trim();
    await page.getByTestId('coverage-status').waitFor();
    await shot('application');
    return `${listed.length} projects listed with their revisions, Remove on the ${listed.filter((r) => r.remove).length} imports only; ${snap.nodes.filter((n) => n.kind === 'module').length} modules, ${ds.length} diagnostics; ${feats} features rendered in ${ms} ms; zoom ${r.zoom}; no overlap; header shows "${build}" and "Coverage partial"`;
  });
  await check('Diagnostics popover on the real graph: counts match its markers', async () => {
    const r = await diagnosticsLegend();
    assert(r.foot.includes(`${issues.filter((d) => d.severity === 'error').length} errors`) && r.foot.includes(`${notes.length} coverage notes`), r.foot);
    return `${r.rows.map((x) => `${x.id} ${x.n}`).join(', ')}; ${r.foot}`;
  });
  let big = null;
  await check('Largest feature: grouped into real folders, readable, no overlap', async () => {
    const f = features.map((x) => ({ id: x.id, n: snap.nodes.filter((m) => m.kind === 'module' && m.parentId === x.id).length })).sort((a, b) => b.n - a.n)[0];
    await node(f.id).dblclick();
    await waitFor((x) => x.scope.level === 'feature' && x.scope.featureId === f.id, f.id, 15000, light);
    const r = await readable(f.id);
    const folders = await page.locator('.react-flow__node-cgNode .cg-node--folder').evaluateAll((els) => els.map((e) => ({ id: e.closest('.react-flow__node').getAttribute('data-id'), n: parseInt(e.querySelector('.cg-node__meta')?.textContent ?? '0', 10) })));
    assert(folders.length >= 2, `${folders.length} folder groups for ${f.n} modules`);
    big = folders.sort((a, b) => b.n - a.n)[0];
    await shot('feature-folders');
    return `${f.id}: ${f.n} modules shown as ${r.n} components (${folders.length} folders: ${folders.map((x) => x.n).join(', ')} modules); zoom ${r.zoom}`;
  });
  await check('Drag on the real graph: persisted per project and view, kept across navigation', async () => {
    assert(big, 'no folder from the previous check');
    const before = await nodePos(big.id);
    const spot = await freeOffset(big.id);
    await dragNode(big.id, spot.dx, spot.dy);
    const after = await nodePos(big.id);
    assert(!near(before, after, 4), 'folder did not move');
    await page.waitForTimeout(300);
    const s = await light();
    const stored = await storedLayout(PID);
    const key = `f:${s.scope.featureId}`;
    assert(stored[key]?.manual?.[big.id], `no manual entry under ${key}`);
    await page.evaluate(() => window.__cg.getState().back());
    await waitFor((x) => x.scope.level === 'application', 'application', 15000, light);
    await page.evaluate((id) => window.__cg.getState().goTo(id), s.scope.featureId);
    await waitFor((x) => x.scope.level === 'feature' && !x.scope.folder, 'feature again', 15000, light);
    await page.waitForTimeout(300);
    assert(near(await nodePos(big.id), after), 'position lost after navigating away and back');
    return `${big.id.split(':').pop()} ${fmt(before)} → ${fmt(after)}; stored under codegraph.layout.v1:${PID} / ${key}; kept after leaving the view`;
  });
  await check('Folder level: progressive disclosure keeps existing positions', async () => {
    await node(big.id).dblclick();
    await waitFor((x) => x.scope.level === 'feature' && !!x.scope.folder, 'folder level', 15000, light);
    const r = await readable('folder level');
    const crumbs = await crumbText();
    const more = page.getByTestId('show-more');
    let note = 'all modules fit';
    if (await more.count()) {
      const hidden = parseInt(await page.locator('.cg-node--more .cg-node__meta').first().textContent(), 10);
      const before = await allPos();
      await more.first().click();
      await page.waitForTimeout(500);
      const after = await allPos();
      const want = Object.keys(before).length - 1 + Math.min(24, hidden) + (hidden > 24 ? 1 : 0);
      assert(Object.keys(after).length === want, `one Show more click: ${Object.keys(before).length} → ${Object.keys(after).length} components, expected ${want}`);
      const moved = Object.keys(before).filter((id) => after[id] && !near(before[id], after[id]));
      assert(!moved.length, `revealing more moved ${moved.join(', ')}`);
      const ov = await overlaps();
      assert(!ov.bad.length, `overlap after Show more: ${ov.bad.slice(0, 3).join('; ')}`);
      note = `Show more: ${Object.keys(before).length} → ${Object.keys(after).length} components, none of the existing ones moved, no overlap`;
    }
    await shot('folder');
    return `"${crumbs}": ${r.n} components at zoom ${r.zoom}; ${note}`;
  });
  await check('Dependencies mode adds outside callers and callees without overlap', async () => {
    const mod = issues.reduce((acc, d) => acc.set(d.moduleId, (acc.get(d.moduleId) ?? 0) + 1), new Map());
    const target = [...mod.entries()].sort((a, b) => b[1] - a[1])[0][0];
    await page.evaluate((id) => window.__cg.getState().goTo(id), target);
    await waitFor((x) => x.scope.level === 'module' && x.scope.moduleId === target, target, 15000, light);
    const r0 = await readable(`${target} (architecture)`);
    await page.getByTestId('edges-dependencies').click();
    await page.waitForTimeout(700);
    const ext = await page.locator('.cg-node.is-external').count();
    const ov = await overlaps();
    assert(!ov.bad.length, `overlap in Dependencies mode: ${ov.bad.slice(0, 3).join('; ')}`);
    const vp = await viewport();
    const off = await page.evaluate(() => {
      const c = document.querySelector('.cg-canvas').getBoundingClientRect();
      return [...document.querySelectorAll('.react-flow__node-cgNode')].filter((e) => {
        const r = e.getBoundingClientRect();
        return r.left < c.left || r.right > c.right || r.top < c.top || r.bottom > c.bottom;
      }).length;
    });
    assert(off === 0 || vp.zoom <= 0.63, `${off} nodes left off screen at zoom ${vp.zoom}`);
    await shot('dependencies');
    await page.getByTestId('edges-architecture').click();
    await page.waitForTimeout(300);
    assert((await page.locator('.cg-node.is-external').count()) === 0, 'outside nodes stayed in Architecture mode');
    return `${target}: ${r0.n} functions; Dependencies adds ${ext} outside callers/callees, brought into view (zoom ${vp.zoom.toFixed(2)}); back to Architecture removes them`;
  });
  await check('Problems: thousands of findings grouped, counts preserved', async () => {
    await page.getByTestId('tab-problems').click();
    await page.getByTestId('problems').waitFor();
    const badge = (await page.getByTestId('tab-problems').textContent()).trim();
    assert(badge.includes(String(issues.length)) && badge.includes(`+${notes.length}`), badge);
    const sum = (await page.getByTestId('problems-summary').textContent()).trim();
    let groups = await page.getByTestId('problem-group').count();
    assert(groups === issueFiles, `${groups} file groups for ${issueFiles} files`);
    assert((await page.getByTestId('problem-row').count()) === 0, 'large result set should start collapsed');
    await page.getByTestId('problem-group').first().click();
    const firstRows = await page.getByTestId('problem-row').count();
    assert(firstRows > 0 && firstRows <= 50, `first group shows ${firstRows} rows`);
    await page.getByTestId('problems-coverage').click();
    groups = await page.getByTestId('problem-group').count();
    assert(groups === noteRules, `${groups} rule groups for ${noteRules} rules`);
    const counted = await page.locator('.cg-probs__counts .is-note').evaluateAll((els) => els.reduce((n, e) => n + parseInt(e.textContent.replace(/\D/g, ''), 10), 0));
    assert(counted === notes.length, `coverage groups add up to ${counted}, backend reports ${notes.length}`);
    await page.getByTestId('problems-issues').click();
    await shot('problems');
    await page.getByTestId('tab-output').click();
    const out = await page.getByTestId('output').textContent();
    assert(out.includes(`Showing the first 200 of ${ds.length} compiler lines`), 'Output not capped');
    return `tab "${badge}"; "${sum}"; ${issueFiles} file groups (collapsed, first opens ${firstRows} rows); coverage notes in ${noteRules} rule groups adding up to ${counted}; Output shows 200 of ${ds.length} lines with Show all`;
  });
}

async function runSecurity() {
  const PID = args.project;
  assert(PID, '--project is required');
  const snap = await (await fetch(`${API}/api/v1/projects/${PID}/snapshot`)).json();
  const isEntry = (n) => (n.kind === 'function' && (n.detail?.route || ['message-listener', 'scheduled', 'event-listener', 'task', 'job'].includes(n.detail?.role))) || (n.kind === 'module' && n.detail?.role === 'cics-program');
  const entries = snap.nodes.filter(isEntry);
  const routes = entries.filter((n) => n.detail?.route);
  const byModule = new Map();
  for (const r of routes) byModule.set(r.parentId, [...(byModule.get(r.parentId) ?? []), r]);
  const [modId, modRoutes] = [...byModule.entries()].sort((a, b) => b[1].length - a[1].length)[0] ?? [null, []];
  const masked = snap.files.some((f) => /[:=]\s*["'`]?\*{8}(?!\*)/.test(f.content));
  const linked = routes.find((r) => (snap.links ?? []).some((l) => l.kind === 'http' && l.toId === r.id));

  await newPage('source=live');
  await page.evaluate((p) => window.__cg.getState().openProject(p), PID);
  await page.waitForFunction(() => window.__cg.getState().snapshot?.nodes?.length > 0, null, { timeout: 60000 });
  await check(`Security overlay on ${snap.displayName}: legend counts add up to every entry point`, async () => {
    await page.getByTestId('security-overlay').click();
    const legend = await page.getByTestId('security-legend').innerText();
    const sum = [...legend.matchAll(/·\s*(\d+)/g)].reduce((a, m) => a + Number(m[1]), 0);
    assert(sum === entries.length, `legend adds up to ${sum}, the snapshot has ${entries.length} entry points: ${legend}`);
    assert((await page.getByTestId('access-rollup').count()) >= 1, 'no rollup on the application level');
    return `${entries.length} entry points: ${legend.replace(/\s+/g, ' ')}`;
  });
  if (modId)
    await check('Each route on a module carries its access badge', async () => {
      await page.evaluate((m) => window.__cg.getState().goTo(m), modId);
      await page.waitForTimeout(1200);
      const states = await page.locator('.cg-node [data-testid=access-badge]').evaluateAll((els) => els.map((e) => e.getAttribute('data-state')));
      assert(states.length === modRoutes.length, `${states.length} badges for ${modRoutes.length} routes`);
      const none = modRoutes.filter((r) => !(r.detail.security ?? []).length).length;
      assert(states.filter((s) => s === 'none').length >= none, `${none} routes have no rule at all, ${states.filter((s) => s === 'none').length} badges say so`);
      await shot('security-module');
      return `${modId}: ${states.length} badges (${[...new Set(states)].join(', ')})`;
    });
  await check('Security tab lists every entry point, filters by state, and Explain asks the Explorer', async () => {
    await page.getByTestId('tab-security').click();
    await page.getByTestId('security-panel').waitFor();
    const rows = await page.getByTestId('security-row').count();
    assert(rows === Math.min(entries.length, 300), `${rows} rows for ${entries.length} entry points`);
    for (const f of ['none', 'review']) {
      const btn = page.getByTestId(`security-filter-${f}`);
      if (!(await btn.count())) continue;
      const n = Number((await btn.innerText()).match(/(\d+)\s*$/)?.[1]);
      await btn.click();
      const shown = await page.getByTestId('security-row').count();
      assert(shown === n, `filter ${f}: ${shown} rows for a count of ${n}`);
      if (f === 'review') assert((await page.getByTestId('security-review').count()) === n, 'a review row without its reason');
    }
    await page.getByTestId('security-filter-all').click();
    if (masked) assert((await page.getByTestId('security-secret').count()) >= 1, 'masked values are not listed');
    const before = await page.evaluate(() => window.__cg.getState().messages.length);
    await page.getByTestId('security-explain').first().click();
    await page.waitForFunction((b) => window.__cg.getState().messages.length > b, before);
    const q = await page.evaluate(() => window.__cg.getState().messages.find((m) => m.role === 'user' && /Who can call/.test(m.text ?? ''))?.text ?? '');
    assert(/Who can call/.test(q), 'Explain did not ask the Explorer');
    await shot('security-tab');
    return `${rows} rows; filters match their counts; masked values ${masked ? 'listed' : 'none in this project'}; Explain asked "${q.slice(0, 60)}…"`;
  });
  if (linked)
    await check('Flow and Workflow show the access state of a route called from another language', async () => {
      await page.evaluate(() => window.__cg.getState().setTerminal({ terminalOpen: false }));
      await page.evaluate((r) => window.__cg.getState().selectNode(r), linked.id);
      await page.evaluate(() => window.__cg.getState().setStageView('flow'));
      await page.getByTestId('flow-view').waitFor();
      assert((await page.locator('[data-testid=flow-view] [data-testid=access-badge]').count()) >= 1, 'no access badge in Flow');
      await page.evaluate(() => window.__cg.getState().setStageView('workflow'));
      await page.getByTestId('workflow-view').waitFor();
      assert((await page.locator('[data-testid=wf-input] [data-testid=access-badge]').count()) >= 1, 'no access badge on the HTTP input in Workflow');
      await page.evaluate(() => window.__cg.getState().setStageView('map'));
      return `${linked.detail.route}: badge in Flow and on the Workflow HTTP input`;
    });
  await check('Turning the overlay off removes every badge from the map', async () => {
    await page.getByTestId('security-overlay').click();
    await page.waitForTimeout(300);
    assert((await page.locator('.cg-node [data-testid=access-badge], .cg-node [data-testid=access-rollup]').count()) === 0, 'badges stayed on the map');
    assert((await page.getByTestId('security-legend').count()) === 0, 'legend stayed');
    return 'no badges, no legend';
  });
}

browser = await chromium.launch({ executablePath: findChrome(), headless: true });
try {
  if (MODE === 'example') await runExample();
  else if (MODE === 'offline') await runOffline();
  else if (MODE === 'live') await runLive();
  else if (MODE === 'settings') await runSettings();
  else if (MODE === 'real') await runReal();
  else if (MODE === 'security') await runSecurity();
} finally {
  await browser.close();
  await fs.writeFile(path.join(OUT, `results-${MODE}.json`), JSON.stringify(results, null, 2));
  const failed = results.filter((r) => !r.ok).length;
  console.log(`\n${MODE}: ${results.length - failed}/${results.length} passed`);
  process.exitCode = failed ? 1 : 0;
}
