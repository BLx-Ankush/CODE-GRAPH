// A small TypeScript/JavaScript highlighter for the read-only source viewer. It colors
// tokens; it does not parse. Lines are lexed in order so block comments and template
// strings that span lines keep their color. Joining a line's token texts always gives
// back the line exactly, so selections, marks and copy-paste see the real source.

export type TokKind = 'kw' | 'type' | 'cls' | 'fn' | 'prop' | 'str' | 'num' | 'lit' | 'com' | 'punc' | 'plain';
export interface Tok {
  k: TokKind;
  t: string;
}
export interface LexState {
  block: boolean;
  tpl: boolean;
}

const KEYWORDS = new Set([
  'abstract', 'as', 'async', 'await', 'break', 'case', 'catch', 'class', 'const', 'continue', 'declare', 'default', 'delete', 'do', 'else', 'enum', 'export',
  'extends', 'finally', 'for', 'from', 'function', 'if', 'implements', 'import', 'in', 'instanceof', 'interface', 'is', 'keyof', 'let', 'namespace', 'new',
  'of', 'private', 'protected', 'public', 'readonly', 'return', 'satisfies', 'static', 'switch', 'throw', 'try', 'type', 'typeof', 'var', 'while', 'yield',
]);
const TYPES = new Set(['any', 'bigint', 'boolean', 'never', 'number', 'object', 'string', 'symbol', 'unknown', 'void']);
const LITERALS = new Set(['true', 'false', 'null', 'undefined', 'this', 'super', 'NaN', 'Infinity']);

const IDENT = /[A-Za-z_$][\w$]*/y;
const NUMBER = /(?:0[xXbBoO][\da-fA-F_]+|\d[\d_]*(?:\.\d[\d_]*)?(?:[eE][+-]?\d+)?)n?/y;
const SPACE = /\s+/y;
const PUNCT = /=>|\?\.|\?\?=?|\.\.\.|[=!]==?|[<>]=?|&&=?|\|\|=?|[-+*/%&|^]=?|\+\+|--|[{}()[\];,.:?~@#]/y;

function at(re: RegExp, s: string, i: number): string | null {
  re.lastIndex = i;
  const m = re.exec(s);
  return m ? m[0] : null;
}

/** Index after a quoted string that starts at `i` (quote char at i), or the line end if unterminated. */
function stringEnd(s: string, i: number, q: string): number {
  for (let j = i + 1; j < s.length; j++) {
    if (s[j] === '\\') j++;
    else if (s[j] === q) return j + 1;
  }
  return s.length;
}

/** Lexes one line. `state` carries an open block comment or template string into the next line. */
export function lexLine(line: string, state: LexState = { block: false, tpl: false }): { toks: Tok[]; state: LexState } {
  const out: Tok[] = [];
  const push = (k: TokKind, t: string) => {
    if (!t) return;
    const last = out[out.length - 1];
    if (last && last.k === k) last.t += t;
    else out.push({ k, t });
  };
  let block = state.block;
  let tpl = state.tpl;
  let i = 0;
  const n = line.length;
  // The previous significant token, to tell `obj.prop` and calls apart.
  let prev = '';
  while (i < n) {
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
    if (c === '/' && line[i + 1] === '/') {
      push('com', line.slice(i));
      break;
    }
    if (c === '/' && line[i + 1] === '*') {
      block = true;
      push('com', '/*');
      i += 2;
      continue;
    }
    if (c === '"' || c === "'") {
      const e = stringEnd(line, i, c);
      push('str', line.slice(i, e));
      i = e;
      prev = 'str';
      continue;
    }
    if (c === '`') {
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
    const num = /\d/.test(c) ? at(NUMBER, line, i) : null;
    if (num) {
      push('num', num);
      i += num.length;
      prev = 'num';
      continue;
    }
    const id = at(IDENT, line, i);
    if (id) {
      const after = line.slice(i + id.length).match(/^\s*(\S)/)?.[1];
      let k: TokKind;
      if (prev === '.') k = after === '(' ? 'fn' : 'prop';
      else if (KEYWORDS.has(id)) k = 'kw';
      else if (LITERALS.has(id)) k = 'lit';
      else if (TYPES.has(id)) k = 'type';
      else if (after === '(') k = 'fn';
      else if (/^[A-Z]/.test(id)) k = 'cls';
      else k = 'plain';
      push(k, id);
      i += id.length;
      prev = id;
      continue;
    }
    const p = at(PUNCT, line, i) ?? c;
    push('punc', p);
    i += p.length;
    prev = p;
  }
  return { toks: out, state: { block, tpl } };
}

/** Lexes a whole file, line by line. */
export function lexLines(lines: string[]): Tok[][] {
  let state: LexState = { block: false, tpl: false };
  return lines.map((l) => {
    const r = lexLine(l, state);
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
