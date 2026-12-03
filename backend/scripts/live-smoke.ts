import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

process.env.DATA_DIR = await fs.mkdtemp(path.join(os.tmpdir(), 'codegraph-live-'));
process.env.AI_MODE = 'live';
const { buildApp } = await import('../src/app.js');
const { workingDir } = await import('../src/project/projects.js');
const { breakSample, TWOFA_BRIEF } = await import('../src/ai/seed.js');
const { config, liveConfigured } = await import('../src/config.js');
if (!liveConfigured()) {
  console.log('AI_API_KEY is not set in backend/.env');
  process.exit(1);
}
console.log('model', config.ai.model);
const { app } = await buildApp();
const SHOP = '/api/v1/projects/shop';
const req = async (method: string, url: string, body?: unknown) => {
  const t = Date.now();
  const r = await app.inject({ method: method as any, url, payload: body as any });
  const b = r.body ? JSON.parse(r.body) : null;
  console.log(`${method} ${url.replace(SHOP, '')} -> ${r.statusCode} in ${Date.now() - t} ms${r.statusCode >= 400 ? ' ' + JSON.stringify(b).slice(0, 500) : ''}`);
  return b;
};
const summarize = (p: any) => {
  console.log(`  canApply=${p.canApply} origin=${p.origin} blocked=${JSON.stringify(p.blockedReasons)}`);
  console.log(`  files: ${p.files?.map((f: any) => `${f.status} ${f.path}`).join(', ')}`);
  console.log(`  checks: ${p.checks?.map((c: any) => `${c.status}:${c.name}`).join(' | ')}`);
  console.log(`  graph: ${p.actualGraphChanges?.nodes.filter((n: any) => n.kind === 'module').map((n: any) => `${n.change} ${n.id}`).join(', ')}`);
  console.log(`  discrepancies: ${JSON.stringify(p.discrepancies)}`);
  for (const a of p.activity ?? []) console.log(`    [${a.stage}/${a.status}] ${a.summary.slice(0, 160)}`);
};

let s = await req('GET', `${SHOP}/snapshot`);
const a = await req('POST', `${SHOP}/ask`, { revision: s.revision, nodeId: 'fn:src/payment/payment.ts#checkout', question: 'Where does Payment get the amount it charges?' });
if (a?.answer) console.log(`  origin=${a.origin} answer=${a.answer.slice(0, 300)}\n  citations=${a.citations.map((c: any) => `${c.nodeId}@${c.span.startLine}`).join(', ')} dropped=${a.droppedCitations}`);

const o = await req('POST', `${SHOP}/options`, { revision: s.revision, moduleId: 'module:src/auth/auth.ts', intent: 'create-module', brief: TWOFA_BRIEF });
if (o?.options) {
  for (const x of o.options) console.log(`  option ${x.optionId} [${x.origin}] ${x.summary} :: ${x.affectedPaths.join(', ')}`);
  const p = await req('POST', `${SHOP}/previews`, { revision: s.revision, optionId: o.options[0].optionId });
  if (p?.proposalId) {
    summarize(p);
    if (p.canApply) {
      const r = await req('POST', `${SHOP}/apply`, { revision: s.revision, proposalId: p.proposalId, candidateDigest: p.candidateDigest, requestId: 'live-2fa' });
      if (r?.snapshot) console.log(`  applied ${r.committedRevision}: modules=${r.snapshot.nodes.filter((n: any) => n.kind === 'module').map((n: any) => n.label).join(', ')} diags=${r.snapshot.diagnostics.length}`);
    }
  }
}

s = await req('GET', `${SHOP}/snapshot`);
s = await req('POST', `${SHOP}/reset`, { revision: s.revision });
await breakSample(workingDir('shop'));
s = (await req('POST', `${SHOP}/refresh`, { revision: s.revision })).snapshot;
const issue = s.diagnostics.find((d: any) => d.moduleId === 'module:src/auth/auth.ts');
const ro = await req('POST', `${SHOP}/options`, { revision: s.revision, moduleId: 'module:src/auth/auth.ts', intent: 'repair', issueId: issue.id, brief: 'Fix the failing session check without changing how Cart, Payment and Profile authenticate' });
if (ro?.options) {
  for (const x of ro.options) console.log(`  option ${x.optionId} [${x.origin}] ${x.summary} :: ${x.affectedPaths.join(', ')}`);
  const pick = ro.options.find((x: any) => x.graphChanges.nodes.some((n: any) => n.kind === 'module' && n.change === 'added')) ?? ro.options[0];
  const p = await req('POST', `${SHOP}/previews`, { revision: s.revision, optionId: pick.optionId });
  if (p?.proposalId) {
    summarize(p);
    if (p.canApply) {
      const r = await req('POST', `${SHOP}/apply`, { revision: s.revision, proposalId: p.proposalId, candidateDigest: p.candidateDigest, requestId: 'live-repair' });
      if (r?.snapshot) console.log(`  applied ${r.committedRevision}: modules=${r.snapshot.nodes.filter((n: any) => n.kind === 'module').map((n: any) => n.label).join(', ')} diags=${r.snapshot.diagnostics.length}`);
    }
  }
}
await app.close();
