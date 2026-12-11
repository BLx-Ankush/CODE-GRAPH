import path from 'node:path';
import type { Confidence, DataFlow, Diagnostic, EdgeKind, Evidence, FlowEdge, FlowKind, GraphEdge, GraphNode, ResourceType, Span } from '../../types.js';
import { shortHash } from '../../util.js';
import type { AdapterInput, AdapterOutput, LanguageAdapter } from '../adapter.js';
import { languageOf } from '../languages.js';
import { parseBms, parseCsd, type BmsMapset } from './cics.js';
import { lexCobol, type Tok } from './cobol-lex.js';
import { clip, offsetOf, parseProgram, sizeOf, tokText, type CobolProgram, type DataItem, type Library, type Stmt, type Unit } from './cobol.js';
import { datasetName, DISP_WRITES, parseJcl, unquote, type JclDd, type JclFile, type JclFlow, type JclProc, type JclStep } from './jcl.js';

const COPYBOOK_EXT = /\.(cpy|cpb|copy|dcl)$/i;
const SYSTEM_COPYBOOK = /^(DFH[A-Z0-9]*|SQLCA|SQLDA|CMQ[A-Z0-9]*|CSQ[A-Z0-9]*|DSN[A-Z0-9]*|CEE[A-Z0-9]*|IGZ[A-Z0-9]*|DLI[A-Z0-9]*|ATTR)$/;
const SYSTEM_DD = new Set(['STEPLIB', 'JOBLIB', 'SYSPRINT', 'SYSOUT', 'SYSUDUMP', 'SYSABEND', 'SYSMDUMP', 'CEEDUMP', 'SYSTSPRT', 'SYSDBOUT', 'SYSERR', 'SYSLIST', 'SYSTERM', 'SYSHELP', 'SYSLIB', 'SYSLMOD', 'SYSUT1', 'SYSPUNCH', 'SYSLIN']);
const UTILITIES: Record<string, string> = {
  IDCAMS: 'IBM VSAM access method services', IEBGENER: 'IBM data set copy utility', IEFBR14: 'IBM no-op program used to allocate or delete data sets', SORT: 'Sort utility', ICEMAN: 'DFSORT',
  SYNCSORT: 'Sort utility', IKJEFT01: 'TSO in batch (runs DB2 programs and TSO commands)', IKJEFT1B: 'TSO in batch (runs DB2 programs and TSO commands)', DFSRRC00: 'IMS region controller',
  IEBCOPY: 'IBM PDS copy utility', IEHLIST: 'IBM catalog list utility', SDSF: 'IBM System Display and Search Facility', FTP: 'File transfer', DFHCSDUP: 'CICS CSD update utility',
  IGYCRCTL: 'Enterprise COBOL compiler', IEWL: 'Linkage editor', HEWL: 'Binder', ASMA90: 'High-level assembler', DSNHPC: 'DB2 precompiler', DFHECP1$: 'CICS translator',
  CEE3ABD: 'Language Environment abend service', CEEDAYS: 'Language Environment date service', CBLTDLI: 'IMS DL/I call interface', MQOPEN: 'IBM MQ API', MQCLOSE: 'IBM MQ API',
  MQCONN: 'IBM MQ API', MQDISC: 'IBM MQ API', MQGET: 'IBM MQ API', MQPUT: 'IBM MQ API', MQPUT1: 'IBM MQ API', MQINQ: 'IBM MQ API', MQSET: 'IBM MQ API',
};
const MQ_SEND = new Set(['MQPUT', 'MQPUT1']);
const MQ_RECV = new Set(['MQGET']);
const MQ_OTHER = new Set(['MQOPEN', 'MQCLOSE', 'MQCONN', 'MQCONNX', 'MQDISC', 'MQINQ', 'MQSET', 'MQBACK', 'MQCMIT']);
const PROGRAM_NAME = /^[A-Z@#$][A-Z0-9@#$-]{0,29}$/;
const FIGURATIVE = new Set(['SPACE', 'SPACES', 'LOW-VALUE', 'LOW-VALUES', 'HIGH-VALUE', 'HIGH-VALUES', 'ZERO', 'ZEROS', 'ZEROES', 'NULL', 'NULLS', 'QUOTE', 'QUOTES']);
const SQL_STOP = new Set(['WHERE', 'SET', 'VALUES', 'ON', 'GROUP', 'ORDER', 'HAVING', 'UNION', 'EXCEPT', 'INTERSECT', 'FETCH', 'WITH', 'FOR', 'LEFT', 'RIGHT', 'INNER', 'OUTER', 'FULL', 'CROSS', 'JOIN', 'AS', 'USING', 'SELECT', 'OPTIMIZE', 'QUERYNO', 'SKIP', 'LIMIT', 'OFFSET', 'INTO']);

interface FnRef {
  id: string;
  file: string;
  unit: Unit;
  program: CobolProgram;
}

interface ProgramInfo {
  prog: CobolProgram;
  id: string;
  entry: string | null;
  fns: Map<string, FnRef[]>;
  order: FnRef[];
  values: Map<string, Set<string>>;
  moves: Map<string, { lits: Set<string>; from: Set<string> }>;
  missingProcCopy: boolean;
}

interface Binding {
  datasets: Set<string>;
}

const spanOfToks = (a: Tok, b: Tok): Span => (a.file === b.file ? { path: a.file, startLine: a.line, endLine: b.endLine, startColumn: a.col, endColumn: b.endCol } : { path: a.file, startLine: a.line, endLine: a.endLine, startColumn: a.col, endColumn: a.endCol });
const lineSpan = (p: string, start: number, end = start): Span => ({ path: p, startLine: start, endLine: end });
const base = (p: string) => path.posix.basename(p).replace(/\.[^.]+$/, '').toUpperCase();

class MainframeAnalysis {
  readonly nodes: GraphNode[] = [];
  readonly edges: GraphEdge[] = [];
  readonly flowEdges: FlowEdge[] = [];
  readonly dataFlows: DataFlow[] = [];
  readonly diagnostics: Diagnostic[] = [];
  readonly notes: string[] = [];
  readonly reasons: string[] = [];
  private readonly nodeIds = new Set<string>();
  private readonly edgeKeys = new Set<string>();
  private readonly resources = new Map<string, GraphNode>();
  private readonly ranges = new Map<string, { id: string; startLine: number; endLine: number; size: number }[]>();
  private readonly copybookFiles = new Map<string, string[]>();
  private readonly copyCache = new Map<string, { path: string; toks: Tok[] }>();
  private readonly lib: Library;
  private readonly programs: ProgramInfo[] = [];
  private readonly copybooks = new Map<string, CobolProgram>();
  private readonly byProgramId = new Map<string, ProgramInfo[]>();
  private readonly jcl: JclFile[] = [];
  private readonly procs = new Map<string, { file: JclFile; proc: JclProc }[]>();
  private readonly mapsets = new Map<string, { path: string; set: BmsMapset }>();
  private readonly cicsFiles = new Map<string, string>();
  private readonly transactions = new Map<string, { program: string; path: string; line: number }>();
  private readonly bindings = new Map<string, Binding>();
  private readonly missingCopies = new Map<string, Set<string>>();
  private readonly stepIds = new Map<JclStep, string>();
  readonly counts = { perform: 0, programStatic: 0, programDynamic: 0, programUnresolved: 0, data: 0 };

  constructor(private readonly input: AdapterInput) {
    this.lib = {
      lines: new Map(),
      copybook: (member, from) => this.copybook(member, from),
    };
  }

  private copybook(member: string, from: string): { path: string; toks: Tok[]; copies: [] } | null {
    const cands = this.copybookFiles.get(member);
    if (!cands?.length) {
      if (!SYSTEM_COPYBOOK.test(member)) (this.missingCopies.get(member) ?? this.missingCopies.set(member, new Set()).get(member)!).add(from);
      return null;
    }
    const p = this.nearest(cands, from);
    let hit = this.copyCache.get(p);
    if (!hit) {
      const src = this.input.files.get(p) ?? '';
      const lx = lexCobol(src, p);
      this.lib.lines.set(p, lx.lines);
      hit = { path: p, toks: lx.toks };
      this.copyCache.set(p, hit);
    }
    return { path: hit.path, toks: hit.toks, copies: [] };
  }

  private nearest(cands: string[], from: string): string {
    if (cands.length === 1) return cands[0];
    const dir = from.split('/').slice(0, -1);
    const score = (p: string) => {
      const d = p.split('/').slice(0, -1);
      let i = 0;
      while (i < d.length && i < dir.length && d[i] === dir[i]) i++;
      return i;
    };
    return [...cands].sort((a, b) => score(b) - score(a) || a.localeCompare(b))[0];
  }

  run(): AdapterOutput {
    const cobol: { path: string; content: string }[] = [];
    for (const f of this.input.sources) {
      const lang = languageOf(f.path)?.id;
      if (lang === 'cobol') {
        const isCopy = COPYBOOK_EXT.test(f.path) || !/PROGRAM-ID/i.test(f.content);
        if (isCopy) (this.copybookFiles.get(base(f.path)) ?? this.copybookFiles.set(base(f.path), []).get(base(f.path))!).push(f.path);
        else cobol.push(f);
      } else if (lang === 'jcl') this.jcl.push(parseJcl(f.path, f.content));
      else if (lang === 'bms') {
        const set = parseBms(f.content);
        if (set) this.mapsets.set(set.name, { path: f.path, set });
      }
    }
    for (const [p, content] of this.input.files) {
      if (!/\.csd$/i.test(p)) continue;
      for (const d of parseCsd(content)) {
        if (d.type === 'FILE' && d.attrs.get('DSNAME')) this.cicsFiles.set(d.name, d.attrs.get('DSNAME')!.toUpperCase());
        if (d.type === 'TRANSACTION' && d.attrs.get('PROGRAM')) this.transactions.set(d.name, { program: d.attrs.get('PROGRAM')!.toUpperCase(), path: p, line: d.line });
      }
    }
    for (const f of cobol) {
      const prog = parseProgram(f.path, f.content, this.lib, false);
      const info: ProgramInfo = { prog, id: `module:${f.path}`, entry: null, fns: new Map(), order: [], values: new Map(), moves: new Map(), missingProcCopy: false };
      this.programs.push(info);
      const key = prog.programId ?? base(f.path);
      (this.byProgramId.get(key) ?? this.byProgramId.set(key, []).get(key)!).push(info);
    }
    for (const [member, paths] of this.copybookFiles) {
      for (const p of paths) this.copybooks.set(p, parseProgram(p, this.input.files.get(p) ?? '', this.lib, true));
      void member;
    }
    for (const f of this.jcl) {
      const fileProcs = f.procs.filter((p) => !p.instream);
      for (const p of fileProcs) (this.procs.get(p.name) ?? this.procs.set(p.name, []).get(p.name)!).push({ file: f, proc: p });
      if (!f.job && !fileProcs.length && f.steps.length) {
        const name = base(f.path);
        const proc: JclProc = { name, stmt: f.steps[0].stmt, defaults: new Map(), steps: f.steps, flow: f.flow, instream: false };
        (this.procs.get(name) ?? this.procs.set(name, []).get(name)!).push({ file: f, proc });
      }
    }
    this.bindFiles();
    for (const info of this.programs) this.indexProgram(info);
    for (const info of this.programs) this.emitProgram(info);
    for (const [p, cb] of this.copybooks) this.emitCopybookModule(p, cb);
    for (const info of this.programs) this.emitProgramEdges(info);
    for (const { path: p, set } of this.mapsets.values()) this.emitMapset(p, set);
    for (const f of this.jcl) this.emitJcl(f);
    this.emitTransactions();
    this.missingCopyFindings();
    for (const r of this.resources.values()) this.nodes.push(r);
    const c = this.counts;
    this.notes.push(`COBOL: ${c.perform} PERFORM and GO TO targets resolved; program calls ${c.programStatic} by name, ${c.programDynamic} through data values (VALUE, MOVE or a REDEFINES table), ${c.programUnresolved} whose target is only known at run time; ${c.data} file, database, queue and screen accesses.`);
    if (this.programs.length) this.notes.push('COBOL is parsed by CodeGraph; no COBOL compiler ran, so syntax beyond statement structure and names is not verified.');
    const errors = this.diagnostics.filter((d) => d.severity === 'error').length;
    return {
      nodes: this.nodes,
      edges: this.edges,
      flowEdges: this.flowEdges,
      dataFlows: this.dataFlows,
      diagnostics: this.diagnostics,
      compile: { ran: false, tool: 'CodeGraph COBOL, JCL and BMS parser', status: errors ? 'failed' : 'unchecked', detail: 'parsed and resolved by CodeGraph; no COBOL compiler or JCL converter ran' },
      reasons: this.reasons,
      notes: this.notes,
    };
  }

  // ----- JCL file bindings: which data set each program's DD name reads in the jobs that run it -----

  private bindFiles() {
    const bind = (program: string, dd: JclDd) => {
      if (!dd.dsn || dd.sysout || dd.dummy || SYSTEM_DD.has(dd.name)) return;
      const key = `${program}|${dd.name}`;
      const b = this.bindings.get(key) ?? this.bindings.set(key, { datasets: new Set() }).get(key)!;
      b.datasets.add(datasetName(dd.dsn).name);
    };
    for (const f of this.jcl) {
      const visit = (steps: JclStep[], overrides: JclDd[]) => {
        for (const s of steps) {
          if (s.pgm) {
            const ov = overrides.filter((o) => o.overrideStep === s.name);
            const names = new Set(ov.map((o) => o.name));
            for (const dd of [...s.dds.filter((d) => !names.has(d.name)), ...ov]) bind(s.pgm, dd);
          } else if (s.proc) {
            const target = this.resolveProc(s.proc, f);
            if (target) visit(target.proc.steps, s.dds.filter((d) => d.overrideStep));
          }
        }
      };
      visit(f.steps, []);
    }
  }

  private resolveProc(name: string, from: JclFile): { file: JclFile; proc: JclProc } | null {
    const inStream = from.procs.find((p) => p.instream && p.name === name);
    if (inStream) return { file: from, proc: inStream };
    return this.procs.get(name)?.[0] ?? null;
  }

  // ----- program index and data values -----

  private indexProgram(info: ProgramInfo) {
    const { prog } = info;
    for (const u of prog.units) {
      const file = u.header?.file ?? prog.path;
      const owner = file === prog.path ? prog : (this.copybooks.get(file) ?? prog);
      const dup = prog.units.filter((x) => x.name === u.name && x.kind !== 'entry').length > 1;
      const local = u.kind === 'section' ? `${u.name} SECTION` : dup && u.section ? `${u.section}.${u.name}` : u.name;
      const ref: FnRef = { id: `fn:${file}#${local}`, file, unit: u, program: owner };
      (info.fns.get(u.name) ?? info.fns.set(u.name, []).get(u.name)!).push(ref);
      info.order.push(ref);
    }
    info.entry = info.order.find((r) => r.unit.kind !== 'declarative')?.id ?? null;
    for (const d of prog.data) if (d.value !== null && d.name !== 'FILLER') (info.values.get(d.name) ?? info.values.set(d.name, new Set()).get(d.name)!).add(d.value.trim());
    const walk = (ss: Stmt[]) => {
      for (const s of ss) {
        if (s.verb === 'MOVE') {
          const toAt = s.head.findIndex((t) => t.u === 'TO');
          if (toAt > 1) {
            const src = s.head[1];
            const targets = s.head.slice(toAt + 1).filter((t, i, all) => t.k === 'w' && all[i - 1]?.u !== 'OF' && all[i - 1]?.u !== 'IN' && !['OF', 'IN'].includes(t.u));
            for (const t of targets) {
              const m = info.moves.get(t.u) ?? info.moves.set(t.u, { lits: new Set(), from: new Set() }).get(t.u)!;
              if (src.k === 's') m.lits.add((src.v ?? '').trim());
              else if (src.k === 'w' && !FIGURATIVE.has(src.u) && src.u !== 'FUNCTION') m.from.add(src.u);
            }
          }
        }
        for (const b of s.branches) walk(b.stmts);
      }
    };
    for (const u of prog.units) walk(u.stmts);
    info.missingProcCopy = prog.copies.some((c) => c.division === 'procedure' && !this.copybookFiles.has(c.member) && !SYSTEM_COPYBOOK.test(c.member));
  }

  /** The literal values a data item can hold: VALUE clauses and literal MOVEs, followed through MOVE chains. */
  private valuesOf(info: ProgramInfo, name: string, seen = new Set<string>()): Set<string> {
    const out = new Set<string>();
    if (seen.has(name) || seen.size > 40) return out;
    seen.add(name);
    for (const v of info.values.get(name) ?? []) out.add(v);
    const m = info.moves.get(name);
    if (m) {
      for (const v of m.lits) out.add(v);
      for (const f of m.from) for (const v of this.valuesOf(info, f, seen)) out.add(v);
    }
    return out;
  }

  /** Values of `F(i)` where F lies in an OCCURS table that REDEFINES a group of literal FILLERs. */
  private tableValues(info: ProgramInfo, name: string): Set<string> {
    const out = new Set<string>();
    const items = info.prog.data.filter((d) => d.name === name);
    for (const f of items) {
      let entry: DataItem | null = f;
      while (entry && entry.occurs <= 1) entry = entry.parent;
      if (!entry) continue;
      let r: DataItem | null = entry;
      while (r && !r.redefines) r = r.parent;
      if (!r?.redefines) continue;
      const g = (r.parent?.children ?? info.prog.data.filter((d) => d.level === r!.level && !d.parent)).find((c) => c.name === r!.redefines);
      if (!g) continue;
      const entrySize = sizeOf(entry) / entry.occurs;
      const fSize = sizeOf(f) / f.occurs;
      const rel = offsetOf(f) - offsetOf(entry);
      if (!entrySize || !fSize) continue;
      const leaves: DataItem[] = [];
      const collect = (d: DataItem) => (d.children.length ? d.children.forEach(collect) : leaves.push(d));
      collect(g);
      for (const l of leaves) {
        if (l.value === null || sizeOf(l) !== fSize) continue;
        const o = offsetOf(l) - offsetOf(entry) - rel;
        if (o >= 0 && o % entrySize === 0 && o / entrySize < entry.occurs) out.add(l.value.trim());
      }
    }
    return out;
  }

  /** What an operand names: a literal, or the values of the data item (plain or subscripted). */
  private operandValues(info: ProgramInfo, toks: Tok[]): { values: string[]; dynamic: boolean; rule: string; via: string } {
    const t = toks[0];
    if (!t) return { values: [], dynamic: true, rule: '', via: '' };
    if (t.k === 's') return { values: [(t.v ?? '').trim()], dynamic: false, rule: '', via: `'${(t.v ?? '').trim()}'` };
    if (t.k !== 'w') return { values: [], dynamic: true, rule: '', via: t.t };
    const subscripted = toks[1]?.t === '(';
    const vals = subscripted ? this.tableValues(info, t.u) : this.valuesOf(info, t.u);
    const clean = [...vals].map((v) => v.toUpperCase()).filter((v) => PROGRAM_NAME.test(v) && !FIGURATIVE.has(v));
    return { values: clean, dynamic: true, rule: subscripted ? 'cobol-redefines-table' : 'cobol-data-value', via: t.u };
  }

  // ----- emission helpers -----

  private node(n: GraphNode) {
    if (this.nodeIds.has(n.id)) return false;
    this.nodeIds.add(n.id);
    this.nodes.push(n);
    if (n.span && n.kind !== 'module') (this.ranges.get(n.span.path) ?? this.ranges.set(n.span.path, []).get(n.span.path)!).push({ id: n.id, startLine: n.span.startLine, endLine: n.span.endLine, size: (n.span.endLine - n.span.startLine) * 1000 + (n.span.endColumn ?? 999) - (n.span.startColumn ?? 0) });
    return true;
  }

  private edge(fromId: string, toId: string, kind: EdgeKind, span: Span | null, confidence: Confidence, rule: string, via?: string) {
    const k = `${fromId}|${toId}|${kind}`;
    if (this.edgeKeys.has(k) || fromId === toId) return;
    this.edgeKeys.add(k);
    this.edges.push({ fromId, toId, kind, span, confidence, rule, ...(via ? { via } : {}) });
  }

  private resource(type: ResourceType, key: string, label: string, description: string): string {
    const id = `res:${type}:${key}`;
    const ex = this.resources.get(id);
    if (!ex) this.resources.set(id, { id, kind: 'resource', label, parentId: null, span: null, detail: { resourceType: type, description } });
    return id;
  }

  private dataset(dsn: string): string {
    const d = datasetName(dsn);
    if (d.name.startsWith('&&')) return this.resource('dataset', `temp/${d.name}`, `${d.name} (temporary)`, 'Temporary data set passed between job steps');
    if (/&[A-Z@#$]/i.test(d.name)) return this.resource('dataset', d.name, d.name, `Data set whose name depends on symbolic parameter ${(d.name.match(/&[A-Z@#$][A-Z0-9@#$]*/gi) ?? []).join(', ')}`);
    const cics = [...this.cicsFiles.entries()].filter(([, v]) => v === d.name).map(([k]) => k);
    return this.resource('dataset', d.name, d.name, cics.length ? `Data set; CICS file ${cics.join(', ')}` : d.generation ? 'Data set (generation data group)' : 'Data set');
  }

  private program(name: string, info?: ProgramInfo): string {
    return this.resource('program', name, name, UTILITIES[name] ?? (info ? '' : 'Program not in this folder'));
  }

  private targetProgram(name: string): { ids: string[]; inProject: boolean } {
    const infos = this.byProgramId.get(name.toUpperCase());
    if (infos?.length) return { ids: infos.map((i) => i.entry ?? i.id), inProject: true };
    return { ids: [this.program(name.toUpperCase())], inProject: false };
  }

  private finding(file: string, span: Span, rule: string, category: Diagnostic['category'], severity: Diagnostic['severity'], message: string, evidence: Evidence, moduleId = `module:${file}`) {
    let best: { id: string; size: number } | null = null;
    for (const r of this.ranges.get(span.path) ?? []) if (r.startLine <= span.startLine && span.startLine <= r.endLine && (!best || r.size < best.size)) best = r;
    const id = `diag:${shortHash(`${rule}|${span.path}|${span.startLine}:${span.startColumn ?? 0}|${message}`)}`;
    if (this.diagnostics.some((d) => d.id === id)) return;
    this.diagnostics.push({ id, category, severity, rule, message, moduleId, nodeId: best?.id ?? moduleId, span, evidence: [evidence], causeStatus: 'confirmed', coverageLimit: false, affectedNodeIds: [], impactPaths: [] });
  }

  // ----- COBOL modules -----

  private moduleNode(p: string, label: string, role: string, description: string | undefined, language: 'cobol' | 'jcl' | 'bms') {
    const content = this.input.files.get(p) ?? '';
    const manifest = this.input.groups.moduleDescription(p);
    this.node({
      id: `module:${p}`,
      kind: 'module',
      label: this.input.groups.moduleLabel(p) ?? label,
      parentId: this.input.groups.featureFor(p),
      span: lineSpan(p, 1, content.split('\n').length),
      detail: { path: p, language, role, ...(manifest ? { description: manifest, descriptionSource: 'manifest' as const } : description ? { description, descriptionSource: 'comment' as const } : {}), contentHash: shortHash(content) },
    });
  }

  private emitProgram(info: ProgramInfo) {
    const { prog } = info;
    const kinds = [prog.usesCics && 'CICS', prog.usesSql && 'DB2', prog.usesDli && 'IMS'].filter(Boolean);
    const role = prog.usesCics ? 'cics-program' : 'batch-program';
    this.moduleNode(prog.path, prog.programId ?? base(prog.path), role, prog.description ?? (kinds.length ? `${kinds.join(', ')} program` : undefined), 'cobol');
    if (prog.idTok && prog.programId && prog.programId !== base(prog.path) && this.byProgramId.get(prog.programId)!.length > 1) this.notes.push(`Program ${prog.programId} is defined in more than one file; calls to it link to each.`);
    for (const ref of info.order) this.emitUnit(info, ref);
    for (const issue of prog.issues) this.finding(prog.path, spanOfToks(issue.tok, issue.tok), issue.rule, 'code', issue.severity, issue.message, { check: 'cobol-structure', code: null, message: issue.message });
  }

  private unitLabel(u: Unit) {
    return u.kind === 'section' ? `${u.name} SECTION` : u.name;
  }

  private emitUnit(info: ProgramInfo, ref: FnRef) {
    const u = ref.unit;
    const toks = u.toks.filter((t) => t.file === ref.file);
    const first = u.header ?? toks[0];
    const last = toks[toks.length - 1] ?? first;
    if (!first) return;
    const role = u.kind === 'entry' ? 'entry' : u.kind === 'section' ? 'section' : u.kind === 'declarative' ? 'declarative' : 'paragraph';
    const signature = u.kind === 'entry' ? `PROCEDURE DIVISION${info.prog.using.length ? ` USING ${info.prog.using.join(' ')}` : ''}` : u.kind === 'section' ? `${u.name} SECTION.` : `${u.name}.`;
    const isNew = this.node({
      id: ref.id,
      kind: 'function',
      label: this.unitLabel(u),
      parentId: `module:${ref.file}`,
      span: spanOfToks(first, last),
      detail: { exported: ref.id === info.entry, signature, language: 'cobol', role, contentHash: shortHash(toks.map((t) => t.t).join(' ')), ...(u.description ? { description: u.description, descriptionSource: 'comment' as const } : u.kind === 'entry' ? { description: `Where ${info.prog.programId ?? 'the program'} starts running` } : {}) },
    });
    if (isNew) this.walk(ref.file, u.name, u.stmts, ref.id, '');
  }

  private walk(file: string, unit: string, stmts: Stmt[], parentId: string, prefix: string): { first: string | null; last: string | null; lastStmt: Stmt | null } {
    let prev: string | null = null;
    let first: string | null = null;
    let lastStmt: Stmt | null = null;
    stmts.forEach((s, i) => {
      const key = `${prefix}${i}`;
      const id = this.stmtNode(file, unit, s, parentId, key);
      if (prev) this.flowEdges.push({ fromId: prev, toId: id, kind: 'next' });
      first ??= id;
      s.branches.forEach((b, bi) => {
        if (b.clause) {
          const cid = this.stmtNode(file, unit, b.clause, id, `${key}.${b.kind}${bi}`);
          this.flowEdges.push({ fromId: id, toId: cid, kind: b.kind });
          const r = this.walk(file, unit, b.stmts, cid, `${key}.${b.kind}${bi}.`);
          if (r.first) this.flowEdges.push({ fromId: cid, toId: r.first, kind: 'body' });
        } else {
          const r = this.walk(file, unit, b.stmts, id, `${key}.${b.kind}${bi}.`);
          if (r.first) this.flowEdges.push({ fromId: id, toId: r.first, kind: b.kind as FlowKind });
        }
      });
      prev = s.terminal ? null : id;
      lastStmt = s;
    });
    return { first, last: prev, lastStmt };
  }

  private stmtNode(file: string, unit: string, s: Stmt, parentId: string, key: string): string {
    const id = `stmt:${file}#${unit}/${key}`;
    const span = s.first.file === file ? spanOfToks(s.first, s.last.file === file ? s.last : s.first) : spanOfToks(s.first, s.first);
    this.node({ id, kind: 'statement', label: s.label, parentId, span, detail: { statementKind: s.kind } });
    return id;
  }

  private emitCopybookModule(p: string, cb: CobolProgram) {
    const procedural = cb.units.length > 0;
    this.moduleNode(p, base(p), procedural ? 'procedure-copybook' : /cpy-bms|bms/i.test(p) ? 'screen-copybook' : 'copybook', cb.description, 'cobol');
    for (const c of cb.copies) {
      const target = this.copybookFiles.get(c.member);
      if (target) this.edge(`module:${p}`, `module:${this.nearest(target, p)}`, 'includes', spanOfToks(c.tok, c.tok), target.length > 1 ? 'inferred' : 'exact', 'cobol-copy', `COPY ${c.member}`);
    }
  }

  // ----- COBOL relationships -----

  private emitProgramEdges(info: ProgramInfo) {
    const { prog } = info;
    for (const c of prog.copies) {
      const target = this.copybookFiles.get(c.member);
      if (target) this.edge(info.id, `module:${this.nearest(target, prog.path)}`, 'includes', spanOfToks(c.tok, c.tok), target.length > 1 ? 'inferred' : 'exact', c.tok.t.startsWith("'") || c.division === 'other' ? 'cobol-copy' : 'cobol-copy', `COPY ${c.member}`);
      else if (SYSTEM_COPYBOOK.test(c.member)) continue;
    }
    for (const ref of info.order) {
      if (ref.unit.kind === 'section') {
        const idx = info.order.indexOf(ref);
        for (const p of info.order.slice(idx + 1)) {
          if (p.unit.kind !== 'paragraph' || p.unit.section !== ref.unit.name) break;
          this.edge(ref.id, p.id, 'calls', p.unit.header ? spanOfToks(p.unit.header, p.unit.header) : null, 'exact', 'cobol-section-paragraphs', `${ref.unit.name} SECTION runs ${p.unit.name}`);
        }
      }
      this.statementEdges(info, ref, ref.unit.stmts);
    }
    const units = info.order.filter((r) => r.unit.kind !== 'declarative');
    const ends = new Map<FnRef, boolean>();
    const endsRun = (r: FnRef, depth = 0): boolean => {
      if (ends.has(r)) return ends.get(r)!;
      ends.set(r, false);
      const last = lastTop(r.unit.stmts);
      let out = !!last && endsFlow(last);
      if (!out && last?.kind === 'perform' && depth < 12) {
        const target = last.head[1] ? this.findUnits(info, last.head[1].u, null) : [];
        const thru = last.head.some((t) => t.u === 'THRU' || t.u === 'THROUGH');
        const loop = last.head.some((t) => ['UNTIL', 'TIMES', 'VARYING'].includes(t.u));
        out = !thru && !loop && target.length === 1 && endsRun(target[0], depth + 1);
      }
      ends.set(r, out);
      return out;
    };
    for (let i = 0; i + 1 < units.length; i++) {
      const cur = units[i];
      if (cur.unit.kind === 'section' || endsRun(cur)) break;
      if (!lastTop(cur.unit.stmts) && cur.unit.kind !== 'entry') break;
      const next = units[i + 1];
      this.edge(cur.id, next.id, 'calls', next.unit.header ? spanOfToks(next.unit.header, next.unit.header) : null, 'exact', 'cobol-fall-through', `falls through into ${next.unit.name}`);
    }
  }

  private findUnits(info: ProgramInfo, name: string, qualifier: string | null): FnRef[] {
    const all = info.fns.get(name) ?? [];
    return qualifier ? all.filter((r) => r.unit.section === qualifier || r.unit.name === qualifier) : all;
  }

  private statementEdges(info: ProgramInfo, ref: FnRef, stmts: Stmt[]) {
    for (const s of stmts) {
      this.statementEdge(info, ref, s);
      for (const b of s.branches) this.statementEdges(info, ref, b.stmts);
    }
  }

  private statementEdge(info: ProgramInfo, ref: FnRef, s: Stmt) {
    const span = spanOfToks(s.first, s.last.file === s.first.file ? s.last : s.first);
    const from = ref.id;
    const h = s.head;
    if (s.verb === 'PERFORM' && s.kind === 'perform') {
      const name = h[1];
      if (!name) return;
      let i = 2;
      let qual: string | null = null;
      if (h[i]?.u === 'OF' || h[i]?.u === 'IN') {
        qual = h[i + 1]?.u ?? null;
        i += 2;
      }
      const thru = h[i]?.u === 'THRU' || h[i]?.u === 'THROUGH' ? h[i + 1] : null;
      const start = this.findUnits(info, name.u, qual);
      if (!start.length) return this.missingParagraph(info, ref, name, span);
      if (!thru) {
        this.counts.perform++;
        for (const t of start) this.edge(from, t.id, 'calls', span, start.length > 1 ? 'inferred' : 'exact', 'cobol-perform', clip(tokText(h), 60));
        return;
      }
      const end = this.findUnits(info, thru.u, null);
      if (!end.length) return this.missingParagraph(info, ref, thru, span);
      const a = info.order.indexOf(start[0]);
      const b = info.order.indexOf(end[0]);
      this.counts.perform++;
      for (const t of info.order.slice(Math.min(a, b), Math.max(a, b) + 1)) this.edge(from, t.id, 'calls', span, 'exact', 'cobol-perform-thru', `PERFORM ${name.u} THRU ${thru.u}`);
      return;
    }
    if (s.verb === 'GO') {
      const names = h.slice(h[1]?.u === 'TO' ? 2 : 1).filter((t) => t.k === 'w' || t.k === 'n');
      const dep = names.findIndex((t) => t.u === 'DEPENDING');
      for (const n of dep >= 0 ? names.slice(0, dep) : names) {
        const t = this.findUnits(info, n.u, null);
        if (!t.length) {
          this.missingParagraph(info, ref, n, span);
          continue;
        }
        this.counts.perform++;
        for (const x of t) this.edge(from, x.id, 'calls', span, 'exact', 'cobol-go-to', `GO TO ${n.u}`);
      }
      return;
    }
    if (s.verb === 'ALTER') {
      for (let i = 1; i < h.length; i++) {
        if (h[i].u !== 'TO') continue;
        const from = h[i - 1];
        const to = h[i + 1]?.u === 'PROCEED' ? h[i + 3] : h[i + 1];
        if (!from || !to || from.k === 'p') continue;
        const a = this.findUnits(info, from.u, null);
        const b = this.findUnits(info, to.u, null);
        if (!a.length) this.missingParagraph(info, ref, from, span);
        else if (!b.length) this.missingParagraph(info, ref, to, span);
        else for (const x of a) for (const y of b) this.edge(x.id, y.id, 'calls', span, 'inferred', 'cobol-alter', `GO TO altered by ${ref.unit.name}: ALTER ${from.u} TO PROCEED TO ${to.u}`);
        i += h[i + 1]?.u === 'PROCEED' ? 3 : 1;
      }
      return;
    }
    if (s.verb === 'CALL') return this.callEdge(info, ref, s, span);
    if (s.exec) return this.execEdge(info, ref, s, span);
    if (['OPEN', 'READ', 'WRITE', 'REWRITE', 'DELETE', 'START', 'SORT', 'MERGE', 'RETURN', 'RELEASE'].includes(s.verb)) this.fileEdge(info, ref, s, span);
  }

  private missingParagraph(info: ProgramInfo, ref: FnRef, name: Tok, span: Span) {
    if (info.missingProcCopy) return;
    this.finding(name.file, spanOfToks(name, name), 'unresolved-reference', 'code', 'error', `Paragraph or section '${name.u}' is not defined in ${info.prog.programId ?? info.prog.path}.`, { check: 'cobol-name-check', code: null, message: `No paragraph or section named ${name.u} exists in the program or the copybooks it includes in its PROCEDURE DIVISION.` }, info.id);
    void ref;
    void span;
  }

  private callEdge(info: ProgramInfo, ref: FnRef, s: Stmt, span: Span) {
    const h = s.head;
    const usingAt = h.findIndex((t) => t.u === 'USING');
    const targetToks = h.slice(1, usingAt >= 0 ? usingAt : undefined);
    const op = this.operandValues(info, targetToks);
    const args = usingAt >= 0 ? h.slice(usingAt + 1).filter((t, i, all) => t.k === 'w' && !['BY', 'REFERENCE', 'CONTENT', 'VALUE', 'OMITTED', 'ADDRESS', 'OF', 'LENGTH', 'RETURNING'].includes(t.u) && all[i - 1]?.u !== 'OF' && all[i - 1]?.u !== 'IN') : [];
    if (!op.values.length) {
      this.counts.programUnresolved++;
      return;
    }
    for (const name of op.values) {
      const upper = name.toUpperCase();
      if (/^(CBLTDLI|AIBTDLI|CEETDLI)$/.test(upper) && this.dliEdge(info, ref, args, span)) continue;
      if (MQ_SEND.has(upper) || MQ_RECV.has(upper) || MQ_OTHER.has(upper)) {
        this.mqEdge(info, ref, upper, span);
        continue;
      }
      const t = this.targetProgram(upper);
      if (op.dynamic) this.counts.programDynamic++;
      else this.counts.programStatic++;
      for (const id of t.ids) {
        this.edge(ref.id, id, 'calls', span, op.dynamic ? 'inferred' : 'exact', op.dynamic ? op.rule : 'cobol-call', op.dynamic ? `CALL ${op.via} (can hold '${upper}')` : `CALL '${upper}'`);
        const target = this.byProgramId.get(upper)?.[0];
        if (target && id === target.entry) this.dataFlows.push({ fromId: ref.id, toId: id, span, bindings: args.map((a, i) => ({ parameter: target.prog.using[i] ?? `(extra ${i + 1})`, argument: a.t })), resultBinding: null });
      }
    }
  }

  /** `CALL 'CBLTDLI' USING function pcb io-area ssa…`: each SSA's segment name is the literal that starts it. */
  private dliEdge(info: ProgramInfo, ref: FnRef, args: Tok[], span: Span): boolean {
    if (args.length < 2) return false;
    const fn = [...this.valuesOf(info, args[0].u)].map((v) => v.trim().toUpperCase()).find((v) => /^(GU|GN|GNP|GHU|GHN|GHNP|ISRT|REPL|DLET)$/.test(v));
    if (!fn) return false;
    const segs = new Set<string>();
    for (const a of args.slice(3)) {
      const group = info.prog.data.find((d) => d.name === a.u);
      if (!group) continue;
      const leaves: DataItem[] = [];
      const collect = (d: DataItem) => (d.children.length ? d.children.forEach(collect) : leaves.push(d));
      collect(group);
      const first = leaves.find((l) => l.value !== null);
      const seg = first?.value?.trim().toUpperCase();
      if (seg && /^[A-Z@#$][A-Z0-9@#$]{0,7}$/.test(seg)) segs.add(seg);
    }
    if (!segs.size) return false;
    const write = fn === 'ISRT' || fn === 'REPL' || fn === 'DLET';
    for (const seg of segs) {
      this.counts.data++;
      this.edge(ref.id, this.resource('table', `ims/${seg}`, seg, 'IMS database segment'), write ? 'writes' : 'reads', span, 'inferred', 'ims-dli-call-ssa', `CALL 'CBLTDLI' ${fn} (SSA ${seg})`);
    }
    return true;
  }

  private mqEdge(info: ProgramInfo, ref: FnRef, api: string, span: Span) {
    if (MQ_OTHER.has(api)) return;
    const names = new Set<string>();
    for (const [field, m] of info.moves) if (/OBJECTNAME$/.test(field)) for (const v of m.lits) names.add(v.trim());
    for (const d of info.prog.data) if (/OBJECTNAME$|QUEUE-NAME$|-QNAME$/.test(d.name) && d.value) names.add(d.value.trim());
    const queues = [...names].filter((q) => q && !FIGURATIVE.has(q.toUpperCase()));
    this.counts.data++;
    if (!queues.length) {
      const program = info.prog.programId ?? base(info.prog.path);
      this.edge(ref.id, this.resource('queue', `mq/${program}/(run time)`, `MQ queue of ${program}`, `IBM MQ queue whose name ${program} sets at run time`), MQ_SEND.has(api) ? 'sends' : 'receives', span, 'inferred', 'cobol-mq-call', api);
      return;
    }
    for (const q of queues) this.edge(ref.id, this.resource('queue', `mq/${q}`, q, 'IBM MQ queue'), MQ_SEND.has(api) ? 'sends' : 'receives', span, queues.length > 1 ? 'inferred' : 'exact', 'cobol-mq-object-name', `${api} (object name '${q}')`);
  }

  private execOption(toks: Tok[], key: string): Tok[] | null {
    for (let i = 0; i < toks.length; i++) {
      if (toks[i].u !== key || toks[i + 1]?.t !== '(') continue;
      const out: Tok[] = [];
      let depth = 0;
      for (let j = i + 1; j < toks.length; j++) {
        if (toks[j].t === '(') depth++;
        else if (toks[j].t === ')') {
          depth--;
          if (depth === 0) return out;
        }
        if (depth >= 1 && !(depth === 1 && toks[j].t === '(')) out.push(toks[j]);
      }
      return out;
    }
    return null;
  }

  private execEdge(info: ProgramInfo, ref: FnRef, s: Stmt, span: Span) {
    const ex = s.exec!;
    const cmd = ex.toks[0]?.u ?? '';
    if (ex.lang === 'CICS') {
      if (cmd === 'LINK' || cmd === 'XCTL') {
        const prog = this.execOption(ex.toks, 'PROGRAM');
        if (!prog) return;
        const op = this.operandValues(info, prog);
        if (!op.values.length) {
          this.counts.programUnresolved++;
          return;
        }
        const comm = this.execOption(ex.toks, 'COMMAREA');
        for (const v of op.values) {
          const t = this.targetProgram(v);
          if (op.dynamic) this.counts.programDynamic++;
          else this.counts.programStatic++;
          for (const id of t.ids) {
            this.edge(ref.id, id, 'calls', span, op.dynamic ? 'inferred' : 'exact', op.dynamic ? op.rule : cmd === 'LINK' ? 'cics-link' : 'cics-xctl', `EXEC CICS ${cmd} PROGRAM(${op.via})${op.dynamic ? ` can hold '${v}'` : ''}`);
            if (comm?.length && t.inProject) this.dataFlows.push({ fromId: ref.id, toId: id, span, bindings: [{ parameter: 'DFHCOMMAREA', argument: clip(tokText(comm), 60) }], resultBinding: null });
          }
        }
        return;
      }
      if (['READ', 'READNEXT', 'READPREV', 'STARTBR', 'WRITE', 'REWRITE', 'DELETE'].includes(cmd)) {
        const opt = this.execOption(ex.toks, 'FILE') ?? this.execOption(ex.toks, 'DATASET');
        if (!opt) return;
        const op = this.operandValues(info, opt);
        const kind: EdgeKind = ['WRITE', 'REWRITE', 'DELETE'].includes(cmd) ? 'writes' : 'reads';
        for (const f of op.values) {
          this.counts.data++;
          const dsn = this.cicsFiles.get(f);
          const id = dsn ? this.dataset(dsn) : this.resource('file', `cics/${f}`, f, 'CICS file (no CSD definition in this folder)');
          this.edge(ref.id, id, kind, span, op.dynamic ? 'inferred' : 'exact', dsn ? 'cics-csd-file' : 'cics-file', `EXEC CICS ${cmd} FILE(${op.via})${dsn ? ` → ${dsn}` : ''}`);
        }
        return;
      }
      if (cmd === 'SEND' || cmd === 'RECEIVE') {
        const map = this.execOption(ex.toks, 'MAP');
        if (!map) return;
        const mapV = this.operandValues(info, map).values;
        const setTok = this.execOption(ex.toks, 'MAPSET');
        const setV = setTok ? this.operandValues(info, setTok).values : mapV;
        for (const m of mapV) {
          for (const ms of setV.length ? setV : [m]) {
            this.counts.data++;
            const bms = this.mapsets.get(ms);
            const target = bms && bms.set.maps.some((x) => x.name === m) ? `fn:${bms.path}#${m}` : this.resource('screen', `${ms}.${m}`, `${ms}/${m}`, 'BMS map (mapset not in this folder)');
            this.edge(ref.id, target, cmd === 'SEND' ? 'sends' : 'receives', span, 'exact', 'cics-bms-map', `EXEC CICS ${cmd} MAP('${m}') MAPSET('${ms}')`);
          }
        }
        return;
      }
      if (cmd === 'RETURN' || cmd === 'START') {
        const tr = this.execOption(ex.toks, 'TRANSID');
        if (!tr) return;
        const op = this.operandValues(info, tr);
        for (const t of op.values) this.edge(ref.id, this.transaction(t), 'requests', span, op.dynamic ? 'inferred' : 'exact', cmd === 'RETURN' ? 'cics-return-transid' : 'cics-start', `EXEC CICS ${cmd} TRANSID(${op.via})`);
        return;
      }
      if (cmd === 'WRITEQ' || cmd === 'READQ') {
        const q = this.execOption(ex.toks, 'QUEUE') ?? this.execOption(ex.toks, 'QNAME');
        if (!q) return;
        const kind = ex.toks[1]?.u === 'TD' ? 'td' : 'ts';
        for (const v of this.operandValues(info, q).values) {
          this.counts.data++;
          this.edge(ref.id, this.resource('queue', `cics-${kind}/${v}`, v, `CICS ${kind.toUpperCase()} queue`), cmd === 'WRITEQ' ? 'sends' : 'receives', span, 'exact', 'cics-queue', `EXEC CICS ${cmd} ${kind.toUpperCase()}`);
        }
      }
      return;
    }
    if (ex.lang === 'SQL') {
      for (const t of sqlTables(ex.toks)) {
        this.counts.data++;
        this.edge(ref.id, this.resource('table', t.name, t.name, 'DB2 table'), t.write ? 'writes' : 'reads', span, 'exact', 'sql-table', `EXEC SQL ${t.verb}`);
      }
      return;
    }
    if (ex.lang === 'DLI') {
      const seg = this.execOption(ex.toks, 'SEGMENT');
      if (!seg?.[0]) return;
      const write = ['ISRT', 'REPL', 'DLET'].includes(cmd);
      for (const v of this.operandValues(info, seg).values) {
        this.counts.data++;
        this.edge(ref.id, this.resource('table', `ims/${v}`, v, 'IMS database segment'), write ? 'writes' : 'reads', span, 'exact', 'ims-dli-segment', `EXEC DLI ${cmd}`);
      }
    }
  }

  private transaction(id: string): string {
    const t = this.transactions.get(id);
    return this.resource('transaction', id, id, t ? `CICS transaction running ${t.program}` : 'CICS transaction');
  }

  private fileEdge(info: ProgramInfo, ref: FnRef, s: Stmt, span: Span) {
    const h = s.head;
    const files: { name: string; kind: EdgeKind }[] = [];
    if (s.verb === 'OPEN') {
      let mode: EdgeKind = 'reads';
      for (const t of h.slice(1)) {
        if (t.u === 'INPUT') mode = 'reads';
        else if (t.u === 'OUTPUT' || t.u === 'EXTEND' || t.u === 'I-O') mode = 'writes';
        else if (t.k === 'w' && !['WITH', 'NO', 'REWIND', 'LOCK', 'REVERSED', 'SHARING', 'ALL', 'OTHER', 'READ', 'ONLY'].includes(t.u)) files.push({ name: t.u, kind: mode });
      }
    } else if (s.verb === 'WRITE' || s.verb === 'REWRITE' || s.verb === 'RELEASE') {
      const rec = h[1]?.u;
      const fd = rec ? (info.prog.fdRecords.get(rec) ?? null) : null;
      if (fd) files.push({ name: fd, kind: 'writes' });
    } else if (s.verb === 'SORT' || s.verb === 'MERGE') {
      const using = h.findIndex((t) => t.u === 'USING');
      const giving = h.findIndex((t) => t.u === 'GIVING');
      if (using >= 0) for (const t of h.slice(using + 1, giving > using ? giving : undefined)) if (t.k === 'w') files.push({ name: t.u, kind: 'reads' });
      if (giving >= 0) for (const t of h.slice(giving + 1)) if (t.k === 'w') files.push({ name: t.u, kind: 'writes' });
    } else if (h[1]) files.push({ name: h[1].u, kind: s.verb === 'DELETE' ? 'writes' : 'reads' });
    for (const f of files) {
      const sel = info.prog.selects.find((x) => x.file === f.name);
      if (!sel) continue;
      this.counts.data++;
      const program = info.prog.programId ?? base(info.prog.path);
      const b = this.bindings.get(`${program}|${sel.assign}`);
      if (b?.datasets.size) {
        for (const d of b.datasets) this.edge(ref.id, this.dataset(d), f.kind, span, b.datasets.size > 1 ? 'inferred' : 'exact', 'jcl-dd-binding', `${s.verb} ${f.name} (DD ${sel.assign})`);
      } else this.edge(ref.id, this.resource('file', `dd/${program}/${sel.assign}`, `${sel.assign} (DD)`, `File ${f.name} of ${program}, assigned to DD ${sel.assign}; no job in this folder binds it to a data set`), f.kind, span, 'exact', 'cobol-select-assign', `${s.verb} ${f.name}`);
    }
  }

  private missingCopyFindings() {
    for (const [member, hosts] of this.missingCopies) {
      for (const host of hosts) {
        const prog = this.programs.find((p) => p.prog.path === host)?.prog ?? this.copybooks.get(host);
        const c = prog?.copies.find((x) => x.member === member);
        if (!c) continue;
        this.finding(host, spanOfToks(c.tok, c.tok), 'missing-module', 'dependency', 'error', `Copybook '${member}' is not in the imported folder.`, { check: 'cobol-copy-check', code: null, message: `${host} copies ${member}, and no .cpy, .cpb or .copy member with that name was imported. Statements and data that depend on it are not mapped.` });
      }
    }
  }

  // ----- BMS -----

  private emitMapset(p: string, set: BmsMapset) {
    this.moduleNode(p, set.name, 'mapset', `BMS mapset with ${set.maps.length} map${set.maps.length === 1 ? '' : 's'}`, 'bms');
    for (const m of set.maps) {
      const id = `fn:${p}#${m.name}`;
      const named = m.fields.filter((f) => f.name);
      this.node({ id, kind: 'function', label: m.name, parentId: `module:${p}`, span: lineSpan(p, m.line, m.endLine), detail: { exported: true, signature: `${m.name} DFHMDI${m.size ? ` SIZE=${m.size}` : ''}`, language: 'bms', role: 'map', description: `Screen map with ${named.length} named field${named.length === 1 ? '' : 's'}: ${named.slice(0, 6).map((f) => f.name).join(', ')}${named.length > 6 ? ', …' : ''}` } });
      let prev: string | null = null;
      m.fields.forEach((f, i) => {
        const sid = `stmt:${p}#${m.name}/${i}`;
        const label = f.name ? `${f.name}${f.length ? ` (${f.length})` : ''}${f.attrb && /UNPROT/i.test(f.attrb) ? ' input' : ''}` : f.initial ? `'${clip(f.initial, 50)}'` : `field at ${f.pos ?? '?'}`;
        this.node({ id: sid, kind: 'statement', label, parentId: id, span: lineSpan(p, f.line), detail: { statementKind: f.name ? 'named-field' : 'literal-field' } });
        if (prev) this.flowEdges.push({ fromId: prev, toId: sid, kind: 'next' });
        prev = sid;
      });
    }
  }

  // ----- JCL -----

  private emitJcl(f: JclFile) {
    const procFile = !f.job;
    const name = f.job?.name ?? f.procs[0]?.name ?? base(f.path);
    this.moduleNode(f.path, name, procFile ? 'proc' : 'job', f.description, 'jcl');
    const top = f.job ? { label: `${f.job.name} JOB`, stmt: f.job.stmt, steps: f.steps, flow: f.flow, key: f.job.name } : null;
    const scopes: { label: string; key: string; line: number; steps: JclStep[]; flow: JclFlow[]; role: string; proc: JclProc | null }[] = [];
    if (top) scopes.push({ label: top.label, key: top.key, line: top.stmt.line, steps: top.steps, flow: top.flow, role: 'job', proc: null });
    for (const p of f.procs) scopes.push({ label: `${p.name} PROC`, key: p.name, line: p.stmt.line, steps: p.steps, flow: p.flow, role: p.instream ? 'instream-proc' : 'proc', proc: p });
    if (!top && !f.procs.length && f.steps.length) scopes.push({ label: `${name} PROC`, key: name, line: f.steps[0].stmt.line, steps: f.steps, flow: f.flow, role: 'proc', proc: null });
    for (const sc of scopes) {
      const scopeId = `fn:${f.path}#${sc.key}`;
      const used = new Map<string, number>();
      for (const st of sc.steps) {
        const n = (used.get(st.name) ?? 0) + 1;
        used.set(st.name, n);
        this.stepIds.set(st, `${sc.key}.${st.name}${n > 1 ? `#${n}` : ''}`);
      }
      const lastLine = Math.max(sc.line, ...sc.steps.map((s) => s.dds.at(-1)?.stmt.endLine ?? s.stmt.endLine));
      this.node({ id: scopeId, kind: 'function', label: sc.label, parentId: `module:${f.path}`, span: lineSpan(f.path, sc.line, lastLine), detail: { exported: true, signature: sc.label, language: 'jcl', role: sc.role, description: `${sc.steps.length} step${sc.steps.length === 1 ? '' : 's'}: ${sc.steps.map((s) => `${s.name} (${s.pgm ?? s.proc})`).slice(0, 5).join(', ')}${sc.steps.length > 5 ? ', …' : ''}` } });
      this.jclFlow(f, sc.key, scopeId, sc.flow, scopeId, '');
      for (const step of sc.steps) this.emitStep(f, sc.key, scopeId, step);
    }
    for (const issue of f.issues) this.finding(f.path, { path: f.path, startLine: issue.line, endLine: issue.line, startColumn: issue.col }, issue.rule, 'code', issue.severity, issue.message, { check: 'jcl-structure', code: null, message: issue.message });
  }

  private jclFlow(f: JclFile, scope: string, scopeId: string, flow: JclFlow[], parentId: string, prefix: string): string | null {
    let prev: string | null = null;
    let first: string | null = null;
    flow.forEach((item, i) => {
      const key = `${prefix}${i}`;
      const id = `stmt:${f.path}#${scope}/${key}`;
      if (item.kind === 'step') {
        const s = item.step;
        const label = `${s.name} EXEC ${s.pgm ? `PGM=${s.pgm}` : s.proc}${s.cond ? ` COND=${s.cond}` : ''}`;
        this.node({ id, kind: 'statement', label: clip(label, 90), parentId, span: lineSpan(f.path, s.stmt.line, s.stmt.endLine), detail: { statementKind: 'exec' } });
        this.edge(scopeId, `fn:${f.path}#${this.stepIds.get(s) ?? `${scope}.${s.name}`}`, 'executes', lineSpan(f.path, s.stmt.line), 'exact', 'jcl-job-step', s.ifPath.length ? `when ${s.ifPath.join(' and ')}` : s.cond ? `COND=${s.cond}` : `step ${s.name}`);
      } else {
        this.node({ id, kind: 'statement', label: clip(`IF ${item.cond} THEN`, 90), parentId, span: lineSpan(f.path, item.stmt.line, item.stmt.endLine), detail: { statementKind: 'if' } });
        const t = this.jclFlow(f, scope, scopeId, item.then, id, `${key}.then.`);
        if (t) this.flowEdges.push({ fromId: id, toId: t, kind: 'then' });
        if (item.else) {
          const e = this.jclFlow(f, scope, scopeId, item.else, id, `${key}.else.`);
          if (e) this.flowEdges.push({ fromId: id, toId: e, kind: 'else' });
        }
      }
      if (prev) this.flowEdges.push({ fromId: prev, toId: id, kind: 'next' });
      prev = id;
      first ??= id;
    });
    return first;
  }

  private emitStep(f: JclFile, scope: string, scopeId: string, s: JclStep) {
    const key = this.stepIds.get(s) ?? `${scope}.${s.name}`;
    const id = `fn:${f.path}#${key}`;
    const end = Math.max(s.stmt.endLine, ...s.dds.map((d) => Math.max(d.stmt.endLine, d.inline ? d.inline.line + d.inline.text.split('\n').length : 0)));
    const what = s.pgm ? (this.byProgramId.has(s.pgm) ? `Runs COBOL program ${s.pgm}` : UTILITIES[s.pgm] ? `Runs ${s.pgm} (${UTILITIES[s.pgm]})` : `Runs program ${s.pgm}`) : `Runs procedure ${s.proc}`;
    this.node({ id, kind: 'function', label: `${s.name} · ${s.pgm ?? s.proc}`, parentId: `module:${f.path}`, span: lineSpan(f.path, s.stmt.line, end), detail: { exported: false, signature: clip(`//${s.name} EXEC ${s.stmt.operand}`, 160), language: 'jcl', role: 'step', description: `${what}${s.cond ? `; COND=${s.cond}` : ''}${s.ifPath.length ? `; runs when ${s.ifPath.join(' and ')}` : ''}` } });
    let prev: string | null = null;
    s.dds.forEach((dd, i) => {
      const sid = `stmt:${f.path}#${key}/${i}`;
      const label = dd.sysout ? `${dd.name} DD SYSOUT` : dd.inline ? `${dd.name} DD * (in-stream data)` : dd.dummy ? `${dd.name} DD DUMMY` : `${dd.overrideStep ? `${dd.overrideStep}.` : ''}${dd.name} DD ${dd.dsn ?? clip(dd.stmt.operand, 50)}${dd.disp ? ` DISP=${dd.disp}` : ''}`;
      this.node({ id: sid, kind: 'statement', label: clip(label, 90), parentId: id, span: lineSpan(f.path, dd.stmt.line, dd.stmt.endLine), detail: { statementKind: 'dd' } });
      if (prev) this.flowEdges.push({ fromId: prev, toId: sid, kind: 'next' });
      prev = sid;
    });
    const at = lineSpan(f.path, s.stmt.line);
    if (s.pgm) {
      const t = this.targetProgram(s.pgm);
      for (const pid of t.ids) this.edge(id, pid, 'executes', at, 'exact', 'jcl-exec-pgm', `EXEC PGM=${s.pgm}`);
      const tso = s.dds.find((d) => d.name === 'SYSTSIN' && d.inline);
      if (/^IKJEFT0?1B?$/.test(s.pgm) && tso?.inline) {
        for (const m of tso.inline.text.matchAll(/RUN\s+PROGRAM\s*\(\s*([A-Z0-9@#$]+)\s*\)/gi)) for (const pid of this.targetProgram(m[1].toUpperCase()).ids) this.edge(id, pid, 'executes', lineSpan(f.path, tso.inline.line), 'inferred', 'jcl-tso-run-program', `DSN RUN PROGRAM(${m[1].toUpperCase()})`);
      }
      const parm = s.stmt.params.find((p) => p.key === 'PARM')?.value;
      if (s.pgm === 'DFSRRC00' && parm) {
        const parts = unquote(parm.replace(/^\(|\)$/g, '')).replace(/^'|'$/g, '').split(',');
        const pgm = parts[1]?.trim().toUpperCase();
        if (pgm && /^[A-Z@#$][A-Z0-9@#$]{0,7}$/.test(pgm)) for (const pid of this.targetProgram(pgm).ids) this.edge(id, pid, 'executes', at, 'inferred', 'jcl-ims-region', `DFSRRC00 PARM=${parts.slice(0, 3).join(',')}`);
      }
      if (s.pgm === 'IDCAMS') this.idcams(f, id, s);
    } else if (s.proc) {
      const p = this.resolveProc(s.proc, f);
      if (p) this.edge(id, `fn:${p.file.path}#${p.proc.name}`, 'executes', at, 'exact', 'jcl-exec-proc', `EXEC ${s.proc}`);
      else this.edge(id, this.resource('program', `proc/${s.proc}`, `${s.proc} (procedure)`, 'Cataloged procedure not in this folder'), 'executes', at, 'exact', 'jcl-exec-proc', `EXEC ${s.proc}`);
    }
    for (const dd of s.dds) {
      if (!dd.dsn || dd.sysout || dd.dummy || SYSTEM_DD.has(dd.name) || dd.dsn.startsWith('*.')) continue;
      const kind: EdgeKind = DISP_WRITES(dd.disp) ? 'writes' : 'reads';
      this.counts.data++;
      this.edge(id, this.dataset(dd.dsn), kind, lineSpan(f.path, dd.stmt.line, dd.stmt.endLine), 'exact', 'jcl-dd-disp', `${dd.overrideStep ? `${dd.overrideStep}.` : ''}${dd.name} DD DISP=${dd.disp ?? '(NEW)'}`);
      for (const c of dd.concat) if (c.dsn) this.edge(id, this.dataset(c.dsn), 'reads', lineSpan(f.path, c.stmt.line), 'exact', 'jcl-dd-concatenation', `${dd.name} DD (concatenated)`);
    }
  }

  private idcams(f: JclFile, stepId: string, s: JclStep) {
    const sysin = s.dds.find((d) => d.name === 'SYSIN' && d.inline);
    if (!sysin?.inline) return;
    const txt = sysin.inline.text.replace(/-\s*\n/g, ' ').replace(/\/\*.*?\*\//gs, ' ');
    const at = lineSpan(f.path, sysin.inline.line, sysin.inline.line + sysin.inline.text.split('\n').length - 1);
    const add = (name: string, kind: EdgeKind, via: string) => {
      if (!/^[A-Z0-9@#$&.-]+$/i.test(name)) return;
      this.counts.data++;
      this.edge(stepId, this.dataset(name.toUpperCase()), kind, at, 'exact', 'idcams-control', via);
    };
    for (const m of txt.matchAll(/\bDEFINE\s+(?:CLUSTER|AIX|ALTERNATEINDEX|GDG|GENERATIONDATAGROUP|PATH|NONVSAM)\s*\(\s*NAME\s*\(\s*([^)\s]+)\s*\)/gi)) add(m[1], 'writes', 'IDCAMS DEFINE');
    for (const m of txt.matchAll(/\bDELETE\s+([A-Z0-9@#$.&-]+)/gi)) add(m[1], 'writes', 'IDCAMS DELETE');
    for (const m of txt.matchAll(/\b(?:INDATASET|IDS)\s*\(\s*([^)\s]+)\s*\)/gi)) add(m[1], 'reads', 'IDCAMS REPRO INDATASET');
    for (const m of txt.matchAll(/\b(?:OUTDATASET|ODS)\s*\(\s*([^)\s]+)\s*\)/gi)) add(m[1], 'writes', 'IDCAMS REPRO OUTDATASET');
    for (const m of txt.matchAll(/\bRELATE\s*\(\s*([^)\s]+)\s*\)/gi)) add(m[1], 'reads', 'IDCAMS DEFINE RELATE');
  }

  private emitTransactions() {
    for (const [tid, t] of this.transactions) {
      const target = this.byProgramId.get(t.program);
      if (!target) continue;
      const rid = this.transaction(tid);
      for (const info of target) this.edge(rid, info.entry ?? info.id, 'executes', lineSpan(t.path, t.line), 'exact', 'cics-csd-transaction', `DEFINE TRANSACTION(${tid}) PROGRAM(${t.program})`);
    }
  }
}

function lastTop(stmts: Stmt[]): Stmt | null {
  return stmts[stmts.length - 1] ?? null;
}

/** Whether control can never continue past the statement: it ends the run or transfers control on every path. */
function endsFlow(s: Stmt): boolean {
  if (s.terminal) return true;
  const ends = (list: Stmt[]) => !!list.length && endsFlow(list[list.length - 1]);
  if (s.kind === 'if') return s.branches.length === 2 && s.branches.every((b) => ends(b.stmts));
  if (s.kind === 'evaluate') return s.branches.some((b) => b.clause?.head.some((t) => t.u === 'OTHER')) && s.branches.every((b) => ends(b.stmts));
  return false;
}

/** Tables an SQL statement reads or writes, from FROM/JOIN lists and INSERT/UPDATE/DELETE/MERGE targets. */
export function sqlTables(toks: Tok[]): { name: string; write: boolean; verb: string }[] {
  const out = new Map<string, { name: string; write: boolean; verb: string }>();
  const verb = toks[0]?.u ?? '';
  const words = toks.map((t) => (t.k === 'p' ? t.t : t.u));
  const add = (i: number, write: boolean) => {
    const t = toks[i];
    if (!t || t.k !== 'w' || t.t.startsWith(':') || SQL_STOP.has(t.u) || toks[i - 1]?.t === ':') return;
    let name = t.u;
    let j = i + 1;
    while (toks[j]?.t === '.' || (toks[j]?.k === 'p' && toks[j].t === '.')) {
      if (!toks[j + 1]) break;
      name += `.${toks[j + 1].u}`;
      j += 2;
    }
    if (name.startsWith('SYSIBM.') || name === 'TABLE' || name === 'LATERAL') return;
    const prev = out.get(name);
    out.set(name, { name, write: write || !!prev?.write, verb: write ? verb : (prev?.verb ?? verb) });
    return j;
  };
  for (let i = 0; i < toks.length; i++) {
    const w = words[i];
    if (w === 'FROM' || w === 'JOIN') {
      const write = verb === 'DELETE' && w === 'FROM' && i === 1;
      let j = i + 1;
      while (j < toks.length) {
        if (toks[j]?.t === '(') break;
        const end = add(j, write);
        if (end === undefined) break;
        j = end;
        while (toks[j] && toks[j].k === 'w' && !SQL_STOP.has(toks[j].u) && toks[j].t !== ',' && toks[j + 1]?.t !== '.') j++;
        if (toks[j]?.t === ',' || words[j] === ',') {
          j++;
          continue;
        }
        break;
      }
    } else if (w === 'INTO' && verb === 'INSERT') add(i + 1, true);
    else if (w === 'UPDATE' && i === 0) add(i + 1, true);
    else if (w === 'MERGE' && words[i + 1] === 'INTO') add(i + 2, true);
  }
  return [...out.values()];
}

export const mainframeAdapter: LanguageAdapter = {
  name: 'CodeGraph COBOL and JCL analyzer',
  languages: ['cobol', 'jcl', 'bms'],
  analyze: (input) => new MainframeAnalysis(input).run(),
};
