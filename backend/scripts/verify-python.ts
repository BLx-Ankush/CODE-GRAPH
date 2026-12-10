// Ground truth for the Python analyzer: a project that exercises every resolution rule, with the exact call
// edges, imports and findings it must produce. Any extra edge fails the check, so precision is asserted too.
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

const dataDir = await fs.mkdtemp(path.join(os.tmpdir(), 'codegraph-python-'));
process.env.DATA_DIR = dataDir;
process.env.AI_MODE = 'recorded';
process.env.DEPS_INSTALL = 'off';
const { buildApp } = await import('../src/app.js');
const { app } = await buildApp();

const notebook = JSON.stringify({
  metadata: { kernelspec: { language: 'python', name: 'python3' } },
  cells: [
    { cell_type: 'code', source: ['import pandas as pd\n', '%matplotlib inline\n', 'from shopml.data import load'], outputs: [{ output_type: 'stream', text: ['big output'] }] },
    { cell_type: 'markdown', source: ['# Explore\n', 'Notes'] },
    { cell_type: 'code', source: "df = load('x.csv')\nprint(df)" },
  ],
});

const FILES: Record<string, string> = {
  'pyproject.toml': '[project]\nname = "shopml"\ndependencies = ["numpy>=1.2", "torch", "scikit-learn"]\n',
  'src/shopml/__init__.py': '"""ShopML: a tiny training package."""\nfrom .models.net import Net\nfrom .train import train\n__all__ = ["Net", "train"]\n',
  'src/shopml/models/__init__.py': '',
  'src/shopml/models/net.py': [
    'import torch.nn as nn',
    '',
    'class Block(nn.Module):',
    '    def __init__(self, n: int):',
    '        super().__init__()',
    '        self.n = n',
    '',
    '    def forward(self, x):',
    '        return x * self.n',
    '',
    'class Net(nn.Module):',
    '    """A tiny network."""',
    '    def __init__(self):',
    '        super().__init__()',
    '        self.block = Block(2)',
    '',
    '    def forward(self, x):',
    '        return self.block(x)',
    '',
    '    def describe(self):',
    '        return self.summary()',
    '',
    '    def summary(self):',
    '        return "net"',
    '',
  ].join('\n'),
  'src/shopml/fast.py': 'def parse(x):\n    return x\n',
  'src/shopml/slow.py': 'def parse(x):\n    return x\n',
  'src/shopml/data.py': [
    'import numpy as np',
    'try:',
    '    from .fast import parse',
    'except ImportError:',
    '    from .slow import parse',
    '',
    'def load(path: str):',
    '    return np.loadtxt(path)',
    '',
    'def clean(x):',
    '    return parse(x)',
    '',
    'class Loader:',
    '    def __init__(self, path):',
    '        self.path = path',
    '',
    '    def batches(self):',
    '        yield load(self.path)',
    '',
  ].join('\n'),
  'src/shopml/train.py': [
    'from .data import Loader, load',
    'from .models.net import Net',
    'from . import metrics',
    '',
    'def train(path):',
    '    model = Net()',
    '    loader = Loader(path)',
    '    for batch in loader.batches():',
    '        out = model(batch)',
    '        metrics.accuracy(out)',
    '    return model.describe()',
    '',
    'def evaluate(model: Net):',
    '    return model.summary()',
    '',
  ].join('\n'),
  'src/shopml/metrics.py': [
    'def accuracy(x):',
    '    if x:',
    '        return helper(x)',
    '    elif x is None:',
    '        return 0',
    '    else:',
    '        return 1',
    '',
    'def _private():',
    '    pass',
    '',
    'class Report:',
    '    def show(self):',
    '        return self.render()',
    '',
  ].join('\n'),
  'scripts/run.py': [
    'from shopml.train import train',
    'from shopml import missing_name',
    'from .nothing import x',
    '',
    'if __name__ == "__main__":',
    '    train("data.csv")',
    '',
  ].join('\n'),
  'notebooks/explore.ipynb': notebook,
  'tests/test_train.py': 'from shopml.train import train\n\ndef test_train():\n    train("x")\n',
  'legacy.py': 'print "hello"\n',
};

