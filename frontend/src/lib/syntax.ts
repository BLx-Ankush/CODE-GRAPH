// A small multi-language highlighter for the read-only source viewer. It colors tokens; it does not parse.
// Lines are lexed in order so comments and strings that span lines keep their color, and joining a line's
// token texts always gives back the line exactly, so selections, marks and copy-paste see the real source.
import type { LanguageId } from '@/api/types';

export type TokKind = 'kw' | 'type' | 'cls' | 'fn' | 'prop' | 'str' | 'num' | 'lit' | 'com' | 'punc' | 'plain';
export interface Tok {
  k: TokKind;
  t: string;
}
export interface LexState {
  block: boolean;
  tpl: boolean;
  /** An open triple-quoted Python string: its quote sequence. */
  triple?: string | null;
}

interface Profile {
  keywords: Set<string>;
  types: Set<string>;
  literals: Set<string>;
  lineComment: string[];
  blockComment: boolean;
  templates: boolean;
  tripleQuotes: boolean;
  stringPrefix?: RegExp;
  caseInsensitive?: boolean;
  ident: RegExp;
  /** A whole-line comment decided by position (COBOL indicator column, JCL `//*`). */
  wholeLineComment?: (line: string) => boolean;
  /** Leading columns that are not code (COBOL sequence area). */
  margin?: (line: string) => number;
}

const words = (s: string) => new Set(s.split(/\s+/).filter(Boolean));

const TS: Profile = {
  keywords: words(`abstract as async await break case catch class const continue declare default delete do else enum export extends finally for from function if
    implements import in instanceof interface is keyof let namespace new of private protected public readonly return satisfies static switch throw try type typeof var while yield`),
  types: words('any bigint boolean never number object string symbol unknown void'),
  literals: words('true false null undefined this super NaN Infinity'),
  lineComment: ['//'],
  blockComment: true,
  templates: true,
  tripleQuotes: false,
  ident: /[A-Za-z_$][\w$]*/y,
};

const PYTHON: Profile = {
  keywords: words('and as assert async await break class continue def del elif else except finally for from global if import in is lambda match case nonlocal not or pass raise return try while with yield print'),
  types: words('int float str bool bytes list dict set tuple object complex frozenset bytearray type'),
  literals: words('True False None self cls NotImplemented Ellipsis __name__ __main__'),
  lineComment: ['#'],
  blockComment: false,
  templates: false,
  tripleQuotes: true,
  stringPrefix: /^(?:[rRbBuUfF]|[rR][bBfF]|[bBfF][rR])$/,
  ident: /[A-Za-z_][\w]*/y,
};

const JAVA: Profile = {
  keywords: words(`abstract assert break case catch class const continue default do else enum extends final finally for goto if implements import instanceof interface
    native new package private protected public record return sealed permits static strictfp switch synchronized throw throws transient try var void volatile while yield`),
  types: words('boolean byte char double float int long short String Object Integer Long Double Boolean List Map Set Optional'),
  literals: words('true false null this super'),
  lineComment: ['//'],
  blockComment: true,
  templates: false,
  tripleQuotes: false,
  ident: /[A-Za-z_$][\w$]*/y,
};

const COBOL: Profile = {
  keywords: words(`ACCEPT ADD ALSO AND ASSIGN AT AUTHOR BY CALL CANCEL CLOSE COMPUTE CONFIGURATION CONTINUE COPY DATA DATE-WRITTEN DECLARATIVES DELETE DISPLAY DIVIDE
    DIVISION ELSE END END-CALL END-COMPUTE END-EVALUATE END-EXEC END-IF END-PERFORM END-READ END-START END-STRING END-WRITE ENVIRONMENT EVALUATE EXEC EXIT FD FILE
    FILE-CONTROL FROM GIVING GO GOBACK IDENTIFICATION IF INITIALIZE INPUT INPUT-OUTPUT INSPECT INTO INVALID IS KEY LINKAGE MOVE MULTIPLY NEXT NOT OCCURS OF OPEN OR
    ORGANIZATION OTHER OUTPUT PERFORM PIC PICTURE PROCEDURE PROGRAM-ID READ REDEFINES RETURN REWRITE SECTION SELECT SET SQL START STOP STRING SUBTRACT THEN THRU
    THROUGH TIMES TO UNTIL UNSTRING USING VALUE VALUES VARYING WHEN WITH WORKING-STORAGE WRITE CICS LINK XCTL SEND RECEIVE MAP MAPSET HANDLE ABEND RETURN SYNCPOINT`),
  types: words('COMP COMP-3 COMP-5 BINARY PACKED-DECIMAL DISPLAY INDEXED SEQUENTIAL RELATIVE DYNAMIC RANDOM'),
  literals: words('SPACE SPACES ZERO ZEROS ZEROES LOW-VALUE LOW-VALUES HIGH-VALUE HIGH-VALUES TRUE FALSE NULL QUOTE QUOTES'),
  lineComment: ['*>'],
  blockComment: false,
  templates: false,
  tripleQuotes: false,
  caseInsensitive: true,
  ident: /[A-Za-z0-9][\w-]*/y,
  wholeLineComment: (l) => l.length > 6 && /^[ \d]{6}[*/]/.test(l),
  margin: (l) => (/^[ \d]{6}[ \-dD]/.test(l) ? 6 : 0),
};

