# Main plan | Visual AI-native software engineering and learning platform

**Build window** · Thursday, 3 December 2026 at 13:00 to Friday, 4 December at 06:00 IST (UTC+05:30). **Team** · One frontend developer and one backend developer. **Target** · A repeatable, three-minute demo on one laptop.

## 1. What the judges should see

The judge selects an existing TypeScript folder. Its own modules and resolved relationships appear on the canvas. Clicking a flagged module lists its compiler findings. Clicking a finding opens the exact source line. Correct that line in an editor, select the folder again and watch the finding disappear. Run this interaction before opening any prepared fixture.

Then open Checkout for the controlled repair: inspect Pricing’s missing helper, compare a local repair with a new Fees module, and approve a passing candidate. The refreshed map, source and generated `brain/history.md` refer to the same revision.

The [product plan](PRODUCT_PLAN.md) shows the screen states, issue presentation and student module-creation exercise. The first joint milestone is the full overview → module → issue → source interaction with model access disabled.

### One analysis engine, two ways to use the graph

```text
Project source + build and test output
             ↓
Code intelligence engine · parse structure, resolve calls and imports, locate findings
             ↓
Analyzed revision ──┬── architecture graph, issue reports and source locations
                    └── brain/history.md with requirements and accepted changes
             ↓
Developer Mode · investigate → compare fixes → validate → approve
Learning Mode  · predict → create a module → inspect its diff and checks → integrate
             ↓
Approved source revision → analyze again → refresh both views and history
```

Both modes use the same selection, checks and Builder. Switching modes preserves the project, revision and selected node. Developer Mode opens the diagnostic evidence. Learning Mode adds a prediction prompt and an activity list showing the requested change, proposed plan, files changed, checks actually run, corrections and approval.

## 2. Scope and demo data

Offer **Open a TypeScript project** and **Try Checkout**. An unfamiliar local project tests whether the importer can derive its architecture from the selected files. Checkout supplies known behavior tests for the repair and teaching demonstration.

| Required for the demo (P0) | Smallest complete behavior |
|---|---|
| Import an existing project | Let the user select a local TypeScript folder. Read source, declarations and supported configuration, preserving its relative paths. Analyze the actual files without executing project code. Surface unresolved dependencies and unsupported configuration as coverage limits. A compiler-only result reports static findings and leaves runtime checks unrun. |
| Architecture flow | Analyze source and import real check/build results. Open at a module overview grouped by feature, with visible dependency arrows, direct issue counts and project build status. Support application → feature → module → function → statement. Derive modules, calls and source locations from code. The bundled project may declare feature membership. Clicking a module centers and zooms the canvas, expands its functions and opens its issue list. Breadcrumbs restore the parent view. |
| Source and evidence | Select an issue to highlight its graph statement and source lines. Support reverse selection from source to graph. Findings without locations open check output. List potentially affected callers separately. |
| Project memory | Generate `brain/history.md` from the same analysis as the map. Include revision, module interfaces, dependencies, user requirements, open issues, accepted changes and checks. Expose it through **Project context**. |
| AI Builder | From the selected issue, compare two repairs. Show their proposed nodes and edges on the map before generating the chosen diff. Run the checks on that candidate. Apply to the demo copy after approval. Reanalyze and publish a matching map and history. |
| AI Explorer | Select a node and ask one source-grounded question such as “Where does Receipt get its total?” Return a clickable citation to the selected revision. The user can skip this action during diagnosis. |
| Learning Studio | From a healthy module, create a connected module, predict its callers, inspect the proposed edge, validate, integrate and follow the new path. Show the same Builder activity and check results the developer sees. |
| Portable output | Export the current flow with readable labels, edges and selected diagnostic. Reset the project for another run. |

**Demo fixture.** Quote and Receipt both call Pricing’s `totalCents`. Its positive-subtotal branch calls a missing `feeCents` helper. Seed the fixture requirement in project memory: charge 10% rounded down to whole cents and preserve the zero-subtotal early return. Both entry points must return 1,100 for 1,000 cents, 115 for 105 cents and zero for zero. A second fixture variant with a missing project-local import exercises dependency-conflict reporting. Connect one real language-appropriate build or compile check and retain its output and locations.

### How to read a conflict on the canvas