const results: { name: string; ok: boolean; error?: string }[] = [];
async function step(name: string, fn: () => Promise<void>) {
  try {
    await fn();
    results.push({ name, ok: true });
  } catch (e: any) {
    results.push({ name, ok: false, error: e.message });
  }
}
async function importProject(name: string) {
  const res = await app.inject({ method: 'POST', url: '/api/v1/projects/import', payload: { displayName: name, files: Object.entries(FILES).map(([p, content]) => ({ path: p, content })) } });
  assert.equal(res.statusCode, 201, res.body.slice(0, 400));
  return JSON.parse(res.body);
}

const f = (p: string, q: string) => `fn:${p}#${q}`;
const NET = 'src/shopml/models/net.py';
const DATA = 'src/shopml/data.py';
const TRAIN = 'src/shopml/train.py';
const METRICS = 'src/shopml/metrics.py';
const CALLS = new Map<string, [string, string]>([
  [`${f(TRAIN, 'train')}>${f(NET, 'Net.__init__')}`, ['exact', 'python-constructor']],
  [`${f(TRAIN, 'train')}>${f(DATA, 'Loader.__init__')}`, ['exact', 'python-constructor']],
  [`${f(TRAIN, 'train')}>${f(DATA, 'Loader.batches')}`, ['inferred', 'python-assignment']],
  [`${f(TRAIN, 'train')}>${f(NET, 'Net.forward')}`, ['inferred', 'pytorch-module-forward']],
  [`${f(TRAIN, 'train')}>${f(METRICS, 'accuracy')}`, ['exact', 'python-name']],
  [`${f(TRAIN, 'train')}>${f(NET, 'Net.describe')}`, ['inferred', 'python-assignment']],
  [`${f(TRAIN, 'evaluate')}>${f(NET, 'Net.summary')}`, ['inferred', 'python-annotation']],
  [`${f(NET, 'Net.__init__')}>${f(NET, 'Block.__init__')}`, ['exact', 'python-constructor']],
  [`${f(NET, 'Net.forward')}>${f(NET, 'Block.forward')}`, ['inferred', 'pytorch-module-forward']],
  [`${f(NET, 'Net.describe')}>${f(NET, 'Net.summary')}`, ['exact', 'python-method']],
  [`${f(DATA, 'Loader.batches')}>${f(DATA, 'load')}`, ['exact', 'python-name']],
  [`${f(DATA, 'clean')}>${f('src/shopml/fast.py', 'parse')}`, ['inferred', 'python-conditional-definition']],
  [`${f(DATA, 'clean')}>${f('src/shopml/slow.py', 'parse')}`, ['inferred', 'python-conditional-definition']],
  [`${f('scripts/run.py', '<module>')}>${f(TRAIN, 'train')}`, ['exact', 'python-name']],
  [`${f('notebooks/explore.ipynb', 'cell 2')}>${f(DATA, 'load')}`, ['exact', 'python-name']],
]);

