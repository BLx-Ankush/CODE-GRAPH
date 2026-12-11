import path from 'node:path';

export type ModTarget = { kind: 'file'; path: string } | { kind: 'ns'; dir: string };

const dirOf = (p: string) => {
  const d = path.posix.dirname(p);
  return d === '.' ? '' : d;
};
const join = (dir: string, rest: string) => (dir ? `${dir}/${rest}` : rest);

/**
 * Where `import a.b` can find a.b. Python searches the running script's folder, then the project root, `src/`,
 * folders that hold packaging files, and the folders above top-level packages, in that order.
 */
export class ModuleIndex {
  private readonly files: Set<string>;
  private readonly dirs = new Set<string>();
  readonly roots: string[];

  constructor(pythonFiles: string[], allPaths: string[]) {
    this.files = new Set(pythonFiles);
    for (const f of pythonFiles) {
      let d = dirOf(f);
      while (d && !this.dirs.has(d)) {
        this.dirs.add(d);
        d = dirOf(d);
      }
    }
    const roots = new Set<string>(['']);
    if (this.dirs.has('src')) roots.add('src');
    for (const p of allPaths) if (/(^|\/)(pyproject\.toml|setup\.py|setup\.cfg)$/.test(p)) roots.add(dirOf(p));
    for (const f of pythonFiles) {
      if (!f.endsWith('/__init__.py')) continue;
      const pkg = dirOf(f);
      if (!this.files.has(join(dirOf(pkg), '__init__.py'))) roots.add(dirOf(pkg));
    }
    this.roots = [...roots];
  }

  has(p: string) {
    return this.files.has(p);
  }

  /** The module or package `dotted` inside `base`: a.py, a/__init__.py, or a namespace folder. */
  private within(base: string, dotted: string): ModTarget | null {
    const rel = dotted.split('.').join('/');
    const p = join(base, rel);
    if (!rel) return this.files.has(join(base, '__init__.py')) ? { kind: 'file', path: join(base, '__init__.py') } : this.dirs.has(base) || base === '' ? { kind: 'ns', dir: base } : null;
    if (this.files.has(`${p}.py`)) return { kind: 'file', path: `${p}.py` };
    if (this.files.has(`${p}/__init__.py`)) return { kind: 'file', path: `${p}/__init__.py` };
    if (this.dirs.has(p)) return { kind: 'ns', dir: p };
    return null;
  }

  /** Where an absolute import looks: a script's own folder (Python puts it on sys.path), then the source roots. Inside a package the folder is not searched. */
  private searchPath(importer: string): string[] {
    const dir = dirOf(importer);
    return this.files.has(join(dir, '__init__.py')) ? this.roots : [dir, ...this.roots];
  }

  /** Every distinct target `import dotted` reaches from `importer`, best candidate first. */
  absolute(dotted: string, importer: string): ModTarget[] {
    const out: ModTarget[] = [];
    const seen = new Set<string>();
    for (const base of this.searchPath(importer)) {
      const t = this.within(base, dotted);
      if (!t) continue;
      const k = t.kind === 'file' ? t.path : `ns:${t.dir}`;
      if (!seen.has(k)) {
        seen.add(k);
        out.push(t);
      }
    }
    // A namespace folder only counts when nothing more specific matched.
    const files = out.filter((t) => t.kind === 'file');
    return files.length ? files : out;
  }

  /** `from ..pkg import x` inside `importer`: level 1 is the importer's own package. */
  relative(level: number, dotted: string, importer: string): ModTarget | null {
    let base = dirOf(importer);
    for (let i = 1; i < level; i++) {
      if (!base) return null;
      base = dirOf(base);
    }
    return this.within(base, dotted);
  }

  /** A submodule of a package target: `pkg` + `name` → pkg/name.py, pkg/name/__init__.py or a namespace folder. */
  child(t: ModTarget, name: string): ModTarget | null {
    const dir = t.kind === 'ns' ? t.dir : t.path.endsWith('/__init__.py') || t.path === '__init__.py' ? dirOf(t.path) : null;
    if (dir === null) return null;
    return this.within(dir, name);
  }

  /** Whether any project folder or module starts with this top-level name, so a failed import of it is a real gap. */
  ownsTopLevel(top: string, importer: string): boolean {
    return this.searchPath(importer).some((b) => this.files.has(join(b, `${top}.py`)) || this.dirs.has(join(b, top)));
  }
}
