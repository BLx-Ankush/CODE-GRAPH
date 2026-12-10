import { createRequire } from 'node:module';
import { Language, Parser, type Node, type Tree } from 'web-tree-sitter';

const require = createRequire(import.meta.url);

const GRAMMARS = {
  python: 'tree-sitter-python/tree-sitter-python.wasm',
  java: 'tree-sitter-java/tree-sitter-java.wasm',
} as const;

export type Grammar = keyof typeof GRAMMARS;
export type { Node, Tree };

const parsers = new Map<Grammar, Parser>();
let ready: Promise<void> | null = null;

export function prepareParsers(): Promise<void> {
  ready ??= (async () => {
    await Parser.init();
    for (const [name, file] of Object.entries(GRAMMARS) as [Grammar, string][]) {
      const parser = new Parser();
      parser.setLanguage(await Language.load(require.resolve(file)));
      parsers.set(name, parser);
    }
  })().catch((e) => {
    ready = null;
    throw e;
  });
  return ready;
}

/** The caller owns the tree and must call `tree.delete()`: trees live in WASM memory, not the JS heap. */
export function parse(grammar: Grammar, text: string): Tree {
  const parser = parsers.get(grammar);
  if (!parser) throw new Error(`The ${grammar} parser is not loaded.`);
  const tree = parser.parse(text);
  if (!tree) throw new Error(`The ${grammar} parser returned no tree.`);
  return tree;
}

export const named = (n: Node | null | undefined): Node[] => (n ? (n.namedChildren.filter(Boolean) as Node[]) : []);
export const field = (n: Node | null | undefined, name: string): Node | null => n?.childForFieldName(name) ?? null;
export const fields = (n: Node | null | undefined, name: string): Node[] => (n ? (n.childrenForFieldName(name).filter(Boolean) as Node[]) : []);
