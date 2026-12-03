# Product plan | Visual AI-native software engineering and learning platform

## The architecture flow is the home screen

When a user opens a project, the first useful answer should already be on screen: **which modules have issues, what evidence produced each finding, and where to inspect it.** Generate the architecture and its issue markers together from the same source revision. Static analysis, dependency checks and build results supply the findings. AI Builder enters the repair workflow after the user selects an issue. Explorer remains available for questions about how the code works.

### Open an existing codebase

The entry screen offers **Open a TypeScript project** and **Try Checkout**. Folder selection imports a snapshot of the user's files into an app-managed workspace. The overview uses their module names and resolved dependencies. Clicking a module focuses its functions and issues. Clicking an issue opens the line in the imported source. When the project is healthy, zero findings is a valid outcome. When dependencies or configuration are missing, show the coverage limitation alongside the graph.

Start with folder or declared feature groups. AI may suggest workflow names and explanations supported by cited nodes or edges. The compiler supplies source spans, findings and resolvable relationships. If a user corrects a source file in their editor, **Refresh from folder** asks them to reselect it. Display the newly analyzed revision and clear obsolete findings and selections. Project memory lives in the app-managed workspace.

### What opening the checkout project looks like

```text
Checkout / Application                              Revision 12
Architecture flow                                   Build failed

[Quote]   ──calls──┐
                  ├──▶ [Pricing · 1 error]
[Receipt] ──calls──┘
```

**Click Pricing.** The canvas centers on Pricing and zooms in. Its functions and their connections become visible. A breadcrumb reads **Checkout › Pricing**. Beside the canvas, an issue list scoped to Pricing opens automatically. The overview preserves its previous position for the return trip.

```text
Checkout › Pricing                      Pricing issues (1)
                                        Error · Unresolved reference
totalCents                              feeCents is undefined
  ├─ subtotal is zero → return zero     Source: reference check + build
  └─ positive subtotal → feeCents(...)  [Open statement]
```

**Click the issue.** Select the offending statement on the canvas, open its file in the source pane, scroll to the exact lines and highlight them. Show the check message, file path, line range and **Compare fixes** beside the code. Choosing another issue updates both the graph selection and the source highlight. **Back to Pricing** restores the module’s list, so the user can investigate the next finding.

### How the map communicates health

- Put a severity label and count on each module with direct findings. A user should be able to read “2 errors · 1 warning” without interpreting color. A failed build also appears in the project bar.
- In the module list, each row identifies the issue category, severity, summary, reporting check and available source location. Categories include code errors, dependency conflicts and build failures. Group multiple reports of the same issue only when they identify the same rule and source occurrence. Preserve the underlying evidence.
- Use **Show affected callers** to highlight reachable dependents. In the example, Quote and Receipt both depend on Pricing. Their impact markers are distinct from Pricing’s direct error count.
- Show **Checking**, **Checks passed**, **Build failed** or **Checks unavailable** according to the checks actually run. A build failure without a source location opens the build output. Keep project-wide failures at project level when the tool cannot identify a module.
- Graph and source selection work in both directions. Selecting a mapped source line opens its enclosing module and focuses the narrowest matching statement.

## AI Builder offers a choice at the point of repair

For the selected issue, the user clicks **Compare fixes**. Builder receives the finding, source span, module interfaces, affected callers and matching project history. For the fee example, present two concrete choices.

| Patch option | What changes | Why someone would choose it |
|---|---|---|
| Define `feeCents` inside Pricing | Add a local helper and preserve the existing module boundaries. | The fee belongs only to Pricing and the user wants a small change. |
| Create a Fees module and connect it to Pricing | Add the exported helper, import it into Pricing and preview the new Pricing → Fees dependency. | The fee policy needs a separate home and may be reused by other modules. |

Both options must satisfy the project’s fee rule. Each card shows its rationale, trade-off, affected files and expected graph changes. Choosing a card opens its diff. Validate that candidate in a disposable copy and display the actual check outcomes. A failed check keeps the preview available for revision. Applying a passing option publishes a new revision, regenerates the graph and refreshes the issue list and history. The user can discard either preview.

