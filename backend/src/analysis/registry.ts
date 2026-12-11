// Which analyzer maps which language. TypeScript and JavaScript go through the TypeScript compiler
// (analyze.ts), which the workspace calls directly because it also serves the behavior-check runner.
// Every other language registers a LanguageAdapter here.
import type { LanguageId } from '../types.js';
import type { LanguageAdapter } from './adapter.js';
import { languageOf } from './languages.js';
import { pythonAdapter } from './python/adapter.js';
import { javaAdapter } from './java/adapter.js';
import { mainframeAdapter } from './mainframe/adapter.js';
import { sqlAdapter } from './sql/adapter.js';

export const TS_LANGUAGES: LanguageId[] = ['typescript', 'javascript'];

const adapters: LanguageAdapter[] = [mainframeAdapter, javaAdapter, pythonAdapter, sqlAdapter];

/** Adds an adapter (later registrations win for the same language). Returns a function that removes it again. */
export function registerAdapter(a: LanguageAdapter): () => void {
  adapters.unshift(a);
  return () => {
    const i = adapters.indexOf(a);
    if (i >= 0) adapters.splice(i, 1);
  };
}

export const registeredAdapters = (): readonly LanguageAdapter[] => adapters;

export function adapterFor(lang: LanguageId): LanguageAdapter | null {
  return adapters.find((a) => a.languages.includes(lang)) ?? null;
}

export const isAnalyzed = (lang: LanguageId) => TS_LANGUAGES.includes(lang) || adapterFor(lang) !== null;

/** Whether a path is source code that some analyzer maps. */
export function isAnalyzablePath(p: string): boolean {
  const l = languageOf(p);
  if (!l || p.endsWith('.d.ts')) return false;
  return isAnalyzed(l.id);
}