On first load, **Pricing · 1 error** is red and carries the confirmed unresolved-reference finding. **Quote · Potentially affected** and **Receipt · Potentially affected** are amber because their call paths reach Pricing. Use green **Checks passed** only where relevant checks succeeded and coverage is known. Gray **Unchecked** covers missing evidence. Give every state a text label. A project-level **Build failed** badge opens the actual build output.

Selecting Pricing opens one consolidated report with the observed issue, reporting tool, exact source span, affected caller paths and the checks that would verify a repair. A suspected common cause carries that label until evidence establishes it. When static analysis and the build identify the same source occurrence, display one finding with both evidence items. Count distinct findings when rolling up to feature and application levels.

**Scope after P0.** P1 includes richer student explanations, observed runtime traces and measured AI usage. Remote repository cloning, multi-project workspaces, additional languages and institutional dashboards follow the local TypeScript release. Optional AI feature names and workflow summaries must cite the modules and relationships used to produce them. The source map and issue list open with the model switched off.

### Rules both teammates build against

Use the backend's version-one snapshot and error meanings for both entry points. Each snapshot identifies its project, revision, coverage and available actions. The frontend uses that snapshot to decide which evidence and actions to display. Discard late results from a previous project or revision, including AI labels. Within the app-managed workspace, the graph and `brain/history.md` must identify the same revision. The selected source folder stays under the user's control.

The [product plan](PRODUCT_PLAN.md) owns the user-visible behavior, the [backend plan](BACKEND_PLAN.md) owns operation and record meanings, and this plan owns scope, acceptance and evaluation. If a contract needs changing, one owner proposes the changed field, before/after example and affected screens. Both owners update the shared example before adopting the change. Preserve existing consumers through additive fields or a new contract version.

## 3. Ownership and shared contract

The **frontend owner** owns module zoom, breadcrumbs, health badges, the issue list, source selection, patch comparison, module-creation UI and export. The **backend owner** owns the fixture, analyzer, build diagnostics, memory generation, Builder context, validation, revision checks and reset. Both sign off on concrete response examples before connecting their sides.

### Data both sides must agree on

| Record | Required fields and meaning |
|---|---|
| Snapshot | `projectId`, `revision`, `sourceFingerprint`, `nodes[]`, `edges[]`, `files[]`, `diagnostics[]`, `buildStatus`, `checks[]`, `historyPath`, `projectKind`, `coverage`, `capabilities`. Each file has a project-relative path and text. Snapshot checks identify their scope (project or node), outcome and evidence. Use them to distinguish passed checks from unchecked modules. Graph, locations, check evidence and memory come from the same analyzed revision. |
| Node, span and edge | Node carries `id`, `kind` (application, feature, module, function, statement), `label`, nullable `parentId` and nullable `span`. Source-backed spans use path and inclusive one-based start/end lines. IDs for unchanged symbols survive refresh. Edges have `fromId`, `toId` and `kind` (calls or imports). Arrows point from the caller/importer toward its dependency. |
| Diagnostic | `id`, `category` (code, dependency or build), `severity`, `message`, nullable `moduleId`, `nodeId` and `span`, `evidence[]`, `affectedNodeIds[]`. Each evidence item identifies the check and its reported message. Each impact path is an ordered sequence of existing call/import edges from an affected node to the owning module or symbol. The backend returns these paths as `impactPaths[]` along with `causeStatus` (confirmed, suspected or unknown). Count distinct diagnostic IDs against their direct module. Represent unlocated build failures with their check output. |
| History | UTF-8 Markdown at `brain/history.md`. Include the revision and fingerprint, current module facts, user requirements, open findings and an ordered record of accepted changes or observed user edits. Exclude generated memory from the fingerprint. |
| Builder option | `optionId`, `baseRevision`, `summary`, `tradeoff`, `affectedPaths[]`, `graphChanges`, `origin` (live or recorded). `graphChanges` lists nodes and edges with stable existing IDs or proposal-local IDs and an added, modified or removed label. Render existing neighbors as context and derive change counts from the lists. Discarding the overlay restores the base view. |
| Validated preview | `proposalId`, `optionId`, `baseRevision`, `diff`, `checks[]`. Each check has a name, pass/fail/pending status and result detail. Include created files and imports in the diff. Return ordered `activity[]` entries with stage, public action summary and a file or check reference when available. Mark suggested steps as planned and completed steps from observed events. |
| Explorer answer | `revision`, `answer`, `citations[]`, `origin`. Citations refer to nodes and spans from that revision. |

