// SQL scripts (.sql, .ddl): each file is a module; each CREATE statement, and each run of statements of one kind
// on one table, is a function; the columns of a CREATE TABLE are its statements. Tables are the same resource nodes
// COBOL, Java, Python and TypeScript point at, so a schema file and the code using it meet on one table.
import path from 'node:path';
import type { GraphEdge, GraphNode, Span } from '../../types.js';
import { shortHash } from '../../util.js';
import type { AdapterInput, AdapterOutput, LanguageAdapter } from '../adapter.js';
import { Catalog } from '../frameworks/catalog.js';
import { analyzeSql, splitStatements } from '../frameworks/sql.js';

interface Stmt {
  text: string;
  start: number;
  end: number;
  line: number;
  endLine: number;
}

const clip = (t: string, n = 80) => {
  const s = t.replace(/\s+/g, ' ').trim();
  return s.length > n ? s.slice(0, n - 1) + '…' : s;
};

function statementsOf(text: string): Stmt[] {
  const out: Stmt[] = [];
  let offset = 0;
  const lineAt = (o: number) => text.slice(0, o).split('\n').length;
  for (const raw of splitStatements(text)) {
    const at = text.indexOf(raw, offset);
    const start = at >= 0 ? at : offset;
    offset = start + raw.length;
    const lead = raw.length - raw.trimStart().length;
    const body = raw.trim();
    if (!body || /^(--[^\n]*\s*)+$/.test(body)) continue;
    const s = start + lead;
    out.push({ text: body, start: s, end: s + body.length, line: lineAt(s), endLine: lineAt(s + body.length) });
  }
  return out;
}

/** The comment lines directly above a statement, as its description. */
function leadingComment(text: string, start: number): string | undefined {
  const before = text.slice(0, start).split('\n');
  before.pop();
  const lines: string[] = [];
  for (let i = before.length - 1; i >= 0; i--) {
    const m = /^\s*--\s?(.*)$/.exec(before[i]);
    if (!m) break;
    lines.unshift(m[1].trim());
  }
  const t = lines.join(' ').trim();
  return t ? clip(t, 160) : undefined;
}

/** Column and constraint definitions between the outer parentheses of CREATE TABLE. */
function columnsOf(stmt: string): { text: string; offset: number }[] {
  const open = stmt.indexOf('(');
  if (open < 0) return [];
  const out: { text: string; offset: number }[] = [];
  let depth = 0;
  let cur = '';
  let curStart = open + 1;
  for (let i = open + 1; i < stmt.length; i++) {
    const ch = stmt[i];
    if (ch === '(') depth++;
    if (ch === ')') {
      if (depth === 0) {
        if (cur.trim()) out.push({ text: cur.trim(), offset: curStart + (cur.length - cur.trimStart().length) });
        break;
      }
      depth--;
    }
    if (ch === ',' && depth === 0) {
      if (cur.trim()) out.push({ text: cur.trim(), offset: curStart + (cur.length - cur.trimStart().length) });
      cur = '';
      curStart = i + 1;
      continue;
    }
    cur += ch;
  }
  return out;
}

