// Tables named by an SQL statement written as text (JDBC strings, MyBatis mappers, SQLAlchemy text(), cursors,
// .sql files). Only names the statement states are returned; common table expressions and subqueries are not tables.

export interface SqlTable {
  name: string;
  write: boolean;
  verb: string;
}

export interface SqlStatement {
  verb: string;
  /** For CREATE/ALTER/DROP: what kind of object, e.g. TABLE, VIEW, INDEX, PROCEDURE. */
  object: string | null;
  /** The object a DDL statement defines (the table of CREATE INDEX). */
  defines: string | null;
  tables: SqlTable[];
}

const STOP = new Set([
  'SELECT', 'WHERE', 'ON', 'USING', 'GROUP', 'ORDER', 'BY', 'HAVING', 'LIMIT', 'OFFSET', 'UNION', 'EXCEPT', 'INTERSECT', 'JOIN', 'INNER', 'LEFT', 'RIGHT', 'FULL', 'OUTER',
  'CROSS', 'NATURAL', 'SET', 'VALUES', 'AS', 'AND', 'OR', 'NOT', 'WITH', 'FETCH', 'FOR', 'INTO', 'FROM', 'RETURNING', 'WINDOW', 'LATERAL', 'TABLESAMPLE', 'PARTITION',
  'DEFAULT', 'NULL', 'TRUE', 'FALSE', 'CASE', 'WHEN', 'THEN', 'ELSE', 'END', 'IS', 'IN', 'EXISTS', 'BETWEEN', 'LIKE', 'ILIKE', 'DUAL', 'UNNEST', 'GENERATE_SERIES', 'OUTFILE',
]);

type Tok = { t: string; u: string; k: 'w' | 'p' };

