// Imports a folder from disk the way the browser does and prints what the analysis found: modules, edges by
// rule and confidence, findings and coverage. Usage: npm run analyze:folder -- <folder> [--json out.json]
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

const [folder, ...rest] = process.argv.slice(2);
if (!folder) {
  console.error('Usage: npm run analyze:folder -- <folder> [--json out.json]');
  process.exit(2);
}
const jsonOut = rest[rest.indexOf('--json') + 1] && rest.includes('--json') ? rest[rest.indexOf('--json') + 1] : null;
const dataDir = await fs.mkdtemp(path.join(os.tmpdir(), 'codegraph-folder-'));
process.env.DATA_DIR = dataDir;
process.env.AI_MODE = 'recorded';
process.env.DEPS_INSTALL ??= 'off';
const { buildApp } = await import('../src/app.js');
const { classify } = await import('../src/project/paths.js');

const files: { path: string; content: string }[] = [];
async function walk(dir: string, rel: string) {
  for (const e of await fs.readdir(dir, { withFileTypes: true })) {
    const p = rel ? `${rel}/${e.name}` : e.name;
    if (e.isDirectory()) {
      if (classify(`${p}/x.ts`) === 'excluded' || e.name === '.git') continue;
      await walk(path.join(dir, e.name), p);
    } else if (classify(p) === 'accept') {
      let content = await fs.readFile(path.join(dir, e.name), 'utf8');
      if (/\.ipynb$/i.test(p)) {
        try {
          const nb = JSON.parse(content);
          for (const c of nb.cells ?? []) {
            delete c.outputs;
            delete c.attachments;
          }
          content = JSON.stringify(nb);
        } catch {}
      }
      files.push({ path: p, content });
    }
  }
}
await walk(path.resolve(folder), '');
const { app } = await buildApp();
const t0 = Date.now();
const res = await app.inject({ method: 'POST', url: '/api/v1/projects/import', payload: { displayName: path.basename(path.resolve(folder)), files } });
const ms = Date.now() - t0;
const s = JSON.parse(res.body);
if (res.statusCode !== 201) {
  console.error(res.statusCode, s);
  process.exit(1);
}
const count = (xs: string[]) => Object.entries(xs.reduce<Record<string, number>>((m, x) => ((m[x] = (m[x] ?? 0) + 1), m), {})).sort((a, b) => b[1] - a[1]);
console.log(`${s.displayName}: ${files.length} files sent, ${s.files.length} kept, analyzed in ${ms} ms, build ${s.buildStatus}, coverage ${s.coverage.status}`);
console.log('languages:', s.languages.map((l: any) => `${l.name} ${l.files} files/${l.modules} modules (${l.analyzer ?? 'not analyzed'}${l.compiled ? ', compiled' : ''})`).join('; '));
console.log('nodes:', count(s.nodes.map((n: any) => n.kind)).map(([k, v]) => `${k} ${v}`).join(', '));
console.log('features:', s.nodes.filter((n: any) => n.kind === 'feature').map((n: any) => n.label).join(', '));
console.log('edges:', count(s.edges.map((e: any) => `${e.kind}/${e.confidence ?? 'exact'}/${e.rule ?? '-'}`)).map(([k, v]) => `${k} ${v}`).join('\n       '));
console.log(`flow edges ${s.flowEdges.length}, data flows ${s.dataFlows.length}`);
console.log('findings:');
for (const d of s.diagnostics) console.log(`  ${d.severity} ${d.rule} ${d.span ? `${d.span.path}:${d.span.startLine}` : '(project)'} ${d.message}`);
console.log('coverage reasons:', s.coverage.reasons);
console.log('coverage notes:', s.coverage.notes);
console.log('frameworks:', (s.frameworks ?? []).map((f: any) => `${f.name} [${f.category}${f.language ? `, ${f.language}` : ''}] ×${f.uses}`).join('; '));
const label = (id: string) => s.nodes.find((n: any) => n.id === id)?.label ?? id;
console.log(`cross-language links: ${(s.links ?? []).length}`);
for (const l of (s.links ?? []).slice(0, 25)) console.log(`  ${l.kind} ${l.fromLanguage}→${l.toLanguage} ${label(l.fromId)} → ${label(l.toId)}${l.viaId ? ` via ${label(l.viaId)}` : ''} [${l.rule}] ${l.evidence}`);
const secured = s.nodes.filter((n: any) => n.detail?.security?.length);
if (secured.length) console.log(`secured handlers: ${secured.length}; e.g. ${secured.slice(0, 4).map((n: any) => `${n.detail.route ?? n.label}: ${n.detail.security.map((r: any) => r.rule).join(', ')}`).join(' | ')}`);
console.log('checks:', s.checks.filter((c: any) => c.kind === 'compile').map((c: any) => `${c.name}: ${c.status} (${c.detail})`));
if (jsonOut) await fs.writeFile(jsonOut, JSON.stringify(s, null, 1));
await app.close();
await fs.rm(dataDir, { recursive: true, force: true }).catch(() => undefined);
