// Verifies the language-adapter layer: recognized but unanalyzed languages are imported and reported, a
// registered adapter's modules join the same features as TypeScript, resources land in one external group,
// edges to unknown nodes are dropped, a failing adapter does not break the map, build status never claims an
// unchecked language, and feature grouping understands Maven and Gradle layouts.
// The adapter used here is a test stand-in for Ruby, so this script does not depend on any real parser.
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

const dataDir = await fs.mkdtemp(path.join(os.tmpdir(), 'codegraph-languages-'));
process.env.DATA_DIR = dataDir;
process.env.AI_MODE = 'recorded';
process.env.DEPS_INSTALL = 'off';
const { buildApp } = await import('../src/app.js');
const { registerAdapter } = await import('../src/analysis/registry.js');
const { FeatureGroups } = await import('../src/analysis/groups.js');
const { languageOf } = await import('../src/analysis/languages.js');
const { EXTERNAL_FEATURE } = await import('../src/analysis/workspace.js');
type LanguageAdapter = import('../src/analysis/adapter.js').LanguageAdapter;

const { app } = await buildApp();
const results: { name: string; ok: boolean; error?: string }[] = [];
async function step(name: string, fn: () => Promise<void>) {
  try {
    await fn();
    results.push({ name, ok: true });
  } catch (e: any) {
    results.push({ name, ok: false, error: e.message });
  }
}
async function importFiles(displayName: string, files: { path: string; content: string }[]) {
  const res = await app.inject({ method: 'POST', url: '/api/v1/projects/import', payload: { displayName, files } });
  return { status: res.statusCode, body: JSON.parse(res.body) };
}

