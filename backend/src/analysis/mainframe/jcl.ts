export interface JclParam {
  key: string | null;
  value: string;
}

export interface JclStatement {
  name: string | null;
  op: string;
  operand: string;
  params: JclParam[];
  line: number;
  endLine: number;
  col: number;
  /** In-stream data that follows a `DD *` or `DD DATA`, without the delimiter. */
  inline?: { text: string; line: number };
}

export interface JclDd {
  name: string;
  /** `PRC001.FILEIN` overrides DD FILEIN of step PRC001 in the called procedure. */
  overrideStep: string | null;
  stmt: JclStatement;
  dsn: string | null;
  disp: string | null;
  sysout: boolean;
  dummy: boolean;
  inline: { text: string; line: number } | null;
  concat: JclDd[];
}

export interface JclStep {
  name: string;
  stmt: JclStatement;
  pgm: string | null;
  proc: string | null;
  params: Map<string, string>;
  cond: string | null;
  dds: JclDd[];
  ifPath: string[];
}

export type JclFlow = { kind: 'step'; step: JclStep } | { kind: 'if'; stmt: JclStatement; cond: string; then: JclFlow[]; else: JclFlow[] | null };

export interface JclProc {
  name: string;
  stmt: JclStatement;
  defaults: Map<string, string>;
  steps: JclStep[];
  flow: JclFlow[];
  instream: boolean;
}

export interface JclFile {
  path: string;
  job: { name: string; stmt: JclStatement; params: Map<string, string> } | null;
  steps: JclStep[];
  flow: JclFlow[];
  procs: JclProc[];
  sets: Map<string, string>;
  statements: JclStatement[];
  issues: { line: number; col: number; message: string; rule: string; severity: 'error' | 'warning' }[];
  description?: string;
}

/** Splits operands at commas outside quotes and parentheses. */
export function splitParams(operand: string): JclParam[] {
  const out: JclParam[] = [];
  let depth = 0;
  let quote = false;
  let cur = '';
  const flush = () => {
    const s = cur.trim();
    cur = '';
    if (!s && !out.length) return;
    const eq = topLevelEquals(s);
    out.push(eq < 0 ? { key: null, value: s } : { key: s.slice(0, eq).toUpperCase(), value: s.slice(eq + 1) });
  };
  for (let i = 0; i < operand.length; i++) {
    const c = operand[i];
    if (c === "'") quote = !quote;
    else if (!quote && c === '(') depth++;
    else if (!quote && c === ')') depth--;
    else if (!quote && depth === 0 && c === ',') {
      flush();
      continue;
    }
    cur += c;
  }
  flush();
  return out;
}

