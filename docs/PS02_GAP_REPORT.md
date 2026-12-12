# CODERED'26 · Unisys PS-02 gap report

Brief: [Next-Generation Interactive Code Visualization Platform](https://www.codered26.xyz/tracks/track-5/problems/ps-2)
Codebase: CodeGraph at commit `c6a5e24`, plus uncommitted frontend work (11 modified files, 6 new files under `frontend/src`).

## Summary

CodeGraph already covers a good part of PS-02: a compiler-accurate TypeScript/JavaScript map, drill-down from application to statement, navigation from diagram to source and back, PNG export, and AI answers that cite source lines.

It was built for a different brief (AI repair and a learning platform). The parts PS-02 asks for that the old brief did not are missing:

- a second language and a language-adapter design
- databases, outgoing API calls and external systems on the map
- change impact for any function (today it exists only for compiler errors)
- workflow views that cross functions and modules
- project-wide AI questions
- SVG and interactive HTML export

## Baseline (run while writing this report)

| Check | Result |
|---|---|
| `backend: npm run typecheck` | pass |
| `backend: npm run verify:demo` | 17/17 pass |
| `frontend: npm run typecheck` | pass |
| `frontend: npm test` | 38 passed, 4 skipped |
| Browser e2e (`node e2e/run.mjs`) | not run |

Commit the uncommitted frontend work before starting new features.

## Status by required feature

| # | PS-02 required feature | Status |
|---|---|---|
| 1 | Automatic visualization from source | Partial |
| 2 | Interactive drill-down | Mostly done |
| 3 | Code dependency mapping | Partial (largest accuracy gap) |
| 4 | Dynamic workflow visualization | Partial |
| 5 | Natural-language code understanding | Partial |
| 6 | Bidirectional code navigation | Done |
| 7 | Intelligent simplification | Partial |
| 8 | Language extensibility | Missing |
| 9 | Export (SVG, PNG, interactive HTML) | Partial (PNG only) |

### 1. Automatic visualization from source: Partial

Exists:
- Architecture map at application, feature and module levels, with `imports` and `calls` edges resolved by the TypeScript compiler (`backend/src/analysis/analyze.ts`).
- Control flow between statements inside one function (`flowEdges`: next, then, else, body, case, catch, finally).
- Three edge modes: Architecture, Dependencies, Impact (`EdgeMode` in `frontend/src/graph/layout.ts`).

Missing:
- A call-graph view across modules. The function level shows one module's functions. Dependencies mode adds at most 12 outside callers and callees (`MAX_EXTERNAL = 12` in `layout.ts`).
- An execution-workflow view that follows a call chain across functions and modules, for example from a `POST /checkout` handler down to payment and storage.
- Distinct, named views. The brief lists four diagram types (architecture, dependency map, call graph, execution workflow). Today they are levels and edge modes of one map, so judges may not recognize all four.

### 2. Interactive drill-down: Mostly done

Exists: zoom buttons and wheel zoom (0.15x to 2x), double-click to drill down, breadcrumbs, health-legend states that work as focus filters, "Show more" batches, file-tree search.

Missing:
- Search for a function or symbol that jumps to it on the canvas. The current search matches file names only (`FileStructureSidebar.tsx`).
- Filters by node kind, edge kind, feature or folder, beyond the health legend.
- A minimap for large levels.

### 3. Code dependency mapping: Partial

Exists: modules, functions, import and call edges. HTTP route handlers (Hono, Express, Fastify, Koa) become function nodes named after their route, such as `GET /cases/:id`.

Missing:
- Node kinds for databases and tables, outgoing API calls, external libraries and external systems. `NodeKind` is `application | feature | module | function | statement` and `EdgeKind` is `calls | imports` (`backend/src/types.ts`). npm packages are installed for type checking but never drawn.
- Detection rules to create those nodes: SQL strings and database driver or ORM calls (pg, mysql2, Prisma, Knex, Mongoose), `fetch` and `axios` targets. For COBOL: `EXEC SQL`, `CALL`, `COPY`, file `SELECT` and `FD`.
- Upstream and downstream for any node. Transitive upstream reach (`reverseReach` in `analysis/impact.ts`) runs only from error diagnostics. Downstream (forward) reach is not computed anywhere. The inspector lists direct callers and callees only (`neighborsOf` in `frontend/src/graph/model.ts`).

### 4. Dynamic workflow visualization: Partial

Update: the Flow tab covers layered flow, connections with evidence, findings and a static simulation, and the Workflow tab covers flowchart shapes, branch-by-branch paths and calls opened in place (see the sections at the end). A swimlane view of one transaction across services is still missing.

Exists: control-flow edges between statements of one function, and data flow at call sites (argument to parameter, result binding) in `snapshot.dataFlows`.

Missing:
- Flowchart rendering. Every statement uses the same card (`ArchitectureNode.tsx`); there are no decision shapes, start and end nodes, or branch labels a flowchart reader expects.
- Execution-path exploration: choose a branch and highlight one path through the function.
- A business-process view across components: a sequence or swimlane diagram of one transaction through modules, the database and external APIs.
- Data transformations on the canvas. `dataFlows` is used only in the statement inspector (`model.ts`, `statementDependencies`), never drawn.

### 5. Natural-language code understanding: Partial

The brief names four questions:

| Question from the brief | Today |
|---|---|
| The complete customer-transaction workflow | Weak. Application and feature questions receive the module list, exported signatures and import edges, but no call edges and no source (`backend/src/ai/context.ts`, the `!moduleId` branch). |
| Modules affected by a function change | Weak. The context is the module plus one hop of neighbors. No transitive impact is computed for healthy code. |
| Data flowing from an API to a database | Not possible. There are no database nodes, and data flow is one call site deep. |
| Dependencies of a COBOL program | Not possible. COBOL is not supported. |

Also:
- Every question targets one node (`ask` in `backend/src/explorer.ts` requires `nodeId`). There is no project-wide question mode.
- Answers cite nodes and open their source, but the answer's path is not highlighted on the canvas.
- The system prompt limits answers to 180 words "suitable for a student", which comes from the old brief.
- Without `AI_API_KEY`, AI answers only the recorded Shop questions. A live judge demo needs a key.

### 6. Bidirectional code navigation: Done

- Diagram to source: selecting a node opens its file at the span (`openSpan`).
- Source to diagram: clicking a line, or moving the line cursor and pressing Enter, selects the narrowest node for that line (`selectSourceLine` and `narrowestNodeAt` in `frontend/src/state/store.ts`).
- The file tree selects the module of a file.

Still to confirm in the browser: selecting a line in a module outside the current scope moves the canvas to it. The e2e suite was not run for this report.

### 7. Intelligent simplification: Partial

Exists: five abstraction levels; features from `codegraph.json` or from top-level folders; large features split into sub-folders; "Show more" batches (24 features, 24 modules or 40 functions at a time). An e2e check covers a 188-module import.

Missing:
- Automatic grouping by coupling when a project has no `codegraph.json`. Folders are the only fallback.
- AI grouping in the UI. The backend endpoint `POST /projects/:id/feature-suggestions` exists, but the frontend never calls it.
- Controls to hide detail: collapse utility and leaf helpers, hide tests and generated code, a detail-level slider.

### 8. Language extensibility: Missing

- Analysis calls the TypeScript compiler API directly: `analyzeProject` in `analyze.ts`, called from `project/evaluate.ts` and `ai/seed.ts`. There is no adapter interface.
- Import rejects a folder without a TypeScript file (`EMPTY_PROJECT` in `project/paths.ts`).

Needed:
- A language-adapter interface: files in, a common graph out (nodes, edges, control flow, spans, diagnostics).
- A registry that picks the adapter by file extension, and language-aware labels in the UI (for COBOL: program, section, paragraph instead of module, function).
- At least one non-TypeScript adapter to prove the design. COBOL fits best: the brief asks about COBOL dependencies by name, and Unisys sponsors the problem.

### 9. Export: Partial

Exists: PNG through `html-to-image` `toPng` (`frontend/src/lib/exportPng.ts`).

Missing:
- SVG (`html-to-image` also provides `toSvg`).
- Interactive HTML: one self-contained file with the graph data and a small viewer.
- Optional: Mermaid or JSON for documentation.

## Demo deliverables

| Deliverable | Status |
|---|---|
| Working visualization prototype | Works, but the bundled sample is Shop: 5 files, about 5 KB of source. It has no database, no external API and no COBOL, so it cannot show the brief's example questions. A demo codebase that matches them is needed. |
| Source navigation, AI exploration and impact analysis | Navigation works. Impact analysis exists only as "trace a compiler error to its callers". |

## Typical workflow from the brief

| Step | Status |
|---|---|
| Load an existing codebase | Folder picker works. Git URL import is not built (listed in the README roadmap). |
| Generate architecture, dependency and workflow views | Architecture and module dependencies yes; call graph and workflow views partial. |
| Navigate and simplify the map | Yes, with the gaps in sections 2 and 7. |
| Drill into modules, functions or statements | Yes. |
| Move between diagrams and source | Yes. |
| Ask an AI question or inspect a change impact | Node-scoped questions yes; change impact only for errors. |
| Export a visualization for review | PNG only. |

## Scalability (10% of the score)

- Limits: 500 files and 10 MiB per import (`backend/src/config.ts`). Vercel caps request and response bodies at 4.5 MB.
- The snapshot sends every source file and every statement node to the browser in one JSON. Shop's 5 KB of source becomes an 86 KB snapshot (`backend/examples/snapshot-shop-healthy.json`).
- Analysis runs synchronously inside the API process.
- Needed: load levels and source files on demand, raise the limits, and explain incremental analysis in the pitch.

## Built, but not asked for by PS-02

Builder (AI repair with two options, sandboxed validation and Apply), Learning mode (predict, then measure), the behavior-check runner and `brain/history.md`. They work (all 17 backend checks pass), but PS-02 scores none of them directly. The README, `PRODUCT_PLAN.md` and AI prompts are written for that old brief.

Recommendation: keep them, move them out of the main demo path, and reframe the README and entry screen around exploring a codebase.

## Judging criteria

| Criterion | Weight | Today | What would raise it |
|---|---|---|---|
| Visualization innovation and UX | 30% | Polished canvas and drill-down | Named views (call graph, workflow, dependency map with databases and APIs), flowchart shapes, animated paths, minimap, symbol search |
| Code and dependency accuracy | 25% | Strong for TS/JS calls and imports, which the compiler resolves | Database, API and external nodes; downstream reach; an accurate second language |
| Interactive navigation and workflow exploration | 20% | Drill-down and two-way source navigation work | Workflow traces across modules, execution-path highlighting |
| AI-assisted understanding and insights | 15% | Cited answers about one node | Project-wide questions answered from graph queries, change impact drawn on the canvas |
| Scalability and extensibility | 10% | TypeScript only, 500-file cap | Adapter interface plus a second language, on-demand loading |

## Build list, in priority order

Sizes are rough, for one developer: S is a few hours, M about a day, L more than a day.

| Priority | Item | Size | Covers |
|---|---|---|---|
| P0 | Language-adapter interface, plus a COBOL adapter (programs, paragraphs, `PERFORM`, `CALL`, `COPY`, `EXEC SQL`, files) | L | 8, 3, 5 |
| P0 | Database, outgoing HTTP and external-package nodes and edges | M | 3 |
| P0 | Change impact for any node: upstream and downstream, transitive, drawn on the canvas | M | 3, 5 |
| P0 | Workflow view: trace from an entry point (route, `main`, COBOL procedure) across calls into the database and APIs; flowchart shapes for statements | L | 1, 4 |
| P0 | Project-wide Explorer that answers from graph queries (trace workflow, impact of, data path, dependencies of) and highlights the answer on the canvas | M | 5 |
| P0 | SVG and interactive HTML export | S | 9 |
| P0 | Demo codebase: a small banking or customer-transaction app (TS API, service, SQL) plus a few COBOL programs | M | Deliverables |
| P1 | Symbol search or command palette, kind and edge filters, minimap | S to M | 2 |
| P1 | Call the existing feature-suggestions endpoint from the UI; coupling-based grouping as a fallback | M | 7 |
| P1 | Data-flow overlay on the canvas | M | 4 |
| P1 | On-demand snapshot loading, higher limits, Git URL import | M to L | Scalability |
| P2 | Reframe README, AI prompts and entry screen around PS-02; a demo script that follows the brief's typical workflow | S | All |
| P2 | Python or Java adapter with tree-sitter, if time allows | M | 8 |

## Decisions needed

1. Second language: COBOL (recommended), Python or Java?
2. Will a Gemini API key be available during judging? Without one, AI answers only the recorded Shop questions.
3. How much time and how many people remain before submission? That decides how far down the list to go.
4. Should Builder and Learning mode stay visible in the demo, or move behind a menu?

## Flow tab: built, and its known limits

Built after this report was written: a Flow tab for the application, a feature, a module, a table or queue, a function and a single code line. It shows the layers (entry points, logic, data access, tables and queues, databases and outside systems), what each connection passes in and what comes back with its evidence, findings on components and on connections, and a step-by-step simulation that stops where the selected component fails. Source: rontend/src/graph/flow.ts, lowTrace.ts, components/workspace/FlowView.tsx; tests in low.test.ts and the Flow check in e2e/run.mjs.

Limits that remain:

1. **Static, not executed.** The simulation follows the analyzed relationships. It does not run the code or test real inputs, so it cannot confirm that a component produces the right output for a given input. Running real code needs a sandbox, and Java and COBOL also need a JDK and GnuCOBOL installed. Not built.
2. **Step order is by layer, not by runtime.** The walk goes from entry points to data stores in layer order. It does not reproduce the real order of calls, loops or branches.
3. **Only what the analysis found.** A call the analyzers cannot resolve, and framework wiring they do not know yet, do not appear in the flow. A component with no recorded connections shows as "not determined", never as passing.
4. **Forms of input and output come from the source.** They are read from signatures, call bindings and framework rules. Where the code does not state a form, the flow says "not stated in the source" and does not guess it.
5. **Size caps.** A function shows at most 40 of its lines, a module at most 40 of its methods, and a flow at most 60 connected components. The panel states what was cut. Crowded layers wrap into columns, and very large hubs (a COBOL copybook used by 20 programs) need panning.
6. **Whole-application view is grouped.** It shows one box per feature and layer, not every module. Open a feature or module for the detail.
7. **Findings follow the compiler and analyzer output.** Java and COBOL show "Not compiled" until a compiler is installed, so those flows carry no compiler findings. A finding on the line of a call marks that connection as not established, which can also flag a call whose line has an unrelated error.
8. **Not covered by a browser test yet:** the finding display (red components and connections, the "stops here" step) and the hidden inspector in Flow mode. They are covered by unit tests and were checked by screenshot on the full-stack template.
9. **Not a flowchart.** The Flow tab draws layers and connections. Flowchart shapes, branches and path selection are in the Workflow tab (next section).

## Workflow tab: built, and its known limits

Built: a Workflow tab for the application, a feature, a module, a table or queue, a function and a single code line. It shows what the selection takes in and where each input comes from, how it processes it as a flowchart (start and end, steps, calls, decisions with branch labels, loops, errors), and what it sends out and where each output goes. Functions have three levels: Process (the calls and data access in order), Function (decisions and calls, plain lines grouped) and Line (every line). A call can be opened in place. A path is chosen branch by branch, and the simulation walks it: inputs arrive, steps run, outputs leave. A step with an error of its own stops the run, and outputs made only on other branches are reported as not produced on that path. A JCL job shows its steps in order with the program each runs and the data sets it reads and writes. Source: `frontend/src/graph/workflow.ts`, `workflowTrace.ts`, `workflowLayout.ts`, `components/workspace/WorkflowView.tsx`; tests in `workflow.test.ts` and the Workflow check in `e2e/run.mjs`.

Limits that remain:

1. **Static, not executed.** As in the Flow tab, the simulation follows the recorded control flow and connections. It does not run code, evaluate conditions or test real inputs.
2. **Branches come from the statements.** A call that may throw is not drawn as a branch; errors are drawn only from `try`/`catch`, `throw`/`raise` and COBOL phrases such as `AT END`. A TypeScript `switch` case without `break` is drawn as leaving the switch, not falling through. Python `try`/`else` is not drawn. A COBOL `GO TO` is drawn as leaving the paragraph.
3. **The default path is a choice, not the runtime path.** It takes the first branch at each decision and runs a loop body once. Other paths are chosen on the chart or in the panel.
4. **Inputs and outputs are what the analysis recorded.** Parameters are matched to caller arguments by name, or by position when the analyzer records no name. A return form comes from the signature; when the source states none, the panel says so. COBOL `PERFORM`s inside one program are drawn as steps, not listed as outputs, because paragraphs share working storage and pass no data.
5. **A module's Process level is its call structure.** Start leads to the functions that receive input from outside (routes, callers, jobs), then to the functions they call. It is not a timed sequence.
6. **Size caps.** At most 60 shapes per chart (the rest become one "more steps" box), 14 inputs and 14 outputs (the panel says how many more), 3 sources or destinations drawn per input or output, 40 components at the Process level, and calls opened in place up to 5 levels deep. A recursive call is marked and not opened.
7. **Findings follow the compiler and analyzer output**, as in the Flow tab. Java and COBOL show "Not compiled" until a compiler is installed, so their runs carry no compiler findings.
8. **Browser test coverage.** The Workflow check runs on the Shop example (decisions, inputs and outputs, the run stopping at the error, the Line level, a call opened in place, the module process). Real projects (the FastAPI template, CardDemo COBOL and JCL) were checked by screenshot. Clicking a branch label on the chart is covered by unit tests of path selection, not by the browser test.

## Security overlay: built, and its known limits

Built: a **Security** toggle on the map toolbar colors every entry point by its access rules and rolls the counts up to modules, features and the application ("9 of 10 routes protected"). HTTP routes are **Protected** (a rule requires a login, a role or a permission), **Open by rule** (`permitAll`, `AllowAny`, `@Public`) or **No rule found**. Message listeners, schedules, Celery tasks and JCL jobs are **Not over HTTP**; CICS programs are **Secured outside the code** (RACF, ACF2 or Top Secret). Flow and Workflow show the same badge on routes and on HTTP inputs, and with the overlay on, a cross-language call into a route without protection is drawn amber in Flow. A **Security** tab in the bottom pane lists every entry point with its rule, roles, source line and certainty, filters by state, role and language, flags routes to review, lists the components that sign or verify tokens, and lists the keys whose values were masked at import. Explain sends the entry point and its rules to the AI Explorer. Source: `frontend/src/graph/security.ts`, `components/workspace/SecurityPanel.tsx`; tests in `security.test.ts`, a check in example mode and `node e2e/run.mjs --mode security --project <id>` for any imported project.

Checked on: the FastAPI template (17 protected, 6 with no rule found, 3 to review), Spring RealWorld (12 protected, 7 open by `permitAll`, 1 to review), the Django styleguide (6 protected, 11 with no rule found), NestJS RealWorld (12 protected, 9 with no rule found, 2 to review) and CardDemo (25 CICS programs secured outside the code, 55 jobs and batch entries not over HTTP).

Limits that remain:

1. **"No rule found" is not "unprotected".** Only rules written in the code are read. A gateway, nginx, a service mesh, cloud IAM, Django's `DEFAULT_PERMISSION_CLASSES` setting and Spring Security defaults outside the analyzed config are not read, so a route they protect still shows "No rule found".
2. **Rules come from the framework catalog.** Spring Security DSL and method annotations, Jakarta `@RolesAllowed`, FastAPI dependencies, Flask and Django decorators and mixins, DRF permission classes, Express auth middleware by name, NestJS guards and `@Roles`/`@Public`. Express middleware and Spring DSL matches are inferred (a name or a path pattern), and are marked so. Custom authorization written inside a handler body is not recognized.
3. **Open versus protected is decided per route.** When one rule opens a route and another closes it (a class-level `permitAll` with a method-level role), the route is shown as protected and the opening rule is noted. Real precedence (first matching DSL rule, annotation over DSL) is not modelled.
4. **DRF authentication classes alone are not a permission.** A view with `authentication_classes` and no `permission_classes` shows "No rule found", with a note that identity is checked.
5. **Review flags are a heuristic.** A route with no rule, or open by rule, is flagged when its calls reach a write or a delete within 6 calls, or a read of a table whose name suggests credentials, payments or cards. Intended open routes (sign-up, login, password reset) are flagged too, because those are the ones a reviewer checks first. Reads of user and account tables alone are not flagged. Flags are not added to Problems.
6. **Roles are read from the rule text.** `hasRole`, `hasAnyRole`, `hasAuthority`, `@RolesAllowed`/`@Secured`, `@Roles`, `IsAdminUser`, superuser and admin dependencies and decorators. Roles assigned in a database or an identity provider are not known.
7. **Not covered:** gRPC and GraphQL entry points (not analyzed yet), WebSocket handlers, CSRF and CORS settings, rate limiting, and vulnerability classes such as injection. This is an access-rule map, not a security scanner.
8. **Masked values are found in the stored files.** The list shows the key and line of each value replaced by `********` at import, including test files (marked). A secret that the masking rules did not recognize is not masked and therefore not listed.
