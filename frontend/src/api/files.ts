// Reads a folder chosen with <input webkitdirectory>. It keeps source code in every recognized language
// (graph/languages.ts) and the project files the analysis reads, and skips build output, dependencies and
// secrets; the backend filters again on its own (project/paths.ts).
import type { SourceFile } from './types';
import { languageOfPath } from '@/graph/languages';

export const SKIP = /(^|\/)(node_modules|dist|build|out|\.git|\.svn|\.hg|coverage|brain|\.next|\.turbo|\.cache|__checks__|\.vscode|\.idea|\.wrangler|\.vercel|\.netlify|\.svelte-kit|target|__pycache__|\.venv|venv|\.tox|\.mypy_cache|\.pytest_cache|\.gradle)\//;
const PROJECT_FILES = /(^|\/)((tsconfig[^/]*|package|codegraph)\.json|requirements[^/]*\.txt|pyproject\.toml|\.python-version|setup\.cfg|pom\.xml|(build|settings)\.gradle(\.kts)?|[^/]+\.csd|(application|bootstrap)[^/]*\.(properties|ya?ml)|(docker-)?compose[^/]*\.ya?ml|[^/]+\.prisma|[^/]*mapper[^/]*\/[^/]+\.xml|[^/]+Mapper\.xml)$/i;
const SECRET = /(^|\/)(\.env(\..*)?|.*\.(pem|key|p12|pfx)|id_rsa.*|\.npmrc)$/i;
/** JavaScript is kept unless it is minified, vendored or copied as a static asset. */
const SCRIPT = /\.(js|jsx|mjs|cjs)$/i;
const STATIC_SCRIPT = /(^|\/)(public|static|vendor)\/|\.min\.[cm]?js$/i;
const MAX_SCRIPT_BYTES = 512 * 1024;

/** Outputs and attachments (plots, images) are dropped before upload; only cells are analyzed. */
function stripNotebookOutputs(content: string): string {
  try {
    const nb = JSON.parse(content);
    if (!Array.isArray(nb.cells)) return content;
    for (const c of nb.cells) {
      delete c.outputs;
      delete c.attachments;
    }
    return JSON.stringify(nb);
  } catch {
    return content;
  }
}

export interface PickedFolder {
  rootName: string;
  files: SourceFile[];
  /** Files the browser saw before filtering. */
  seen: number;
  skipped: number;
  bytes: number;
}

export function relativePathOf(file: File): string {
  return ((file as File & { webkitRelativePath?: string }).webkitRelativePath || file.name).replace(/\\/g, '/');
}

export function shouldKeep(path: string, size = 0): boolean {
  if (SKIP.test(path) || SECRET.test(path)) return false;
  if (SCRIPT.test(path)) return !STATIC_SCRIPT.test(path) && size <= MAX_SCRIPT_BYTES;
  return PROJECT_FILES.test(path) || languageOfPath(path) !== null;
}

export async function readFolder(list: FileList | File[]): Promise<PickedFolder | null> {
  const all = Array.from(list);
  if (all.length === 0) return null;
  const rootName = relativePathOf(all[0]).split('/')[0] || 'project';
  const files: SourceFile[] = [];
  let bytes = 0;
  for (const f of all) {
    const p = relativePathOf(f);
    if (!shouldKeep(p, f.size)) continue;
    const raw = await f.text();
    const content = /\.ipynb$/i.test(p) ? stripNotebookOutputs(raw) : raw;
    bytes += content.length;
    files.push({ path: p, content });
  }
  files.sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0));
  return { rootName, files, seen: all.length, skipped: all.length - files.length, bytes };
}