### Operations at the frontend/backend boundary

| Operation | Behavior |
|---|---|
| Import / refresh / reset | A first folder selection creates a project. Re-selecting through Refresh replaces its input set using the same project ID and expected revision. An incomplete submission preserves the last snapshot. The Checkout reset restores the chosen exercise. Both paths return the same snapshot format. |
| Compare fixes / create connected module | Supply project, revision, host module and either a selected issue ID or the student’s module brief. Backend checks the actual source fingerprint and history revision, then assembles relevant evidence, interfaces, decisions and source. Return two alternatives for the seeded repair. For a student request, return a proposed module and connection. |
| Preview and validate | Supply the revision and chosen option. Produce the diff in a disposable copy, run checks and return the results. The active project and accepted history stay at the base revision during preview. |
| Apply | Recheck source fingerprint, history revision, approval and candidate checks. Publish the accepted code, new snapshot and memory as one revision. A retry cannot apply or log a patch twice. After an external edit, return `STALE_REVISION`, refresh the analysis and require a new preview. |
| Read context / ask | Fetch the revision’s Markdown for inspection. The Ask operation receives project ID, revision, selected node ID and question. Supply the selected source span, adjacent relationships, relevant interface and matching history excerpt. Return a cited answer or identify missing evidence. A model outage leaves diagnosis, navigation and evidence available. |

**First handoff.** Backend supplies a broken snapshot with its Markdown, diagnostic examples with and without locations, a node question and cited answer, two repair options with overlay data, a failed preview, a passing preview and a repaired snapshot with updated memory. Frontend tests each state against those examples. Agree on error codes including `INVALID_SELECTION`, `STALE_REVISION` and `PROVIDER_UNAVAILABLE`. Ignore late frontend responses for superseded revisions. Both owners review changes to shared fields. Frontend begins with these examples behind a replaceable data source. Backend first produces the same records from checkout. By 17:00, switch the first screen to the real snapshot and click through to source on the demo laptop.

## 4. Seventeen-hour schedule

All times below are IST. Midnight begins Friday, 4 December. Use the end of each row as a checkpoint on the demo laptop.

| Time | Frontend owner | Backend owner | Checkpoint together |
|---|---|---|---|
| Dec 3, 13:00–14:00 | Choose graph, source and export approach. Sketch the single workspace. | Confirm the TypeScript analyzer, model access and disposable storage. | Decide stacks and transport. Agree on fixture, fields and response examples. Complete the three follow-up plans in the order below. |
| 14:00–17:00 | Build the folder picker, module badges, issue list and source selection. | Analyze a previously unseen TypeScript folder and emit its graph, compiler findings and memory. | Import, select a finding, edit the source and reimport with AI disabled. Then check the same path on Checkout. |
| 17:00–20:00 | Add impact paths, a citation jump, memory view and patch overlays. | Handle the missing-import variant and build-output fallback. Generate a node-cited answer and two repair options with revision-matched context. | Inspect a dependency finding, open an Explorer citation and compare the proposed graphs. |
| 20:00–23:00 | Build diff review, checks, Apply and the create-connected-module entry point. | Validate candidate copies, apply once, regenerate graph and history, detect stale edits. | Choose the separate Fees module, validate and apply. Inspect the new import and call edges. |
| 23:00–01:00 | Finish the healthy-module lab, activity list, reset and export. | Exercise student requests, failed validation, external edits, reset and fallback data. | Create Fees from a healthy project and verify the receipt path. Export a legible graph. |
| Dec 4, 01:00–03:00 | Check the complete flow on the presentation display. | Run the acceptance checks from a fresh start and fix blockers. | Freeze features at 03:00. Select the live or fallback presentation path. |
| 03:00–05:00 | Rehearse the developer and student interactions. | Rehearse recovery, prepare the local demo copy and capture a successful walkthrough. | Each member completes one timed run. Reset between runs. |
| 05:00–06:00 | Prepare the opening screen and judge-facing presentation. | Verify the actual demo machine, export and recovery copy. | Final smoke test, reset to the broken project, and reserve remaining time for handoff. |

