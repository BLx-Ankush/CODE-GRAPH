// npm dependencies for analysis and behavior checks.
//
// Imported folders arrive without node_modules. Type-checking them bare turns
// every use of a package (zod, hono, react, Workers globals...) into errors
// the real project does not have, and checks cannot load packages at runtime.
// So before a project is analyzed, the packages its package.json files declare
// are installed into a shared cache keyed by the dependency lists:
//  - only for package.json files that own TypeScript sources in the project;
//  - registry packages only (no file:, link:, workspace:, git or URL specs,
//    and no names of the project's own packages, to avoid dependency confusion);
//  - `--ignore-scripts`, so nothing from the packages runs during install;
//  - one install per distinct dependency list, reused by later analyses,
//    candidates and other projects; failures are retried after a pause.
// When an install cannot run (offline, private registry, timeout) the analysis
// still happens without the packages, and the snapshot says so.
import { spawn } from 'node:child_process';
import fsSync from 'node:fs';
import fs from 'node:fs/promises';
import path from 'node:path';
import { config } from '../config.js';
import type { DependencySummary, SourceFile } from '../types.js';
import { readJson, sha256, writeJson } from '../util.js';

/** A package directory of the project ('' is the root) and the installed node_modules that serve it. */
export interface DepRoot {
  dir: string;
  modulesDir: string;
  packages: number;
}

export interface DependencyReport {
  summary: DependencySummary;
  roots: DepRoot[];
  notes: string[];
  reasons: string[];
}

interface Plan {
  dir: string;
  key: string;
  manifest: Record<string, unknown>;
  skipped: string[];
}

interface InstallRecord {
  ok: boolean;
  at: number;
  ms: number;
  packages: number;
  error?: string;
  /** Direct dependencies the registry refused (private scope, typo); the rest was installed without them. */
  dropped?: string[];
}

const NAME = /^(@[a-z0-9][\w.-]*\/)?[a-z0-9][\w.-]*$/i;
const RANGE = /^[\w.^~<>=|*+ -]*$/;
const ALIAS = /^npm:(@[a-z0-9][\w.-]*\/)?[a-z0-9][\w.-]*(@[\w.^~<>=|*+ -]+)?$/i;
const RETRY_AFTER_MS = 10 * 60 * 1000;
const MARKER = 'codegraph-deps.json';
const inflight = new Map<string, Promise<InstallRecord>>();

const isManifest = (p: string) => p === 'package.json' || p.endsWith('/package.json');
const dirOf = (p: string) => (p.includes('/') ? p.slice(0, p.lastIndexOf('/')) : '');

/** Package directories that own at least one TypeScript source, nearest package.json wins. */
function ownedManifests(files: SourceFile[]): string[] {
  const dirs = new Set(files.filter((f) => isManifest(f.path)).map((f) => dirOf(f.path)));
  const owned = new Set<string>();
  for (const f of files) {
    if (!/\.(ts|tsx|mts|cts)$/i.test(f.path)) continue;
    let d = dirOf(f.path);
    for (;;) {
      if (dirs.has(d)) {
        owned.add(d);
        break;
      }
      if (d === '') break;
      d = dirOf(d);
    }
  }
  return [...owned].sort();
}

function planFor(files: SourceFile[]): { plans: Plan[]; reasons: string[] } {
  const reasons: string[] = [];
  const parsed = new Map<string, Record<string, any>>();
  for (const f of files) {
    if (!isManifest(f.path)) continue;
    try {
      const j = JSON.parse(f.content);
      if (j && typeof j === 'object') parsed.set(dirOf(f.path), j);
    } catch {
      reasons.push(`${f.path} could not be parsed, so its dependencies were not installed.`);
    }
  }
  const localNames = new Set([...parsed.values()].map((j) => j.name).filter((n): n is string => typeof n === 'string'));
  const plans: Plan[] = [];
  for (const dir of ownedManifests(files)) {
    const j = parsed.get(dir);
    if (!j) continue;
    const skipped: string[] = [];
    const pick = (deps: unknown) => {
      const out: Record<string, string> = {};
      if (!deps || typeof deps !== 'object') return out;
      for (const [name, spec] of Object.entries(deps as Record<string, unknown>)) {
        const s = typeof spec === 'string' ? spec.trim() : '';
        if (!NAME.test(name) || localNames.has(name) || !(RANGE.test(s) || ALIAS.test(s))) skipped.push(name);
        else out[name] = s;
      }
      return Object.fromEntries(Object.entries(out).sort(([a], [b]) => (a < b ? -1 : 1)));
    };
    const dependencies = pick(j.dependencies);
    const devDependencies = pick(j.devDependencies);
    if (!Object.keys(dependencies).length && !Object.keys(devDependencies).length) continue;
    // Only flat "package": "range" overrides; nested trees and non-registry specs are dropped like other specs.
    const overrides = Object.fromEntries(
      Object.entries(j.overrides && typeof j.overrides === 'object' ? (j.overrides as Record<string, unknown>) : {}).filter(
        ([name, spec]) => NAME.test(name) && typeof spec === 'string' && (RANGE.test(spec.trim()) || ALIAS.test(spec.trim())),
      ),
    );
    const body = { dependencies, devDependencies, ...(Object.keys(overrides).length ? { overrides } : {}) };
    const key = sha256(JSON.stringify(body)).slice(0, 16);
    plans.push({ dir, key, skipped, manifest: { name: `codegraph-deps-${key}`, version: '0.0.0', private: true, ...body } });
  }
  return { plans, reasons };
}

