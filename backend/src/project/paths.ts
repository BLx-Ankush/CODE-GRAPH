import path from 'node:path';
import { ApiError } from '../errors.js';
import { config } from '../config.js';
import type { SourceFile } from '../types.js';
import { languageOf, LANGUAGES } from '../analysis/languages.js';
import { isAnalyzablePath, isAnalyzed } from '../analysis/registry.js';
import { notebookToPython } from '../analysis/python/notebook.js';
import { maskSecrets } from '../analysis/frameworks/secrets.js';

const EXCLUDED_DIRS = new Set(['node_modules', 'dist', 'build', 'out', '.git', '.svn', '.hg', 'coverage', 'brain', '.next', '.turbo', '.cache', '__checks__', '.vscode', '.idea', '.wrangler', '.vercel', '.netlify', '.svelte-kit', 'target', '__pycache__', '.venv', 'venv', '.tox', '.mypy_cache', '.pytest_cache', '.gradle']);
/** Static or vendored script folders: copied as-is by bundlers, not part of the module graph. */
const STATIC_DIRS = new Set(['public', 'static', 'vendor']);
const SECRET = /(^|\/)(\.env(\..*)?|.*\.(pem|key|p12|pfx)|id_rsa.*|\.npmrc)$/i;
const ACCEPTED = /\.(ts|tsx|mts|cts)$/i;
/** JavaScript sources are mapped (modules, functions, imports, calls) but only type-checked when the project opts in. */
const SCRIPT = /\.(js|jsx|mjs|cjs)$/i;
const MAX_SCRIPT_BYTES = 512 * 1024;
const CONFIG = /(^|\/)(tsconfig[^/]*\.json|package\.json|codegraph\.json|requirements[^/]*\.txt|pyproject\.toml|\.python-version|setup\.cfg|pom\.xml|(build|settings)\.gradle(\.kts)?|[^/]+\.csd|(application|bootstrap)[^/]*\.(properties|ya?ml)|(docker-)?compose[^/]*\.ya?ml|[^/]+\.prisma|[^/]*mapper[^/]*\/[^/]+\.xml|[^/]+Mapper\.xml)$/i;
const mib = (b: number) => `${Math.round(b / 1048576)} MiB`;

export function normalizePath(raw: string): string {
  if (typeof raw !== 'string' || raw.length === 0) throw bad(`Empty path`);
  if (raw.includes('\0')) throw bad(`Path contains a null byte: ${JSON.stringify(raw)}`);
  const slashed = raw.replace(/\\/g, '/');
  if (slashed.startsWith('/') || /^[a-zA-Z]:/.test(slashed) || slashed.startsWith('//')) throw bad(`Absolute paths are not allowed: ${raw}`);
  const norm = path.posix.normalize(slashed).replace(/^(\.\/)+/, '');
  if (norm === '.' || norm === '' || norm.split('/').includes('..')) throw bad(`Path escapes the project folder: ${raw}`);
  return norm.replace(/\/$/, '');
}

const bad = (m: string) => new ApiError(400, 'INVALID_IMPORT', m);

export function classify(p: string): 'accept' | 'excluded' | 'secret' | 'unsupported' {
  const parts = p.split('/');
  if (parts.slice(0, -1).some((d) => EXCLUDED_DIRS.has(d))) return 'excluded';
  if (SECRET.test(p)) return 'secret';
  if (SCRIPT.test(p)) return /\.min\.[cm]?js$/i.test(p) || parts.slice(0, -1).some((d) => STATIC_DIRS.has(d)) ? 'excluded' : 'accept';
  // Source code in any recognized language is kept, analyzed or not, so the project's real extent shows.
  if (ACCEPTED.test(p) || CONFIG.test(p) || languageOf(p)) return 'accept';
  return 'unsupported';
}

/** Languages with an analyzer, for messages. */
const analyzedNames = () => LANGUAGES.filter((l) => isAnalyzed(l.id)).map((l) => l.name).join(', ');

export interface FilteredInput {
  files: SourceFile[];
  skipped: { path: string; reason: string }[];
  /** Files whose secret values were replaced before storage, and how many values each had. */
  masked: { path: string; count: number }[];
}

