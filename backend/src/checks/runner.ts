import ts from 'typescript';
import fs from 'node:fs/promises';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { pathToFileURL } from 'node:url';
import { config } from '../config.js';
import type { AnalysisResult, PackageMount } from '../analysis/workspace.js';
import type { Check, SourceFile } from '../types.js';
import { isSourcePath } from '../project/paths.js';

export interface CheckFile extends SourceFile {
  origin: 'sample-suite' | 'generated';
}

const toJs = (p: string) => p.replace(/\.[cm]?tsx?$/, '.js');
// Node 22.13+ and 23.5+ spell the permission model `--permission`; older 22.x releases only know the experimental flag.
const PERMISSION_FLAG = process.allowedNodeEnvironmentFlags.has('--permission') ? '--permission' : '--experimental-permission';

export async function runBehaviorChecks(args: { files: SourceFile[]; checkFiles: CheckFile[]; analysis: AnalysisResult; workDir: string; packages?: PackageMount[] }): Promise<Check[]> {
  const { files, checkFiles, analysis, workDir, packages = [] } = args;
  if (!checkFiles.some((f) => !f.path.endsWith('.d.ts'))) return [];
  const outDir = path.join(workDir, 'out');
  await fs.rm(outDir, { recursive: true, force: true });
  await fs.mkdir(outDir, { recursive: true });
  const emit = async (f: SourceFile) => {
    const out = ts.transpileModule(f.content, {
      fileName: f.path,
      compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, esModuleInterop: true, jsx: ts.JsxEmit.ReactJSX, verbatimModuleSyntax: false },
    }).outputText;
    const target = path.join(outDir, ...toJs(f.path).split('/'));
    await fs.mkdir(path.dirname(target), { recursive: true });
    await fs.writeFile(target, out, 'utf8');
  };
  const runnable = checkFiles.filter((f) => !f.path.endsWith('.d.ts'));
  await Promise.all([...files.filter((f) => isSourcePath(f.path) && !f.path.endsWith('.d.ts')), ...runnable].map(emit));
  await fs.writeFile(path.join(outDir, 'package.json'), '{"type":"commonjs"}', 'utf8');
  await fs.copyFile(config.reporterPath, path.join(outDir, '__reporter.mjs'));
  // Installed packages are linked where the project keeps them, so `require('zod')` resolves as in the real project.
  // Links (junctions on Windows) are removed with outDir without touching the shared install.
  const readable = [outDir];
  for (const p of packages) {
    const link = path.join(outDir, ...p.dir.split('/').filter(Boolean), 'node_modules');
    await fs.mkdir(path.dirname(link), { recursive: true });
    await fs.symlink(p.modulesDir, link, process.platform === 'win32' ? 'junction' : 'dir').catch(() => undefined);
    readable.push(p.modulesDir);
  }

  const labels = new Map(analysis.nodes.map((n) => [n.id, n.label]));
  const errorModules = new Set(analysis.diagnostics.filter((d) => d.severity === 'error' && !d.coverageLimit && d.moduleId).map((d) => d.moduleId!));
  const importsOf = new Map<string, string[]>();
  for (const e of analysis.edges) if (e.kind === 'imports') (importsOf.get(e.fromId) ?? importsOf.set(e.fromId, []).get(e.fromId)!).push(e.toId);
  const closure = (start: string[]) => {
    const seen = new Set(start);
    const q = [...start];
    while (q.length) for (const n of importsOf.get(q.shift()!) ?? []) if (!seen.has(n)) (seen.add(n), q.push(n));
    return [...seen];
  };

  const results = await Promise.all(
    runnable.map(async (cf): Promise<Check[]> => {
      const covered = analysis.checkFileImports[cf.path] ?? [];
      const base = { kind: 'behavior' as const, scope: 'node' as const, nodeIds: covered, origin: cf.origin, file: cf.path };
      const compileErrors = analysis.checkFileErrors[cf.path];
      if (compileErrors?.length) {
        return [{ ...base, id: `check:${cf.path}#compile`, name: `${path.posix.basename(cf.path)} compiles`, status: 'failed', detail: compileErrors.slice(0, 5).join('\n') }];
      }
      const blockers = closure(covered).filter((m) => errorModules.has(m));
      if (blockers.length) {
        return [{ ...base, id: `check:${cf.path}#skipped`, name: path.posix.basename(cf.path), status: 'skipped', detail: `Skipped: depends on ${blockers.map((b) => labels.get(b) ?? b).join(', ')} which has compile errors.` }];
      }
      const run = await execTest(outDir, path.join(outDir, ...toJs(cf.path).split('/')), readable);
      const checks: Check[] = run.events.map((ev) => ({
        ...base,
        id: `check:${cf.path}#${ev.name}`,
        name: ev.name,
        status: ev.type === 'test:pass' ? 'passed' : 'failed',
        detail: ev.type === 'test:pass' ? 'Passed' : ev.error?.message ?? 'Failed',
        ...(ev.error && 'expected' in ev.error && ev.error.expected !== undefined ? { expected: ev.error.expected, actual: ev.error.actual } : {}),
      }));
      if (!checks.length) {
        checks.push({ ...base, id: `check:${cf.path}#run`, name: path.posix.basename(cf.path), status: 'failed', detail: run.timedOut ? `Timed out after ${config.testTimeoutMs} ms` : `No test results. ${run.stderr.slice(-800)}` });
      } else if (run.timedOut) {
        checks.push({ ...base, id: `check:${cf.path}#timeout`, name: `${path.posix.basename(cf.path)} timeout`, status: 'failed', detail: `Timed out after ${config.testTimeoutMs} ms` });
      }
      return checks;
    }),
  );
  return results.flat();
}

interface TestEvent {
  type: 'test:pass' | 'test:fail';
  name: string;
  nesting: number;
  error: { message: string; expected?: unknown; actual?: unknown; code: string | null } | null;
}

function execTest(outDir: string, file: string, readable: string[]): Promise<{ events: TestEvent[]; stderr: string; timedOut: boolean }> {
  return new Promise((resolve) => {
    const child = spawn(
      process.execPath,
      [PERMISSION_FLAG, ...readable.map((r) => `--allow-fs-read=${r}`), `--test-reporter=${pathToFileURL(path.join(outDir, '__reporter.mjs')).href}`, '--no-warnings', file],
      { cwd: outDir, env: { PATH: process.env.PATH ?? '', SystemRoot: process.env.SystemRoot ?? '', NODE_ENV: 'test' }, windowsHide: true },
    );
    let stdout = '';
    let stderr = '';
    let timedOut = false;
    const timer = setTimeout(() => {
      timedOut = true;
      child.kill('SIGKILL');
    }, config.testTimeoutMs);
    child.stdout.on('data', (d) => (stdout += d));
    child.stderr.on('data', (d) => (stderr += d));
    child.on('close', () => {
      clearTimeout(timer);
      const events: TestEvent[] = [];
      for (const line of stdout.split('\n')) {
        if (!line.startsWith('{')) continue;
        try {
          events.push(JSON.parse(line));
        } catch {}
      }
      resolve({ events, stderr, timedOut });
    });
  });
}
