// Reads a folder chosen with <input webkitdirectory>. The filter matches
// FRONTEND_INTEGRATION.md §4 plus JavaScript sources (mapped, not
// type-checked); the backend filters again on its own (project/paths.ts).
import type { SourceFile } from './types';

export const SKIP = /(^|\/)(node_modules|dist|build|out|\.git|\.svn|\.hg|coverage|brain|\.next|\.turbo|\.cache|__checks__|\.vscode|\.idea|\.wrangler|\.vercel|\.netlify|\.svelte-kit)\//;
export const KEEP = /\.(ts|tsx|mts|cts)$|(^|\/)(tsconfig[^/]*|package|codegraph)\.json$/;
/** JavaScript is kept unless it is minified, vendored or copied as a static asset. */
const SCRIPT = /\.(js|jsx|mjs|cjs)$/i;
const STATIC_SCRIPT = /(^|\/)(public|static|vendor)\/|\.min\.[cm]?js$/i;
const MAX_SCRIPT_BYTES = 512 * 1024;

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
  if (SKIP.test(path)) return false;
  if (SCRIPT.test(path)) return !STATIC_SCRIPT.test(path) && size <= MAX_SCRIPT_BYTES;
  return KEEP.test(path);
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
    const content = await f.text();
    bytes += content.length;
    files.push({ path: p, content });
  }
  files.sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0));
  return { rootName, files, seen: all.length, skipped: all.length - files.length, bytes };
}
