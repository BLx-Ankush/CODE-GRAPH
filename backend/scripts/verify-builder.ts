import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import { config } from '../src/config.js';
import { projectDir } from '../src/project/projects.js';
import { fingerprint, readJson, writeJson } from '../src/util.js';
import { TWOFA_BRIEF, REPAIR_SESSION, REPAIR_LOCAL, DISCOUNT_BRIEF } from '../src/ai/seed.js';

export async function run(h: any) {
  const { step, ok, call, mod, edgeIds, SHOP, workingDir, breakSample } = h;
  const AUTH = 'module:src/auth/auth.ts';
  const snap = () => ok('GET', `${SHOP}/snapshot`);
  const history = async () => (await ok('GET', `${SHOP}/history`));
  const applies = async () => (await history()).entries.filter((e: any) => e.kind === 'apply').length;

  await step('Explorer answers a node question with citations into the same revision', async () => {
    const s = await snap();
    const a = await ok('POST', `${SHOP}/ask`, { revision: s.revision, nodeId: 'fn:src/payment/payment.ts#checkout', question: 'Where does Payment get the amount it charges?' });
    assert.equal(a.revision, s.revision);
    assert.ok(['live', 'recorded'].includes(a.origin));
    assert.ok(a.citations.length >= 1);
    const ids = new Set(s.nodes.map((n: any) => n.id));
    for (const c of a.citations) {
      assert.ok(ids.has(c.nodeId));
      assert.ok(c.span.startLine >= 1);
    }
    assert.ok(a.citations.some((c: any) => c.nodeId.startsWith('fn:src/cart/cart.ts')), 'cites Cart');
    const f = await ok('POST', `${SHOP}/feature-suggestions`, { revision: s.revision });
    for (const x of f.features) for (const m of x.moduleIds) assert.ok(ids.has(m));
    const st = await call('POST', `${SHOP}/ask`, { revision: 'r0', nodeId: 'app', question: 'what?' });
    assert.equal(st.status, 409);
  });

  await step('An incorrect candidate is blocked by real failing checks', async () => {
    const s = await snap();
    const o = await ok('POST', `${SHOP}/options`, { revision: s.revision, moduleId: 'module:src/products/products.ts', intent: 'create-module', brief: DISCOUNT_BRIEF });
    const p = await ok('POST', `${SHOP}/previews`, { revision: s.revision, optionId: o.options[0].optionId });
    assert.equal(p.canApply, false);
    const failed = p.checks.find((c: any) => c.status === 'failed');
    assert.ok(failed, 'a failing behavior check');
    assert.equal(failed.expected, 95);
    assert.equal(failed.actual, 94);
    assert.ok(p.blockedReasons.some((r: string) => /failed/.test(r)));
    assert.ok(p.activity.some((a: any) => a.stage === 'validate' && a.status === 'failed'));
    const r = await call('POST', `${SHOP}/apply`, { revision: s.revision, proposalId: p.proposalId, candidateDigest: p.candidateDigest, requestId: 'req-blocked-1' });
    assert.equal(r.status, 422);
    assert.equal(r.body.code, 'BLOCKED_APPROVAL');
    assert.equal((await snap()).revision, s.revision);
    await ok('DELETE', `${SHOP}/proposals/${p.proposalId}`);
  });

  await step('Student creates connected modules: predict, external edit is rejected, then validated Apply', async () => {
    let s = await snap();
    const o = await ok('POST', `${SHOP}/options`, { revision: s.revision, moduleId: AUTH, intent: 'create-module', brief: TWOFA_BRIEF });
    const opt = o.options[0];
    assert.ok(opt.graphChanges.nodes.some((n: any) => n.change === 'added' && n.kind === 'module'));
    let p = await ok('POST', `${SHOP}/previews`, { revision: s.revision, optionId: opt.optionId });
    assert.equal(p.canApply, true, JSON.stringify(p.blockedReasons));
    assert.ok(p.prediction?.question);
    assert.ok(p.actualGraphChanges.nodes.some((n: any) => n.id === 'module:src/auth/otp.ts' && n.change === 'added'));
    assert.ok(p.actualGraphChanges.edges.some((e: any) => e.fromId === AUTH && e.toId === 'module:src/auth/otp.ts' && e.kind === 'imports' && e.change === 'added'));
    assert.deepEqual(p.discrepancies, []);
    assert.ok(p.files.some((f: any) => f.path === 'src/auth/otp.ts' && f.status === 'added'));
    assert.ok(p.checks.filter((c: any) => c.origin === 'generated' && c.status === 'passed').length >= 3);
    const pr = await ok('POST', `${SHOP}/predictions`, { proposalId: p.proposalId, predictedModuleIds: ['module:src/cart/cart.ts'] });
    assert.ok(pr.actualModuleIds.includes(AUTH));
    assert.ok(pr.correct.includes('module:src/cart/cart.ts'));
    assert.ok(pr.paths.every((x: any) => x.edges.length > 0));
    const pf = path.join(workingDir('shop'), 'src', 'products', 'products.ts');
    const orig = await fs.readFile(pf, 'utf8');
    await fs.writeFile(pf, orig + '\nexport const CATALOG_VERSION = 2;\n');
    const stale = await call('POST', `${SHOP}/apply`, { revision: s.revision, proposalId: p.proposalId, candidateDigest: p.candidateDigest, requestId: 'req-2fa-stale' });
    assert.equal(stale.status, 409);
    assert.equal(stale.body.code, 'STALE_REVISION');
    const edited = await snap();
    assert.notEqual(edited.revision, s.revision);
    assert.ok(edited.nodes.length > 0);
    assert.match(edited.files.find((f: any) => f.path === 'src/products/products.ts').content, /CATALOG_VERSION/);
    const hm = (await history()).markdown;
    assert.match(hm, /Sessions expire 30 minutes/);
    assert.match(hm, /observed-edit/);
    const again = await call('POST', `${SHOP}/apply`, { revision: edited.revision, proposalId: p.proposalId, candidateDigest: p.candidateDigest, requestId: 'req-2fa-stale-2' });
    assert.equal(again.status, 409);
    await fs.writeFile(pf, orig);
    s = (await ok('POST', `${SHOP}/refresh`, { revision: edited.revision })).snapshot;
    const o2 = await ok('POST', `${SHOP}/options`, { revision: s.revision, moduleId: AUTH, intent: 'create-module', brief: TWOFA_BRIEF });
    p = await ok('POST', `${SHOP}/previews`, { revision: s.revision, optionId: o2.options[0].optionId });
    assert.equal(p.canApply, true);
    const bad = await call('POST', `${SHOP}/apply`, { revision: s.revision, proposalId: p.proposalId, candidateDigest: 'sha256:tampered', requestId: 'req-2fa-digest' });
    assert.equal(bad.status, 422);
    const before = await applies();
    const r = await ok('POST', `${SHOP}/apply`, { revision: s.revision, proposalId: p.proposalId, candidateDigest: p.candidateDigest, requestId: 'req-2fa-1' });
    const ns = r.snapshot;
    assert.equal(r.committedRevision, ns.revision);
    assert.ok(mod(ns, 'otp') && mod(ns, 'email'));
    assert.ok(edgeIds(ns).has(`${AUTH}|module:src/auth/otp.ts|imports`));
    assert.ok(edgeIds(ns).has('fn:src/auth/auth.ts#startTwoFactorLogin|fn:src/auth/otp.ts#issueOtp|calls'));
    assert.equal(ns.diagnostics.length, 0);
    assert.ok(ns.checks.some((c: any) => c.origin === 'generated' && c.status === 'passed'));
    assert.ok(ns.files.some((f: any) => f.path === 'src/auth/otp.ts'));
    assert.equal(await fs.readFile(path.join(workingDir('shop'), 'src', 'auth', 'otp.ts'), 'utf8').then((t) => t.length > 0), true);
    assert.equal(await applies(), before + 1);
    const retry = await ok('POST', `${SHOP}/apply`, { revision: s.revision, proposalId: p.proposalId, candidateDigest: p.candidateDigest, requestId: 'req-2fa-1' });
    assert.equal(retry.replayed, true);
    assert.equal(retry.committedRevision, ns.revision);
    assert.equal(await applies(), before + 1);
    const conflict = await call('POST', `${SHOP}/apply`, { revision: ns.revision, proposalId: p.proposalId, candidateDigest: p.candidateDigest, requestId: 'req-2fa-1' });
    assert.equal(conflict.status, 409);
    assert.equal(conflict.body.code, 'REQUEST_CONFLICT');
    const hist = await history();
    assert.equal(hist.revision, ns.revision);
    assert.match(hist.markdown, new RegExp(`Revision \\| ${ns.revision}`));
    assert.match(hist.markdown, /two-step sign-in/);
    assert.ok(hist.requirements.some((q: any) => q.origin === 'builder'));
  });

  await step('Repair: two architectures compared, local preview discarded, Session module applied', async () => {
    let s = await snap();
    s = await ok('POST', `${SHOP}/reset`, { revision: s.revision });
    await breakSample(workingDir('shop'));
    s = (await ok('POST', `${SHOP}/refresh`, { revision: s.revision })).snapshot;
    const issue = s.diagnostics.find((d: any) => d.moduleId === AUTH);
    assert.ok(issue);
    const o = await ok('POST', `${SHOP}/options`, { revision: s.revision, moduleId: AUTH, intent: 'repair', issueId: issue.id, brief: 'Fix the missing verifySession' });
    assert.equal(o.options.length, 2);
    const local = o.options.find((x: any) => x.summary === REPAIR_LOCAL);
    const extract = o.options.find((x: any) => x.summary === REPAIR_SESSION);
    assert.ok(local && extract);
    assert.ok(!local.graphChanges.nodes.some((n: any) => n.kind === 'module' && n.change === 'added'));
    assert.ok(extract.graphChanges.nodes.some((n: any) => n.kind === 'module' && n.change === 'added'));
    const pl = await ok('POST', `${SHOP}/previews`, { revision: s.revision, optionId: local.optionId });
    assert.equal(pl.canApply, true, JSON.stringify(pl.blockedReasons));
    assert.equal(pl.candidateDiagnostics.length, 0);
    assert.ok(pl.checks.some((c: any) => c.origin === 'sample-suite' && c.status === 'passed'));
    await ok('DELETE', `${SHOP}/proposals/${pl.proposalId}`);
    const discarded = await call('POST', `${SHOP}/apply`, { revision: s.revision, proposalId: pl.proposalId, candidateDigest: pl.candidateDigest, requestId: 'req-local-1' });
    assert.equal(discarded.status, 422);
    const pe = await ok('POST', `${SHOP}/previews`, { revision: s.revision, optionId: extract.optionId });
    assert.equal(pe.canApply, true, JSON.stringify(pe.blockedReasons));
    assert.ok(pe.actualGraphChanges.nodes.some((n: any) => n.id === 'module:src/auth/session.ts' && n.change === 'added'));
    assert.ok(pe.actualGraphChanges.nodes.some((n: any) => n.id === AUTH && n.change === 'modified'));
    assert.deepEqual(pe.discrepancies, []);
    assert.match(pe.diff, /src\/auth\/session\.ts/);
    assert.equal((await snap()).revision, s.revision, 'preview does not change the active project');
    const r = await ok('POST', `${SHOP}/apply`, { revision: s.revision, proposalId: pe.proposalId, candidateDigest: pe.candidateDigest, requestId: 'req-session-1' });
    const ns = r.snapshot;
    assert.equal(ns.diagnostics.length, 0);
    assert.equal(ns.health[AUTH].label, 'Checks passed');
    for (const m of ['Cart', 'Payment', 'User Profile']) assert.equal(ns.health[mod(ns, m).id].label, 'Checks passed', m);
    assert.ok(edgeIds(ns).has(`${AUTH}|module:src/auth/session.ts|imports`));
    assert.ok(edgeIds(ns).has('fn:src/auth/auth.ts#requireUser|fn:src/auth/session.ts#verifySession|calls'));
  });

  await step('Interrupted Apply is completed after restart and a retry returns one receipt', async () => {
    let s = await snap();
    s = await ok('POST', `${SHOP}/reset`, { revision: s.revision });
    await breakSample(workingDir('shop'));
    s = (await ok('POST', `${SHOP}/refresh`, { revision: s.revision })).snapshot;
    const issue = s.diagnostics.find((d: any) => d.moduleId === AUTH);
    const o = await ok('POST', `${SHOP}/options`, { revision: s.revision, moduleId: AUTH, intent: 'repair', issueId: issue.id, brief: 'Fix the missing verifySession' });
    const extract = o.options.find((x: any) => x.summary === REPAIR_SESSION);
    const p = await ok('POST', `${SHOP}/previews`, { revision: s.revision, optionId: extract.optionId });
    const stored: any = await readJson(path.join(projectDir('shop'), 'proposals', `${p.proposalId}.json`));
    const cur = new Map(s.files.map((f: any) => [f.path, f.content]));
    const writes = stored.candidateFiles.filter((f: any) => cur.get(f.path) !== f.content).map((f: any) => ({ path: f.path, before: cur.get(f.path) ?? null, after: f.content }));
    const crypto = await import('node:crypto');
    const payloadHash = crypto.createHash('sha256').update(JSON.stringify({ revision: s.revision, proposalId: p.proposalId, candidateDigest: p.candidateDigest })).digest('hex');
    await writeJson(path.join(projectDir('shop'), 'recovery.json'), {
      requestId: 'req-crash-1', payloadHash, proposalId: p.proposalId, baseRevision: s.revision,
      targetFingerprint: fingerprint(stored.candidateFiles), writes, suiteAdds: stored.tests,
      entry: { kind: 'apply', fromRevision: s.revision, summary: `Applied repair: ${extract.summary}`, proposalId: p.proposalId, changedPaths: writes.map((w: any) => w.path), changedModules: [], checks: [] },
    });
    const first = writes[0];
    await fs.mkdir(path.dirname(path.join(workingDir('shop'), first.path)), { recursive: true });
    await fs.writeFile(path.join(workingDir('shop'), first.path), first.after);
    await h.getApp().close();
    const { app } = await h.buildApp();
    h.setApp(app);
    const ns = await snap();
    assert.notEqual(ns.revision, s.revision);
    assert.equal(ns.diagnostics.length, 0);
    assert.ok(mod(ns, 'session'));
    const hist = await history();
    assert.ok(hist.entries.some((e: any) => /completed after restart/.test(e.summary)));
    const n = hist.entries.filter((e: any) => e.proposalId === p.proposalId).length;
    const retry = await ok('POST', `${SHOP}/apply`, { revision: s.revision, proposalId: p.proposalId, candidateDigest: p.candidateDigest, requestId: 'req-crash-1' });
    assert.equal(retry.replayed, true);
    assert.equal(retry.committedRevision, ns.revision);
    assert.equal((await history()).entries.filter((e: any) => e.proposalId === p.proposalId).length, n);
  });

  await step('Provider outage: recorded example is labeled, unmatched requests return PROVIDER_UNAVAILABLE, diagnosis still works', async () => {
    const saved = { ...config.ai };
    Object.assign(config.ai, { mode: 'live', apiKey: 'invalid', baseUrl: 'http://127.0.0.1:9/v1beta', timeoutMs: 3000 });
    try {
      let s = await snap();
      s = await ok('POST', `${SHOP}/reset`, { revision: s.revision });
      const a = await ok('POST', `${SHOP}/ask`, { revision: s.revision, nodeId: 'fn:src/payment/payment.ts#checkout', question: 'How is the charge computed?' });
      assert.equal(a.origin, 'recorded');
      assert.equal(a.recordedQuestion, 'Where does Payment get the amount it charges?');
      const u = await call('POST', `${SHOP}/ask`, { revision: s.revision, nodeId: 'fn:src/products/products.ts#reserveStock', question: 'What does this do?' });
      assert.equal(u.status, 503);
      assert.equal(u.body.code, 'PROVIDER_UNAVAILABLE');
      assert.equal(s.diagnostics.length, 0);
      assert.ok(s.nodes.length > 0);
    } finally {
      Object.assign(config.ai, saved);
    }
  });
}
