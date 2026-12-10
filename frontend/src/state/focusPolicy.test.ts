import { describe, expect, it } from 'vitest';
import { neighborhood, resolveFocus, resolveTerminal, type FocusInput } from './focusPolicy';

const base: FocusInput = {
  selected: null,
  conflict: null,
  fixable: false,
  locatable: false,
  childCount: 0,
  source: null,
  builder: 'idle',
  dismissed: false,
  caps: { explore: true, build: true },
};
const at = (patch: Partial<FocusInput>) => resolveFocus({ ...base, ...patch });

describe('focus policy: dock mode', () => {
  it('collapses the dock at the application level with nothing selected', () => {
    expect(at({}).dock).toBe('none');
    expect(at({ selected: { kind: 'application', path: null } }).dock).toBe('none');
    expect(at({}).barActions).toEqual([]);
  });

  it('summarizes a healthy feature without code', () => {
    const p = at({ selected: { kind: 'feature', path: null }, childCount: 2, source: { path: 'src/a.ts', origin: 'file' } });
    expect(p.dock).toBe('feature-summary');
    expect(p.showSource).toBe(false);
    expect(p.dockActions).toEqual(['ask']);
    expect(p.barActions).toEqual(['drill']);
  });

  it('shows who uses a table or remote system, offers questions, never Builder', () => {
    const p = at({ selected: { kind: 'resource', path: null } });
    expect(p.dock).toBe('module-focus');
    expect(p.dockActions).toEqual(['ask']);
    expect(p.barActions).toEqual([]);
  });

  it('keeps module source collapsed until it is asked for', () => {
    const m = { kind: 'module' as const, path: 'src/a.ts' };
    expect(at({ selected: m }).showSource).toBe(false);
    expect(at({ selected: m, source: { path: 'src/other.ts', origin: 'line' } }).showSource).toBe(false);
    const p = at({ selected: m, source: { path: 'src/a.ts', origin: 'file' }, childCount: 3 });
    expect(p.dock).toBe('module-focus');
    expect(p.showSource).toBe(true);
    expect(p.dockActions).toEqual(['ask', 'extend']);
    expect(p.barActions).toEqual(['drill']);
  });

  it('mounts the code viewer for a statement', () => {
    const p = at({ selected: { kind: 'statement', path: 'src/a.ts' }, source: { path: 'src/a.ts', origin: 'node' } });
    expect(p.dock).toBe('statement-code');
    expect(p.showSource).toBe(true);
    expect(p.barActions).toEqual([]);
  });

  it('puts triage first for any flagged node, with Fix in the dock and the rest on the bar', () => {
    const p = at({ selected: { kind: 'module', path: 'src/a.ts' }, conflict: 'direct', fixable: true, locatable: true });
    expect(p.dock).toBe('conflict-triage');
    expect(p.collapseSecondary).toBe(true);
    expect(p.dockActions).toEqual(['fix']);
    expect(p.barActions).toEqual(['trace', 'jump']);
    expect(at({ selected: { kind: 'feature', path: null }, conflict: 'affected', locatable: true }).dock).toBe('conflict-triage');
  });

  it('does not offer a jump to the line already on screen', () => {
    const p = at({ selected: { kind: 'statement', path: 'src/a.ts' }, conflict: 'direct', fixable: true, locatable: true, source: { path: 'src/a.ts', origin: 'issue' } });
    expect(p.dock).toBe('conflict-triage');
    expect(p.showSource).toBe(true);
    expect(p.dockActions).toEqual(['fix', 'ask']);
    expect(p.barActions).toEqual(['trace']);
  });

  it('gives the right side to Builder while a build runs, unless code was asked for', () => {
    const m = { kind: 'module' as const, path: 'src/a.ts' };
    expect(at({ selected: m, builder: 'active' }).dock).toBe('builder-studio');
    expect(at({ selected: m, builder: 'active' }).barActions).toEqual([]);
    expect(at({ selected: m, builder: 'active', source: { path: 'src/a.ts', origin: 'citation' } }).dock).toBe('module-focus');
    const ready = at({ selected: m, builder: 'candidate-ready', conflict: 'direct', fixable: true });
    expect(ready.dock).toBe('builder-studio');
    expect(ready.barActions).toEqual(['accept', 'discard']);
  });

  it('honors a dismissed dock and offers to reopen it', () => {
    const p = at({ selected: { kind: 'module', path: 'src/a.ts' }, conflict: 'direct', fixable: true, locatable: true, dismissed: true });
    expect(p.dock).toBe('none');
    expect(p.barActions).toEqual(['fix', 'trace', 'jump', 'reopen']);
  });

  it('never offers an action the project cannot run', () => {
    const p = at({ selected: { kind: 'module', path: 'src/a.ts' }, caps: { explore: false, build: false } });
    expect(p.dockActions).toEqual([]);
    expect(p.barActions).toEqual([]);
    expect(at({ selected: { kind: 'module', path: 'src/a.ts' }, conflict: 'direct', fixable: false }).dockActions).toEqual([]);
  });
});

describe('focus policy: neighborhood and terminal', () => {
  it('keeps the center, its callers and its callees, ignoring containment and the frame', () => {
    const edges = [
      { source: 'a', target: 'b', kind: 'dependency' },
      { source: 'c', target: 'a', kind: 'dependency' },
      { source: 'b', target: 'd', kind: 'dependency' },
      { source: 'frame', target: 'a', kind: 'contains' },
      { source: 'a', target: 'frame', kind: 'dependency' },
    ];
    expect([...neighborhood(edges, 'a', 'frame')].sort()).toEqual(['a', 'b', 'c']);
  });

  it('shows a status bar by default and pulses Problems only when there are findings', () => {
    expect(resolveTerminal(false, 0)).toEqual({ mode: 'bar', pulse: false });
    expect(resolveTerminal(false, 3)).toEqual({ mode: 'bar', pulse: true });
    expect(resolveTerminal(true, 3)).toEqual({ mode: 'drawer', pulse: false });
  });
});