/** Stable signature of what analysis would install for these files ('none' when nothing). */
export function dependencyKey(files: SourceFile[]): string {
  if (!config.deps.enabled) return 'disabled';
  const { plans } = planFor(files);
  return plans.length ? plans.map((p) => `${p.dir || '.'}=${p.key}`).join(',') : 'none';
}

function npmCommand(): { cmd: string; pre: string[]; shell: boolean } {
  const nodeDir = path.dirname(process.execPath);
  const candidates = [
    process.env.NPM_CLI_JS,
    process.env.npm_execpath && /npm-cli\.js$/.test(process.env.npm_execpath) ? process.env.npm_execpath : undefined,
    path.join(nodeDir, 'node_modules', 'npm', 'bin', 'npm-cli.js'),
    path.join(nodeDir, '..', 'lib', 'node_modules', 'npm', 'bin', 'npm-cli.js'),
  ];
  for (const c of candidates) if (c && fsSync.existsSync(c)) return { cmd: process.execPath, pre: [c], shell: false };
  return { cmd: process.platform === 'win32' ? 'npm.cmd' : 'npm', pre: [], shell: process.platform === 'win32' };
}

function runNpm(cwd: string, args: string[], timeoutMs: number): Promise<{ code: number | null; out: string; timedOut: boolean }> {
  const { cmd, pre, shell } = npmCommand();
  // The model key and other backend secrets are not needed by npm.
  const env = Object.fromEntries(Object.entries(process.env).filter(([k]) => !/^(AI_|GEMINI_)/.test(k)));
  // On Vercel the home folder is read-only, so npm's cache and logs go next to the installs.
  if (process.env.VERCEL && !env.npm_config_cache) env.npm_config_cache = path.join(config.deps.dir, '.npm-cache');
  return new Promise((resolve) => {
    const child = spawn(cmd, [...pre, ...args], {
      cwd,
      shell,
      windowsHide: true,
      env: { ...env, npm_config_update_notifier: 'false', npm_config_fund: 'false', npm_config_audit: 'false' },
    });
    let out = '';
    let timedOut = false;
    const keep = (d: Buffer) => {
      out = (out + d.toString()).slice(-6000);
    };
    child.stdout.on('data', keep);
    child.stderr.on('data', keep);
    const timer = setTimeout(() => {
      timedOut = true;
      child.kill('SIGKILL');
    }, timeoutMs);
    child.on('error', (e) => {
      out += `\n${e.message}`;
    });
    child.on('close', (code) => {
      clearTimeout(timer);
      resolve({ code, out, timedOut });
    });
  });
}

async function countPackages(modulesDir: string): Promise<number> {
  let n = 0;
  for (const e of await fs.readdir(modulesDir, { withFileTypes: true }).catch(() => [])) {
    if (!e.isDirectory() || e.name.startsWith('.')) continue;
    if (e.name.startsWith('@')) n += (await fs.readdir(path.join(modulesDir, e.name)).catch(() => [])).length;
    else n++;
  }
  return n;
}

const firstError = (out: string) =>
  out
    .split('\n')
    .map((l) => l.replace(/^npm (error|ERR!)\s*/i, '').trim())
    .find((l) => l && !/^(code|errno|syscall|A complete log|Log files|\d{4}-)/i.test(l))
    ?.slice(0, 240) ?? 'npm exited with an error';

/** Direct dependencies the registry answered 404, 401 or 403 for. */
function refused(out: string, manifest: Record<string, unknown>): string[] {
  const direct = new Set([...Object.keys((manifest.dependencies as object) ?? {}), ...Object.keys((manifest.devDependencies as object) ?? {})]);
  const names = new Set<string>();
  for (const m of out.matchAll(/\b(?:404|401|403)\b[^\n]*?GET https?:\/\/[^/\s]+\/((?:@[^/\s%]+(?:%2f|\/))?[^/\s?]+)/gi)) {
    const name = decodeURIComponent(m[1]).replace(/%2f/i, '/');
    if (direct.has(name)) names.add(name);
  }
  return [...names];
}

const without = (manifest: Record<string, unknown>, names: string[]) => {
  const strip = (deps: unknown) => Object.fromEntries(Object.entries((deps as Record<string, string>) ?? {}).filter(([n]) => !names.includes(n)));
  return { ...manifest, dependencies: strip(manifest.dependencies), devDependencies: strip(manifest.devDependencies) };
};