function analyze(input: AdapterInput): AdapterOutput {
  const nodes: GraphNode[] = [];
  const flowEdges: AdapterOutput['flowEdges'] = [];
  const catalog = new Catalog('sql');
  let statements = 0;
  for (const f of input.sources) {
    const text = f.content;
    const id = `module:${f.path}`;
    const stmts = statementsOf(text);
    const facts = stmts.map((s) => ({ s, a: analyzeSql(s.text) }));
    const ddl = facts.filter((x) => ['CREATE', 'ALTER', 'DROP'].includes(x.a.verb)).length;
    const dml = facts.filter((x) => ['INSERT', 'UPDATE', 'DELETE', 'MERGE'].includes(x.a.verb)).length;
    nodes.push({
      id,
      kind: 'module',
      label: input.groups.moduleLabel(f.path) ?? path.posix.basename(f.path),
      // A schema file belongs with the code beside it, or to the application-wide configuration group.
      parentId: input.config.featureFor(f.path),
      span: { path: f.path, startLine: 1, endLine: text.split('\n').length },
      detail: {
        path: f.path,
        language: 'sql',
        role: ddl >= dml ? 'schema' : 'data-script',
        description: input.groups.moduleDescription(f.path) ?? (ddl >= dml ? `Schema script: ${ddl} definition statement(s)` : `Data script: ${dml} data statement(s)`),
        contentHash: shortHash(text),
      },
    });
    // Consecutive statements of one kind on one table are one function ("INSERT INTO owners ×10").
    const groups: { key: string; label: string; items: typeof facts; role: string }[] = [];
    for (const x of facts) {
      const t = x.a.defines ?? x.a.tables[0]?.name ?? null;
      const what = x.a.object ? `${x.a.verb} ${x.a.object}` : x.a.verb;
      const key = `${what}|${(t ?? '').toUpperCase()}`;
      const last = groups[groups.length - 1];
      const ddlStmt = ['CREATE', 'ALTER', 'DROP'].includes(x.a.verb);
      if (last && last.key === key && !ddlStmt) last.items.push(x);
      else groups.push({ key, label: t ? `${what} ${t}` : clip(x.s.text.split('\n')[0], 60), items: [x], role: ddlStmt ? (x.a.object === 'VIEW' ? 'view' : x.a.object === 'TABLE' ? 'table-definition' : 'definition') : 'statement' });
    }
    const used = new Map<string, number>();
    for (const g of groups) {
      const first = g.items[0].s;
      const last = g.items[g.items.length - 1].s;
      let label = g.items.length > 1 ? `${g.label} ×${g.items.length}` : g.label;
      const n = (used.get(label) ?? 0) + 1;
      used.set(label, n);
      if (n > 1) label = `${label} (${n})`;
      const fid = `fn:${f.path}#${label}`;
      const span: Span = { path: f.path, startLine: first.line, endLine: last.endLine };
      nodes.push({ id: fid, kind: 'function', label, parentId: id, span, detail: { exported: true, signature: clip(first.text, 160), language: 'sql', role: g.role, ...(leadingComment(text, first.start) ? { description: leadingComment(text, first.start), descriptionSource: 'comment' as const } : {}), contentHash: shortHash(g.items.map((x) => x.s.text).join(';')) } });
      for (const x of g.items) {
        statements++;
        for (const t of x.a.tables) {
          const isDef = x.a.defines && t.name.toUpperCase() === x.a.defines.toUpperCase() && ['CREATE', 'ALTER'].includes(x.a.verb);
          const table = catalog.table(t.name, undefined, x.a.object === 'VIEW' && isDef ? 'view' : 'table');
          catalog.edge(fid, table, t.write ? 'writes' : 'reads', { path: f.path, startLine: x.s.line, endLine: x.s.endLine }, 'exact', isDef ? 'sql-ddl' : 'sql-dml', isDef ? `${x.a.verb} ${x.a.object}` : t.verb);
        }
      }
      if (g.role === 'table-definition') {
        let prev: string | null = null;
        columnsOf(first.text).forEach((c, i) => {
          const sid = `stmt:${f.path}#${label}/${i}`;
          const lineNo = text.slice(0, first.start + c.offset).split('\n').length;
          nodes.push({ id: sid, kind: 'statement', label: clip(c.text, 90), parentId: fid, span: { path: f.path, startLine: lineNo, endLine: lineNo + c.text.split('\n').length - 1 }, detail: { statementKind: /^(CONSTRAINT|PRIMARY|FOREIGN|UNIQUE|CHECK|INDEX|KEY)\b/i.test(c.text) ? 'constraint' : 'column' } });
          if (prev) flowEdges.push({ fromId: prev, toId: sid, kind: 'next' });
          prev = sid;
        });
      }
    }
  }
  if (input.sources.length) catalog.use('SQL scripts', 'data', { path: input.sources[0].path, startLine: 1, endLine: 1 });
  return {
    nodes: [...nodes, ...catalog.nodes.values()],
    edges: catalog.edges as GraphEdge[],
    flowEdges,
    dataFlows: [],
    diagnostics: [],
    compile: { ran: false, tool: 'CodeGraph SQL reader', status: 'unchecked', detail: 'statements are read for the tables they define and use; no database checked them' },
    reasons: [],
    notes: [`SQL: ${statements} statement(s) in ${input.sources.length} file(s) read for the tables they define, change and query.`],
    frameworks: catalog.frameworks(),
  };
}

export const sqlAdapter: LanguageAdapter = {
  name: 'CodeGraph SQL reader',
  languages: ['sql'],
  analyze,
};