## 5. Acceptance checks

| Check | Pass condition |
|---|---|
| An unfamiliar project opens live | Import a small, previously unseen TypeScript folder. Match two real module names and one resolved dependency against the source. Introduce or select an unresolved reference in a scratch copy, jump to the line, repair it and reimport. The finding clears. If an external package is missing, retain the resolvable map and show partial coverage. |
| Analysis follows source | Change one caller name in a scratch copy and analyze again. The new label appears with its correct call edge. Restoring the fixture reproduces its initial map. |
| Issue discovery and zoom | With model access disabled, see Pricing flagged on open, click Pricing, see its scoped issues, select the unresolved call and land on the correct statement. Selecting that source line focuses the graph node. Back restores the module list. |
| Build and dependency findings | Check a missing local import in the variant. See its module, source span and check message. Surface actual build output and handle a location-free build failure at project level. Potentially affected callers add no direct error counts. |
| Health and shared cause | Pricing has one direct error. Quote and Receipt each show a path to Pricing. Selecting either caller explains its amber state. The parent counts the shared finding once. A module without check coverage shows Unchecked. |
| Node-specific Explorer | From Receipt, ask where its total comes from. Follow the answer’s citation into Pricing at the same revision. Disable the model and repeat the issue-discovery check. |
| Two patch options | Compare a local helper with a new connected Fees module. In the second overlay, Fees is added, Pricing is modified, and Receipt is existing. Discard returns to the base graph. Inspect the chosen diff, verify the fee examples, block a deliberately incorrect candidate, then approve a passing one. The regenerated map clears the issue. |
| Context consistency | Open a preview, edit a source input outside Builder, and attempt Apply. Refresh on stale revision. Confirm that accepted requirements survive reanalysis, the new map and Markdown match the new revision, and an Apply retry creates only one history entry. |
| Student experiment | Begin with the healthy local-helper version. Use Create connected module to extract Fees, predict the callers, approve a passing preview, then follow Receipt → Pricing → Fees and inspect the new source. Switch modes and confirm the selection persists. The activity list links the changed file and actual check results. |
| Demo readiness | Complete the three-minute script twice from reset. Check export readability and label each recorded component used during a fallback. |

## 6. Three-minute demo and fallback

| Elapsed | Presenter action | What the audience can verify |
|---|---|---|
| 0:00–0:35 | Select an existing TypeScript folder. Open a flagged module and the issue’s source line. | The judge recognizes the filenames, a real dependency and the compiler evidence. For clean input, first show its clean analysis and introduce a missing reference in a scratch copy. |
| 0:35–1:05 | Correct the reference and reimport. Then open Checkout and select Pricing. | The imported project’s issue clears. Checkout supplies a repeatable repair with known expected totals. |
| 1:05–2:15 | Click Compare fixes. Contrast the local helper with a separate Fees module. Choose Fees and predict where its new edge should appear. | The proposed files, dependency and check results are inspectable before approval. |
| 2:15–3:00 | Approve and trace Receipt → Pricing → Fees. Inspect the cleared badge, passing checks and accepted history entry. | The learner can explain the integration and verify that it preserves the expected receipt total. |

**If integration slips by 20:00**, pair on the live issue-discovery path and revision-matched history. Pause P1 work and visual polish. Preserve one node-specific Explorer question as a P0 check. **If the model is unavailable**, use a saved cited answer and saved alternatives labeled “Recorded example” for the matching fixture revision. Keep analysis and candidate validation live where possible. **If Apply remains unreliable at 03:00**, show the preview and open a previously validated snapshot and memory labeled “Recorded result.” A local recording and export cover a presentation-machine failure. Report which steps ran live.

## 7. Decisions and next documents

The [benchmark protocol](BENCHMARK_PLAN.md) defines the baselines, evidence and reporting rules. All acceptance checks in these documents are planned. Results are recorded only after a run.

The [backend plan](BACKEND_PLAN.md) specifies the local TypeScript service and the folder-import contract. Next, discuss the frontend stack and record the screen states and interactions in `FRONTEND_PLAN.md`. Write `INTEGRATION_PLAN.md` after both sides have agreed on the shared response examples, refresh behavior, capabilities and error cases.