## Project memory in `brain/history.md`

Generate this Markdown file inside the analyzed project workspace **when generating the first architecture flow**. Give users a **Project context** action beside the revision indicator so they can inspect the same record Builder uses.

| Section in the file | Contents |
|---|---|
| Current revision | Project identity and source fingerprint, module responsibilities, entry points, interfaces, caller relationships and relevant file paths. |
| Requirements and decisions | User-stated behavior, accepted design decisions and their origin. For the demo, record the 10% fee, rounding rule and zero-subtotal behavior. |
| Open issues and evidence | Active issue IDs, module and location when known, reporting check, and latest build or validation outcome. |
| Change history | Prior revision, new revision, user request or observed source edit, chosen patch when applicable, affected modules and observed checks. |

Derive the graph and the current-state section from one analysis snapshot. Keep accepted decisions and earlier history entries across refreshes. Fingerprint the application inputs while excluding generated history. Before proposing **and** applying a change, compare the current source fingerprint with the selected revision and the memory record. If a user edited the project in the meantime, refresh the map and history and ask them to review a fresh preview. An unapproved proposal stays in preview. A stale or missing history file can be rebuilt from source and available decision records, with unavailable past decisions marked unknown.

## Student workflow: create and integrate a module

A student can select a healthy module and choose **Create connected module** without first introducing an error. They select the host module, describe the new module’s job, its inputs and outputs, and where it should connect. Builder shows proposed files, the new interface and the proposed dependency on the canvas. Before applying, the student predicts which existing callers will reach the new module. After validation and approval, they can inspect the real nodes, call edges, source and results, then reset their experiment.

For a short lab, start from the checkout revision with the local fee helper. Ask Builder to move the fee calculation into a new Fees module and connect Pricing to its exported function. The student should be able to trace **Receipt → Pricing → Fees** and explain why the receipt total stays the same. The repair and learning paths reuse the same diff, validation and revision controls.

## What the two-person team will demonstrate

| Checkpoint | Observable pass condition |
|---|---|
| Prove import on unfamiliar code | Select a previously unseen TypeScript folder with AI disabled. Verify two real module names and a call or import. On a disposable copy, introduce a missing reference, reimport, click through to the line, fix it and reimport again. The finding appears and clears. |
| Find an issue without a prompt | With model access disabled, open checkout, see Pricing flagged, click to zoom, select its issue and reach the precise statement. The overview, issue list and source agree on the revision. |
| Report build and dependency evidence honestly | For one unresolved helper and one missing project-local import in a small test variant, show each finding on its owning module. A real failed build/check exposes the reporting tool’s output. A diagnostic without a span opens its evidence. |
| Choose a repair | Compare the local and separate-module alternatives. Validate the selected diff. For quote and receipt, 1,000 cents yields 1,100 cents, 105 yields 115, and zero yields zero. A failed expectation blocks Apply. |
| Preserve context across user and AI edits | Open a preview, edit the fixture externally, then attempt Apply. The old preview is rejected. After reanalysis the map and memory show the edited revision. The next approved patch and its checks appear once in history. |
| Learn by building | From a healthy Pricing module, create and connect Fees, predict its indirect callers and verify the new path and unchanged totals. Reset restores the starting exercise. |

The 17-hour release supports a small local TypeScript project and the bundled Checkout exercise. Imported folders support analysis, source navigation and scoped suggestions. Show candidate validation and Apply only when a supported evaluator is available. Checkout supplies that evaluator for the repeatable repair and learning demo. Remote cloning, additional languages and instructor-authored lab packs follow the prototype.

See the [main plan](MAIN_PLAN.md) for acceptance and ownership, the [backend plan](BACKEND_PLAN.md) for the shared data contract and the [benchmark protocol](BENCHMARK_PLAN.md) for how the team will evaluate results.
