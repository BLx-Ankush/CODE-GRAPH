import { describe, expect, it } from 'vitest';
import { lexLine, lexLines, sliceToks, type Tok } from './syntax';

const text = (toks: Tok[]) => toks.map((t) => t.t).join('');
const kindOf = (toks: Tok[], t: string) => toks.find((x) => x.t === t)?.k;

describe('syntax highlighter', () => {
  it('returns the line unchanged when the tokens are joined', () => {
    for (const line of ['export function reserveStock(id: string, quantity: number): boolean {', "  const s = 'it\\'s' + `t-${user.id}`; // done", '    if (!product || quantity <= 0) return false;', '\t x?.y ?? z', '']) {
      expect(text(lexLine(line).toks)).toBe(line);
    }
  });

  it('classifies keywords, types, calls, properties, literals and punctuation', () => {
    const { toks } = lexLine('export function reserveStock(id: string): boolean { const p = getProduct(id); return p.stock > 0 && true; }');
    expect(kindOf(toks, 'export')).toBe('kw');
    expect(kindOf(toks, 'reserveStock')).toBe('fn');
    expect(kindOf(toks, 'getProduct')).toBe('fn');
    expect(kindOf(toks, 'string')).toBe('type');
    expect(kindOf(toks, 'boolean')).toBe('type');
    expect(kindOf(toks, 'stock')).toBe('prop');
    expect(kindOf(toks, 'true')).toBe('lit');
    expect(kindOf(toks, '0')).toBe('num');
    expect(kindOf(toks, '&&')).toBe('punc');
  });

  it('colors PascalCase names as types and method calls as functions', () => {
    const { toks } = lexLine('const m = new Map<string, Product>(); catalog.find((p) => p.id);');
    expect(kindOf(toks, 'Map')).toBe('cls');
    expect(kindOf(toks, 'Product')).toBe('cls');
    expect(kindOf(toks, 'find')).toBe('fn');
  });

  it('carries block comments and template strings across lines', () => {
    const lines = ['/* start', 'still a comment */ const a = `x', 'y` + 1;'];
    const toks = lexLines(lines);
    expect(toks[0]).toEqual([{ k: 'com', t: '/* start' }]);
    expect(toks[1][0]).toEqual({ k: 'com', t: 'still a comment */' });
    expect(kindOf(toks[1], 'const')).toBe('kw');
    expect(toks[2][0]).toEqual({ k: 'str', t: 'y`' });
    expect(lines.map((l, i) => text(toks[i]) === l).every(Boolean)).toBe(true);
  });

  it('slices tokens at column boundaries without changing the text', () => {
    const line = 'const userId = verifySession(token, now);';
    const { toks } = lexLine(line);
    const from = line.indexOf('verifySession');
    const to = from + 'verifySession'.length;
    expect(text(sliceToks(toks, 0, from)) + text(sliceToks(toks, from, to)) + text(sliceToks(toks, to, line.length))).toBe(line);
    expect(sliceToks(toks, from, to)).toEqual([{ k: 'fn', t: 'verifySession' }]);
    expect(text(sliceToks(toks, 2, 9))).toBe('nst use');
  });
  it('highlights Python: # comments, keywords, f-strings and triple-quoted docstrings across lines', () => {
    const lines = ['def train(model: Net, steps=3):  # loop', '    """Runs', '    training."""', "    return f'{steps}' if model else None"];
    const toks = lexLines(lines, 'python');
    expect(kindOf(toks[0], 'def')).toBe('kw');
    expect(kindOf(toks[0], 'train')).toBe('fn');
    expect(kindOf(toks[0], '# loop')).toBe('com');
    expect(toks[1].at(-1)).toEqual({ k: 'str', t: '"""Runs' });
    expect(toks[2]).toEqual([{ k: 'str', t: '    training."""' }]);
    expect(kindOf(toks[3], 'None')).toBe('lit');
    expect(toks[3].some((t) => t.k === 'str' && t.t.includes("f'{steps}'"))).toBe(true);
    expect(lines.map((l, i) => text(toks[i]) === l).every(Boolean)).toBe(true);
  });

  it('highlights COBOL fixed format: sequence area, indicator comments, hyphenated names, case-insensitive verbs', () => {
    const lines = ['000100*THIS IS A COMMENT', '000200 PROCEDURE DIVISION.', '000300     PERFORM 1000-MAIN-PARA THRU 1000-EXIT', "000400     move 'X' to WS-FLAG. *> inline"];
    const toks = lexLines(lines, 'cobol');
    expect(toks[0]).toEqual([{ k: 'com', t: lines[0] }]);
    expect(toks[1][0]).toEqual({ k: 'com', t: '000200' });
    expect(kindOf(toks[1], 'PROCEDURE')).toBe('kw');
    expect(toks[2].find((t) => t.t.includes('1000-MAIN-PARA'))?.k).toBe('plain');
    expect(toks[2].some((t) => t.k === 'num')).toBe(false);
    expect(kindOf(toks[3], 'move')).toBe('kw');
    expect(kindOf(toks[3], '*> inline')).toBe('com');
    expect(lines.map((l, i) => text(toks[i]) === l).every(Boolean)).toBe(true);
  });

  it('highlights JCL comments, statements and parameters', () => {
    const toks = lexLines(['//* nightly', '//STEP01  EXEC PGM=CBACT01C', '//ACCTFILE DD DSN=AWS.ACCT.DATA,DISP=SHR'], 'jcl');
    expect(toks[0]).toEqual([{ k: 'com', t: '//* nightly' }]);
    expect(kindOf(toks[1], 'EXEC')).toBe('kw');
    expect(kindOf(toks[1], 'PGM')).toBe('type');
    expect(kindOf(toks[2], 'SHR')).toBe('lit');
  });
});
