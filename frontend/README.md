# CodeGraph frontend

An architecture-first workspace: the graph is the interface for understanding, debugging, building and learning a TypeScript codebase. Built with React 19, TypeScript and Vite. Screens are OpenUI components rendered from authored OpenUI Lang layouts. The canvas uses React Flow with Dagre, and job progress uses Dots Engine loaders.

## Run

```
cd backend && npm ci && npm run demo          # API on http://127.0.0.1:8787
cd frontend && npm ci && npm run dev          # http://localhost:5173
```

| URL | Data source |
|---|---|
| `http://localhost:5173/` | Live service (the default). If it is unreachable, the entry screen offers **Retry** and **Try example**. |
| `http://localhost:5173/?source=example` | The backend's recorded responses in `backend/examples/`. Every screen is labeled **Example data**. |

Add `&devtools=0` to hide OpenUI's development-only Inspect widget, which never ships in `npm run build`.

The live client calls the backend under `/api` (`/api/health`, `/api/v1/...`). `VITE_API_BASE` sets where: unset, `npm run dev` uses `http://127.0.0.1:8787` and a production build uses the page's own origin, where Vercel routes `/api` to the backend service. An empty value always means the page's own origin; [`.env.vercel`](.env.vercel) sets that for `vite --mode vercel`, the dev command `vercel dev` runs.

## Entry screen

**Open a TypeScript project** imports a folder and **Try Shop** opens the bundled sample. **Projects on this service** lists what the backend holds, with each project's active revision and, for imports, when it was imported, so two imports of the same folder can be told apart. The trash button on an imported project opens a confirmation under its row (**Esc** or **Cancel** closes it). **Remove** calls `DELETE /api/v1/projects/:id`, which deletes CodeGraph's copy, revisions and proposals, and the browser's saved positions for that project are cleared as well. The folder it was imported from is not changed. If the service refuses (for example a file in its data folder is in use), the project stays and the reason is shown in the confirmation. The sample has no remove button; use **Reset exercise** in the **Project** menu instead.

## The workspace

