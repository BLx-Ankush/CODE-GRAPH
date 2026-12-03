// Collapsible project file structure, built from snapshot.files. Problem
// markers come from diagnostics; added/modified markers from the active
// candidate (or the last integration). Selecting a file opens it and selects
// its module on the canvas when one maps to it.
import { useMemo, useState } from 'react';
import { ChevronDown, ChevronRight, FileCode2, FileJson, FileText, Folder, FolderOpen, Search, X } from 'lucide-react';
import { fileTree, moduleForPath, type FileNode } from '@/graph/model';
import { cls } from '@/lib/motion';
import { useActiveBuild, useStore } from '@/state/store';
import { roveKeys } from './ui';

function iconFor(name: string) {
  if (/\.(ts|tsx|mts|cts)$/.test(name)) return FileCode2;
  if (/\.json$/.test(name)) return FileJson;
  return FileText;
}

export function FileStructureSidebar() {
  const open = useStore((s) => s.sidebarOpen);
  const snap = useStore((s) => s.snapshot);
  const idx = useStore((s) => s.idx);
  const source = useStore((s) => s.source);
  const openFile = useStore((s) => s.openFile);
  const setSidebarOpen = useStore((s) => s.setSidebarOpen);
  const selection = useStore((s) => s.selection.nodeId);
  const build = useActiveBuild();
  const [query, setQuery] = useState('');
  const [collapsed, setCollapsed] = useState<Set<string>>(new Set());
  const integrated = build?.applied?.committedRevision ?? null;

  const changes = useMemo(() => {
    const m = new Map<string, 'added' | 'modified' | 'deleted'>();
    const files = build?.preview?.files ?? [];
    for (const f of files) m.set(f.path, f.status);
    return m;
  }, [build]);
  const problems = useMemo(() => {
    const m = new Map<string, { errors: number; warnings: number }>();
    for (const d of snap?.diagnostics ?? []) {
      if (!d.span) continue;
      const v = m.get(d.span.path) ?? { errors: 0, warnings: 0 };
      if (d.severity === 'error') v.errors++;
      else v.warnings++;
      m.set(d.span.path, v);
    }
    return m;
  }, [snap]);
  const tree = useMemo(() => {
    const paths = new Set((snap?.files ?? []).map((f) => f.path));
    for (const [p, s] of changes) if (s === 'added') paths.add(p);
    return fileTree([...paths].sort());
  }, [snap, changes]);

  if (!open || !snap || !idx) return null;
  const q = query.trim().toLowerCase();
  const selectedPath = selection ? (idx.byId.get(selection)?.span?.path ?? idx.byId.get(selection)?.detail?.path) : null;
  const matches = (n: FileNode): boolean => (n.type === 'file' ? n.path.toLowerCase().includes(q) : n.children.some(matches));
  const dirHas = (n: FileNode, f: (p: string) => boolean): boolean => (n.type === 'file' ? f(n.path) : n.children.some((c) => dirHas(c, f)));

  const render = (n: FileNode, depth: number): React.ReactNode => {
    if (q && !matches(n)) return null;
    if (n.type === 'dir') {
      const isCollapsed = !q && collapsed.has(n.path);
      const hasProblem = dirHas(n, (p) => problems.has(p));
      const hasChange = dirHas(n, (p) => changes.has(p));
      return (
        <li key={n.path} role="treeitem" aria-expanded={!isCollapsed} aria-level={depth + 1}>
          <button
            type="button"
            className="cg-tree__row"
            style={{ paddingLeft: 8 + depth * 14 }}
            data-rove
            onKeyDown={(e) => {
              roveKeys(e);
              if (e.key === 'ArrowLeft' && !isCollapsed) setCollapsed((s) => new Set(s).add(n.path));
              if (e.key === 'ArrowRight' && isCollapsed) setCollapsed((s) => ((x) => (x.delete(n.path), x))(new Set(s)));
            }}
            onClick={() => setCollapsed((s) => ((x) => (x.has(n.path) ? x.delete(n.path) : x.add(n.path), x))(new Set(s)))}
          >
            {isCollapsed ? <ChevronRight size={13} /> : <ChevronDown size={13} />}
            {isCollapsed ? <Folder size={14} className="cg-tree__dir" /> : <FolderOpen size={14} className="cg-tree__dir" />}
            <span className="cg-tree__name">{n.name}</span>
            {hasProblem && <span className="cg-tree__mark is-problem" title="Contains files with detected problems" aria-label="contains problems">?</span>}
            {hasChange && <span className="cg-tree__mark is-change" title="Contains generated or modified files" aria-label="contains changes">•</span>}
          </button>
          {!isCollapsed && <ul role="group">{n.children.map((c) => render(c, depth + 1))}</ul>}
        </li>
      );
    }
    const Icon = iconFor(n.name);
    const p = problems.get(n.path);
    const ch = changes.get(n.path);
    const mod = moduleForPath(idx, n.path);
    const active = source?.path === n.path;
    return (
      <li key={n.path} role="treeitem" aria-level={depth + 1} aria-selected={active}>
        <button
          type="button"
          className={cls('cg-tree__row', active && 'is-active', selectedPath === n.path && !active && 'is-mapped')}
          style={{ paddingLeft: 22 + depth * 14 }}
          data-rove
          data-file={n.path}
          data-testid="file-row"
          onKeyDown={roveKeys}
          onClick={() => (ch === 'added' && !snap.files.some((f) => f.path === n.path) ? useStore.getState().setReviewOpen(true) : openFile(n.path))}
          title={mod ? `${n.path} · ${mod.label}` : n.path}
        >
          <Icon size={14} className="cg-tree__file" />
          <span className="cg-tree__name">{n.name}</span>
          {mod && <span className="cg-tree__mod">{mod.label}</span>}
          {p && (
            <span className={cls('cg-tree__mark', p.errors ? 'is-problem' : 'is-warn')} title={`${p.errors} error(s), ${p.warnings} warning(s)`} aria-label={`${p.errors} errors, ${p.warnings} warnings`}>
              {p.errors || p.warnings}
            </span>
          )}
          {ch && (
            <span className={cls('cg-tree__mark', ch === 'added' ? 'is-added' : 'is-modified')} title={integrated ? `${ch === 'added' ? 'Generated' : 'Modified'} by the integration that published ${integrated}` : ch === 'added' ? 'Generated in the candidate (not integrated)' : 'Modified in the candidate (not integrated)'}>
              {ch === 'added' ? 'A' : ch === 'deleted' ? 'D' : 'M'}
            </span>
          )}
        </button>
      </li>
    );
  };

  return (
    <aside className="cg-sidebar" aria-label="File structure" data-testid="file-sidebar">
      <header className="cg-sidebar__head">
        <span>Files</span>
        <span className="cg-muted">{snap.files.length}</span>
        <button type="button" className="cg-icon-btn" aria-label="Collapse file structure" onClick={() => setSidebarOpen(false)}>
          <X size={14} />
        </button>
      </header>
      <label className="cg-search">
        <Search size={13} aria-hidden="true" />
        <input value={query} onChange={(e) => setQuery(e.target.value)} placeholder="Search files" aria-label="Search files" data-testid="file-search" />
      </label>
      <ul className="cg-tree" role="tree" data-rove-group aria-label="Project files">
        {tree.children.map((c) => render(c, 0))}
      </ul>
      {(changes.size > 0 || problems.size > 0) && (
        <footer className="cg-sidebar__foot">
          {problems.size > 0 && (
            <span>
              <span className="cg-tree__mark is-problem">?</span> problems
            </span>
          )}
          {changes.size > 0 && (
            <span>
              <span className="cg-tree__mark is-added">A</span>/<span className="cg-tree__mark is-modified">M</span> {integrated ? `changed in ${integrated}` : 'candidate, not integrated'}
            </span>
          )}
        </footer>
      )}
    </aside>
  );
}
