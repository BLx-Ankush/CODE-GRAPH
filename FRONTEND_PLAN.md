# Frontend plan | Architecture workspace

**Discussion draft.** The first interaction to design is a judge opening their own TypeScript folder, noticing a flagged module and finding the exact failing statement in two clicks. The frontend owns how that evidence is presented. The backend owns the evidence, the revision it belongs to and which actions are available.

## OpenUI workspace and component choices

Use **Thesys OpenUI** as the composition framework for every screen. Define one application component library for the import screen, project dashboard, architecture canvas, evidence inspector, Explorer, Builder, Learning Mode and project history. Use the OpenUI React renderer with built-in UI primitives and register custom components for the engineering interactions. The library can render a team-authored view on first open and compose a tailored explanation when the user invokes AI. [OpenUI documentation](https://www.openui.com/docs) · [React renderer and custom libraries](https://www.openui.com/docs/build-agents/ui-generation)

| Choice | Reason for this demo |
|---|---|
| React, TypeScript and Vite | One local browser workspace can consume the backend's typed records and be rehearsed from a packaged build. [Vite guide](https://vite.dev/guide/) |
| OpenUI workflow canvas | Register the architecture canvas as a custom OpenUI component. Inside it, React Flow handles focus, pan and zoom, and Dagre positions one visible level at a time. The canvas reads backend nodes and edges for the active revision. A node click updates the workspace selection and opens its OpenUI inspector. [Layout guide](https://reactflow.dev/learn/layouting/layouting) · [Viewport controls](https://reactflow.dev/api-reference/types/react-flow-instance) |
| A read-only, line-numbered source pane | The judge needs to verify a finding, select a line and return to the diagram. The imported source already comes in the snapshot. Edits to the original project happen in the user's editor and appear through Refresh from folder. |
| One workspace selection and a separate patch preview | The graph, source pane, Explorer and Builder follow the same selected node. Comparing a repair changes the overlay while preserving the active snapshot and camera position. |
| PNG export | Export the current graph scope, including its project name, revision, labels, edge directions and health legend. Mark proposed or candidate views explicitly. Verify the image opens and is legible outside the app. |

### Which components appear on each surface

| OpenUI surface | Components and data binding |
|---|---|
| Import and project dashboard | Folder picker, Checkout action, project bar, coverage summary, build status and workflow canvas. The architecture is the largest dashboard element. Selecting a finding count filters the issue list. |
| Diagnosis | Module breadcrumb, scoped issue list, impact-path selector and line-numbered source inspector. A module click and an issue click complete the path from overview to source. |
| Explorer and project context | A selected-node question field, explanation panel, citation links and Markdown history viewer. Each citation resolves to a source span in the active revision. |
| Builder and validation | Alternative cards, proposed graph overlay, candidate diff, measured graph changes, check results and approval control. Only the application can submit the reviewed candidate digest after a user clicks Apply. |
| Learning | Prediction prompt, module brief, activity list and result comparison. These use the same canvas and evidence components as Developer Mode. |

The core screens use locally authored OpenUI layouts bound to the existing backend responses. Import, navigation, issue counts and check results render with the model offline. For the first release, the existing cited-answer and patch-option responses also fit authored layouts. If the team later enables model-composed OpenUI panels, restrict them to registered presentation components and validate referenced IDs against the current snapshot. An invalid panel falls back to the authored view. The UI framework choice requires no new backend response format for the demo.

### Dots Engine loaders inside OpenUI

Use **Dots Engine** while an import, analysis or validation job is in flight. Its shadcn registry provides the dot-matrix engine and a progress-ring example. Wrap the selected loader in an OpenUI status component so all panels use the same job state, stage label and reduced-motion behavior. [Dot-matrix registry entry](https://dotsengine.dev/r/dot-matrix.json) · [Progress-ring registry entry](https://dotsengine.dev/r/progress-ring-circle.json)

| Moment | Desired treatment | Evidence that stays visible |
|---|---|---|
| Importing a folder | Use the dot-matrix radar loader while the analysis duration is unknown. Use the progress ring for a measured transfer if the client has completed and total bytes. Switch to the overview when the snapshot arrives. | Text distinguishes transfer from analysis. A completed transfer can still be followed by analysis. |
| Selecting an issue | Let the inspector enter smoothly and briefly emphasize the selected source line. The canvas owns the focus animation so the two transitions stay coordinated. | File path, line number, check message and a persistent selection marker. |
| Comparing a patch | Briefly reveal added or modified nodes when switching from the current graph to Proposed or Candidate. | Text labels for added, modified and removed elements, the revision and whether changes were predicted or measured. |
| Completing validation | Show a compact dot-matrix loader beside the active job stage. Stop it on success or failure, including provider timeout, and display the returned checks. | Pass, fail or skipped text, plus expected and actual values when supplied. |

React Flow controls the canvas camera and edge highlights. OpenUI controls inspector and patch-view transitions. With reduced motion enabled, use a static indicator and the same stage text. Screen readers announce stage changes once.

**Antigravity CLI handoff for UI development.** Use Antigravity CLI in the frontend workspace to build the OpenUI screens, workflow canvas and Dots Engine loaders against the backend team's example snapshots. For implementation, register `@dots-engine` in the frontend's shadcn `components.json`, place the Dots Engine guide at `.agents/skills/dots-engine/SKILL.md` in the project, and register the shadcn MCP server through Antigravity CLI. Verify the connection by finding the `dot-matrix` item from that registry. The local demo renders the installed component. [Dots Engine agent guide](https://dotsengine.dev/docs/ai-agents) · [Antigravity workspace skills](https://antigravity.google/docs/cli/gcli-migration) · [Antigravity CLI commands](https://antigravity.google/docs/cli/reference)

## What the judge sees

| Moment | Canvas | Inspector and controls |
|---|---|---|
| Entry | Offer **Open a TypeScript project** first and **Try Checkout** beside it. | After folder selection, show the project name and analysis status. A cancelled selection returns to the prior screen. A rejected import shows the backend's reason and offers another selection. |
| Overview | Show modules grouped by feature or folder, with dependency arrows and direct issue counts. Start centered on the overview. | Project bar shows revision, build status, coverage and **Project context**. A failed project-wide build opens its evidence even when it has no source span. |
| Click a module | Center and zoom into its functions. Show adjacent callers on demand. Keep a breadcrumb to the overview. | Open the module's issue list immediately. Every issue has a severity, summary, reporting check and available location. A healthy module can still open its source or start a learning exercise. |
| Select an issue | Reveal the containing function and focus the offending statement. Keep that selection visible. | Open and scroll the source pane to the highlighted lines. Put the check's message and **Compare fixes** beside the evidence. A finding without a location opens check output. |
| Inspect impact | Highlight the backend's ordered caller paths. Arrows point from caller to dependency. | Selecting a path identifies the call site. Clicking a mapped source line focuses its narrowest graph node. Back restores the prior scope, issue list and camera. |

At presentation size, give the graph roughly two thirds of the width and the inspector one third. Expand the inspector for a diff review. On a narrow display, use a dismissible inspector sheet so the selected node remains easy to recover. Provide keyboard access to a module list, issue rows, source navigation and Back. Use text on all health badges and respect reduced-motion preferences when focusing a node.

**Example.** On Checkout, Pricing reads **1 error**. Quote and Receipt read **Potentially affected**. Clicking Pricing opens its issues. Selecting the missing helper reveals the call inside the pricing function. Green **Checks passed** requires evidence for that scope. Gray **Unchecked** covers missing checks. A partially analyzed import keeps its resolved graph and explains the coverage limit.

## AI and learning within the same workspace

- **Explorer** opens on request for the current selection. A citation focuses its node and source lines in the matching revision. A model outage leaves the map and issue investigation available.
- **Builder** opens from the issue with its evidence attached. For Checkout, compare a local helper with a new Fees module. Display the proposed edges, affected files and trade-off for each option. Label this view **Proposed**.
- **Candidate review** shows the actual diff, measured graph changes and checks returned by validation. If generation changed a different dependency, show that difference before approval. Enable Apply only when the backend permits it and the reviewed candidate still matches its digest and base revision. Discard restores the original view.
- **Learning Mode** keeps the project and selected node. From healthy Pricing, choose **Create connected module**, predict which callers will reach Fees, then compare the prediction with the resulting graph and checks. Present the request, changed files, test results and approval in the activity list.
- **Project context** displays the revision-matched contents of `brain/history.md`. Label saved AI examples as **Recorded example** wherever they appear.

## Contract with the backend teammate

Use the route names, records and errors in the [backend plan](BACKEND_PLAN.md). The frontend can render the full navigation path from one snapshot. It may aggregate existing edges for the visible level and count distinct finding IDs for parent badges. Compiler results, call paths, patch validity and module coverage come from the backend.

| Event | Required frontend behavior |
|---|---|
| Import or refresh | Use project-relative paths and preserve folder structure. The first import creates a project. Refresh from folder submits a complete replacement against the current project ID and revision. A cancelled or failed refresh preserves the last good view. |
| New snapshot | Replace graph, files, issues, capabilities and revision together. Restore the selected node only if its ID survives. If a selected issue clears, show that outcome and return focus to its surviving module. |
| Slow request or project switch | Bind jobs to project, base revision and initiating selection. Keep browsing available. A late response cannot replace another project's view or open a panel over the user's new selection. |
| Stale preview or double-click | Disable a pending Apply. Reuse its request ID when retrying an uncertain result. On a stale revision, refresh and obtain a new preview before approval. |
| Limited capabilities | Offer actions reported for this project. A static import can expose findings with runtime checks unrun. Explain when candidate validation is unavailable. Checkout's reset and exercise controls apply to Checkout. |

## What both teammates must verify together

| Acceptance case | Observable result |
|---|---|
| Unfamiliar folder with AI disabled | The judge verifies two real module names and one dependency, opens a finding in two clicks from the overview, and reaches its correct source line. A clean project can legitimately show zero findings. |
| External edit and reimport | Correct a reference in a disposable copy, refresh and observe the finding clear. The graph, source and project memory share the new revision. A response from the prior revision cannot restore the warning. |
| OpenUI and motion | With model access disabled and reduced motion enabled, import a folder, open a module, select an issue and reach its source. The same evidence, labels and keyboard targets remain available. Switching patch views leaves accepted graph data untouched. |
| Checkout repair | Compare both options, inspect a failing candidate, then review a passing candidate. After approval, trace Receipt → Pricing → Fees and open the new source. The preview and accepted revision are visibly distinguishable. |
| Student exercise and recovery | Create a connected module from healthy Pricing. Switch modes and preserve selection. Return from source to graph with the keyboard. Export the current view and verify its labels at presentation size. |

**Handoff for discussion.** OpenUI is the selected UI framework. The proposed defaults are a graph-first workspace, a right-side inspector, read-only source and PNG export. The frontend owner binds Dots Engine loaders to observable import and job states. Both owners agree on the sample snapshots, job results and failure cases before finalizing the integration plan. Use the [benchmark protocol](BENCHMARK_PLAN.md) for timing and scoring once the product is running.
