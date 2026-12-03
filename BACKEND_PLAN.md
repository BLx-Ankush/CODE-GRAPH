# Backend plan | Visual AI-native software engineering and learning platform

**Demo outcome.** A judge imports a previously unseen TypeScript project, verifies its real modules and caller paths, and follows a compiler finding to the exact source line. Editing the source and reimporting proves the finding follows the code. The judge then opens Checkout and sees one error in Pricing, two potentially affected callers and the failing source statement. They choose between two repairs with different architectures. Before approval, they can inspect the actual candidate graph, diff and check results. After approval, the live graph gains the Fees module, the error clears, and project memory records why the architecture changed. A student can repeat the experiment starting from healthy code.

**Delivery contract.** Build one local backend for the 17-hour demo, with one supported language, local folder import and a separately selectable bundled project. Kiro is the team's implementation environment. Live Explorer and Builder requests use a separately configured application model endpoint. The [main plan](MAIN_PLAN.md) defines the team schedule and [product plan](PRODUCT_PLAN.md) defines the workspace interactions.

## Architecture and stack

| Decision | Backend design |
|---|---|
| Service | Node.js 24, TypeScript and Fastify. One local process serves versioned JSON routes. Use route schemas for inputs, outputs and shared frontend types. |
| Language intelligence | Analyze TypeScript with the official Compiler API. Pin one exact 6.0.x package in the lockfile and use it for both program analysis and compilation. The documented API supplies syntax trees, symbol lookup and positioned diagnostics. [Compiler API reference](https://github.com/microsoft/TypeScript/wiki/Using-the-Compiler-API) |
| Checks | Compile with the fixture's strict configuration and emit-on-success policy. Execute the team's fixed behavior tests against compiled output using the Node test runner. Keep compiler messages, actual values and outcomes. |
| Storage | Use a local directory per demo project, immutable revision directories, a small manifest identifying the active revision, and a separate scratch directory per proposal. Keep adjacency indexes in memory. The bundled project fits in one snapshot. |
| AI | One server-side adapter for the team's available model API. Configure endpoint, model ID and credentials at launch. Validate the returned answer, proposal or edit against the operation's schema. A recorded adapter serves an explicitly labeled fallback. |
| Frontend boundary | HTTP/JSON with Fastify schemas. Return the complete active snapshot so zoom, selection, breadcrumbs and source jumps work locally. Poll a job only for a longer model or validation operation. [Fastify schema reference](https://fastify.dev/docs/latest/Reference/Validation-and-Serialization/) |

The backend has four responsibilities: analyze a source revision, publish its graph and memory, produce scoped AI proposals, and validate and apply a chosen proposal. Developer and Learning modes consume the same records. The frontend owns camera movement, layout, mode selection and visual export. Backend IDs, spans and evidence make those interactions possible.

## Local folder import contract

**Input.** The folder picker sends a display name and a list of relative paths with file contents to the local service. Accept project-owned TypeScript source, declaration files, supported TypeScript configuration and relevant package metadata. Exclude generated output, vendor directories, secrets and VCS metadata. Reject absolute, escaping and duplicate normalized paths, empty projects and oversized requests with actionable messages. For the demo, propose limits of 500 accepted files and 10 MiB total. Reject a submission exceeding those limits before publishing a snapshot.

**Analysis scope.** Analyze submitted files with supported local configuration and standard libraries. If configuration is absent, record the explicit default used. Identify missing external declarations, unsupported configuration, project references outside the folder and unresolved dynamic calls as coverage limits. Keep resolvable modules and edges visible. Runtime checks remain unrun on a static import. A coverage-related compiler message retains its actual text and location. AI-generated labels cite existing graph objects and cannot change issue counts or completeness.

**Identity and refresh.** Creating an import allocates a project ID independent of its folder name. Refresh accepts the complete replacement file set plus the expected revision. Removed files disappear from the next graph. Identical inputs preserve the revision. A changed fingerprint creates a new revision and invalidates old selections and proposals. A stale, rejected or cancelled request preserves the last published snapshot. Overlapping imports from different projects remain isolated. Generated history belongs to the managed copy. The original folder is never a write target.

**Capabilities.** Every snapshot carries `projectKind` (imported or fixture), `coverage` (complete or partial within the supported static scope, with reasons) and `capabilities` (available actions). Enable analysis and source navigation on both paths. Scoped suggestions require model access or an explicitly matching recording. Enable validated Apply only with a registered evaluator for that project and a passing, approved candidate. Checkout has the fixed evaluator. A folder import never runs an arbitrary project script. Checkout reset and the student baselines are fixture-only.

## Architecture flow and conflict evidence

Build a TypeScript program from the imported configuration or the Checkout configuration, as appropriate. Traverse project-owned files into application → feature → module → function → statement. A small fixture manifest may name feature groups. Read every module, function, statement and dependency from the source. Exclude generated output, dependencies, test harnesses and project memory from the displayed application map.

| What appears on the canvas | How the backend establishes it |
|---|---|
| Containment and source selection | Give each node a parent ID. Use project-relative paths and inclusive, one-based line spans. Keep unchanged module and symbol IDs stable across revisions. Attach identifier columns when available to distinguish expressions on one line. A source click selects the narrowest matching node. |
| Calls, imports and branch behavior | Resolve direct local calls and import aliases to their declarations with the type checker. Store directed caller → callee and importer → module edges, with call-site spans. Inside Pricing, show the early-return statement and the positive-subtotal calculation as distinct statements. Unresolved targets produce findings. |
| Direct errors | Map each compiler finding to the narrowest containing statement and its module. Group duplicate evidence by normalized rule, file and source occurrence. Retain every contributing tool message. Keep location-free build failures at project level with their raw output. |
| Possible impact | Walk incoming resolved edges from the faulty symbol. Return one shortest, cycle-safe witness path per affected caller and preserve the direction of its edges. Pricing owns the missing reference. Quote and Receipt each get a path to Pricing. One shared finding still counts once at the application level. |
| Health | Use direct severity and actual build/check evidence. An affected caller carries “Potentially affected.” Mark a module “Checks passed” only with a matching scoped check. Use “Unchecked” when coverage is unknown. A confirmed compiler defect and a suspected explanation have separate labels. |

**Data example.** On the broken fixture the Receipt inspector should show `receiptTotal → totalCents` with a clickable call site, followed by the offending `feeCents(...)` statement inside Pricing. A failed compilation provides the observed error. The static path gives the reason to check Receipt. After repair, running the receipt test supplies independent evidence of its behavior.

## The revision shared by the graph, AI and history

Each snapshot carries a unique revision token and a fingerprint of its input files and relevant configuration. Compute the fingerprint from sorted relative paths and contents. Exclude generated memory, compiled output, proposal directories and model credentials. A reset creates a fresh revision token even when it restores identical source bytes.

Generate **`brain/history.md`** whenever an analyzed revision is published, including the first open. Keep these sections human-readable:

- **Revision and architecture** — source fingerprint, feature groups, module responsibilities, public interfaces, dependencies and source links.
- **Requirements and decisions** — user-provided behavior such as fee rounding, its origin and the accepted design choice. Keep requirements separate from facts inferred from code.
- **Issues and checks** — active findings, evidence locations, build result and relevant behavior checks.
- **Accepted history** — prior and current revisions, observed user edits or approved request, selected option, changed modules and check outcomes. A discarded preview stays in its own proposal record.

Store accepted decisions in the revision record as well as the rendered Markdown so a missing file can be regenerated. Recheck the working sources before planning and applying. If a user edits them outside Builder, analyze those bytes as a new revision, preserve accepted decisions, and invalidate stale proposals. Use a single project writer for publishing. Stage all changed files, snapshot, history and apply receipt together. Switch the active manifest only when the staged revision is complete. On restart, readers see the last complete revision. A repeated Apply returns its recorded result.

**Working copy.** Give the user one editable checkout separate from the stored revisions. A refresh imports changes from that checkout. Apply compares its current fingerprint with the approved base, writes the exact tested files and verifies their resulting fingerprint before publication. Keep a recovery record during a multi-file write. On restart, complete or roll back an interrupted write before accepting another mutation. A new external edit during recovery must be preserved and surfaced for review.

## Explorer, Builder and the student lab

**Explorer.** A selection determines the context budget. Include the exact selected source, adjacent call sites, relevant declarations, diagnostic evidence and matching decisions from history. Ask the model for an explanation with references to supplied node IDs and spans. Validate every citation against that revision. An unanswerable question returns the missing evidence. A judge can ask “Where does Receipt get its total?” and follow the citation straight into Pricing.

**Builder.** The repair command receives an issue ID, selected module and user intent. Return two design options for the seeded issue. Each includes a rationale, trade-off, affected files, predicted graph overlay, suggested checks and base revision.

| Option | Proposed graph | What a judge learns |
|---|---|---|
| Keep the fee local | Modify Pricing and add its private helper. Quote and Receipt retain their existing calls. | A small patch can repair behavior while preserving module boundaries. |
| Extract a Fees module | Add Fees and its exported helper. Modify Pricing to import and call it. | The same behavior can be implemented with a separately reusable dependency. |

**Candidate preview.** Generate only the selected option in a disposable copy. Accept structured file edits within the project scope. Keep the evaluator's tests and commands under backend ownership. Compile, run the behavior checks, reanalyze the candidate, and compare its actual nodes and edges with the base. Return both the **proposed overlay** and the **measured candidate changes**. If generation touched an unexpected module or produced a different dependency, show the discrepancy and require review of the actual diff before Apply. Keep the tested candidate immutable and bind approval to its digest.

**Learning Studio.** A healthy Pricing module offers the same proposal pipeline via `create-module`. The brief can say “Extract the fee rule into Fees and preserve both totals.” Return the new interface, suggested connection and a prediction question. Activity records expose the public plan, file edits, check results and approved revision. The student can compare the prediction against `Receipt → Pricing → Fees`, inspect the actual implementation, and reset the lab. Support both the broken checkout baseline and the healthy local-helper baseline.

## API contract for the frontend

The collection operation **POST /api/v1/projects/import** accepts the selected file set and display name. It returns HTTP 201 with the new project’s snapshot. Refreshing that project uses its existing ID. The frontend owns folder selection and re-selection. The backend owns normalization, fingerprinting, coverage and publication.

All project routes below are relative to `/api/v1/projects/:projectId`. The demo ID is `checkout`. Preload its baseline on service launch. Requests use project-relative paths and opaque IDs. Mutating and model requests carry the revision the user is viewing.

| Method and route | Input | Successful result |
|---|---|---|
| GET `/snapshot` | Current project | Active snapshot including files, graph, diagnostics, impact paths, checks and history location. |
| POST `/refresh` | Last viewed revision and, for imports, the complete reselected file set | For imports analyze the submitted source. For Checkout analyze the managed working copy. Publish the updated snapshot or reuse the revision for identical inputs. |
| GET `/history?revision=…` | Exact revision | JSON with `revision`, `path` and `markdown`. |
| POST `/ask` | `revision, nodeId, question` | Job whose result is a cited answer with `origin`. |
| POST `/options` | `revision, moduleId, intent, brief`; include `issueId` for repair | Job whose result contains patch options and predicted overlays. Intent is `repair` or `create-module`. |
| POST `/previews` | `revision, optionId` | Job whose result is a candidate preview, diff, measured graph changes, checks, activity and candidate digest. A candidate that fails checks still has a readable preview. |
| GET `/jobs/:jobId` | Job returned by one of the three routes above | `queued`, `running`, `succeeded` or `failed`, stage and public activity. Terminal jobs return their result or structured error. |
| POST `/apply` | `revision, proposalId, candidateDigest, requestId` after explicit user approval | New snapshot, approved proposal ID and committed revision. Repeating the same request ID and payload returns the original receipt. |
| POST `/reset` | Current revision and `baseline` of `broken` or `healthy-local` | Fresh snapshot and history for the chosen exercise. Prior pending previews cannot apply. |

**Response conventions.** Model and preview routes acknowledge accepted jobs with HTTP 202 and `jobId`. Poll at roughly half-second intervals while the view is open. Successful reads and Apply return 200. Errors use `{code, message, revision}`. Use 404 for an unknown selection, 409 for stale revisions or request-ID conflicts, 422 for an invalid candidate or blocked approval, and 503 when a required provider is unavailable. A provider timeout inside an accepted job becomes a terminal job error with the same machine-readable code. Opening the graph and inspecting diagnostics require zero model calls.

### Records the frontend can depend on

| Record | Required payload |
|---|---|
| Snapshot | `projectId, revision, sourceFingerprint, nodes[], edges[], files[], diagnostics[], buildStatus, checks[], historyPath, projectKind, coverage, capabilities`. Files contain relative path and source text. |
| Node and edge | Node has `id, kind, label, parentId, span`. Edge has `fromId, toId, kind` and optional call-site span. App, feature and project-wide records may lack a source location. |
| Diagnostic | `id, category, severity, message, moduleId, nodeId, span, evidence[], causeStatus, affectedNodeIds[], impactPaths[]`. An impact path contains ordered edges. Optional locations are explicitly null. |
| Option and preview | Option carries `optionId, baseRevision, summary, tradeoff, affectedPaths[], graphChanges, origin`. Preview includes `proposalId, optionId, baseRevision, candidateDigest, diff, actualGraphChanges, checks[], activity[], canApply`. Edges reference existing IDs or clearly marked proposal-local IDs. |
| Evidence | A check records name, scope, status and details. A behavior check includes expected and actual values when executed. A citation is a node ID and span. Activity entries carry stage, status, public summary and available file or check references. AI-derived responses carry `origin` of `live` or `recorded`. |

Backend owns the schemas and example responses. Include a previously unseen folder, a clean import, a partial-coverage import and a corrected reimport. Include one coherent set of examples for a broken snapshot and history, a cited answer, both options, a passing preview, a failing preview, a stale revision, a location-free build failure and the repaired snapshot. The frontend can use these before the real service is connected. Use the same serialized shapes for examples, live results and recorded fallback.

## Evidence that wins the demo

| Demonstration | What must actually pass |
|---|---|
| Live import with AI disabled | On a disposable copy of an unfamiliar TypeScript project, verify two real modules and one dependency. Introduce a missing reference, reimport, open its diagnostic at the correct source line, then repair and reimport. Confirm the same project ID, changed revision, refreshed memory and cleared diagnostic. |
| Diagnosis with the model switched off | Open checkout, see Pricing's single direct issue, expose both caller paths and jump to the offending source. Rename a caller in a scratch copy and refresh. The new label and resolved edge follow the source. |
| More than one kind of finding | A separate fixture variant with a missing local import produces a dependency finding on its owning module. A location-free build error exposes the compiler output at project level. |
| Real behavioral validation | Quote and Receipt each return 1,100 for 1,000 cents, 115 for 105 cents and 0 for zero. Run all six assertions on the candidate. An incorrect ceiling-based fee returns 116 for 105 and must block Apply. If compilation fails, label the behavior checks as skipped. |
| Proposed versus actual architecture | The Fees option predicts a new module. Candidate analysis discovers the new file, Pricing's import and the helper call from the generated sources. Approval changes the active graph exactly once. The judge can open the new source directly. |
| Context survives human edits | Open a preview, change Pricing outside Builder and attempt Apply. Receive a stale-revision result. After refresh, the architecture and memory show the new source, the rounding requirement survives and the stale proposal is unusable. |
| Students can build from healthy code | Start on the healthy baseline and request Fees without selecting an issue. Show prediction, proposed interface, measured edges and passing behavior. Reset restores a reproducible exercise. |
| Recovery on the demo laptop | Restart after a completed Apply and recover its revision and history. Retry the same Apply and observe one history entry. A failed or discarded candidate leaves the active project usable. |

**Stage performance.** Analyze the bundled fixture before the presentation and keep the snapshot warm. Aim for a local snapshot read under 250 ms and candidate compilation plus six checks under five seconds on the presentation laptop. Model latency has its own visible stage. Measure these as rehearsal targets. Keep the complete live walkthrough within the main plan's three-minute slot.

**Fallback with provenance.** Save a successful cited answer, proposal options and candidate edits keyed by fixture fingerprint and request. If the provider fails, offer the matching material with a visible “Recorded example” label. Run the candidate compiler, tests and graph comparison locally. If only a recorded repaired revision is available, label it “Recorded result.” Fallback material for a different source fingerprint cannot be applied.

## Local delivery contract

| Interface to ship | Expected behavior |
|---|---|
| `npm ci` and `npm run demo` | Install locked dependencies and launch the local service on loopback. Print the base URL, active baseline and provider mode. A fresh launch offers folder import and Checkout. Both analysis paths work without model credentials. |
| `npm run verify:demo` | Use a fresh temporary project, execute the evidence checks above, report pass/fail and leave the presenter's working copy untouched. Use a reproducible provider fixture for the automated run. Exercise live inference separately in rehearsal. |
| `GET /health` | Expose service status, compiler version, active revision and inference configuration status. Keep credentials server-side. |
| Model and runner settings | Read `AI_MODE` (`live` or `recorded`), `AI_BASE_URL`, `AI_MODEL` and `AI_API_KEY` on the server. Bind the preview runner to the disposable fixture, use fixed compiler/test commands and a timeout, and launch it with a minimal environment that excludes inference credentials. |

The frontend handoff consists of the base URL, route schemas and matching examples. The application provider and model ID remain configurable for whichever inference access the team has on demo day.
