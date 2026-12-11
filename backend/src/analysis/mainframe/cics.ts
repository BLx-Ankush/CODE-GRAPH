export interface BmsField {
  name: string | null;
  line: number;
  length: number | null;
  initial: string | null;
  attrb: string | null;
  pos: string | null;
}

export interface BmsMap {
  name: string;
  line: number;
  endLine: number;
  size: string | null;
  fields: BmsField[];
}

export interface BmsMapset {
  name: string;
  line: number;
  maps: BmsMap[];
}

/** Assembler-format BMS macros: label in column 1, operation, operands; a non-blank column 72 continues the statement. */
export function parseBms(content: string): BmsMapset | null {
  const lines = content.replace(/\r\n?/g, '\n').split('\n');
  const stmts: { label: string | null; op: string; operand: string; line: number; endLine: number }[] = [];
  for (let i = 0; i < lines.length; i++) {
    const raw = lines[i];
    if (!raw.trim() || raw.startsWith('*')) continue;
    const m = /^(\S+)?\s+(\S+)\s*(.*)$/.exec(raw.slice(0, 71));
    if (!m) continue;
    let operand = (m[3] ?? '').trim();
    const start = i;
    let cont = raw.length > 71 && raw[71] !== ' ';
    if (/-$/.test(operand.split(/\s{2,}/)[0])) cont = true;
    operand = operand.replace(/\s+-\s*$/, '').replace(/,\s*-$/, ',');
    while (cont && i + 1 < lines.length) {
      i++;
      const next = lines[i];
      const body = next.slice(15, 71).trim();
      operand += body.replace(/\s+-\s*$/, '').replace(/,\s*-$/, ',');
      cont = (next.length > 71 && next[71] !== ' ') || /-\s*$/.test(next.slice(0, 72).trimEnd());
    }
    stmts.push({ label: m[1] ?? null, op: m[2].toUpperCase(), operand: operand.split(/\s{2,}/)[0], line: start + 1, endLine: i + 1 });
  }
  const msd = stmts.find((s) => s.op === 'DFHMSD' && !/TYPE=FINAL/i.test(s.operand));
  if (!msd) return null;
  const set: BmsMapset = { name: (msd.label ?? '').toUpperCase(), line: msd.line, maps: [] };
  const kv = (operand: string, key: string) => {
    const re = new RegExp(`(?:^|,)${key}=('(?:[^']|'')*'|\\([^)]*\\)|[^,]*)`, 'i');
    const v = re.exec(operand)?.[1] ?? null;
    return v && v.startsWith("'") ? v.slice(1, -1).replace(/''/g, "'") : v;
  };
  let map: BmsMap | null = null;
  for (const s of stmts) {
    if (s.op === 'DFHMDI') {
      map = { name: (s.label ?? `MAP${set.maps.length + 1}`).toUpperCase(), line: s.line, endLine: s.endLine, size: kv(s.operand, 'SIZE'), fields: [] };
      set.maps.push(map);
    } else if (s.op === 'DFHMDF' && map) {
      const len = kv(s.operand, 'LENGTH');
      map.fields.push({ name: s.label ? s.label.toUpperCase() : null, line: s.line, length: len ? Number(len) : null, initial: kv(s.operand, 'INITIAL'), attrb: kv(s.operand, 'ATTRB'), pos: kv(s.operand, 'POS') });
      map.endLine = s.endLine;
    } else if (s.op === 'DFHMSD') map = null;
  }
  return set;
}

export interface CsdDefinition {
  type: string;
  name: string;
  group: string | null;
  attrs: Map<string, string>;
  line: number;
}

/** DFHCSDUP input: `DEFINE TYPE(NAME) GROUP(G) ATTR(VALUE) …`, continued over lines until the next DEFINE. */
export function parseCsd(content: string): CsdDefinition[] {
  const lines = content.replace(/\r\n?/g, '\n').split('\n');
  const out: CsdDefinition[] = [];
  let cur: { text: string; line: number } | null = null;
  const flush = () => {
    if (!cur) return;
    const m = /^\s*DEFINE\s+([A-Z]+)\s*\(\s*([^)\s]+)\s*\)(.*)$/is.exec(cur.text);
    if (m) {
      const attrs = new Map<string, string>();
      for (const a of m[3].matchAll(/([A-Z0-9]+)\s*\(([^()]*(?:\([^()]*\)[^()]*)*)\)/gi)) attrs.set(a[1].toUpperCase(), a[2].trim());
      out.push({ type: m[1].toUpperCase(), name: m[2].toUpperCase(), group: attrs.get('GROUP')?.toUpperCase() ?? null, attrs, line: cur.line });
    }
    cur = null;
  };
  lines.forEach((raw, i) => {
    const l = raw.slice(0, 72);
    if (/^\s*\*/.test(l)) return;
    if (/^\s*DEFINE\s/i.test(l)) {
      flush();
      cur = { text: l, line: i + 1 };
    } else if (/^\s*(ADD|LIST|DELETE|REMOVE|ALTER|COPY|INSTALL|USERDEFINE)\s/i.test(l)) flush();
    else if (cur) cur.text += ' ' + l.trim();
  });
  flush();
  return out;
}