function tokenize(sql: string): Tok[] {
  const s = sql
    .replace(/--[^\n]*/g, ' ')
    .replace(/\/\*[\s\S]*?\*\//g, ' ')
    .replace(/<!\[CDATA\[|\]\]>/g, ' ')
    .replace(/<\/?[a-zA-Z][^>]*>/g, ' ')
    .replace(/[#$]\{[^}]*\}/g, ' ? ')
    .replace(/'(?:[^']|'')*'/g, ' ? ');
  const out: Tok[] = [];
  const re = /("[^"]+"|`[^`]+`|\[[^\]]+\]|[A-Za-z_@#$][\w@#$]*|:\w+|\?|\d+(?:\.\d+)?|[().,;*=<>!+\-/%|])/g;
  for (const m of s.matchAll(re)) {
    const t = m[1];
    const k = /^["`[A-Za-z_@#$]/.test(t) ? 'w' : 'p';
    out.push({ t, u: k === 'w' ? t.replace(/^["`[]|["`\]]$/g, '').toUpperCase() : t, k });
  }
  return out;
}

/** Splits text into statements at semicolons outside parentheses; MyBatis and JDBC strings hold one each. */
export function splitStatements(sql: string): string[] {
  const out: string[] = [];
  let depth = 0;
  let cur = '';
  let quote: string | null = null;
  for (const ch of sql) {
    if (quote) {
      cur += ch;
      if (ch === quote) quote = null;
      continue;
    }
    if (ch === "'" || ch === '"') quote = ch;
    if (ch === '(') depth++;
    if (ch === ')') depth = Math.max(0, depth - 1);
    if (ch === ';' && depth === 0) {
      if (cur.trim()) out.push(cur);
      cur = '';
      continue;
    }
    cur += ch;
  }
  if (cur.trim()) out.push(cur);
  return out;
}

function nameAt(toks: Tok[], i: number): { name: string; next: number } | null {
  const t = toks[i];
  if (!t || t.k !== 'w' || t.t.startsWith(':')) return null;
  // A keyword is still a name when an alias follows it: JPQL `FROM Order o`, quoted-free `FROM user u`.
  const quoted = /^["`[]/.test(t.t);
  const aliasFollows = toks[i + 1]?.k === 'w' && !STOP.has(toks[i + 1].u);
  if (STOP.has(t.u) && !quoted && !aliasFollows) return null;
  let name = t.t.replace(/^["`[]|["`\]]$/g, '');
  let j = i + 1;
  while (toks[j]?.t === '.' && toks[j + 1]?.k === 'w') {
    name += `.${toks[j + 1].t.replace(/^["`[]|["`\]]$/g, '')}`;
    j += 2;
  }
  return { name, next: j };
}

export function analyzeSql(sql: string): SqlStatement {
  const toks = tokenize(sql);
  const verb = toks.find((t) => t.k === 'w')?.u ?? '';
  const ctes = new Set<string>();
  for (let i = 0; i < toks.length; i++) {
    if ((toks[i].u === 'WITH' || (toks[i].t === ',' && ctes.size)) && toks[i + 1]?.k === 'w' && (toks[i + 2]?.u === 'AS' || toks[i + 2]?.t === '(')) ctes.add(toks[i + 1].u);
    if (toks[i].u === 'RECURSIVE' && toks[i + 1]?.k === 'w') ctes.add(toks[i + 1].u);
  }
  const tables = new Map<string, SqlTable>();
  const add = (n: string, write: boolean, v: string) => {
    const key = n.toUpperCase();
    if (ctes.has(key)) return;
    const prev = tables.get(key);
    tables.set(key, { name: prev?.name ?? n, write: write || !!prev?.write, verb: write ? v : (prev?.verb ?? v) });
  };
  let object: string | null = null;
  let defines: string | null = null;
  const main = verb === 'WITH' ? (toks.find((t, i) => i > 0 && ['SELECT', 'INSERT', 'UPDATE', 'DELETE', 'MERGE'].includes(t.u) && toks[i - 1]?.t === ')')?.u ?? 'SELECT') : verb;
  for (let i = 0; i < toks.length; i++) {
    const u = toks[i].u;
    if (u === 'FROM' || u === 'JOIN' || (u === 'USING' && main === 'MERGE')) {
      const write = main === 'DELETE' && u === 'FROM' && !tables.size;
      let j = i + 1;
      while (j < toks.length) {
        if (toks[j].t === '(') break;
        const n = nameAt(toks, j);
        if (!n) break;
        add(n.name, write, main);
        j = n.next;
        while (toks[j]?.k === 'w' && !STOP.has(toks[j].u) && toks[j + 1]?.t !== '.') j++;
        if (u === 'FROM' && toks[j]?.t === ',') {
          j++;
          continue;
        }
        break;
      }
    } else if (u === 'INTO' && (main === 'INSERT' || main === 'MERGE' || main === 'REPLACE')) {
      const n = nameAt(toks, i + 1);
      if (n) add(n.name, true, main);
    } else if (u === 'UPDATE' && (i === 0 || main === 'UPDATE') && !['FOR', 'ON', 'KEY'].includes(toks[i - 1]?.u ?? '')) {
      const n = nameAt(toks, i + 1);
      if (n) add(n.name, true, 'UPDATE');
    } else if (u === 'TRUNCATE') {
      const n = nameAt(toks, toks[i + 1]?.u === 'TABLE' ? i + 2 : i + 1);
      if (n) add(n.name, true, 'TRUNCATE');
    } else if ((u === 'CREATE' || u === 'ALTER' || u === 'DROP') && i === 0) {
      let j = 1;
      while (['OR', 'REPLACE', 'TEMP', 'TEMPORARY', 'GLOBAL', 'LOCAL', 'UNIQUE', 'MATERIALIZED', 'RECURSIVE', 'UNLOGGED', 'EXTERNAL', 'DEFINER', 'ALGORITHM'].includes(toks[j]?.u ?? '') || toks[j]?.t === '=') j++;
      object = toks[j]?.u ?? null;
      j++;
      if (toks[j]?.u === 'IF') j += toks[j + 1]?.u === 'NOT' ? 3 : 2;
      const n = nameAt(toks, j);
      if (!n) continue;
      if (object === 'TABLE' || object === 'VIEW') {
        defines = n.name;
        add(n.name, true, `${u} ${object}`);
      } else if (object === 'INDEX') {
        const on = toks.findIndex((t, k) => k > j && t.u === 'ON');
        const tn = on >= 0 ? nameAt(toks, on + 1) : null;
        if (tn) {
          defines = tn.name;
          add(tn.name, true, `${u} INDEX`);
        }
      } else defines = n.name;
      if (object === 'VIEW') {
        const as = toks.findIndex((t, k) => k > n.next - 1 && t.u === 'AS');
        if (as >= 0) for (const t of analyzeSql(toks.slice(as + 1).map((x) => x.t).join(' ')).tables) add(t.name, false, 'SELECT');
      }
      i = toks.length;
    }
  }
  return { verb: main, object, defines, tables: [...tables.values()] };
}

/** Whether a string literal looks like an SQL statement rather than prose that happens to contain "select". */
export function looksLikeSql(s: string): boolean {
  return /^\s*(\(\s*)?(SELECT\b[\s\S]+\bFROM\b|INSERT\s+INTO\b|UPDATE\s+[\w."`[\]]+\s+SET\b|DELETE\s+FROM\b|MERGE\s+INTO\b|WITH\s+\w+\s+AS\s*\(|CREATE\s+(TABLE|VIEW|INDEX)\b|TRUNCATE\b|REPLACE\s+INTO\b)/i.test(s);
}