let s: any;
await step('Python project imports with modules, features, notebook cells and entry points', async () => {
  s = await importProject('shopml');
  const mods = s.nodes.filter((n: any) => n.kind === 'module');
  assert.deepEqual(mods.map((m: any) => m.detail.path).sort(), ['legacy.py', 'notebooks/explore.ipynb', 'scripts/run.py', 'src/shopml/__init__.py', DATA, 'src/shopml/fast.py', METRICS, 'src/shopml/models/__init__.py', NET, 'src/shopml/slow.py', TRAIN].sort());
  const by = new Map<string, any>(s.nodes.map((n: any) => [n.id, n]));
  assert.equal(by.get('module:src/shopml/__init__.py').label, 'shopml');
  assert.equal(by.get('module:src/shopml/__init__.py').detail.description, 'ShopML: a tiny training package.');
  assert.equal(by.get(`module:${NET}`).parentId, 'feature:shopml');
  assert.equal(by.get('module:notebooks/explore.ipynb').detail.role, 'notebook');
  assert.equal(by.get(f('scripts/run.py', '<module>')).label, '__main__');
  assert.equal(by.get(f('scripts/run.py', '<module>')).detail.role, 'entry');
  assert.equal(by.get(f('notebooks/explore.ipynb', 'cell 1')).label, 'Cell 1');
  assert.equal(by.get(f(NET, 'Net.__init__')).detail.role, 'method');
  assert.equal(by.get(f(METRICS, 'accuracy')).detail.exported, true);
  assert.equal(by.get(f(METRICS, '_private')).detail.exported, false);
  assert.equal(by.get(f(NET, 'Net.forward')).detail.signature, 'def forward(self, x)');
  assert.ok(!s.nodes.some((n: any) => n.id.includes('tests/')), 'test files stay off the map');
  const nb = s.files.find((x: any) => x.path === 'notebooks/explore.ipynb').content;
  assert.ok(nb.includes('# %% [code cell 1]') && nb.includes('# [magic] %matplotlib inline') && !nb.includes('big output'), 'notebook stored as cells without outputs');
});

await step('Call edges match the ground truth exactly, with confidence and rule', async () => {
  const calls = s.edges.filter((e: any) => e.kind === 'calls');
  const got = new Map<string, [string, string]>(calls.map((e: any) => [`${e.fromId}>${e.toId}`, [e.confidence, e.rule]]));
  const extra = [...got.keys()].filter((k) => !CALLS.has(k));
  const missing = [...CALLS.keys()].filter((k) => !got.has(k));
  assert.deepEqual(extra, [], `unexpected edges: ${extra.join(', ')}`);
  assert.deepEqual(missing, [], `missing edges: ${missing.join(', ')}`);
  for (const [k, v] of CALLS) assert.deepEqual(got.get(k), v, k);
});

await step('Imports, packages and inheritance are drawn from the source only', async () => {
  const imp = new Set(s.edges.filter((e: any) => e.kind === 'imports').map((e: any) => `${e.fromId}>${e.toId}`));
  for (const k of [
    `module:${TRAIN}>module:${DATA}`,
    `module:${TRAIN}>module:${NET}`,
    `module:${TRAIN}>module:${METRICS}`,
    `module:src/shopml/__init__.py>module:${NET}`,
    `module:src/shopml/__init__.py>module:${TRAIN}`,
    `module:scripts/run.py>module:${TRAIN}`,
    `module:notebooks/explore.ipynb>module:${DATA}`,
    `module:${DATA}>module:src/shopml/fast.py`,
    `module:${DATA}>module:src/shopml/slow.py`,
    `module:${NET}>res:package:python/torch`,
    `module:${DATA}>res:package:python/numpy`,
    `module:notebooks/explore.ipynb>res:package:python/pandas`,
  ])
    assert.ok(imp.has(k), `import ${k}`);
  const pkgs = s.nodes.filter((n: any) => n.kind === 'resource').map((n: any) => n.label).sort();
  assert.deepEqual(pkgs, ['numpy', 'pandas', 'torch']);
  assert.ok(s.nodes.filter((n: any) => n.kind === 'resource').every((n: any) => n.parentId === 'feature:@external'));
  assert.equal(s.edges.filter((e: any) => e.kind === 'inherits').length, 0, 'bases here are external or in the same module');
});

