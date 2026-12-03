import path from 'node:path';
import fs from 'node:fs';
import { config } from '../config.js';
import { readJson, writeJson, shortHash } from '../util.js';

export interface Recording {
  op: string;
  fingerprint: string;
  target: string;
  request: string;
  response: unknown;
  recordedAt: string;
}

const memory = new Map<string, Recording[]>();
const dir = () => path.join(config.dataDir, 'recordings');
const fileFor = (fp: string) => path.join(dir(), `${shortHash(fp, 16)}.json`);

async function load(fp: string): Promise<Recording[]> {
  if (!memory.has(fp)) memory.set(fp, (await readJson<Recording[]>(fileFor(fp))) ?? []);
  return memory.get(fp)!;
}

export function seedRecording(r: Recording) {
  const list = memory.get(r.fingerprint) ?? [];
  if (!list.some((x) => x.op === r.op && x.target === r.target)) list.push(r);
  memory.set(r.fingerprint, list);
}

export async function saveRecording(r: Recording) {
  const list = await load(r.fingerprint);
  const i = list.findIndex((x) => x.op === r.op && x.target === r.target);
  if (i >= 0) list[i] = r;
  else list.push(r);
  await writeJson(fileFor(r.fingerprint), list);
}

export async function findRecording(op: string, fp: string, target: string): Promise<Recording | null> {
  const list = await load(fp);
  return list.find((x) => x.op === op && x.target === target) ?? null;
}

export function hasRecordingsSync(fp: string): boolean {
  if (memory.get(fp)?.length) return true;
  return fs.existsSync(fileFor(fp));
}
