// Contextual focus policy. A pure, deterministic description of what the workspace
// mounts for the current focus: which inspector dock layout, whether the source viewer
// is open, which actions the dock offers and which the floating canvas bar offers.
// Every action appears once: the bar never repeats an action the dock already shows.
// No React, no store: the inputs are plain values, so the rules are unit-tested.

export type DockMode = 'none' | 'feature-summary' | 'module-focus' | 'statement-code' | 'conflict-triage' | 'builder-studio';
export type ActionId = 'drill' | 'ask' | 'extend' | 'fix' | 'trace' | 'jump' | 'accept' | 'discard' | 'reopen';
export type SourceOrigin = 'issue' | 'node' | 'citation' | 'callsite' | 'line' | 'file';
export type BuilderState = 'idle' | 'active' | 'candidate-ready';
export type FocusScope = 'all' | 'neighborhood';
type Kind = 'application' | 'feature' | 'module' | 'function' | 'statement' | 'resource';

export interface FocusInput {
  selected: { kind: Kind; path: string | null } | null;
  /** The selected node's "?" state. */
  conflict: 'direct' | 'contains' | 'affected' | null;
  /** A finding behind the conflict that Builder can repair (has a module, not a coverage limit). */
  fixable: boolean;
  /** A finding behind the conflict that has a source location to jump to. */
  locatable: boolean;
  /** Children the node can drill into. */
  childCount: number;
  source: { path: string; origin: SourceOrigin } | null;
  builder: BuilderState;
  /** The user closed the dock for this selection. */
  dismissed: boolean;
  caps: { explore: boolean; build: boolean };
}

export interface FocusPlan {
  dock: DockMode;
  /** Mount the IDE source viewer in the dock. */
  showSource: boolean;
  /** Put secondary metadata in a collapsed accordion (triage puts evidence first). */
  collapseSecondary: boolean;
  /** Actions rendered by the dock itself. */
  dockActions: ActionId[];
  /** Actions for the floating canvas bar; never one the dock already shows. */
  barActions: ActionId[];
}

/** Origins that mean the user asked for this exact code. */
const EXPLICIT: ReadonlySet<SourceOrigin> = new Set(['issue', 'citation', 'line', 'callsite', 'file']);

export function resolveFocus(i: FocusInput): FocusPlan {
  const sel = i.selected && i.selected.kind !== 'application' ? i.selected : null;
  const sourceHere = !!i.source && (!sel || sel.path === i.source.path);
  const explicit = sourceHere && EXPLICIT.has(i.source!.origin);
  const flagged = i.conflict !== null;
  const broken = i.conflict === 'direct' || i.conflict === 'contains';
  const statement = sel?.kind === 'statement';
  // A table, file, queue or remote system: who uses it, and questions about it. Nothing to extend or drill into.
  const resource = sel?.kind === 'resource';

  let dock: DockMode;
  if (i.dismissed) dock = 'none';
  // A running build owns the right side (the AI workspace holds its cards); code the user asks for still opens.
  else if (i.builder !== 'idle' && !explicit) dock = 'builder-studio';
  else if (!sel) dock = sourceHere ? 'statement-code' : 'none';
  else if (flagged) dock = 'conflict-triage';
  else if (statement) dock = 'statement-code';
  else if (sel.kind === 'feature') dock = 'feature-summary';
  else dock = 'module-focus';

  // Feature summaries never show raw code; modules and functions show it only once asked for.
  const codeDock = dock === 'statement-code' || dock === 'module-focus' || dock === 'conflict-triage';
  const showSource = codeDock && sourceHere && sel?.kind !== 'feature';

  const can = (a: ActionId) =>
    a === 'ask' ? i.caps.explore : a === 'extend' ? i.caps.build : a === 'fix' ? i.fixable : a === 'jump' ? i.locatable : a === 'drill' ? i.childCount > 0 : true;

  let dockActions: ActionId[] = [];
  if (dock === 'feature-summary') dockActions = ['ask'];
  else if (dock === 'module-focus') dockActions = resource ? ['ask'] : ['ask', 'extend'];
  else if (dock === 'statement-code') dockActions = ['ask'];
  else if (dock === 'conflict-triage') dockActions = statement ? ['fix', 'ask'] : ['fix'];
  dockActions = dockActions.filter(can);

  let bar: ActionId[] = [];
  if (i.builder === 'candidate-ready') bar = ['accept', 'discard'];
  else if (i.builder === 'active' && dock === 'builder-studio') bar = [];
  else if (sel) {
    if (broken) bar = ['fix', 'trace', 'jump'];
    else if (i.conflict === 'affected') bar = ['trace', 'jump'];
    else if (statement) bar = ['ask'];
    else if (sel.kind === 'feature') bar = ['drill', 'ask'];
    else if (resource) bar = ['ask'];
    else bar = ['drill', 'ask', 'extend'];
    // Already looking at the line: nothing to jump to.
    if (statement && showSource) bar = bar.filter((a) => a !== 'jump');
    if (i.dismissed) bar = [...bar, 'reopen'];
  }
  const barActions = bar.filter((a) => can(a) && !dockActions.includes(a));

  return { dock, showSource, collapseSecondary: dock === 'conflict-triage', dockActions, barActions };
}

/**
 * The 1-hop neighborhood of `center` among a level's edges: the center, what calls or
 * imports it (upstream) and what it calls or imports (downstream). Containment edges and
 * the enclosing frame do not count as dependencies.
 */
export function neighborhood(edges: { source: string; target: string; kind: string }[], center: string, frameId?: string | null): Set<string> {
  const out = new Set([center]);
  for (const e of edges) {
    if (e.kind === 'contains' || e.source === frameId || e.target === frameId) continue;
    if (e.source === center) out.add(e.target);
    if (e.target === center) out.add(e.source);
  }
  return out;
}

/** The bottom pane: a slim status bar unless opened, with the Problems count pulsing while findings exist. */
export function resolveTerminal(open: boolean, findings: number): { mode: 'bar' | 'drawer'; pulse: boolean } {
  return { mode: open ? 'drawer' : 'bar', pulse: !open && findings > 0 };
}