await step('Findings are real problems with exact locations, and nothing else is flagged', async () => {
  const d = s.diagnostics.map((x: any) => `${x.rule}|${x.span.path}:${x.span.startLine}|${x.severity}`).sort();
  assert.deepEqual(d, [`missing-export|scripts/run.py:2|error`, `missing-module|scripts/run.py:3|error`, `syntax-error|legacy.py:1|error`, `unresolved-attribute|${METRICS}:14|warning`, `unresolved-reference|${METRICS}:3|error`].sort());
  const syntax = s.diagnostics.find((x: any) => x.rule === 'syntax-error');
  assert.equal(syntax.evidence[0].check, 'cpython-compile');
  assert.match(syntax.message, /print/);
  const undefinedName = s.diagnostics.find((x: any) => x.rule === 'unresolved-reference');
  assert.equal(undefinedName.nodeId, `stmt:${METRICS}#accuracy/0.then.0`, 'pinned to the statement');
  assert.equal(s.buildStatus, 'failed');
  assert.equal(s.health[`module:${METRICS}`].label, 'Error');
  assert.equal(s.health[`module:${TRAIN}`].label, 'Potentially affected', 'train calls accuracy, which has the error');
});

await step('Statements and branches form the control flow of each function', async () => {
  const flow = new Set(s.flowEdges.map((e: any) => `${e.fromId}>${e.toId}>${e.kind}`));
  const st = (k: string) => `stmt:${METRICS}#accuracy/${k}`;
  assert.ok(flow.has(`${st('0')}>${st('0.then.0')}>then`));
  assert.ok(flow.has(`${st('0')}>${st('0.elif0')}>else`), 'elif follows the if on its else branch');
  assert.ok(flow.has(`${st('0.elif0')}>${st('0.elif0.0')}>then`));
  assert.ok(flow.has(`${st('0.elif0')}>${st('0.else.0')}>else`));
  const loop = s.nodes.find((n: any) => n.id === `stmt:${TRAIN}#train/2`);
  assert.equal(loop.label, 'for batch in loader.batches():');
  const df = s.dataFlows.find((x: any) => x.fromId === f(TRAIN, 'train') && x.toId === f(DATA, 'Loader.__init__'));
  assert.deepEqual(df.bindings, [{ parameter: 'path', argument: 'path' }], 'self is not an argument');
  assert.equal(df.resultBinding, 'loader');
});

await step('Language summary, compile check and notes say what was and was not verified', async () => {
  const py = s.languages.find((l: any) => l.id === 'python');
  assert.deepEqual([py.files, py.modules, py.compiled], [11, 11, true]);
  const check = s.checks.find((c: any) => c.id === 'check:compile:python');
  assert.equal(check.status, 'failed');
  assert.match(check.name, /^CPython 3\.\d+/);
  assert.ok(s.coverage.notes.some((n: string) => n.startsWith('Python calls:')), JSON.stringify(s.coverage.notes));
  assert.ok(s.coverage.notes.some((n: string) => n.includes('Imported but not declared') && n.includes('pandas') && !n.includes('numpy')));
  assert.ok(s.coverage.notes.some((n: string) => n.includes('1 Python test or packaging file')));
});

await step('Without an interpreter the parser still finds the syntax error, and the build is not claimed', async () => {
  process.env.PYTHON_COMPILE = 'off';
  try {
    const t = await importProject('shopml-no-python');
    const syntax = t.diagnostics.find((x: any) => x.rule === 'syntax-error');
    assert.equal(syntax.evidence[0].check, 'tree-sitter-python');
    assert.equal(syntax.span.path, 'legacy.py');
    const py = t.languages.find((l: any) => l.id === 'python');
    assert.equal(py.compiled, false);
    assert.equal(t.checks.find((c: any) => c.id === 'check:compile:python').status, 'skipped');
  } finally {
    delete process.env.PYTHON_COMPILE;
  }
});

await app.close();
await fs.rm(dataDir, { recursive: true, force: true }).catch(() => undefined);
for (const r of results) console.log(`${r.ok ? 'PASS' : 'FAIL'}  ${r.name}${r.error ? `\n      ${r.error}` : ''}`);
const failed = results.filter((r) => !r.ok).length;
console.log(`\n${results.length - failed}/${results.length} checks passed`);
process.exit(failed ? 1 : 0);
