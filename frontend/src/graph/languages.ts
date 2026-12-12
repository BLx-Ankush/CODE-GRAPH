// Language names, file extensions and what each graph level is called in each language. Mirrors
// backend/src/analysis/languages.ts; the live service's /api/health says which languages are analyzed.
import type { GraphNode, LanguageId } from '@/api/types';
import type { GraphIndex } from './model';

export interface LanguageTerms {
  module: string;
  function: string;
  statement: string;
}

interface Info {
  name: string;
  extensions: string[];
  terms: LanguageTerms;
}

const T = (module: string, fn: string, statement = 'Statement'): LanguageTerms => ({ module, function: fn, statement });

export const LANGUAGES: Record<LanguageId, Info> = {
  typescript: { name: 'TypeScript', extensions: ['.ts', '.tsx', '.mts', '.cts'], terms: T('Module', 'Function') },
  javascript: { name: 'JavaScript', extensions: ['.js', '.jsx', '.mjs', '.cjs'], terms: T('Module', 'Function') },
  java: { name: 'Java', extensions: ['.java'], terms: T('Class', 'Method') },
  python: { name: 'Python', extensions: ['.py', '.pyw', '.ipynb'], terms: T('Module', 'Function') },
  cobol: { name: 'COBOL', extensions: ['.cbl', '.cob', '.cobol', '.cpy', '.cpb', '.copy', '.dcl'], terms: T('Program', 'Paragraph') },
  jcl: { name: 'JCL', extensions: ['.jcl', '.prc', '.proc'], terms: T('Job', 'Step') },
  bms: { name: 'CICS BMS', extensions: ['.bms'], terms: T('Mapset', 'Map', 'Field') },
  kotlin: { name: 'Kotlin', extensions: ['.kt', '.kts'], terms: T('File', 'Function') },
  scala: { name: 'Scala', extensions: ['.scala'], terms: T('File', 'Method') },
  go: { name: 'Go', extensions: ['.go'], terms: T('File', 'Function') },
  csharp: { name: 'C#', extensions: ['.cs'], terms: T('Class', 'Method') },
  c: { name: 'C', extensions: ['.c', '.h'], terms: T('File', 'Function') },
  cpp: { name: 'C++', extensions: ['.cpp', '.cc', '.cxx', '.hpp', '.hh', '.hxx'], terms: T('File', 'Function') },
  ruby: { name: 'Ruby', extensions: ['.rb'], terms: T('File', 'Method') },
  php: { name: 'PHP', extensions: ['.php'], terms: T('File', 'Function') },
  rust: { name: 'Rust', extensions: ['.rs'], terms: T('Module', 'Function') },
  swift: { name: 'Swift', extensions: ['.swift'], terms: T('File', 'Function') },
  fortran: { name: 'FORTRAN', extensions: ['.f', '.for', '.f77', '.f90', '.f95', '.f03', '.f08'], terms: T('Program unit', 'Subroutine') },
  pli: { name: 'PL/I', extensions: ['.pli', '.pl1'], terms: T('Program', 'Procedure') },
  assembler: { name: 'Assembler', extensions: ['.asm', '.mac', '.mlc', '.hlasm'], terms: T('Program', 'Routine', 'Instruction') },
  sql: { name: 'SQL', extensions: ['.sql', '.ddl'], terms: T('Script', 'Statement', 'Column') },
  proto: { name: 'Protocol Buffers', extensions: ['.proto'], terms: T('Definition', 'Service', 'Field') },
};

const DEFAULT_TERMS = T('Module', 'Function');
const byExt = new Map<string, LanguageId>();
for (const [id, l] of Object.entries(LANGUAGES) as [LanguageId, Info][]) for (const e of l.extensions) byExt.set(e, id);

export function languageOfPath(p: string): LanguageId | null {
  const base = p.slice(p.lastIndexOf('/') + 1).toLowerCase();
  if (base.endsWith('.d.ts')) return 'typescript';
  const dot = base.lastIndexOf('.');
  return dot > 0 ? (byExt.get(base.slice(dot)) ?? null) : null;
}

/** The language of a node: its own, or its module's (functions and statements inherit it). */
export function languageOfNode(idx: GraphIndex, id: string): LanguageId | null {
  let cur: GraphNode | undefined = idx.byId.get(id);
  const seen = new Set<string>();
  while (cur && !seen.has(cur.id)) {
    if (cur.detail?.language) return cur.detail.language;
    if (cur.kind === 'module') return cur.detail?.path ? languageOfPath(cur.detail.path) : null;
    seen.add(cur.id);
    cur = cur.parentId ? idx.byId.get(cur.parentId) : undefined;
  }
  return null;
}

export const termsFor = (lang: LanguageId | null): LanguageTerms => (lang ? LANGUAGES[lang]?.terms : undefined) ?? DEFAULT_TERMS;

const RESOURCE: Record<string, string> = {
  database: 'Database', table: 'Table', dataset: 'Dataset', file: 'File', queue: 'Queue', topic: 'Topic', api: 'External API',
  program: 'External program', transaction: 'Transaction', screen: 'Screen', cache: 'Cache', 'auth-provider': 'Identity provider', package: 'Package', service: 'Service',
  model: 'ML model',
};

/** Roles whose name is more exact than the language's level term. */
const ROLE: Record<string, string> = {
  copybook: 'Copybook', 'procedure-copybook': 'Copybook', 'screen-copybook': 'Screen copybook', 'cics-program': 'CICS program', section: 'Section',
  job: 'Job', proc: 'Procedure', 'instream-proc': 'In-stream procedure', step: 'Step', mapset: 'Mapset', map: 'Map',
  interface: 'Interface', enum: 'Enum', record: 'Record', annotation: 'Annotation',
  notebook: 'Notebook', package: 'Package', cell: 'Cell', method: 'Method',
  controller: 'Controller', 'controller-advice': 'Controller advice', service: 'Service', repository: 'Repository', entity: 'Entity', configuration: 'Configuration class',
  'security-config': 'Security configuration', 'http-client': 'HTTP client', application: 'Application entry',
  route: 'Route handler', 'message-listener': 'Message listener', scheduled: 'Scheduled job', 'event-listener': 'Event listener', task: 'Background task',
  config: 'Configuration', deployment: 'Deployment', schema: 'Schema', 'data-script': 'Data script', 'table-definition': 'Table definition', view: 'View',
};

/** What to call a node in its own language: "Class", "Paragraph", "Job", "Table"… */
export function typeLabelOf(idx: GraphIndex, id: string, fallback?: string): string {
  const n = idx.byId.get(id);
  if (!n) return fallback ?? 'Component';
  if (n.kind === 'resource') return (Object.hasOwn(RESOURCE, n.detail?.resourceType ?? '') ? RESOURCE[n.detail!.resourceType!] : undefined) ?? 'External system';
  if (n.kind === 'application') return 'Application';
  if (n.kind === 'feature') return n.detail?.role === 'external' ? 'External systems' : 'Feature';
  // Own keys only: a Java role named `constructor` must not resolve to Object.prototype.constructor.
  if ((n.kind === 'module' || n.kind === 'function') && n.detail?.role && Object.hasOwn(ROLE, n.detail.role)) return ROLE[n.detail.role];
  const t = termsFor(languageOfNode(idx, id));
  return n.kind === 'module' ? t.module : n.kind === 'function' ? t.function : t.statement;
}
