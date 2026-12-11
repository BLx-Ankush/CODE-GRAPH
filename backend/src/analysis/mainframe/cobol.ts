import type { FlowKind } from '../../types.js';
import { headerDescription, lexCobol, type Tok } from './cobol-lex.js';

export const VERBS = new Set([
  'ACCEPT', 'ADD', 'ALLOCATE', 'ALTER', 'CALL', 'CANCEL', 'CLOSE', 'COMMIT', 'COMPUTE', 'CONTINUE', 'DELETE', 'DISPLAY', 'DIVIDE', 'ENTRY', 'EVALUATE', 'EXAMINE',
  'EXEC', 'EXECUTE', 'EXHIBIT', 'EXIT', 'FREE', 'GENERATE', 'GO', 'GOBACK', 'IF', 'INITIALIZE', 'INITIATE', 'INSPECT', 'INVOKE', 'JSON', 'MERGE', 'MOVE', 'MULTIPLY',
  'OPEN', 'PERFORM', 'RAISE', 'READ', 'READY', 'RELEASE', 'RESET', 'RESUME', 'RETURN', 'REWRITE', 'ROLLBACK', 'SEARCH', 'SERVICE', 'SET', 'SORT', 'START', 'STOP',
  'STRING', 'SUBTRACT', 'SUPPRESS', 'TERMINATE', 'TRANSFORM', 'UNSTRING', 'USE', 'VALIDATE', 'WRITE', 'XML',
]);
const RESERVED_HEADERS = new Set([...VERBS, 'END', 'ELSE', 'WHEN', 'THEN', 'NOT', 'DECLARATIVES', 'PROCEDURE', 'DIVISION', 'SECTION', 'NEXT', 'SENTENCE', 'OTHER', 'AT', 'ON', 'INVALID']);
const CONDITIONAL = new Set(['READ', 'WRITE', 'REWRITE', 'DELETE', 'START', 'RETURN', 'CALL', 'COMPUTE', 'ADD', 'SUBTRACT', 'MULTIPLY', 'DIVIDE', 'STRING', 'UNSTRING', 'ACCEPT', 'DISPLAY', 'INVOKE', 'XML', 'JSON']);
const ALL_TERMINATORS = new Set(['END-IF', 'END-EVALUATE', 'END-PERFORM', 'END-SEARCH', ...[...CONDITIONAL].map((v) => `END-${v}`)]);

export interface Stmt {
  verb: string;
  head: Tok[];
  first: Tok;
  last: Tok;
  label: string;
  kind: string;
  terminal: boolean;
  branches: { kind: FlowKind; stmts: Stmt[]; clause?: Stmt }[];
  exec?: { lang: string; toks: Tok[]; text: string };
}

export interface Unit {
  name: string;
  kind: 'entry' | 'section' | 'paragraph' | 'declarative';
  section: string | null;
  header: Tok | null;
  stmts: Stmt[];
  toks: Tok[];
  description?: string;
}

export interface DataItem {
  level: number;
  name: string;
  pic: string | null;
  usage: string | null;
  value: string | null;
  occurs: number;
  redefines: string | null;
  parent: DataItem | null;
  children: DataItem[];
  tok: Tok;
  section: string;
  fd: string | null;
  size?: number;
  offset?: number;
}

export interface CopyRef {
  member: string;
  tok: Tok;
  division: 'data' | 'procedure' | 'other';
  replacing: { from: string; to: string; partial: boolean }[];
  host: string;
}

export interface SelectEntry {
  file: string;
  assign: string;
  tok: Tok;
}

export interface CobolProgram {
  path: string;
  programId: string | null;
  idTok: Tok | null;
  isCopybook: boolean;
  description?: string;
  copies: CopyRef[];
  data: DataItem[];
  selects: SelectEntry[];
  fdRecords: Map<string, string>;
  using: string[];
  procTok: Tok | null;
  units: Unit[];
  hasProcedure: boolean;
  issues: { tok: Tok; message: string; rule: string; severity: 'error' | 'warning' }[];
  usesCics: boolean;
  usesSql: boolean;
  usesDli: boolean;
}