function topLevelEquals(s: string): number {
  let depth = 0;
  let quote = false;
  for (let i = 0; i < s.length; i++) {
    const c = s[i];
    if (c === "'") quote = !quote;
    else if (!quote && c === '(') depth++;
    else if (!quote && c === ')') depth--;
    else if (!quote && depth === 0 && c === '=') return /^[A-Za-z0-9#@$.]+$/.test(s.slice(0, i)) ? i : -1;
  }
  return -1;
}

/** The operand field: everything up to the first space outside quotes. */
function operandOf(s: string): { operand: string; rest: string } {
  let quote = false;
  for (let i = 0; i < s.length; i++) {
    if (s[i] === "'") quote = !quote;
    else if (s[i] === ' ' && !quote) return { operand: s.slice(0, i), rest: s.slice(i) };
  }
  return { operand: s, rest: '' };
}

export const unquote = (v: string) => (v.startsWith("'") && v.endsWith("'") && v.length >= 2 ? v.slice(1, -1).replace(/''/g, "'") : v);

/** Replaces `&NAME` and `&NAME.` with known values; `&&NAME` (temporary data sets) is left alone. */
export function substitute(v: string, symbols: Map<string, string>): string {
  return v.replace(/(&+)([A-Za-z@#$][A-Za-z0-9@#$]{0,7})(\.?)/g, (m, amps: string, name: string) => {
    if (amps.length > 1) return m;
    const val = symbols.get(name.toUpperCase());
    return val === undefined ? m : unquote(val);
  });
}

const statementRe = /^\/\/([A-Za-z@#$][A-Za-z0-9@#$]{0,7}(?:\.[A-Za-z@#$][A-Za-z0-9@#$]{0,7})?)?\s+(\S+)\s*(.*)$/;

export function readStatements(content: string): { statements: JclStatement[]; issues: JclFile['issues']; comments: string[] } {
  const lines = content.replace(/\r\n?/g, '\n').split('\n');
  const statements: JclStatement[] = [];
  const issues: JclFile['issues'] = [];
  const comments: string[] = [];
  let i = 0;
  while (i < lines.length) {
    const raw = lines[i].slice(0, 72);
    if (raw.startsWith('//*')) {
      if (!statements.length) comments.push(raw.slice(3));
      i++;
      continue;
    }
    if (!raw.startsWith('//') || /^\/\/\s*$/.test(raw)) {
      i++;
      continue;
    }
    const m = statementRe.exec(raw.trimEnd());
    if (!m) {
      i++;
      continue;
    }
    const name = m[1] ?? null;
    const op = m[2].toUpperCase();
    const startLine = i + 1;
    const col = raw.indexOf(m[2]) + 1;
    let { operand } = op === 'IF' || op === 'ELSE' || op === 'ENDIF' ? { operand: m[3].trim() } : operandOf(m[3]);
    let end = i;
    const quoteOpen = () => ((operand.match(/'/g) ?? []).length % 2 === 1);
    while ((operand.endsWith(',') || quoteOpen()) && end + 1 < lines.length) {
      const next = lines[end + 1].slice(0, 72);
      if (!next.startsWith('//') || next.startsWith('//*')) {
        if (next.startsWith('//*')) {
          end++;
          continue;
        }
        break;
      }
      end++;
      const body = next.slice(2);
      if (quoteOpen()) {
        operand += body.slice(Math.max(0, body.search(/\S/))).trimEnd();
        continue;
      }
      operand += operandOf(body.trimStart()).operand;
    }
    if (op === 'IF') {
      while (!/\bTHEN\b/i.test(operand) && end + 1 < lines.length && lines[end + 1].startsWith('// ')) {
        end++;
        operand += ' ' + lines[end].slice(2, 72).trim();
      }
    }
    const st: JclStatement = { name, op, operand, params: op === 'IF' || op === 'ELSE' || op === 'ENDIF' ? [] : splitParams(operand), line: startLine, endLine: end + 1, col };
    statements.push(st);
    i = end + 1;
    const positional = st.params.find((p) => p.key === null)?.value.toUpperCase();
    if (op === 'DD' && (positional === '*' || positional === 'DATA')) {
      const dlm = unquote(st.params.find((p) => p.key === 'DLM')?.value ?? '/*');
      const data: string[] = [];
      const first = i + 1;
      while (i < lines.length) {
        const l = lines[i];
        if (l.startsWith(dlm) || (positional === '*' && l.startsWith('//'))) break;
        data.push(l.slice(0, 72));
        i++;
      }
      if (i < lines.length && lines[i].startsWith(dlm)) i++;
      st.inline = { text: data.join('\n'), line: first };
    }
  }
  return { statements, issues, comments };
}

const valueOf = (st: JclStatement, key: string) => st.params.find((p) => p.key === key)?.value ?? null;

function ddFrom(st: JclStatement, symbols: Map<string, string>): JclDd {
  const [overrideStep, name] = st.name && st.name.includes('.') ? (st.name.split('.') as [string, string]) : [null, st.name ?? ''];
  const dsnRaw = valueOf(st, 'DSN') ?? valueOf(st, 'DSNAME');
  const positional = st.params.find((p) => p.key === null)?.value.toUpperCase() ?? '';
  return {
    name: name.toUpperCase(),
    overrideStep: overrideStep?.toUpperCase() ?? null,
    stmt: st,
    dsn: dsnRaw ? substitute(dsnRaw, symbols).toUpperCase() : null,
    disp: valueOf(st, 'DISP')?.toUpperCase() ?? null,
    sysout: st.params.some((p) => p.key === 'SYSOUT'),
    dummy: positional === 'DUMMY' || /^NULLFILE$/i.test(dsnRaw ?? ''),
    inline: st.inline ?? null,
    concat: [],
  };
}

function stepFrom(st: JclStatement, symbols: Map<string, string>, ifPath: string[]): JclStep {
  const pgm = valueOf(st, 'PGM');
  const procKw = valueOf(st, 'PROC');
  const positional = st.params.find((p) => p.key === null)?.value;
  const params = new Map<string, string>();
  for (const p of st.params) if (p.key && !['PGM', 'PROC', 'COND', 'PARM', 'REGION', 'TIME', 'DYNAMNBR', 'ACCT', 'ADDRSPC', 'PERFORM', 'RD', 'CCSID', 'MEMLIMIT'].includes(p.key.split('.')[0])) params.set(p.key, substitute(p.value, symbols));
  return {
    name: (st.name ?? `(step at line ${st.line})`).toUpperCase(),
    stmt: st,
    pgm: pgm ? substitute(pgm, symbols).toUpperCase() : null,
    proc: pgm ? null : (procKw ?? positional ?? null)?.toUpperCase() ?? null,
    params,
    cond: valueOf(st, 'COND'),
    dds: [],
    ifPath,
  };
}

/**
 * Parses a JCL member: the JOB, SET symbols, in-stream and cataloged PROCs, steps with their DD statements,
 * and the IF/THEN/ELSE structure. Symbolic parameters are substituted from SET statements and PROC defaults.
 */
export function parseJcl(path: string, content: string): JclFile {
  const { statements, issues, comments } = readStatements(content);
  const file: JclFile = { path, job: null, steps: [], flow: [], procs: [], sets: new Map(), statements, issues, description: describe(comments) };
  const symbols = new Map<string, string>();
  let proc: JclProc | null = null;
  let step: JclStep | null = null;
  let lastDd: JclDd | null = null;
  const ifStack: { flow: Extract<JclFlow, { kind: 'if' }>; inElse: boolean }[] = [];
  const target = () => {
    const top = ifStack[ifStack.length - 1];
    if (top) return top.inElse ? top.flow.else! : top.flow.then;
    return proc ? proc.flow : file.flow;
  };
  for (const st of statements) {
    switch (st.op) {
      case 'JOB':
        file.job = { name: (st.name ?? 'JOB').toUpperCase(), stmt: st, params: new Map(st.params.filter((p) => p.key).map((p) => [p.key!, p.value])) };
        break;
      case 'SET':
        for (const p of st.params) if (p.key) {
          symbols.set(p.key, substitute(p.value, symbols));
          file.sets.set(p.key, substitute(p.value, symbols));
        }
        break;
      case 'PROC': {
        const defaults = new Map<string, string>();
        for (const p of st.params) if (p.key) defaults.set(p.key, p.value);
        proc = { name: (st.name ?? 'PROC').toUpperCase(), stmt: st, defaults, steps: [], flow: [], instream: !!file.job };
        for (const [k, v] of defaults) if (!symbols.has(k)) symbols.set(k, v);
        file.procs.push(proc);
        step = null;
        lastDd = null;
        break;
      }
      case 'PEND':
        proc = null;
        step = null;
        lastDd = null;
        break;
      case 'EXEC': {
        step = stepFrom(st, symbols, ifStack.map((x) => (x.inElse ? `not (${x.flow.cond})` : x.flow.cond)));
        (proc ? proc.steps : file.steps).push(step);
        target().push({ kind: 'step', step });
        lastDd = null;
        break;
      }
      case 'DD': {
        const dd = ddFrom(st, symbols);
        if (!st.name && lastDd) lastDd.concat.push(dd);
        else if (step) {
          step.dds.push(dd);
          lastDd = dd;
        } else lastDd = null;
        break;
      }
      case 'IF': {
        const cond = st.operand.replace(/\s+THEN\s*$/i, '').trim();
        const flow: Extract<JclFlow, { kind: 'if' }> = { kind: 'if', stmt: st, cond, then: [], else: null };
        target().push(flow);
        ifStack.push({ flow, inElse: false });
        break;
      }
      case 'ELSE': {
        const top = ifStack[ifStack.length - 1];
        if (!top) issues.push({ line: st.line, col: st.col, message: 'ELSE without a matching IF.', rule: 'syntax-error', severity: 'error' });
        else {
          top.flow.else = [];
          top.inElse = true;
        }
        break;
      }
      case 'ENDIF':
        if (!ifStack.pop()) issues.push({ line: st.line, col: st.col, message: 'ENDIF without a matching IF.', rule: 'syntax-error', severity: 'error' });
        break;
    }
  }
  for (const open of ifStack) issues.push({ line: open.flow.stmt.line, col: open.flow.stmt.col, message: 'IF without a matching ENDIF.', rule: 'syntax-error', severity: 'error' });
  for (const s of [...file.steps, ...file.procs.flatMap((p) => p.steps)]) {
    if (!s.pgm && !s.proc) issues.push({ line: s.stmt.line, col: s.stmt.col, message: `Step ${s.name} names no program (PGM=) and no procedure.`, rule: 'syntax-error', severity: 'error' });
  }
  return file;
}

function describe(comments: string[]): string | undefined {
  const clean = comments.map((c) => c.replace(/^[\s*]+|[\s*]+$/g, '').trim()).filter((c) => c && !/^[-=*\s]+$/.test(c));
  const boiler = /(copyright|licen[cs]e|apache|warrant|rights reserved|you may|https?:|permissions|governing|"as is"|basis|express or implied|unless required|distributed|compliance|amazon|ver:)/i;
  const prose = clean.find((c) => !boiler.test(c) && /[a-z]{3,}.*[a-z]{3,}/i.test(c));
  return prose ? prose.replace(/\s+/g, ' ').slice(0, 160) : undefined;
}

export const DISP_WRITES = (disp: string | null) => {
  const status = (disp ?? 'NEW').replace(/^\(/, '').split(',')[0].trim() || 'NEW';
  return status === 'NEW' || status === 'MOD' || status === 'OLD';
};

/** A data set name without member or generation: `A.B(+1)` → `A.B`, plus what was stripped. */
export function datasetName(dsn: string): { name: string; member: string | null; generation: string | null } {
  const m = /^([^()]+)\(([^)]*)\)$/.exec(dsn);
  if (!m) return { name: dsn, member: null, generation: null };
  return /^[+-]?\d+$/.test(m[2]) ? { name: m[1], member: null, generation: m[2] } : { name: m[1], member: m[2], generation: null };
}
