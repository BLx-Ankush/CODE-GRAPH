// Reads a folder chosen with <input webkitdirectory>. The filter matches
// FRONTEND_INTEGRATION.md §4; the backend filters again on its own.
import type { SourceFile } from './types';

export const SKIP = /(^|\/)(node_modules|dist|build|\.git|coverage|brain)\//;
export const KEEP = /\.(ts|tsx|mts|cts)$|(^|\/)(tsconfig[^/]*|package|codegraph)\.json$/;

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

export function shouldKeep(path: string): boolean {
  return !SKIP.test(path) && KEEP.test(path);
}

export async function readFolder(list: FileList | File[]): Promise<PickedFolder | null> {
  const all = Array.from(list);
  if (all.length === 0) return null;
  const rootName = relativePathOf(all[0]).split('/')[0] || 'project';
  const files: SourceFile[] = [];
  let bytes = 0;
  for (const f of all) {
    const p = relativePathOf(f);
    if (!shouldKeep(p)) continue;
    const content = await f.text();
    bytes += content.length;
    files.push({ path: p, content });
  }
  files.sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0));
  return { rootName, files, seen: all.length, skipped: all.length - files.length, bytes };
}
