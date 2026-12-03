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

## The workspace

| Region | Component | What it does |
|---|---|---|
| Header | `ProjectHeader` | ☰ file structure, project, revision, build and data-source status, **Run analysis** (refresh), AI panel toggle, **Project** actions (history, reset, PNG export, close). |
| File structure | `FileStructureSidebar` | Collapsed by default. Shows the tree from `snapshot.files` with search, `?` problem markers and A/M markers for a candidate's files. Opening a file selects its module. |
| Canvas | `ArchitectureCanvas`, `ArchitectureNode`, `ArchitectureBreadcrumbs` | Levels go application → feature → module → function → statement. The wheel only magnifies. Double-click, the expand control or **Enter** drills in, and **Esc** or the breadcrumbs go back up. |
| Conflicts | `ConflictIndicator`, `ConflictDetailsPopover` | A filled `?` marks a finding here, a ring marks one inside a child, and a dashed amber `?` marks a component that is potentially affected through calls or imports. Clicking it shows intended, observed, why, where, affected and evidence, plus actions. |
| Source | `SourceCodeViewer` | Read-only source, with a statement inspector for a selected statement: snippet, path and line, dependencies, diagnostics, intended and observed. |
| Terminal | `TerminalPanel` | **Terminal** logs every request the client sent and its result. **Output** shows compiler, coverage and candidate validation output. **Problems** and **Tests** link back to the graph. |
| AI workspace | `AIChatPanel`, `LearningModeControls` | Explorer and Builder, scoped to the selection (the context chip can be removed). Interaction modes are Auto, Guided · Learning and Technical. |
| Build | `BuildActivityPanel`, `BuildReviewPanel` | Starting a build docks the same chat below a timeline of observed events. Options show as **Proposed** and the validated candidate as **Candidate**. Review offers **Accept and integrate**, **Reject** or **Retry**. |

Every `?`, check result and Apply decision comes from the backend contract: diagnostics, `impactPaths`, `checks`, `canApply`, `blockedReasons` and the base revision. "Intended" lines cite their source (codegraph.json responsibility, signature, behavior check or project requirement). When no source exists, the panel says so.

## Keyboard

- **Tab** moves to nodes. **Enter** opens a node, **Space** selects it, and **?** opens its conflict details.
- **Esc** closes a popover or panel, or goes up one level, and focus returns to the node you came from.
- In the source viewer, **↑/↓** move the line cursor, **Enter** selects that line's component, and **Esc** returns to the graph.
- The resize handles between panels respond to arrow keys.

## Checks

```
npm run typecheck
npm test                                      # graph, conflict, layout and prompt unit tests
node e2e/run.mjs --mode example               # acceptance demo with example data (needs npm run dev)
node e2e/run.mjs --mode offline               # backend stopped
node e2e/run.mjs --mode live --scratch <dir>  # backend with AI_MODE=recorded and a temporary DATA_DIR
node e2e/shots.mjs                            # screenshots of the main states
```

The e2e runner drives an installed Chrome or Edge through `playwright-core` (set `CHROME_PATH` to choose). Live mode edits the Shop working copy and the scratch folder, so run it against a temporary `DATA_DIR`.

Backend contract gaps are listed in `CONTRACT_NOTES.md`.