export function filterInput(input: { path: string; content: string }[], stripRoot = false): FilteredInput {
  if (!Array.isArray(input) || input.length === 0) throw new ApiError(400, 'EMPTY_PROJECT', `No files were submitted. Select a folder containing source code (${analyzedNames()}).`);
  let entries = input.map((f) => {
    if (!f || typeof f.content !== 'string') throw bad(`File ${JSON.stringify(f?.path)} has no text content`);
    return { path: normalizePath(f.path), content: f.content.replace(/\r\n/g, '\n') };
  });
  if (stripRoot) entries = stripCommonRoot(entries);
  const seen = new Set<string>();
  const files: SourceFile[] = [];
  const skipped: { path: string; reason: string }[] = [];
  const masked: { path: string; count: number }[] = [];
  let bytes = 0;
  for (const e of entries) {
    const key = e.path.toLowerCase();
    if (seen.has(key)) throw bad(`Duplicate path after normalization: ${e.path}`);
    seen.add(key);
    const c = classify(e.path);
    if (c !== 'accept') {
      skipped.push({ path: e.path, reason: c });
      continue;
    }
    // A very large script is almost always a generated bundle.
    if (SCRIPT.test(e.path) && Buffer.byteLength(e.content, 'utf8') > MAX_SCRIPT_BYTES) {
      skipped.push({ path: e.path, reason: 'excluded' });
      continue;
    }
    if (/\.ipynb$/i.test(e.path)) {
      const script = notebookToPython(e.content);
      if (script === null) {
        skipped.push({ path: e.path, reason: 'unsupported' });
        continue;
      }
      e.content = script;
    }
    const secret = maskSecrets(e.path, e.content);
    if (secret.masked) {
      e.content = secret.content;
      masked.push({ path: e.path, count: secret.masked });
    }
    bytes += Buffer.byteLength(e.content, 'utf8');
    files.push(e);
  }
  if (files.length > config.limits.maxFiles) throw new ApiError(413, 'LIMIT_EXCEEDED', `Too many accepted files (${files.length}). The limit is ${config.limits.maxFiles}. Select a smaller folder or remove generated sources.`);
  if (bytes > config.limits.maxBytes) throw new ApiError(413, 'LIMIT_EXCEEDED', `Accepted files total ${(bytes / 1048576).toFixed(1)} MiB. The limit is ${mib(config.limits.maxBytes)}.`);
  if (!files.some((f) => isAnalyzablePath(f.path))) {
    const found = [...new Set(files.map((f) => languageOf(f.path)?.name).filter(Boolean))];
    throw new ApiError(400, 'EMPTY_PROJECT', `The selection contains no source files CodeGraph can analyze (${analyzedNames()}).${found.length ? ` It has ${found.join(', ')}, which ${found.length === 1 ? 'has' : 'have'} no analyzer yet.` : ''}`);
  }
  files.sort((a, b) => (a.path < b.path ? -1 : 1));
  return { files, skipped, masked };
}

function stripCommonRoot(entries: SourceFile[]): SourceFile[] {
  const root = entries[0].path.split('/')[0];
  if (!entries.every((e) => e.path.startsWith(root + '/'))) return entries;
  return entries.map((e) => ({ ...e, path: e.path.slice(root.length + 1) }));
}

export const isTestPath = (p: string) =>
  /(^|\/)(__tests__|tests?|e2e)\//.test(p) ||
  /\.(test|spec)\.[cm]?[jt]sx?$/.test(p) ||
  /(^|\/)(test_[^/]*|[^/]*_test|conftest)\.py$/.test(p) ||
  /(^|\/)[A-Z]\w*(Test|Tests|IT)\.(java|kt|scala)$/.test(p);
export const isSourcePath = (p: string) => ACCEPTED.test(p) || SCRIPT.test(p);
export const isScriptPath = (p: string) => SCRIPT.test(p);
/** Build and tool configuration (vite.config.js, vitest.config.ts, tailwind.config.js, ...): compiled, not mapped. */
export const isToolingConfig = (p: string) => /(^|\/)[\w-]+(\.[\w-]+)*\.config\.[cm]?[jt]s$/.test(p) || /(^|\/)\.(eslintrc|prettierrc|babelrc)\.[cm]?js$/.test(p);
