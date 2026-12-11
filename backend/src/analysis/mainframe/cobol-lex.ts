export type TokKind = 'w' | 'n' | 's' | 'c' | 'p' | '.' | 'x';

/** A COBOL token. `w` word, `n` number, `s` literal (`v` holds its value), `c` picture string, `p` punctuation, `.` separator period, `x` pseudo-text. */
export interface Tok {
  t: string;
  u: string;
  k: TokKind;
  v?: string;
  file: string;
  line: number;
  col: number;
  endLine: number;
  endCol: number;
  /** First token on its source line (free format uses this for paragraph headers). */
  first: boolean;
}

export interface Lexed {
  toks: Tok[];
  free: boolean;
  /** Comment lines before the first token, without their markers. */
  header: string[];
  lines: string[];
}

const FREE_DIRECTIVE = /(>>\s*SOURCE\s+(FORMAT\s+)?(IS\s+)?FREE|\$\s*SET\s+SOURCEFORMAT\s*\(?\s*["']?FREE)/i;
const FREE_START = /^(IDENTIFICATION|ID|PROGRAM-ID|ENVIRONMENT|DATA|PROCEDURE|WORKING-STORAGE|LINKAGE|FILE)\b/i;
const WORD = /[A-Za-z0-9_$#@-]/;
const PREFIXED_LITERAL = /^(X|Z|N|G|NX|B|BX|U)$/i;

export function isFree(lines: string[]): boolean {
  let code = 0;
  for (const l of lines) {
    if (FREE_DIRECTIVE.test(l)) return true;
    const i = l.search(/\S/);
    if (i < 0) continue;
    if (i < 6 && FREE_START.test(l.slice(i))) return true;
    if (l.slice(i).startsWith('*>') && i < 6) return true;
    if (++code > 40) break;
  }
  return false;
}

/**
 * Splits a COBOL source into tokens with their original line and column. Fixed format reads columns 8-72,
 * treats `*`, `/` and `D` in column 7 as comment lines and `-` as a continuation of the previous literal or
 * word. Free format reads whole lines. `*>` starts a comment in both.
 */
export function lexCobol(text: string, file: string): Lexed {
  const lines = text.replace(/\r\n?/g, '\n').split('\n');
  const free = isFree(lines);
  const toks: Tok[] = [];
  const header: string[] = [];
  let open: { quote: string; tok: Tok } | null = null;
  let openPseudo: Tok | null = null;
  let picMode = false;

  lines.forEach((raw, li) => {
    const lineNo = li + 1;
    let code: string;
    let base: number;
    let continuation = false;
    if (free) {
      if (/^\s*>>/.test(raw)) return;
      code = raw;
      base = 1;
    } else {
      if (raw.length < 7) return;
      const ind = raw[6];
      if (ind === '*' || ind === '/' || ind === 'D' || ind === 'd') {
        if (!toks.length) header.push(raw.slice(7, 72).trim());
        return;
      }
      if (ind === '$' || /^\s*>>/.test(raw.slice(7))) return;
      continuation = ind === '-';
      code = raw.slice(7, 72);
      base = 8;
    }
    let j = 0;
    const n = code.length;
    let firstOnLine = true;
    const push = (k: TokKind, start: number, end: number, extra: Partial<Tok> = {}) => {
      const t = code.slice(start, end);
      const tok: Tok = { t, u: t.toUpperCase(), k, file, line: lineNo, col: base + start, endLine: lineNo, endCol: base + end, first: firstOnLine, ...extra };
      firstOnLine = false;
      toks.push(tok);
      return tok;
    };
    if (continuation) {
      if (open) {
        const q = code.indexOf(open.quote);
        if (q >= 0) j = q + 1;
        const { end, closed, value } = readLiteral(code, j, open.quote);
        const tok = open.tok;
        tok.v = (tok.v ?? '') + value;
        tok.t += code.slice(j, end);
        tok.endLine = lineNo;
        tok.endCol = base + end;
        j = end;
        if (closed) open = null;
      } else if (toks.length) {
        const start = code.search(/\S/);
        if (start >= 0 && WORD.test(code[start])) {
          let e = start;
          while (e < n && WORD.test(code[e])) e++;
          const prev = toks[toks.length - 1];
          prev.t += code.slice(start, e);
          prev.u = prev.t.toUpperCase();
          prev.endLine = lineNo;
          prev.endCol = base + e;
          j = e;
        }
      }
    } else if (open) {
      open = null;
    }
    if (openPseudo) {
      const e = code.indexOf('==', j);
      const end = e < 0 ? n : e + 2;
      openPseudo.t += ' ' + code.slice(j, end);
      openPseudo.v = (openPseudo.v ?? '') + ' ' + code.slice(j, e < 0 ? n : e);
      openPseudo.endLine = lineNo;
      openPseudo.endCol = base + end;
      j = end;
      if (e >= 0) openPseudo = null;
      else return;
    }
    while (j < n) {
      const c = code[j];
      if (c === ' ' || c === '\t' || c === ',' || c === ';') {
        j++;
        continue;
      }
      if (c === '*' && code[j + 1] === '>') break;
      if (picMode) {
        let e = j;
        while (e < n && code[e] !== ' ') e++;
        let end = e;
        if (code[end - 1] === '.' && (end === n || code[end] === ' ')) end--;
        if (code.slice(j, end).toUpperCase() === 'IS') {
          push('w', j, end);
          j = end;
          continue;
        }
        push('c', j, end);
        if (end < e) push('.', end, end + 1);
        j = e;
        picMode = false;
        continue;
      }
      if (c === '=' && code[j + 1] === '=') {
        const e = code.indexOf('==', j + 2);
        const end = e < 0 ? n : e + 2;
        const tok = push('x', j, end, { v: code.slice(j + 2, e < 0 ? n : e) });
        if (e < 0) openPseudo = tok;
        j = end;
        continue;
      }
      if (c === "'" || c === '"') {
        const { end, closed, value } = readLiteral(code, j + 1, c);
        const tok = push('s', j, end, { v: value });
        if (!closed) open = { quote: c, tok };
        j = end;
        continue;
      }
      if (WORD.test(c)) {
        let e = j;
        while (e < n && WORD.test(code[e])) e++;
        while (e > j + 1 && code[e - 1] === '-') e--;
        const word = code.slice(j, e);
        if ((code[e] === "'" || code[e] === '"') && PREFIXED_LITERAL.test(word)) {
          const { end, closed, value } = readLiteral(code, e + 1, code[e]);
          const tok = push('s', j, end, { v: value });
          if (!closed) open = { quote: code[e], tok };
          j = end;
          continue;
        }
        if (/^\d+$/.test(word) && code[e] === '.' && /\d/.test(code[e + 1] ?? '')) {
          e++;
          while (e < n && /\d/.test(code[e])) e++;
          push('n', j, e);
          j = e;
          continue;
        }
        const tok = push(/^\d+$/.test(word) ? 'n' : 'w', j, e);
        if (tok.u === 'PIC' || tok.u === 'PICTURE') picMode = true;
        j = e;
        continue;
      }
      if (c === '.') {
        if (j + 1 >= n || code[j + 1] === ' ') {
          push('.', j, j + 1);
          j++;
          continue;
        }
        if (/\d/.test(code[j + 1])) {
          let e = j + 1;
          while (e < n && /\d/.test(code[e])) e++;
          push('n', j, e);
          j = e;
          continue;
        }
        push('p', j, j + 1);
        j++;
        continue;
      }
      const two = code.slice(j, j + 2);
      if (['>=', '<=', '<>', '**'].includes(two)) {
        push('p', j, j + 2);
        j += 2;
        continue;
      }
      push('p', j, j + 1);
      j++;
    }
  });
  return { toks, free, header, lines };
}

function readLiteral(code: string, from: number, quote: string): { end: number; closed: boolean; value: string } {
  let value = '';
  let i = from;
  while (i < code.length) {
    if (code[i] === quote) {
      if (code[i + 1] === quote) {
        value += quote;
        i += 2;
        continue;
      }
      return { end: i + 1, closed: true, value };
    }
    value += code[i];
    i++;
  }
  return { end: code.length, closed: false, value };
}

/** The meaningful description in a source's header comments: a `Function:`/`Purpose:` line, else the first prose line that is not legal boilerplate. */
export function headerDescription(lines: string[]): string | undefined {
  const clean = lines.map((l) => l.replace(/^[\s*/-]+|[\s*/-]+$/g, '').trim()).filter(Boolean);
  for (const l of clean) {
    const m = /^(function|purpose|description|desc|remarks?|abstract)\s*[:.-]\s*(.+)$/i.exec(l);
    if (m && /[a-z]{3}/i.test(m[2])) return m[2].replace(/\s+/g, ' ').slice(0, 160);
  }
  const boiler = /(copyright|licen[cs]e|apache|warrant|rights reserved|you may|https?:|permissions|governing|"as is"|basis|express or implied|unless required|distributed|compliance|amazon|program\s*:|application\s*:|type\s*:|author|date|version|ver:|modification|change log|^\W+$)/i;
  for (const l of clean) if (!boiler.test(l) && /[a-z]{3,}.*[a-z]{3,}/i.test(l) && l.length > 12) return l.replace(/\s+/g, ' ').slice(0, 160);
  return undefined;
}
