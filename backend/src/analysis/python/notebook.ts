export const CELL_MARKER = /^# %% \[code cell (\d+)\]$/;
const MAGIC = /^\s*(%|!)/;

interface Cell {
  cell_type?: string;
  source?: string | string[];
}

const text = (s: Cell['source']) => (Array.isArray(s) ? s.join('') : (s ?? '')).replace(/\r\n/g, '\n');

/**
 * A Jupyter notebook as a Python script in the percent format: code cells under `# %% [code cell N]`,
 * markdown kept as comments, outputs dropped. IPython magics and shell escapes are not Python, so they are
 * commented out with a `[magic]` tag the analyzer can still see. Returns null for non-Python kernels or a
 * file that is not a notebook; content that is already converted is returned unchanged.
 */
export function notebookToPython(content: string): string | null {
  const trimmed = content.trimStart();
  if (!trimmed.startsWith('{')) return trimmed.startsWith('# %%') || trimmed.startsWith('# CodeGraph notebook') ? content : null;
  let nb: { cells?: Cell[]; metadata?: { kernelspec?: { language?: string }; language_info?: { name?: string } } };
  try {
    nb = JSON.parse(content);
  } catch {
    return null;
  }
  if (!Array.isArray(nb.cells)) return null;
  const lang = (nb.metadata?.kernelspec?.language ?? nb.metadata?.language_info?.name ?? 'python').toLowerCase();
  if (!lang.startsWith('python')) return null;
  const out: string[] = ['# CodeGraph notebook view: code cells in order, markdown as comments, outputs omitted.'];
  let n = 0;
  for (const cell of nb.cells) {
    const body = text(cell.source).replace(/\n+$/, '');
    if (cell.cell_type === 'code') {
      out.push('', `# %% [code cell ${++n}]`);
      for (const line of body.split('\n')) out.push(MAGIC.test(line) ? `# [magic] ${line.trim()}` : line);
    } else if (cell.cell_type === 'markdown' && body.trim()) {
      out.push('', '# %% [markdown]');
      for (const line of body.split('\n')) out.push(line ? `# ${line}` : '#');
    }
  }
  return out.join('\n') + '\n';
}