const JCL: Profile = {
  keywords: words('JOB EXEC DD PROC PEND SET IF THEN ELSE ENDIF INCLUDE JCLLIB OUTPUT CNTL ENDCNTL XMIT COMMAND'),
  types: words('PGM PROC DSN DSNAME DISP SPACE UNIT VOL DCB RECFM LRECL BLKSIZE SYSOUT CLASS MSGCLASS REGION COND TIME PARM NOTIFY'),
  literals: words('SHR OLD NEW MOD CATLG DELETE KEEP PASS UNCATLG DUMMY'),
  lineComment: [],
  blockComment: false,
  templates: false,
  tripleQuotes: false,
  caseInsensitive: true,
  ident: /[A-Za-z@#$][\w@#$]*/y,
  wholeLineComment: (l) => l.startsWith('//*'),
};

const PROFILES: Partial<Record<LanguageId, Profile>> = { typescript: TS, javascript: TS, python: PYTHON, java: JAVA, kotlin: JAVA, scala: JAVA, csharp: JAVA, cobol: COBOL, jcl: JCL };
export const profileFor = (lang: LanguageId | null | undefined): Profile => (lang && PROFILES[lang]) || TS;

const NUMBER = /(?:0[xXbBoO][\da-fA-F_]+|\d[\d_]*(?:\.\d[\d_]*)?(?:[eE][+-]?\d+)?)[nLlFfDdjJ]?/y;
const SPACE = /\s+/y;
const PUNCT = /=>|->|\?\.|\?\?=?|\.\.\.|::|[=!]==?|[<>]=?|&&=?|\|\|=?|\*\*=?|\/\/=?|[-+*/%&|^]=?|\+\+|--|[{}()[\];,.:?~@#]/y;

function at(re: RegExp, s: string, i: number): string | null {
  re.lastIndex = i;
  const m = re.exec(s);
  return m ? m[0] : null;
}

function stringEnd(s: string, i: number, q: string): number {
  for (let j = i + 1; j < s.length; j++) {
    if (s[j] === '\\') j++;
    else if (s[j] === q) return j + 1;
  }
  return s.length;
}

/** Lexes one line. `state` carries an open comment or string into the next line. */
export function lexLine(line: string, state: LexState = { block: false, tpl: false }, lang?: LanguageId | null): { toks: Tok[]; state: LexState } {
  const p = profileFor(lang);
  const out: Tok[] = [];
  const push = (k: TokKind, t: string) => {
    if (!t) return;
    const last = out[out.length - 1];
    if (last && last.k === k) last.t += t;
    else out.push({ k, t });
  };
  let block = state.block;
  let tpl = state.tpl;
  let triple = state.triple ?? null;
  if (!block && !tpl && !triple && p.wholeLineComment?.(line)) {
    push('com', line);
    return { toks: out, state: { block, tpl, triple } };
  }
  let i = 0;
  const margin = p.margin?.(line) ?? 0;
  if (margin) {
    push('com', line.slice(0, margin));
    i = margin;
  }
  const n = line.length;
  let prev = '';
  while (i < n) {
    if (triple) {
      const end = line.indexOf(triple, i);
      if (end < 0) {
        push('str', line.slice(i));
        i = n;
        break;
      }
      push('str', line.slice(i, end + 3));
      i = end + 3;
      triple = null;
      prev = 'str';
      continue;
    }
    if (block) {
      const end = line.indexOf('*/', i);
      if (end < 0) {
        push('com', line.slice(i));
        i = n;
        break;
      }
      push('com', line.slice(i, end + 2));
      i = end + 2;
      block = false;
      continue;
    }
    if (tpl) {
      let j = i;
      while (j < n && line[j] !== '`') j += line[j] === '\\' ? 2 : 1;
      j = Math.min(j, n);
      if (j < n) {
        push('str', line.slice(i, j + 1));
        i = j + 1;
        tpl = false;
        prev = 'str';
      } else {
        push('str', line.slice(i));
        i = n;
      }
      continue;
    }
    const c = line[i];
    const lc = p.lineComment.find((m) => line.startsWith(m, i));
    if (lc) {
      push('com', line.slice(i));
      break;
    }
    if (p.blockComment && c === '/' && line[i + 1] === '*') {
      block = true;
      push('com', '/*');
      i += 2;
      continue;
    }
    if (c === '"' || c === "'") {
      if (p.tripleQuotes && line.startsWith(c.repeat(3), i)) {
        const end = line.indexOf(c.repeat(3), i + 3);
        if (end < 0) {
          push('str', line.slice(i));
          triple = c.repeat(3);
          i = n;
          break;
        }
        push('str', line.slice(i, end + 3));
        i = end + 3;
        prev = 'str';
        continue;
      }
      const e = stringEnd(line, i, c);
      push('str', line.slice(i, e));
      i = e;
      prev = 'str';
      continue;
    }
    if (p.templates && c === '`') {
      push('str', '`');
      i++;
      tpl = true;
      continue;
    }
    const ws = at(SPACE, line, i);
    if (ws) {
      push('plain', ws);
      i += ws.length;
      continue;
    }
    const word = p.caseInsensitive ? (/^[\w-]+/.exec(line.slice(i))?.[0] ?? '') : '';
    const num = /\d/.test(c) && !/[A-Za-z-]/.test(word.replace(/^\d+/, '')) ? at(NUMBER, line, i) : null;
    if (num) {
      push('num', num);
      i += num.length;
      prev = 'num';
      continue;
    }
    const id = at(p.ident, line, i);
    if (id) {
      const nextCh = line[i + id.length];
      if (p.stringPrefix?.test(id) && (nextCh === '"' || nextCh === "'")) {
        push('str', id);
        i += id.length;
        continue;
      }
      const key = p.caseInsensitive ? id.toUpperCase() : id;
      const after = line.slice(i + id.length).match(/^\s*(\S)/)?.[1];
      let k: TokKind;
      if (prev === '.' && !p.caseInsensitive) k = after === '(' ? 'fn' : 'prop';
      else if (p.keywords.has(key)) k = 'kw';
      else if (p.literals.has(key)) k = 'lit';
      else if (p.types.has(key)) k = 'type';
      else if (prev === 'def' || prev === 'class' || after === '(') k = prev === 'class' ? 'cls' : 'fn';
      else if (!p.caseInsensitive && /^[A-Z]/.test(id)) k = 'cls';
      else k = 'plain';
      push(k, id);
      i += id.length;
      prev = id;
      continue;
    }
    const pt = at(PUNCT, line, i) ?? c;
    push('punc', pt);
    i += pt.length;
    prev = pt;
  }
  return { toks: out, state: { block, tpl, triple } };
}

/** Lexes a whole file, line by line. */
export function lexLines(lines: string[], lang?: LanguageId | null): Tok[][] {
  let state: LexState = { block: false, tpl: false, triple: null };
  return lines.map((l) => {
    const r = lexLine(l, state, lang);
    state = r.state;
    return r.toks;
  });
}

/** The tokens covering text[from, to), split at the boundaries. */
export function sliceToks(toks: Tok[], from: number, to: number): Tok[] {
  const out: Tok[] = [];
  let pos = 0;
  for (const tk of toks) {
    const end = pos + tk.t.length;
    if (end > from && pos < to) out.push({ k: tk.k, t: tk.t.slice(Math.max(0, from - pos), Math.min(tk.t.length, to - pos)) });
    pos = end;
    if (pos >= to) break;
  }
  return out;
}
