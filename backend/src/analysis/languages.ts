// Every language CodeGraph recognizes by file name, what its parts are called, and which ones an analyzer maps.
// A recognized language without an analyzer is still imported (it shows in the file tree and the language
// summary) and is reported in the coverage notes, so a project never looks smaller than it is.
import type { LanguageId } from '../types.js';

export interface LanguageInfo {
  id: LanguageId;
  name: string;
  /** Lower-case file extensions including the dot. */
  extensions: string[];
  /** Exact file names (lower-case) that belong to the language regardless of extension. */
  fileNames?: string[];
  /** What the five graph levels are called for this language: module, function, statement. */
  terms: { module: string; function: string; statement: string };
}

export const LANGUAGES: LanguageInfo[] = [
  { id: 'typescript', name: 'TypeScript', extensions: ['.ts', '.tsx', '.mts', '.cts'], terms: { module: 'Module', function: 'Function', statement: 'Statement' } },
  { id: 'javascript', name: 'JavaScript', extensions: ['.js', '.jsx', '.mjs', '.cjs'], terms: { module: 'Module', function: 'Function', statement: 'Statement' } },
  { id: 'java', name: 'Java', extensions: ['.java'], terms: { module: 'Class', function: 'Method', statement: 'Statement' } },
  { id: 'python', name: 'Python', extensions: ['.py', '.pyw', '.ipynb'], terms: { module: 'Module', function: 'Function', statement: 'Statement' } },
  { id: 'cobol', name: 'COBOL', extensions: ['.cbl', '.cob', '.cobol', '.cpy', '.cpb', '.copy', '.dcl'], terms: { module: 'Program', function: 'Paragraph', statement: 'Statement' } },
  { id: 'jcl', name: 'JCL', extensions: ['.jcl', '.prc', '.proc'], terms: { module: 'Job', function: 'Step', statement: 'Statement' } },
  { id: 'bms', name: 'CICS BMS', extensions: ['.bms'], terms: { module: 'Mapset', function: 'Map', statement: 'Field' } },
  { id: 'kotlin', name: 'Kotlin', extensions: ['.kt', '.kts'], terms: { module: 'File', function: 'Function', statement: 'Statement' } },
  { id: 'scala', name: 'Scala', extensions: ['.scala'], terms: { module: 'File', function: 'Method', statement: 'Statement' } },
  { id: 'go', name: 'Go', extensions: ['.go'], terms: { module: 'File', function: 'Function', statement: 'Statement' } },
  { id: 'csharp', name: 'C#', extensions: ['.cs'], terms: { module: 'Class', function: 'Method', statement: 'Statement' } },
  { id: 'c', name: 'C', extensions: ['.c', '.h'], terms: { module: 'File', function: 'Function', statement: 'Statement' } },
  { id: 'cpp', name: 'C++', extensions: ['.cpp', '.cc', '.cxx', '.hpp', '.hh', '.hxx'], terms: { module: 'File', function: 'Function', statement: 'Statement' } },
  { id: 'ruby', name: 'Ruby', extensions: ['.rb'], terms: { module: 'File', function: 'Method', statement: 'Statement' } },
  { id: 'php', name: 'PHP', extensions: ['.php'], terms: { module: 'File', function: 'Function', statement: 'Statement' } },
  { id: 'rust', name: 'Rust', extensions: ['.rs'], terms: { module: 'Module', function: 'Function', statement: 'Statement' } },
  { id: 'swift', name: 'Swift', extensions: ['.swift'], terms: { module: 'File', function: 'Function', statement: 'Statement' } },
  { id: 'fortran', name: 'FORTRAN', extensions: ['.f', '.for', '.f77', '.f90', '.f95', '.f03', '.f08'], terms: { module: 'Program unit', function: 'Subroutine', statement: 'Statement' } },
  { id: 'pli', name: 'PL/I', extensions: ['.pli', '.pl1'], terms: { module: 'Program', function: 'Procedure', statement: 'Statement' } },
  { id: 'assembler', name: 'Assembler', extensions: ['.asm', '.mac', '.mlc', '.hlasm'], terms: { module: 'Program', function: 'Routine', statement: 'Instruction' } },
  { id: 'sql', name: 'SQL', extensions: ['.sql', '.ddl'], terms: { module: 'Script', function: 'Statement', statement: 'Column' } },
  { id: 'proto', name: 'Protocol Buffers', extensions: ['.proto'], terms: { module: 'Definition', function: 'Service', statement: 'Field' } },
];

const byId = new Map(LANGUAGES.map((l) => [l.id, l]));
const byExt = new Map<string, LanguageInfo>();
const byName = new Map<string, LanguageInfo>();
for (const l of LANGUAGES) {
  for (const e of l.extensions) byExt.set(e, l);
  for (const n of l.fileNames ?? []) byName.set(n, l);
}

export const languageInfo = (id: LanguageId) => byId.get(id)!;

/** The language of a path by its file name, or null for anything that is not source code. */
export function languageOf(p: string): LanguageInfo | null {
  const base = p.slice(p.lastIndexOf('/') + 1).toLowerCase();
  const named = byName.get(base);
  if (named) return named;
  const dot = base.lastIndexOf('.');
  if (dot <= 0) return null;
  if (base.endsWith('.d.ts')) return byId.get('typescript')!;
  return byExt.get(base.slice(dot)) ?? null;
}

export const isKnownSource = (p: string) => languageOf(p) !== null;
