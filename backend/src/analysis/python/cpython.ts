import { spawn } from 'node:child_process';

export interface CPythonError {
  path: string;
  line: number;
  col: number;
  endLine: number | null;
  endCol: number | null;
  msg: string;
  kind: string;
}

export interface CPythonResult {
  ran: boolean;
  version: string | null;
  errors: CPythonError[];
  reason: string | null;
}

// compile() parses and compiles to bytecode without executing anything; -I ignores the environment and user site.
const SCRIPT = `
import sys, json, warnings
warnings.simplefilter('ignore')
files = json.loads(sys.stdin.buffer.read().decode('utf-8'))
errors = []
for f in files:
    try:
        compile(f['content'], f['path'], 'exec', dont_inherit=True)
    except SyntaxError as e:
        errors.append({'path': f['path'], 'line': e.lineno or 1, 'col': e.offset or 1, 'endLine': getattr(e, 'end_lineno', None), 'endCol': getattr(e, 'end_offset', None), 'msg': e.msg or str(e), 'kind': type(e).__name__})
    except (ValueError, TypeError) as e:
        errors.append({'path': f['path'], 'line': 1, 'col': 1, 'endLine': None, 'endCol': None, 'msg': str(e), 'kind': type(e).__name__})
sys.stdout.write(json.dumps({'version': sys.version.split()[0], 'errors': errors}))
`;

const CANDIDATES = process.env.PYTHON_BIN ? [process.env.PYTHON_BIN] : process.platform === 'win32' ? ['python', 'py', 'python3'] : ['python3', 'python'];
let resolved: string | null | undefined;

interface Run {
  ok: boolean;
  missing: boolean;
  out: string;
}

function run(bin: string, input: string, timeoutMs: number): Promise<Run> {
  return new Promise((resolve) => {
    let out = '';
    const child = spawn(bin, ['-I', '-X', 'utf8', '-c', SCRIPT], { windowsHide: true, env: { PATH: process.env.PATH ?? '', SystemRoot: process.env.SystemRoot ?? '' } });
    const timer = setTimeout(() => child.kill(), timeoutMs);
    child.stdout.on('data', (d) => (out += d));
    child.stderr.on('data', () => undefined);
    child.on('error', (e: NodeJS.ErrnoException) => {
      clearTimeout(timer);
      resolve({ ok: false, missing: e.code === 'ENOENT', out });
    });
    child.on('close', (code) => {
      clearTimeout(timer);
      resolve({ ok: code === 0, missing: false, out });
    });
    child.stdin.on('error', () => undefined);
    child.stdin.end(input);
  });
}

/** Syntax-checks sources with the CPython compiler on PATH (or PYTHON_BIN); reports why when none is usable. */
export async function compileWithCPython(files: { path: string; content: string }[], timeoutMs = 60000): Promise<CPythonResult> {
  if (process.env.PYTHON_COMPILE === 'off') return { ran: false, version: null, errors: [], reason: 'Python compilation is turned off (PYTHON_COMPILE=off).' };
  const input = JSON.stringify(files);
  const bins = resolved === undefined ? CANDIDATES : resolved ? [resolved] : [];
  let missing = 0;
  for (const bin of bins) {
    const r = await run(bin, input, timeoutMs);
    if (r.missing) missing++;
    if (!r.ok) continue;
    try {
      const parsed = JSON.parse(r.out) as { version: string; errors: CPythonError[] };
      if (!/^3\./.test(parsed.version)) continue;
      resolved = bin;
      return { ran: true, version: parsed.version, errors: parsed.errors, reason: null };
    } catch {
      continue;
    }
  }
  if (resolved === undefined && missing === bins.length) resolved = null;
  return { ran: false, version: null, errors: [], reason: 'No Python 3 interpreter was found on PATH (set PYTHON_BIN to use one).' };
}