/** A line-based stand-in: `def name` starts a method, `call name` calls one, `reads`/`writes table` touch a table, `< Base` inherits. */
const rubyStandIn: LanguageAdapter = {
  name: 'Ruby test analyzer',
  languages: ['ruby'],
  analyze({ sources, groups }) {
    const out: ReturnType<LanguageAdapter['analyze']> = { nodes: [], edges: [], flowEdges: [], dataFlows: [], diagnostics: [], compile: { ran: false, tool: 'none', status: 'unchecked', detail: 'mapped by the test analyzer; no Ruby compiler ran.' }, reasons: [], notes: ['test analyzer note'] };
    for (const f of sources) {
      const moduleId = `module:${f.path}`;
      const lines = f.content.split('\n');
      out.nodes.push({ id: moduleId, kind: 'module', label: path.posix.basename(f.path, '.rb'), parentId: groups.featureFor(f.path), span: { path: f.path, startLine: 1, endLine: lines.length }, detail: { path: f.path, language: 'ruby', role: 'class' } });
      let fn: string | null = null;
      lines.forEach((line, i) => {
        const at = { path: f.path, startLine: i + 1, endLine: i + 1 };
        let m: RegExpExecArray | null;
        if ((m = /^\s*def (\w+)/.exec(line))) {
          fn = `fn:${f.path}#${m[1]}`;
          out.nodes.push({ id: fn, kind: 'function', label: m[1], parentId: moduleId, span: at, detail: { language: 'ruby', role: 'method' } });
        } else if ((m = /^\s*call ([\w/.]+)#(\w+)/.exec(line)) && fn) out.edges.push({ fromId: fn, toId: `fn:${m[1]}#${m[2]}`, kind: 'calls', span: at, confidence: 'exact', rule: 'test-call' });
        else if ((m = /^\s*(reads|writes) (\w+)/.exec(line)) && fn) {
          out.nodes.push({ id: `res:table:${m[2]}`, kind: 'resource', label: m[2], parentId: null, span: null, detail: { resourceType: 'table' } });
          out.edges.push({ fromId: fn, toId: `res:table:${m[2]}`, kind: m[1] as 'reads' | 'writes', span: at, confidence: 'exact', rule: 'test-sql', via: 'SQL' });
        } else if ((m = /^\s*< ([\w/.]+)/.exec(line))) out.edges.push({ fromId: moduleId, toId: `module:${m[1]}`, kind: 'inherits', span: at, confidence: 'inferred', rule: 'test-inherit' });
      });
    }
    return out;
  },
};

const tsFile = (p: string, body: string) => ({ path: p, content: body });
const RUBY = [
  { path: 'src/orders/order.rb', content: 'class Order\n  def place\n    call src/orders/store.rb#save\n    writes orders\n  end\n' },
  { path: 'src/orders/store.rb', content: 'class Store\n  < src/orders/base.rb\n  def save\n    writes orders\n    call src/missing.rb#nowhere\n  end\n' },
  { path: 'src/orders/base.rb', content: 'class Base\n  def audit\n    reads orders\n  end\n' },
];

await step('Unanalyzed languages are imported, listed and reported, never dropped silently', async () => {
  const r = await importFiles('mixed', [
    tsFile('src/api/server.ts', 'export function start() {\n  return 1;\n}\n'),
    { path: 'src/billing/Invoice.cs', content: 'class Invoice {}\n' },
    { path: 'src/ship/ship.go', content: 'package ship\n' },
    { path: 'src/ship/rates.go', content: 'package ship\n' },
    { path: 'README.md', content: '# hi' },
  ]);
  assert.equal(r.status, 201, JSON.stringify(r.body).slice(0, 300));
  const s = r.body;
  assert.ok(s.files.some((f: any) => f.path === 'src/ship/ship.go'), 'Go file kept for the file tree');
  assert.ok(!s.files.some((f: any) => f.path === 'README.md'), 'docs are not source');
  const reason = s.coverage.reasons.find((x: string) => x.startsWith('Not analyzed'));
  assert.ok(reason && reason.includes('2 Go') && reason.includes('1 C#'), JSON.stringify(s.coverage.reasons));
  assert.equal(s.coverage.status, 'partial');
  assert.equal(s.buildStatus, 'partial', 'TypeScript compiled, the rest did not');
  const langs = Object.fromEntries(s.languages.map((l: any) => [l.id, l]));
  assert.equal(langs.go.files, 2);
  assert.equal(langs.go.analyzer, null);
  assert.equal(langs.typescript.modules, 1);
  assert.equal(langs.typescript.compiled, true);
  assert.ok(!s.nodes.some((n: any) => n.id.includes('.go')), 'no invented Go modules');
});

await step('A folder with only unanalyzed languages is rejected with what it contains', async () => {
  const r = await importFiles('go-only', [{ path: 'main.go', content: 'package main\n' }, { path: 'a.cs', content: 'class A {}\n' }]);
  assert.equal(r.status, 400);
  assert.equal(r.body.code, 'EMPTY_PROJECT');
  assert.match(r.body.message, /Go/);
  assert.match(r.body.message, /C#/);
  assert.match(r.body.message, /TypeScript/);
});

const unregister = registerAdapter(rubyStandIn);
try {
  await step('A registered adapter joins TypeScript in the same features; resources go to one external group', async () => {
    const r = await importFiles('polyglot', [tsFile('src/orders/api.ts', 'export function list() {\n  return [];\n}\n'), ...RUBY]);
    assert.equal(r.status, 201, JSON.stringify(r.body).slice(0, 300));
    const s = r.body;
    const by = new Map<string, any>(s.nodes.map((n: any) => [n.id, n]));
    assert.equal(by.get('module:src/orders/api.ts')!.parentId, 'feature:orders');
    assert.equal(by.get('module:src/orders/order.rb')!.parentId, 'feature:orders', 'Ruby and TypeScript share the feature');
    assert.equal(s.nodes.filter((n: any) => n.id === 'feature:orders').length, 1);
    const table = s.nodes.filter((n: any) => n.id === 'res:table:orders');
    assert.equal(table.length, 1, 'one node for a resource three modules use');
    assert.equal(table[0].parentId, EXTERNAL_FEATURE);
    assert.equal(by.get(EXTERNAL_FEATURE)!.kind, 'feature');
    const kinds = new Set(s.edges.map((e: any) => e.kind));
    for (const k of ['calls', 'writes', 'reads', 'inherits']) assert.ok(kinds.has(k), `edge kind ${k}`);
    const inh = s.edges.find((e: any) => e.kind === 'inherits');
    assert.equal(inh.confidence, 'inferred');
    assert.equal(inh.rule, 'test-inherit');
    assert.ok(!s.edges.some((e: any) => e.toId.includes('missing.rb')), 'edge to an unknown node is dropped');
    assert.ok(s.coverage.notes.some((n: string) => /1 relationship\(s\) pointed at components that are not on the map/.test(n)), JSON.stringify(s.coverage.notes));
    assert.ok(s.coverage.notes.includes('test analyzer note'));
    assert.ok(s.coverage.notes.some((n: string) => n.startsWith('Ruby: mapped by the test analyzer')));
    const ruby = s.languages.find((l: any) => l.id === 'ruby');
    assert.deepEqual([ruby.files, ruby.modules, ruby.analyzer, ruby.compiled], [3, 3, 'Ruby test analyzer', false]);
    assert.equal(s.buildStatus, 'partial', 'TypeScript passed but Ruby was not compiled');
    const compile = s.checks.filter((c: any) => c.kind === 'compile');
    assert.deepEqual(compile.map((c: any) => [c.id, c.status]), [['check:compile', 'passed'], ['check:compile:ruby', 'skipped']]);
    for (const m of ['module:src/orders/order.rb', 'module:src/orders/store.rb']) assert.equal(s.health[m].label, 'Unchecked');
  });

  await step('A project in a language without a compiler is never reported as a passing build', async () => {
    const r = await importFiles('ruby-only', RUBY);
    assert.equal(r.status, 201, JSON.stringify(r.body).slice(0, 300));
    const s = r.body;
    assert.equal(s.buildStatus, 'unchecked');
    assert.ok(!s.checks.some((c: any) => c.id === 'check:compile'), 'no TypeScript check without TypeScript');
    assert.ok(!s.coverage.notes.some((n: string) => n.includes('tsconfig')), 'no TypeScript notes for a Ruby project');
    assert.equal(s.capabilities.preview, false, 'Builder needs a TypeScript module for now');
  });

  await step('An adapter that throws leaves the rest of the map intact and says so', async () => {
    const off = registerAdapter({ name: 'Broken Ruby analyzer', languages: ['ruby'], analyze: () => { throw new Error('parser exploded'); } });
    try {
      const r = await importFiles('broken', [tsFile('src/orders/api.ts', 'export const x = () => 1;\n'), ...RUBY]);
      assert.equal(r.status, 201);
      const s = r.body;
      assert.ok(s.nodes.some((n: any) => n.id === 'module:src/orders/api.ts'));
      assert.ok(!s.nodes.some((n: any) => n.id === 'module:src/orders/order.rb'));
      assert.ok(s.coverage.reasons.some((x: string) => x.includes('Broken Ruby analyzer failed on 3 file(s)') && x.includes('parser exploded')), JSON.stringify(s.coverage.reasons));
    } finally {
      off();
    }
  });
} finally {
  unregister();
}

await step('Feature groups follow Maven and Gradle layouts and shared packages', async () => {
  const single = ['src/main/java/org/acme/shop/owner/Owner.java', 'src/main/java/org/acme/shop/owner/OwnerController.java', 'src/main/java/org/acme/shop/vet/Vet.java', 'src/main/java/org/acme/shop/ShopApplication.java', 'src/test/java/org/acme/shop/owner/OwnerTests.java'];
  const g = new FeatureGroups({}, single, (p) => languageOf(p)?.id ?? null);
  assert.equal(g.nameFor(single[0]).name, 'owner');
  assert.equal(g.nameFor(single[2]).name, 'vet');
  assert.equal(g.nameFor(single[3]).name, 'shop', 'a class in the shared package goes to its last segment');
  const multi = ['orders-service/src/main/java/com/x/orders/Api.java', 'billing/src/main/kotlin/com/x/billing/Bill.kt', 'src/adservice/src/main/java/hipstershop/AdService.java'];
  const m = new FeatureGroups({}, multi, (p) => languageOf(p)?.id ?? null);
  assert.equal(m.nameFor(multi[0]).name, 'orders-service');
  assert.equal(m.nameFor(multi[1]).name, 'billing');
  assert.equal(m.nameFor(multi[2]).name, 'adservice');
  const other = new FeatureGroups({}, ['src/emailservice/email_server.py', 'app/cbl/COACTUPC.cbl', 'main.py'], (p) => languageOf(p)?.id ?? null);
  assert.equal(other.nameFor('src/emailservice/email_server.py').name, 'emailservice');
  assert.equal(other.nameFor('app/cbl/COACTUPC.cbl').name, 'app', 'member-type folders such as cbl are not features');
  assert.equal(other.nameFor('main.py').name, 'root');
  const declared = new FeatureGroups({ features: [{ name: 'Cards', paths: ['app/cbl'] }] }, [], (p) => languageOf(p)?.id ?? null);
  assert.equal(declared.nameFor('app/cbl/COCRDLIC.cbl').name, 'Cards', 'codegraph.json wins for every language');
});

await step('Languages and limits are published for the folder picker', async () => {
  const h = JSON.parse((await app.inject({ method: 'GET', url: '/api/health' })).body);
  const ids = h.languages.map((l: any) => l.id);
  for (const id of ['typescript', 'java', 'python', 'cobol', 'jcl']) assert.ok(ids.includes(id), id);
  assert.equal(h.languages.find((l: any) => l.id === 'typescript').analyzed, true);
  assert.equal(h.limits.maxFiles, 5000);
  assert.equal(h.limits.maxBytes, 50 * 1024 * 1024);
});

await app.close();
await fs.rm(dataDir, { recursive: true, force: true }).catch(() => undefined);
for (const r of results) console.log(`${r.ok ? 'PASS' : 'FAIL'}  ${r.name}${r.error ? `\n      ${r.error}` : ''}`);
const failed = results.filter((r) => !r.ok).length;
console.log(`\n${results.length - failed}/${results.length} checks passed`);
process.exit(failed ? 1 : 0);