async function install(plan: Plan): Promise<InstallRecord> {
  const dir = path.join(config.deps.dir, plan.key);
  const marker = path.join(dir, MARKER);
  const prior = await readJson<InstallRecord>(marker);
  if (prior?.ok && fsSync.existsSync(path.join(dir, 'node_modules'))) return prior;
  if (prior && !prior.ok && Date.now() - prior.at < RETRY_AFTER_MS) return prior;
  await fs.mkdir(dir, { recursive: true });
  await writeJson(path.join(dir, 'package.json'), plan.manifest);
  const base = ['install', '--ignore-scripts', '--no-audit', '--no-fund', '--omit=optional', '--no-package-lock', '--no-progress', '--loglevel=error', '--prefer-offline'];
  const t0 = Date.now();
  let args = base;
  let r = await runNpm(dir, args, config.deps.timeoutMs);
  // Peer ranges that npm cannot reconcile without the project's lockfile: install the declared versions anyway.
  if (r.code !== 0 && !r.timedOut && /ERESOLVE/.test(r.out)) r = await runNpm(dir, (args = [...base, '--legacy-peer-deps']), config.deps.timeoutMs);
  // One package the public registry does not have (a private scope, a typo) should not cost all the others.
  let dropped: string[] = [];
  if (r.code !== 0 && !r.timedOut) {
    dropped = refused(r.out, plan.manifest);
    if (dropped.length) {
      await writeJson(path.join(dir, 'package.json'), without(plan.manifest, dropped));
      r = await runNpm(dir, args, config.deps.timeoutMs);
    }
  }
  const ms = Date.now() - t0;
  const ok = r.code === 0 && !r.timedOut;
  const rec: InstallRecord = ok
    ? { ok, at: Date.now(), ms, packages: await countPackages(path.join(dir, 'node_modules')), ...(dropped.length ? { dropped } : {}) }
    : { ok, at: Date.now(), ms, packages: 0, error: r.timedOut ? `npm install did not finish within ${Math.round(config.deps.timeoutMs / 1000)} s` : firstError(r.out) };
  await writeJson(marker, rec);
  return rec;
}

function installOnce(plan: Plan): Promise<InstallRecord> {
  let p = inflight.get(plan.key);
  if (!p) {
    p = install(plan).finally(() => inflight.delete(plan.key));
    inflight.set(plan.key, p);
  }
  return p;
}

/** Makes sure the packages these files declare are installed, and says how analysis can use them. */
export async function ensureDependencies(files: SourceFile[]): Promise<DependencyReport> {
  const t0 = Date.now();
  if (!config.deps.enabled) {
    return { summary: { status: 'disabled', key: 'disabled', roots: [], ms: 0 }, roots: [], notes: ['Dependency installation is off (DEPS_INSTALL=off); packages were not available to the analysis.'], reasons: [] };
  }
  const { plans, reasons } = planFor(files);
  if (!plans.length) return { summary: { status: 'none', key: 'none', roots: [], ms: 0 }, roots: [], notes: [], reasons };
  const notes: string[] = [];
  const roots: DepRoot[] = [];
  const failed: string[] = [];
  let fresh = false;
  const results = await Promise.all(plans.map(async (p) => ({ p, rec: await installOnce(p) })));
  for (const { p, rec } of results) {
    const where = p.dir ? `${p.dir}/package.json` : 'package.json';
    if (p.skipped.length) notes.push(`${where}: ${p.skipped.length} dependenc${p.skipped.length === 1 ? 'y is' : 'ies are'} not a registry package (workspace, file, git or URL) and ${p.skipped.length === 1 ? 'was' : 'were'} not installed: ${p.skipped.slice(0, 6).join(', ')}${p.skipped.length > 6 ? ', …' : ''}.`);
    if (rec.ok) {
      roots.push({ dir: p.dir, modulesDir: path.join(config.deps.dir, p.key, 'node_modules'), packages: rec.packages });
      if (rec.at >= t0) fresh = true;
      if (rec.dropped?.length) {
        failed.push(where);
        reasons.push(`${where}: the npm registry refused ${rec.dropped.join(', ')} (private, renamed or misspelled), so ${rec.dropped.length === 1 ? 'it was' : 'they were'} left out; the other packages were installed. Findings that involve ${rec.dropped.length === 1 ? 'it' : 'them'} may not exist in the real project.`);
      }
    } else {
      failed.push(where);
      reasons.push(`npm dependencies of ${where} could not be installed (${rec.error}). Findings that involve packages, such as implicit any or missing globals, may not exist in the real project.`);
    }
  }
  const total = roots.reduce((n, r) => n + r.packages, 0);
  if (roots.length) notes.push(`${fresh ? 'Installed' : 'Used cached'} ${total} npm package${total === 1 ? '' : 's'} from ${roots.map((r) => (r.dir ? `${r.dir}/package.json` : 'package.json')).join(', ')} for type analysis and checks (registry packages only, install scripts disabled).`);
  const status: DependencySummary['status'] = !failed.length ? (fresh ? 'installed' : 'cached') : roots.length ? 'partial' : 'failed';
  return {
    summary: { status, key: plans.map((p) => `${p.dir || '.'}=${p.key}`).join(','), roots: roots.map((r) => ({ dir: r.dir, packages: r.packages })), ms: Date.now() - t0, ...(failed.length ? { message: reasons.at(-1) } : {}) },
    roots,
    notes,
    reasons,
  };
}
