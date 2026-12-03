import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import type { SourceFile } from './types.js';

export const sha256 = (s: string) => crypto.createHash('sha256').update(s).digest('hex');
export const shortHash = (s: string, n = 10) => sha256(s).slice(0, n);
export const randomId = (prefix: string) => `${prefix}-${crypto.randomBytes(5).toString('hex')}`;
export const nowIso = () => new Date().toISOString();

export function fingerprint(files: SourceFile[]): string {
  const h = crypto.createHash('sha256');
  for (const f of [...files].sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0))) {
    h.update(f.path);
    h.update('\0');
    h.update(f.content);
    h.update('\0');
  }
  return `sha256:${h.digest('hex')}`;
}

export async function writeFileAtomic(file: string, data: string) {
  await fs.mkdir(path.dirname(file), { recursive: true });
  const tmp = `${file}.${process.pid}.${Date.now()}.tmp`;
  await fs.writeFile(tmp, data, 'utf8');
  await renameRetry(tmp, file);
}

export async function renameRetry(from: string, to: string) {
  for (let i = 0; ; i++) {
    try {
      await fs.rename(from, to);
      return;
    } catch (e: any) {
      if (i >= 8 || !['EPERM', 'EBUSY', 'EACCES'].includes(e.code)) throw e;
      await new Promise((r) => setTimeout(r, 50 * (i + 1)));
    }
  }
}

export async function readJson<T>(file: string): Promise<T | null> {
  try {
    return JSON.parse(await fs.readFile(file, 'utf8')) as T;
  } catch (e: any) {
    if (e.code === 'ENOENT') return null;
    throw e;
  }
}

export const writeJson = (file: string, data: unknown) => writeFileAtomic(file, JSON.stringify(data, null, 2));

export async function listFilesRecursive(root: string, rel = ''): Promise<string[]> {
  const out: string[] = [];
  let entries: import('node:fs').Dirent[];
  try {
    entries = await fs.readdir(path.join(root, rel), { withFileTypes: true });
  } catch (e: any) {
    if (e.code === 'ENOENT') return out;
    throw e;
  }
  for (const e of entries) {
    const r = rel ? `${rel}/${e.name}` : e.name;
    if (e.isDirectory()) out.push(...(await listFilesRecursive(root, r)));
    else if (e.isFile()) out.push(r);
  }
  return out;
}

export async function readTree(root: string): Promise<SourceFile[]> {
  const paths = await listFilesRecursive(root);
  return Promise.all(paths.map(async (p) => ({ path: p, content: (await fs.readFile(path.join(root, p), 'utf8')).replace(/\r\n/g, '\n') })));
}

export async function writeTree(root: string, files: SourceFile[]) {
  for (const f of files) {
    const target = path.join(root, ...f.path.split('/'));
    await fs.mkdir(path.dirname(target), { recursive: true });
    await fs.writeFile(target, f.content, 'utf8');
  }
}

const locks = new Map<string, Promise<unknown>>();
export function withLock<T>(key: string, fn: () => Promise<T>): Promise<T> {
  const prev = locks.get(key) ?? Promise.resolve();
  const next = prev.then(fn, fn);
  locks.set(key, next.catch(() => undefined));
  return next;
}

export function lineOf(text: string, pos: number) {
  let line = 1;
  for (let i = 0; i < pos && i < text.length; i++) if (text.charCodeAt(i) === 10) line++;
  return line;
}

export function numbered(content: string, start = 1, end?: number) {
  const lines = content.split('\n');
  const last = Math.min(end ?? lines.length, lines.length);
  const out: string[] = [];
  for (let i = start; i <= last; i++) out.push(`${String(i).padStart(4)}| ${lines[i - 1]}`);
  return out.join('\n');
}