| Region | Component | What it does |
|---|---|---|
| Navigation | `AppSidebar` (shadcn `sidebar-03`) | Floating sidebar that collapses to an icon rail (**Ctrl/Cmd+B**, the rail or the header toggle). Project switcher with revision and build health; the architecture tree (application → features → modules) with the canvas's `?` counts, where a row navigates like a breadcrumb; Explorer, Builder, Guided · Learning and Project context; project actions that call the same code as the header. Collapsing it only resizes the canvas: no node moves and the camera stays put. |
| Header | `ProjectHeader` | Navigation toggle, file structure toggle, project name, one status control, **Run analysis** (refresh), **Project** actions (history, reset, PNG export, close) and the AI panel toggle. The status control always shows the revision, **Build failed** or partial, and **Coverage partial**. Its details popover lists publish time, checks, finding counts, coverage reasons, data source and model access. |
| File structure | `FileStructureSidebar` | Collapsed by default. Shows the tree from `snapshot.files` with search, `?` problem markers and A/M markers for a candidate's files. Opening a file selects its module. **Open folder** and **Analyze folder** send TypeScript and JavaScript sources plus `package.json`/`tsconfig` files; minified, `public/` and vendored scripts stay behind. |
| Canvas | `ArchitectureCanvas`, `ArchitectureNode`, `ArchitectureBreadcrumbs` | Levels go application → feature (→ folder) → module → function → statement. Drag a node to move it, drag the pane to pan, and use the wheel to zoom. Double-click, the chevron or **Enter** drills in, and **Esc** or the breadcrumbs go back up. See [Graph layout and positions](#graph-layout-and-positions). |
| Conflicts | `ConflictIndicator`, `ConflictDetailsPopover`, `DiagnosticsLegend` | A filled `?` marks a finding here, a ring marks one inside a child, and a dashed amber `?` marks a component that is potentially affected through calls or imports. With several findings the marker widens to show the count. Clicking it shows intended, observed, why, where, affected and evidence, plus actions. The red icon at the bottom left of the canvas opens the legend: the six categories with their real counts at the current level, each usable as a focus filter, and the project totals. |
| Inspector dock | `SourceCodeViewer`, `NodeInspector`, `ActionBar`, `state/focusPolicy.ts` | Mounts only what the focus needs (rules in `focusPolicy.ts`, unit-tested). Nothing at the application level with nothing selected. A **feature**: responsibility, module health and **Ask Explorer**. A **module or function**: signature or public interface, direct dependencies (**Used by**, **Uses**), **Ask Explorer** / **Extend with Builder**, and the source behind **View source**. Anything with a `?`: **conflict triage**, with the evidence card (compiler code, location, intended, observed, affected callers) and **Fix with AI** first and the rest in a collapsed section. A **statement** or a cited line: the source viewer. While a build runs the dock steps aside for the Builder cards in the AI workspace. Sections with nothing to say are not shown. The **×** closes the dock until the selection changes. The dock is resizable from its left edge (360 to 640 px, remembered). |
| Source | `SourceCodeViewer` | Read-only source with a sticky line gutter and TypeScript colors. The selected range is a blue wash that glides between selections, red or amber only when it holds a finding. For a selected statement: the statement, its status (a quiet badge when healthy, a card with the compiler code when not), the intended contract, data-flow chips (hovering one lights its target on the canvas, clicking goes there), and **Explain this statement** / **Fix with AI**. |
| Actions | `ActionBar` | A floating bar at the bottom right of the canvas with what you can do next, and never an action the dock already shows: a healthy module offers drilling in; a flagged one **Trace impact** and **Jump to error line**; a validated candidate **Accept and integrate** and **Discard preview**. Unavailable actions are left out rather than disabled. |
| Terminal | `TerminalPanel` | Starts as a slim status bar (build status, request log, Output, Problems and Tests with their counts); the Problems count pulses while there are findings. A tab, **Ctrl+`** or an action that needs it (Trace conflict, a validated candidate) opens the drawer. **Terminal** logs every request the client sent and its result. **Output** shows compiler, coverage and candidate validation output, the first 200 compiler lines with **Show all**. **Problems** groups findings by file and coverage notes by rule, in collapsible groups with their counts (large sets start collapsed, 50 rows per page). **Problems** and **Tests** link back to the graph. |
| AI workspace | `AIChatPanel`, `LearningModeControls` | Explorer and Builder, scoped to the selection (the context chip in the composer can be removed). Interaction mode (Auto, Guided · Learning, Technical) is one selector in the header, next to **New conversation**. Replies are text; inline code that names a module, function or file links to it. Cards appear only for real objects: a build and a clarifying plan. **Enter** sends, **Shift+Enter** adds a line, and **Stop** cancels a running request. |
| Build | `BuildActivityPanel`, `BuildReviewPanel` | Starting a build docks the same chat below a timeline of observed events. Options show as **Proposed** and the validated candidate as **Candidate**. Review offers **Accept and integrate**, **Reject** or **Retry**. |

## Graph layout and positions

- **Layout.** Each level is laid out once with Dagre per connected group of components; groups and loose components are packed into rows toward the canvas shape, so large levels do not become long strips.
- **Progressive disclosure.** A level with up to 28 modules (feature), 32 functions (module) or 48 statements (function) shows everything. A larger feature is split into its real sub-folders when that works. Otherwise the level shows the most relevant first (conflicts, then connectivity): 24 modules or functions, or 40 statements, and **Show N more** reveals the next batch of the same size. The selection and the ends of a traced path are always shown.
- **Dragging.** Every component can be dragged, and its edges follow while it moves. After drilling in, the parent frame is dragged by its header and moves its members with it. The pane pans; nodes move only when dragged.
- **Stable positions.** A component keeps the position it got when it first appeared, or the one it was dragged to. Selection, popovers, Explorer and Builder, chat answers, builds and new revisions never re-run the layout. New components (a proposed module, a revealed batch) are placed next to the neighbors they connect to, without overlapping.
- **Persistence.** Positions are stored in `localStorage` under `codegraph.layout.v1:<projectId>`, one entry per view (`app`, `f:<featureId>[:<folder>]`, `m:<moduleId>`, `fn:<functionId>`), keyed by backend node ids. They are per browser and survive reloads.
- **Toolbar.** **Auto-arrange graph** recomputes every position at the current level, **Reset manual layout** returns moved components to their automatic positions, and **Fit**, **Zoom in** and **Zoom out** move the camera. Nothing else re-arranges the graph.
- **Relationships.** **Architecture** shows hierarchy and dependencies inside the level. **Dependencies** adds callers and callees from outside it, and brings them into view if they would be off screen. **Impact** keeps only the edges on traced conflict paths (from **Trace conflict**; **Clear trace** ends it).
- **Camera.** It moves for navigation (including a reanalysis that returns focus to a module), Fit, Zoom, Auto-arrange and the Dependencies switch. It does not move for selection, popovers, chat, build progress or a reanalysis that keeps the current view. When the inspector dock opens and narrows the canvas, it pans just enough to keep the selected component on screen.
- **Focus Mode.** The **Focus** pill in the toolbar (or **F**) keeps the selected component and its direct callers and dependencies crisp and dims the rest; the view label counts what is in focus. Clicking a dimmed component moves the focus to it. An open conflict popover fades what is not on its causal chain, and the Proposed and Candidate views fade what the change does not touch. All of this only adds classes: positions and the saved layout never change.

Every `?`, check result and Apply decision comes from the backend contract: diagnostics, `impactPaths`, `checks`, `canApply`, `blockedReasons` and the base revision. "Intended" lines cite their source (codegraph.json responsibility, signature, behavior check or project requirement). When no source exists, the panel says so.

## Surfaces and motion

- **Glass.** `components/glass/GlassBackdrop` renders a WebGL backdrop behind every screen. Panels registered with `useGlassPane` (the navigation sidebar, the entry cards) are drawn as glass by its shader: refraction near the edges, a chromatic fringe, frost, an edge light that follows the pointer and a contact shadow. It renders at half resolution, at most 30 frames per second, pauses in a hidden tab, and draws on demand only under reduced motion or on a software renderer. Without WebGL a CSS gradient takes its place. Canvas HUDs and popovers use `backdrop-filter` (`.glass-hud`, `.glass-popover` in `styles/flagship.css`).
- **Styles.** `styles/app.css` is the base; `styles/flagship.css` refines surfaces and tokens. Tailwind v4 (`styles/tailwind.css`) generates utilities only for `components/ui` and the sidebar, with no global reset, so React Flow and OpenUI styles are untouched.
- **Motion** (`motion/react`, vocabulary in `components/motion.tsx`). Nodes spring in on an inner shell, never on React Flow's positioned wrapper; proposed `new:` nodes resolve out of a blur. Segmented controls and drawer tabs share a sliding pill. The conflict popover, candidate review and source drawer enter and leave with presence; options, timeline steps and check results stagger. Traced impact and Learning paths carry a travelling pulse. `<MotionConfig reducedMotion="user">` and the CSS reduced-motion rules remove movement, pulses and rings; camera moves become instant.

## Keyboard

- **Tab** moves to nodes. **Enter** opens a node, **Space** selects it, and **?** opens its conflict details.
- **Esc** closes a popover or panel, or goes up one level, and focus returns to the node you came from.
- In the source viewer, **↑/↓** move the line cursor, **Enter** selects that line's component, and **Esc** returns to the graph.
- The resize handles between panels respond to arrow keys.
- **F** toggles Focus Mode (outside text fields), and **Ctrl+`** opens or closes the bottom pane.

## Checks

```
npm run typecheck
npm test                                      # graph, conflict, layout and prompt unit tests
node e2e/run.mjs --mode example               # acceptance demo with example data (needs npm run dev)
node e2e/run.mjs --mode offline               # backend stopped
node e2e/run.mjs --mode live --scratch <dir>  # backend with AI_MODE=recorded and a temporary DATA_DIR
node e2e/run.mjs --mode real [--project ID]   # an analyzed repository on the running backend, read-only
node e2e/shots.mjs [--real ID]                # screenshots of the main states (example data, plus a real repository)
```

The e2e runner drives an installed Chrome or Edge through `playwright-core` (set `CHROME_PATH` to choose). Live mode edits the Shop working copy and the scratch folder, so run it against a temporary `DATA_DIR`. Real mode only reads: it opens the project, navigates, drags (positions live in the browser) and reads Problems and Output. It defaults to `p-9b18811b69` (CBIT_hackthone).

Backend contract gaps are listed in `CONTRACT_NOTES.md`.
