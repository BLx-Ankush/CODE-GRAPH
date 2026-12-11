// Feature groups: the level between the application and its modules, shared by every language so a Java
// service and the Python worker beside it land in the same map. Declared groups (codegraph.json) win;
// otherwise the first meaningful folder names the feature.
import type { GraphNode, LanguageId } from '../types.js';
import type { Manifest } from './adapter.js';

/** Leading folders that hold sources rather than naming a part of the application. */
const SOURCE_ROOTS = new Set(['src', 'lib', 'app', 'source']);
const JVM = new Set<LanguageId>(['java', 'kotlin', 'scala']);
const JVM_SOURCE_DIRS = new Set(['java', 'kotlin', 'scala', 'groovy']);
const MAINFRAME = new Set<LanguageId>(['cobol', 'jcl', 'bms', 'pli', 'assembler']);
/** Mainframe libraries are usually split by member type; those folders say nothing about what the code does. */
const TYPE_FOLDERS = new Set(['cbl', 'cob', 'cobol', 'cpy', 'copy', 'copybook', 'copybooks', 'copylib', 'cpy-bms', 'jcl', 'proc', 'procs', 'proclib', 'prc', 'bms', 'maps', 'maclib', 'ctl', 'cntl', 'csd', 'asm', 'dcl', 'dclgen', 'ddl', 'sql', 'include', 'src', 'source', 'ims', 'pli', 'scheduler', 'catlg', 'data']);

/** `<module>/src/main/java/<package…>/File.java` → the build-module prefix and the package folders, or null. */
function jvmLayout(parts: string[]): { prefix: string[]; pkg: string[] } | null {
  for (let i = 0; i + 2 < parts.length - 1; i++) {
    if (parts[i] === 'src' && (parts[i + 1] === 'main' || parts[i + 1] === 'test') && JVM_SOURCE_DIRS.has(parts[i + 2])) {
      return { prefix: parts.slice(0, i), pkg: parts.slice(i + 3, -1) };
    }
  }
  return null;
}

export class FeatureGroups {
  private readonly features = new Map<string, GraphNode>();
  /** Package folders shared by every JVM source outside a build module (com/acme/shop), computed once. */
  private jvmCommon: string[] | null = null;

  constructor(
    private readonly manifest: Manifest,
    private readonly allPaths: string[],
    private readonly languageOf: (p: string) => LanguageId | null,
  ) {}

  private commonJvmPackage(): string[] {
    if (this.jvmCommon) return this.jvmCommon;
    let common: string[] | null = null;
    for (const p of this.allPaths) {
      const lang = this.languageOf(p);
      if (!lang || !JVM.has(lang)) continue;
      const l = jvmLayout(p.split('/'));
      if (!l || l.prefix.length) continue;
      if (!common) common = [...l.pkg];
      else {
        let i = 0;
        while (i < common.length && i < l.pkg.length && common[i] === l.pkg[i]) i++;
        common = common.slice(0, i);
      }
    }
    return (this.jvmCommon = common ?? []);
  }

  /** The feature name for a path, without registering it. */
  nameFor(p: string): { name: string; description?: string } {
    const mf = this.manifest.features?.find((f) => f.paths.some((pre) => p === pre || p.startsWith(pre.endsWith('/') ? pre : pre + '/')));
    if (mf) return { name: mf.name, description: mf.description };
    const parts = p.split('/');
    const lang = this.languageOf(p);
    if (lang && JVM.has(lang)) {
      const l = jvmLayout(parts);
      if (l) {
        // A build module of a multi-module build (orders-service/src/main/java/…) is the feature.
        const prefix = l.prefix.filter((s, i) => !(i === 0 && SOURCE_ROOTS.has(s)));
        if (prefix.length) return { name: prefix[prefix.length - 1] };
        // A single build: the first package below the package every source shares (owner, vet, visit).
        const common = this.commonJvmPackage();
        const rest = l.pkg.slice(common.length);
        if (rest.length) return { name: rest[0] };
        return { name: common[common.length - 1] ?? 'root' };
      }
    }
    if (lang && MAINFRAME.has(lang)) {
      const dirs = parts.slice(0, -1).filter((d) => !TYPE_FOLDERS.has(d.toLowerCase()));
      return { name: (dirs.length > 1 && SOURCE_ROOTS.has(dirs[0]) ? dirs[1] : dirs[0]) ?? 'root' };
    }
    const segs = SOURCE_ROOTS.has(parts[0]) && parts.length > 1 ? parts.slice(1) : parts;
    return { name: segs.length > 1 ? segs[0] : 'root' };
  }

  /** The feature node id for a module path, creating the feature on first use. */
  featureFor(p: string): string {
    const { name, description } = this.nameFor(p);
    const id = `feature:${name}`;
    if (!this.features.has(id)) this.features.set(id, { id, kind: 'feature', label: name, parentId: 'app', span: null, detail: description ? { description } : undefined });
    return id;
  }

  /** The declared label of a module, if codegraph.json names it. */
  moduleLabel(p: string): string | undefined {
    return this.manifest.modules?.[p]?.label;
  }

  moduleDescription(p: string): string | undefined {
    return this.manifest.modules?.[p]?.description;
  }

  /** Feature nodes in the order they were first used. */
  nodes(): GraphNode[] {
    return [...this.features.values()];
  }
}