const text = (ts: Tok[]) =>
  ts
    .map((t) => (t.k === 's' ? t.t : t.t))
    .join(' ')
    .replace(/\s+([,.)])/g, '$1')
    .replace(/\(\s+/g, '(');
export const clip = (s: string, n = 90) => {
  const c = s.replace(/\s+/g, ' ').trim();
  return c.length > n ? c.slice(0, n - 1) + '…' : c;
};

const SYSTEM_INCLUDES = new Set(['SQLCA', 'SQLDA']);

/** A COPY statement or `EXEC SQL INCLUDE` at `i`, and the index after it. */
function readCopy(toks: Tok[], i: number, host: string, division: CopyRef['division']): { ref: CopyRef; end: number } | null {
  const t = toks[i];
  if (t.u === 'EXEC' && toks[i + 1]?.u === 'SQL' && toks[i + 2]?.u === 'INCLUDE' && toks[i + 3]) {
    const m = toks[i + 3];
    let j = i + 4;
    while (j < toks.length && toks[j].u !== 'END-EXEC') j++;
    const member = (m.k === 's' ? (m.v ?? '') : m.u).trim().toUpperCase();
    if (SYSTEM_INCLUDES.has(member)) return null;
    return { ref: { member, tok: m, division, replacing: [], host }, end: Math.min(j + 1, toks.length) };
  }
  if (t.u !== 'COPY' || toks[i - 1]?.u === 'EXEC') return null;
  const name = toks[i + 1];
  if (!name || (name.k !== 'w' && name.k !== 's')) return null;
  const ref: CopyRef = { member: (name.k === 's' ? (name.v ?? '') : name.u).trim().toUpperCase().replace(/\.(CPY|CBL|COB|COPY)$/i, ''), tok: name, division, replacing: [], host };
  let j = i + 2;
  if (toks[j] && (toks[j].u === 'OF' || toks[j].u === 'IN')) j += 2;
  if (toks[j]?.u === 'SUPPRESS') j++;
  if (toks[j]?.u === 'REPLACING') {
    j++;
    while (j < toks.length && toks[j].k !== '.') {
      let partial = false;
      if (toks[j].u === 'LEADING' || toks[j].u === 'TRAILING') {
        partial = true;
        j++;
      }
      const from = toks[j];
      const by = toks[j + 1];
      const to = toks[j + 2];
      if (!from || !by || by.u !== 'BY' || !to) break;
      const val = (x: Tok) => (x.k === 'x' ? (x.v ?? '').trim() : x.t);
      const f = val(from);
      ref.replacing.push({ from: f.toUpperCase(), to: val(to), partial: partial || /[:()]/.test(f) });
      j += 3;
    }
  }
  while (j < toks.length && toks[j].k !== '.') j++;
  return { ref, end: j + 1 };
}

function collectCopies(toks: Tok[], host: string, divisionAt: (i: number) => CopyRef['division']): CopyRef[] {
  const out: CopyRef[] = [];
  for (let i = 0; i < toks.length; i++) {
    const r = readCopy(toks, i, host, divisionAt(i));
    if (r) {
      out.push(r.ref);
      i = r.end - 1;
    }
  }
  return out;
}

export function applyReplacing(toks: Tok[], replacing: CopyRef['replacing']): Tok[] {
  if (!replacing.length) return toks;
  return toks.map((t) => {
    if (t.k !== 'w' && t.k !== 'x') return t;
    for (const r of replacing) {
      if (!r.partial && t.u === r.from) return { ...t, t: r.to, u: r.to.toUpperCase() };
      if (r.partial && t.u.includes(r.from)) {
        const v = t.t.split(new RegExp(r.from.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'i')).join(r.to);
        return { ...t, t: v, u: v.toUpperCase() };
      }
    }
    return t;
  });
}

const isLevel = (t: Tok | undefined) => !!t && t.k === 'n' && /^\d{1,2}$/.test(t.t) && (Number(t.t) <= 49 || [66, 77, 88].includes(Number(t.t)));

/** Data description entries from DATA DIVISION tokens (with copybooks already inlined). */
export function parseData(toks: Tok[]): { items: DataItem[]; fdRecords: Map<string, string> } {
  const items: DataItem[] = [];
  const fdRecords = new Map<string, string>();
  const stack: DataItem[] = [];
  let section = 'WORKING-STORAGE';
  let fd: string | null = null;
  for (let i = 0; i < toks.length; i++) {
    const t = toks[i];
    if (toks[i + 1]?.u === 'SECTION' && ['FILE', 'WORKING-STORAGE', 'LOCAL-STORAGE', 'LINKAGE', 'SCREEN', 'REPORT', 'COMMUNICATION'].includes(t.u)) {
      section = t.u;
      stack.length = 0;
      fd = null;
      i++;
      continue;
    }
    if ((t.u === 'FD' || t.u === 'SD') && toks[i + 1]?.k === 'w') {
      fd = toks[i + 1].u;
      stack.length = 0;
      while (i < toks.length && toks[i].k !== '.') i++;
      continue;
    }
    if (!isLevel(t) || (i > 0 && toks[i - 1].k !== '.')) continue;
    const level = Number(t.t);
    let j = i + 1;
    let name = 'FILLER';
    if (toks[j] && toks[j].k === 'w' && !['PIC', 'PICTURE', 'VALUE', 'VALUES', 'OCCURS', 'REDEFINES', 'USAGE', 'COMP', 'COMP-3', 'BINARY', 'PACKED-DECIMAL'].includes(toks[j].u)) {
      name = toks[j].u;
      j++;
    }
    const item: DataItem = { level, name, pic: null, usage: null, value: null, occurs: 1, redefines: null, parent: null, children: [], tok: t, section, fd };
    while (j < toks.length && toks[j].k !== '.') {
      const w = toks[j];
      if (w.u === 'PIC' || w.u === 'PICTURE') {
        const c = toks[j + 1]?.u === 'IS' ? toks[j + 2] : toks[j + 1];
        if (c) item.pic = c.t.toUpperCase();
        j += toks[j + 1]?.u === 'IS' ? 3 : 2;
        continue;
      }
      if (w.u === 'REDEFINES' && toks[j + 1]) {
        item.redefines = toks[j + 1].u;
        j += 2;
        continue;
      }
      if (w.u === 'OCCURS') {
        const nums = [toks[j + 1], toks[j + 3]].filter((x) => x?.k === 'n');
        const max = toks[j + 2]?.u === 'TO' && toks[j + 3]?.k === 'n' ? Number(toks[j + 3].t) : Number(toks[j + 1]?.t ?? 1);
        if (nums.length) item.occurs = Math.max(1, max || 1);
        j += 2;
        continue;
      }
      if (/^(COMP|COMPUTATIONAL)(-[1-5X])?$|^(BINARY|PACKED-DECIMAL|POINTER|INDEX|DISPLAY|NATIONAL|FUNCTION-POINTER|PROCEDURE-POINTER)$/.test(w.u)) {
        item.usage = w.u.replace('COMPUTATIONAL', 'COMP');
        j++;
        continue;
      }
      if ((w.u === 'VALUE' || w.u === 'VALUES') && item.value === null) {
        let k = j + 1;
        while (toks[k] && ['IS', 'ARE', 'ALL'].includes(toks[k].u)) k++;
        const v = toks[k];
        if (v?.k === 's') item.value = v.v ?? '';
        else if (v?.k === 'n') item.value = v.t;
        j = k + 1;
        continue;
      }
      j++;
    }
    i = j;
    if (level === 88 || level === 66) continue;
    if (level === 1 || level === 77) stack.length = 0;
    while (stack.length && stack[stack.length - 1].level >= level) stack.pop();
    item.parent = stack[stack.length - 1] ?? null;
    if (item.parent) item.parent.children.push(item);
    else if (fd && level === 1) fdRecords.set(name, fd);
    stack.push(item);
    items.push(item);
  }
  return { items, fdRecords };
}

/** Bytes one occurrence of an elementary item takes, from its PICTURE and USAGE. */
function elementarySize(pic: string | null, usage: string | null): number {
  if (usage === 'COMP-1') return 4;
  if (usage === 'COMP-2') return 8;
  if (usage === 'POINTER' || usage === 'INDEX' || usage === 'FUNCTION-POINTER' || usage === 'PROCEDURE-POINTER') return 4;
  if (!pic) return 0;
  const expanded = pic.replace(/(.)\((\d+)\)/g, (_m, c: string, n: string) => c.repeat(Math.min(Number(n), 100000)));
  const digits = (expanded.match(/[9]/g) ?? []).length;
  if (usage && /^(COMP|COMP-4|COMP-5|BINARY)$/.test(usage)) return digits <= 4 ? 2 : digits <= 9 ? 4 : 8;
  if (usage === 'COMP-3' || usage === 'PACKED-DECIMAL') return Math.floor(digits / 2) + 1;
  let n = 0;
  for (let i = 0; i < expanded.length; i++) {
    const c = expanded[i];
    if (c === 'S' || c === 'V' || c === 'P') continue;
    if ((c === 'C' && expanded[i + 1] === 'R') || (c === 'D' && expanded[i + 1] === 'B')) {
      n += 2;
      i++;
      continue;
    }
    n += c === 'N' || c === 'G' || usage === 'NATIONAL' ? 2 : 1;
  }
  return n;
}

export function sizeOf(d: DataItem): number {
  if (d.size !== undefined) return d.size;
  const one = d.children.length ? d.children.filter((c) => !c.redefines).reduce((s, c) => s + sizeOf(c), 0) : elementarySize(d.pic, d.usage);
  d.size = one * d.occurs;
  return d.size;
}

export function offsetOf(d: DataItem): number {
  if (d.offset !== undefined) return d.offset;
  const p = d.parent;
  if (!p) return (d.offset = 0);
  if (d.redefines) {
    const target = p.children.find((c) => c.name === d.redefines && c !== d);
    return (d.offset = target ? offsetOf(target) : offsetOf(p));
  }
  let o = offsetOf(p);
  for (const c of p.children) {
    if (c === d) break;
    if (!c.redefines) o += sizeOf(c);
  }
  return (d.offset = o);
}

export function parseSelects(toks: Tok[]): SelectEntry[] {
  const out: SelectEntry[] = [];
  for (let i = 0; i < toks.length; i++) {
    if (toks[i].u !== 'SELECT') continue;
    let j = i + 1;
    if (toks[j]?.u === 'OPTIONAL') j++;
    const file = toks[j];
    if (!file) continue;
    let k = j + 1;
    while (k < toks.length && toks[k].k !== '.' && toks[k].u !== 'ASSIGN') k++;
    if (toks[k]?.u !== 'ASSIGN') continue;
    k++;
    while (toks[k] && ['TO', 'USING', 'EXTERNAL', 'DYNAMIC', 'DISK', 'PRINTER', 'KEYBOARD', 'DISPLAY'].includes(toks[k].u)) k++;
    const a = toks[k];
    if (!a) continue;
    let assign = a.k === 's' ? (a.v ?? '') : a.u;
    const m = /^(?:[A-Z]{2}-)?[A-Z]-(.+)$/.exec(assign);
    if (m && a.k !== 's') assign = m[1];
    out.push({ file: file.u, assign: assign.trim().toUpperCase(), tok: file });
  }
  return out;
}

// ----- procedure division -----

class StmtParser {
  i = 0;
  constructor(private readonly toks: Tok[]) {}

  private peek(o = 0) {
    return this.toks[this.i + o];
  }

  private isVerbAt(j: number) {
    const t = this.toks[j];
    if (!t || t.k !== 'w') return false;
    if (t.u === 'NEXT') return this.toks[j + 1]?.u === 'SENTENCE';
    return VERBS.has(t.u);
  }

  private phraseAt(j: number): { kind: FlowKind; len: number; name: string } | null {
    const u = (o: number) => this.toks[j + o]?.u;
    if (u(0) === 'NOT') {
      const r = this.positivePhrase(j + 1);
      return r ? { kind: 'then', len: r.len + 1, name: `NOT ${r.name}` } : null;
    }
    return this.positivePhrase(j);
  }

  private positivePhrase(j: number): { kind: FlowKind; len: number; name: string } | null {
    const u = (o: number) => this.toks[j + o]?.u;
    if (u(0) === 'AT' && (u(1) === 'END' || u(1) === 'END-OF-PAGE' || u(1) === 'EOP')) return { kind: 'catch', len: 2, name: `AT ${u(1)}` };
    if (u(0) === 'INVALID') return { kind: 'catch', len: u(1) === 'KEY' ? 2 : 1, name: 'INVALID KEY' };
    if (u(0) === 'ON' && (u(1) === 'SIZE' || u(1) === 'OVERFLOW' || u(1) === 'EXCEPTION')) return { kind: 'catch', len: u(1) === 'SIZE' ? 3 : 2, name: `ON ${u(1) === 'SIZE' ? 'SIZE ERROR' : u(1)}` };
    if (u(0) === 'SIZE' && u(1) === 'ERROR') return { kind: 'catch', len: 2, name: 'ON SIZE ERROR' };
    if (u(0) === 'OVERFLOW' || u(0) === 'EXCEPTION') return { kind: 'catch', len: 1, name: `ON ${u(0)}` };
    return null;
  }

  private stops(stop: Set<string>) {
    const t = this.peek();
    return !t || t.k === '.' || stop.has(t.u);
  }

  seq(stop: Set<string>): Stmt[] {
    const out: Stmt[] = [];
    while (!this.stops(stop)) {
      const before = this.i;
      const s = this.statement(stop);
      if (s) out.push(s);
      if (this.i === before) this.i++;
    }
    return out;
  }

  private make(verb: string, head: Tok[], kind: string, extra: Partial<Stmt> = {}): Stmt {
    const first = head[0];
    const last = this.toks[Math.max(this.i - 1, 0)] ?? first;
    return { verb, head, first, last: last.line >= first.line ? last : first, label: clip(text(head)), kind, terminal: false, branches: [], ...extra };
  }

  private until(stop: Set<string>, alsoPhrases = false, ownEnd?: string): Tok[] {
    const out: Tok[] = [];
    while (!this.stops(stop)) {
      if (out.length && this.isVerbAt(this.i)) break;
      if (alsoPhrases && out.length && this.phraseAt(this.i)) break;
      if (ownEnd && this.peek().u === ownEnd) break;
      if (out.length && (this.peek().u === 'ELSE' || this.peek().u === 'WHEN' || ALL_TERMINATORS.has(this.peek().u))) break;
      out.push(this.toks[this.i++]);
    }
    return out;
  }

  statement(stop: Set<string>): Stmt | null {
    const t = this.peek();
    if (!t) return null;
    const v = t.u;
    if (v === 'EXEC' || v === 'EXECUTE') return this.exec();
    if (v === 'IF') return this.ifStmt(stop);
    if (v === 'EVALUATE') return this.evaluate(stop);
    if (v === 'PERFORM') return this.perform(stop);
    if (v === 'SEARCH') return this.search(stop);
    if (CONDITIONAL.has(v)) return this.conditional(stop);
    const head = this.until(stop);
    if (!head.length) return null;
    const s = this.make(v, head, VERBS.has(v) || v === 'NEXT' ? v.toLowerCase() : 'unknown');
    s.terminal = v === 'GOBACK' || (v === 'STOP' && head[1]?.u === 'RUN') || (v === 'EXIT' && head[1]?.u === 'PROGRAM') || (v === 'GO' && !head.some((x) => x.u === 'DEPENDING'));
    return s;
  }

  private exec(): Stmt {
    const start = this.i;
    const lang = this.toks[start + 1]?.u ?? '';
    while (this.i < this.toks.length && this.toks[this.i].u !== 'END-EXEC') this.i++;
    const closed = this.i < this.toks.length;
    const body = this.toks.slice(start + 2, this.i);
    if (closed) this.i++;
    const head = this.toks.slice(start, this.i);
    const s = this.make('EXEC', head, `exec ${lang.toLowerCase()}`, { exec: { lang, toks: body, text: text(body) } });
    s.label = clip(`EXEC ${lang} ${text(body)}`);
    const cmd = body[0]?.u;
    s.terminal = lang === 'CICS' && (cmd === 'XCTL' || (cmd === 'RETURN' && !body.some((x) => x.u === 'TRANSID')) || cmd === 'ABEND');
    if (lang === 'CICS' && cmd === 'RETURN') s.terminal = true;
    if (!closed) s.kind = 'exec-unclosed';
    return s;
  }

  private ifStmt(stop: Set<string>): Stmt {
    const start = this.i++;
    const cond: Tok[] = [this.toks[start]];
    while (!this.stops(stop) && !this.isVerbAt(this.i) && this.peek().u !== 'THEN' && this.peek().u !== 'ELSE' && this.peek().u !== 'END-IF') cond.push(this.toks[this.i++]);
    if (this.peek()?.u === 'THEN') this.i++;
    const inner = new Set([...stop, 'ELSE', 'END-IF']);
    const then = this.seq(inner);
    let els: Stmt[] | null = null;
    if (this.peek()?.u === 'ELSE') {
      this.i++;
      els = this.seq(new Set([...stop, 'END-IF']));
    }
    if (this.peek()?.u === 'END-IF') this.i++;
    const s = this.make('IF', cond, 'if');
    s.branches.push({ kind: 'then', stmts: then });
    if (els) s.branches.push({ kind: 'else', stmts: els });
    return s;
  }

  private evaluate(stop: Set<string>): Stmt {
    const subject: Tok[] = [this.toks[this.i++]];
    while (!this.stops(stop) && this.peek().u !== 'WHEN' && this.peek().u !== 'END-EVALUATE') subject.push(this.toks[this.i++]);
    const s = this.make('EVALUATE', subject, 'evaluate');
    const inner = new Set([...stop, 'WHEN', 'END-EVALUATE']);
    while (this.peek()?.u === 'WHEN') {
      const cond: Tok[] = [];
      while (this.peek()?.u === 'WHEN') {
        cond.push(this.toks[this.i++]);
        while (!this.stops(stop) && !this.isVerbAt(this.i) && this.peek().u !== 'WHEN' && this.peek().u !== 'END-EVALUATE') cond.push(this.toks[this.i++]);
      }
      const body = this.seq(inner);
      const clause = this.make('WHEN', cond, 'when');
      s.branches.push({ kind: 'case', stmts: body, clause });
    }
    if (this.peek()?.u === 'END-EVALUATE') this.i++;
    s.last = this.toks[this.i - 1] ?? s.last;
    return s;
  }

  private perform(stop: Set<string>): Stmt {
    const start = this.i++;
    const t1 = this.peek();
    const t2 = this.toks[this.i + 1];
    const keyword = (x: Tok | undefined) => !x || ['UNTIL', 'VARYING', 'WITH', 'TEST', 'FOREVER', 'TIMES'].includes(x.u);
    const outOfLine = !!t1 && (t1.k === 'w' || t1.k === 'n') && !keyword(t1) && !VERBS.has(t1.u) && t2?.u !== 'TIMES' && t1.u !== 'END-PERFORM';
    if (outOfLine) {
      const head = [this.toks[start], ...this.until(stop)];
      return this.make('PERFORM', head, 'perform');
    }
    const head: Tok[] = [this.toks[start]];
    while (!this.stops(stop) && !this.isVerbAt(this.i) && this.peek().u !== 'END-PERFORM') head.push(this.toks[this.i++]);
    const body = this.seq(new Set([...stop, 'END-PERFORM']));
    if (this.peek()?.u === 'END-PERFORM') this.i++;
    const s = this.make('PERFORM', head, 'perform-inline');
    s.branches.push({ kind: 'body', stmts: body });
    s.last = this.toks[this.i - 1] ?? s.last;
    return s;
  }

  private search(stop: Set<string>): Stmt {
    const head: Tok[] = [this.toks[this.i++]];
    while (!this.stops(stop) && this.peek().u !== 'WHEN' && this.peek().u !== 'END-SEARCH' && !this.phraseAt(this.i)) head.push(this.toks[this.i++]);
    const s = this.make('SEARCH', head, 'search');
    const inner = new Set([...stop, 'WHEN', 'END-SEARCH']);
    const ph = this.phraseAt(this.i);
    if (ph) {
      const ptoks = this.toks.slice(this.i, this.i + ph.len);
      this.i += ph.len;
      const body = this.seq(inner);
      s.branches.push({ kind: ph.kind, stmts: body, clause: this.make(ph.name, ptoks, 'phrase') });
    }
    while (this.peek()?.u === 'WHEN') {
      const cond: Tok[] = [this.toks[this.i++]];
      while (!this.stops(stop) && !this.isVerbAt(this.i) && this.peek().u !== 'WHEN' && this.peek().u !== 'END-SEARCH') cond.push(this.toks[this.i++]);
      const body = this.seq(inner);
      s.branches.push({ kind: 'case', stmts: body, clause: this.make('WHEN', cond, 'when') });
    }
    if (this.peek()?.u === 'END-SEARCH') this.i++;
    s.last = this.toks[this.i - 1] ?? s.last;
    return s;
  }

  private conditional(stop: Set<string>): Stmt {
    const verb = this.peek().u;
    const own = `END-${verb}`;
    const head: Tok[] = [this.toks[this.i++]];
    while (!this.stops(stop) && !this.isVerbAt(this.i) && !this.phraseAt(this.i) && this.peek().u !== own && this.peek().u !== 'ELSE' && this.peek().u !== 'WHEN' && !(ALL_TERMINATORS.has(this.peek().u))) head.push(this.toks[this.i++]);
    const s = this.make(verb, head, verb.toLowerCase());
    let ph = this.phraseAt(this.i);
    while (ph) {
      const ptoks = this.toks.slice(this.i, this.i + ph.len);
      this.i += ph.len;
      const inner = new Set([...stop, own, 'NOT', 'AT', 'INVALID', 'ON']);
      const body = this.seq(inner);
      s.branches.push({ kind: ph.kind, stmts: body, clause: this.make(ph.name, ptoks, 'phrase') });
      ph = this.phraseAt(this.i);
    }
    if (this.peek()?.u === own) this.i++;
    s.last = this.toks[this.i - 1] ?? s.last;
    return s;
  }
}

function parseSentences(toks: Tok[]): Stmt[] {
  const p = new StmtParser(toks);
  const out: Stmt[] = [];
  while (p.i < toks.length) {
    if (toks[p.i].k === '.') {
      p.i++;
      continue;
    }
    const before = p.i;
    out.push(...p.seq(new Set()));
    if (p.i === before) p.i++;
  }
  return out;
}

const headerOk = (t: Tok, free: boolean) => (free ? t.first : t.col <= 11);

/** Splits PROCEDURE DIVISION tokens into the entry code, sections and paragraphs. */
export function parseProcedure(toks: Tok[], free: boolean, lines: Map<string, string[]>): Unit[] {
  const heads: { i: number; name: string; section: boolean; declarative: boolean }[] = [];
  let declarative = false;
  for (let i = 0; i < toks.length; i++) {
    const t = toks[i];
    if (t.u === 'DECLARATIVES' && toks[i + 1]?.k === '.') {
      declarative = toks[i - 1]?.u !== 'END';
      continue;
    }
    if (t.k !== 'w' && t.k !== 'n') continue;
    if (RESERVED_HEADERS.has(t.u) || ALL_TERMINATORS.has(t.u) || t.u === 'END-EXEC') continue;
    const prev = toks[i - 1];
    if (prev && prev.k !== '.' && !(prev.u === 'DECLARATIVES')) continue;
    if (!headerOk(t, free)) continue;
    if (toks[i + 1]?.k === '.') heads.push({ i, name: t.u, section: false, declarative });
    else if (toks[i + 1]?.u === 'SECTION' && (toks[i + 2]?.k === '.' || (toks[i + 2]?.k === 'n' && toks[i + 3]?.k === '.'))) heads.push({ i, name: t.u, section: true, declarative });
  }
  const units: Unit[] = [];
  const descFor = (t: Tok) => {
    const src = lines.get(t.file);
    if (!src) return undefined;
    const comments: string[] = [];
    for (let l = t.line - 2; l >= 0 && l >= t.line - 12; l--) {
      const raw = src[l] ?? '';
      const isComment = free ? /^\s*\*>/.test(raw) : raw.length > 6 && (raw[6] === '*' || raw[6] === '/');
      if (!isComment) {
        if (raw.trim() === '') continue;
        break;
      }
      comments.unshift(free ? raw.replace(/^\s*\*>/, '') : raw.slice(7, 72));
    }
    const prose = comments.map((c) => c.replace(/[*=-]{3,}/g, '').trim()).filter((c) => c && c.toUpperCase().replace(/[^A-Z0-9-]/g, '') !== t.u.replace(/[^A-Z0-9-]/g, ''));
    return prose.length ? clip(prose.join(' '), 160) : undefined;
  };
  const firstHead = heads[0]?.i ?? toks.length;
  const entryToks = toks.slice(0, firstHead).filter((x) => !(x.u === 'DECLARATIVES' || x.u === 'END'));
  if (entryToks.some((x) => x.k !== '.')) units.push({ name: 'PROCEDURE DIVISION', kind: 'entry', section: null, header: null, stmts: parseSentences(entryToks), toks: entryToks });
  let section: string | null = null;
  heads.forEach((h, n) => {
    const bodyStart = h.i + (h.section ? (toks[h.i + 2]?.k === 'n' ? 4 : 3) : 2);
    const end = heads[n + 1]?.i ?? toks.length;
    let body = toks.slice(bodyStart, end);
    const endDecl = body.findIndex((x, k) => x.u === 'END' && body[k + 1]?.u === 'DECLARATIVES');
    if (endDecl >= 0) body = body.slice(0, endDecl);
    if (h.section) section = h.name;
    units.push({ name: h.name, kind: h.declarative ? 'declarative' : h.section ? 'section' : 'paragraph', section: h.section ? null : section, header: toks[h.i], stmts: parseSentences(body.filter((x) => x.u !== 'USE' || true)), toks: body, description: descFor(toks[h.i]) });
  });
  return units;
}

/** Lexes and splits one COBOL source (program or copybook) without expanding its copybooks. */
export function readSource(path: string, content: string): { toks: Tok[]; free: boolean; header: string[]; lines: string[] } {
  return lexCobol(content, path);
}

export interface Library {
  /** Tokens of a copybook by member name, with REPLACING applied, or null when it is not in the folder. */
  copybook(member: string, from: string): { path: string; toks: Tok[]; copies: CopyRef[] } | null;
  lines: Map<string, string[]>;
}

/** Parses a program: divisions, copybooks (inlined into DATA and PROCEDURE DIVISION), data items, files and procedure units. */
export function parseProgram(path: string, content: string, lib: Library, isCopybook: boolean): CobolProgram {
  const lx = lexCobol(content, path);
  lib.lines.set(path, lx.lines);
  const prog: CobolProgram = {
    path, programId: null, idTok: null, isCopybook, description: headerDescription(lx.header), copies: [], data: [], selects: [], fdRecords: new Map(), using: [], procTok: null, units: [], hasProcedure: false, issues: [], usesCics: false, usesSql: false, usesDli: false,
  };
  const t = lx.toks;
  let dataAt = -1;
  let procAt = -1;
  let endAt = t.length;
  for (let i = 0; i < t.length; i++) {
    if (t[i].u === 'PROGRAM-ID' && !prog.programId) {
      let j = i + 1;
      if (t[j]?.k === '.') j++;
      const n = t[j];
      if (n) {
        prog.programId = (n.k === 's' ? (n.v ?? '') : n.u).trim().toUpperCase();
        prog.idTok = n;
      }
    }
    if (t[i + 1]?.u === 'DIVISION') {
      if (t[i].u === 'DATA' && dataAt < 0) dataAt = i;
      if (t[i].u === 'PROCEDURE' && procAt < 0) procAt = i;
    }
    if (t[i].u === 'END' && t[i + 1]?.u === 'PROGRAM' && procAt >= 0 && i > procAt) {
      endAt = i;
      break;
    }
  }
  const divisionAt = (i: number): CopyRef['division'] => (procAt >= 0 && i > procAt ? 'procedure' : dataAt >= 0 && i > dataAt ? 'data' : isCopybook ? 'data' : 'other');
  prog.copies = collectCopies(t, path, divisionAt);

  const expand = (list: Tok[], division: CopyRef['division'], depth: number, seen: Set<string>): Tok[] => {
    const out: Tok[] = [];
    for (let i = 0; i < list.length; i++) {
      const r = readCopy(list, i, list[i].file, division);
      if (!r) {
        out.push(list[i]);
        continue;
      }
      i = r.end - 1;
      if (depth > 8 || seen.has(r.ref.member)) continue;
      const cb = lib.copybook(r.ref.member, r.ref.host);
      if (cb) out.push(...expand(applyReplacing(cb.toks, r.ref.replacing), division, depth + 1, new Set([...seen, r.ref.member])));
    }
    return out;
  };

  const dataRaw = isCopybook && dataAt < 0 && procAt < 0 ? t : dataAt >= 0 ? t.slice(dataAt, procAt >= 0 ? procAt : t.length) : [];
  const envRaw = t.slice(0, dataAt >= 0 ? dataAt : procAt >= 0 ? procAt : isCopybook ? 0 : t.length);
  prog.selects = parseSelects(expand(envRaw, 'other', 0, new Set()));
  const d = parseData(expand(dataRaw, 'data', 0, new Set()));
  prog.data = d.items;
  prog.fdRecords = d.fdRecords;

  if (procAt >= 0) {
    prog.hasProcedure = true;
    prog.procTok = t[procAt];
    let k = procAt + 2;
    while (k < endAt && t[k].k !== '.') {
      if (t[k].u === 'USING' || t[k].u === 'RETURNING') {
        k++;
        while (k < endAt && t[k].k !== '.' && t[k].u !== 'RETURNING') {
          if (!['BY', 'REFERENCE', 'VALUE', 'CONTENT', 'OPTIONAL'].includes(t[k].u) && t[k].k === 'w') prog.using.push(t[k].u);
          k++;
        }
        continue;
      }
      k++;
    }
    prog.units = parseProcedure(expand(t.slice(k + 1, endAt), 'procedure', 0, new Set()), lx.free, lib.lines);
  } else if (isCopybook) {
    const looksProcedural = t.some((x, i) => (x.k === 'w' && VERBS.has(x.u) && x.u !== 'COPY') && !isLevel(t[i - 1]) && t[i - 1]?.k === '.');
    if (looksProcedural) prog.units = parseProcedure(t, lx.free, lib.lines);
  }
  const exec = (lang: string) => t.some((x, i) => x.u === 'EXEC' && t[i + 1]?.u === lang);
  prog.usesCics = exec('CICS');
  prog.usesSql = exec('SQL');
  prog.usesDli = exec('DLI') || t.some((x, i) => x.u === 'CALL' && /^(CBLTDLI|AIBTDLI|CEETDLI)$/.test(t[i + 1]?.v?.trim() ?? ''));
  if (!isCopybook && prog.hasProcedure && !prog.programId) prog.issues.push({ tok: t[procAt], message: 'The program has a PROCEDURE DIVISION but no PROGRAM-ID.', rule: 'syntax-error', severity: 'warning' });
  return prog;
}

export { text as tokText };
