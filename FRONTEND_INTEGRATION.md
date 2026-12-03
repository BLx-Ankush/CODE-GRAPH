# Frontend integration guide

This guide is for merging the frontend with the local backend in `backend/`. Every route, field and error below exists in the code and appears in the recorded examples in `backend/examples/`.

## 1. Run the backend

Copy `backend/.env.example` to `backend/.env` and set `AI_API_KEY` (Gemini). Leave it empty to use only the recorded examples.

```
cd backend
npm ci
npm run demo
```

The API listens on http://127.0.0.1:8787.

| Command | What it does |
|---|---|
| `npm run demo` | Starts the API on `127.0.0.1:8787`. Loads the bundled **Shop** sample (project id `shop`) and prints the path of its editable working copy. |
| `npm run verify:demo` | Runs the 14 end-to-end workflow checks against a temporary data directory in recorded mode. It does not touch your demo data. |
| `npm run live:smoke` | Runs one live Gemini pass: ask, create a module, repair, apply. |
| `npm run examples` | Regenerates `backend/examples/*.json` from a recorded run. |

Environment variables: `AI_API_KEY`, `AI_MODEL` (default `gemini-flash-latest`), `AI_FALLBACK_MODEL` (default `gemini-flash-lite-latest`, used when the primary returns 429/5xx), `AI_MODE` (`live` or `recorded`), `PORT`, `DATA_DIR` (default `~/.codegraph-data`). CORS accepts any origin, so a Vite dev server on another port works without a proxy.

## 2. Conventions

- Base URL: `http://127.0.0.1:8787/api/v1`. All requests and responses are JSON.
- **Every mutating or AI request carries the `revision` the user is looking at.** When a response arrives for a revision other than the one on screen, drop it (this includes late AI answers).
- No job polling. `ask`, `options`, `previews` and `feature-suggestions` are synchronous and can take **5–80 s** in live mode. Show a stage indicator, disable the button and use an `AbortController`. Diagnosis, navigation and history never call the model.
- Error envelope: `{ "code": string, "message": string, "revision": string | null, ...extra }`.

| HTTP | `code` | Frontend action |
|---|---|---|
| 400 | `VALIDATION`, `INVALID_SELECTION`, `INVALID_IMPORT`, `EMPTY_PROJECT` | Show `message` beside the control that caused it. |
| 404 | `NOT_FOUND` | Selection no longer exists. Reload the snapshot. |
| 409 | `STALE_REVISION` | Source changed or you were behind. `GET /snapshot`, clear selections, previews and overlays, and tell the user "Source changed, review a fresh preview". `revision` holds the new active revision. |
| 409 | `REQUEST_CONFLICT`, `ALREADY_APPLIED` | An Apply `requestId` was reused with a different payload, or the proposal was already applied. Reload the snapshot. |
| 413 | `LIMIT_EXCEEDED` | Folder exceeds 500 TypeScript/config files or 10 MiB. |
| 422 | `BLOCKED_APPROVAL` | Apply refused (failing checks, digest mismatch, discarded proposal). `blockedReasons[]` may be present. |
| 503 | `PROVIDER_UNAVAILABLE` | Model unreachable and no recorded example matches this revision and selection. Keep the graph and issue views usable and offer a retry. |

## 3. Data you render

Types live in `backend/src/types.ts`. Copy that file into the frontend (`src/api/types.ts`) and keep it in sync.

### Snapshot (`GET /projects/:id/snapshot`)

| Field | Meaning |
|---|---|
| `projectId`, `revision`, `sourceFingerprint`, `publishedAt` | Identity. Show `revision` in the project bar. Graph, diagnostics, checks and history all refer to this one revision. |
| `projectKind` | `sample` (Shop) or `imported`. |
| `nodes[]` | `{ id, kind, label, parentId, span, detail }`. Kinds: `application` → `feature` → `module` → `function` → `statement`. Statements can nest: a statement inside an `if` has that statement as its parent. |
| `edges[]` | `{ fromId, toId, kind: 'calls' \| 'imports', span }`. Arrows point from caller to callee and from importer to imported module. `span` is the call or import site. |
| `flowEdges[]` | Control flow between statement nodes: `next`, `then`, `else`, `body`, `case`, `catch`, `finally`. Use these at statement zoom. |
| `dataFlows[]` | One entry per resolved call site: `bindings[]` (argument → parameter) and `resultBinding` (variable name or `return`). Useful for runtime and learning explanations. |
| `files[]` | `{ path, content }` for every analyzed file. The source pane reads from here, with no extra request. |
| `diagnostics[]` | See below. |
| `buildStatus` | `passed`, `failed` or `partial` (no project errors, but coverage is limited). |
| `checks[]` | `{ id, name, kind: compile \| behavior, scope, nodeIds, status: passed \| failed \| skipped \| pending, detail, expected?, actual?, origin: compiler \| sample-suite \| generated, file? }`. |
| `health` | Map from node id to `{ label, errors, warnings, diagnosticIds, affectedBy }` for every module, feature, `app` and any function involved in an issue. |
| `coverage` | `{ status: complete \| partial, reasons[], notes[] }`. Show `reasons` next to the graph when the status is partial. |
| `capabilities` | `{ analyze, navigate, explore, suggest, preview, apply, reset, createModule }`. Hide or disable actions that are `false`. |
| `ai` | `{ mode, liveConfigured, recordedAvailable }`. |

**ID formats** (stable across revisions for unchanged symbols): `app`, `feature:<name>`, `module:<path>`, `fn:<path>#<name>` (methods use `Class.method`), `stmt:<path>#<fn>/<index path>`.

**Spans** are project-relative, with one-based **inclusive** lines (`startLine`, `endLine`). Optional `startColumn`/`endColumn` are one-based.

### Diagnostic

```ts
{ id, category: 'code'|'dependency'|'build', severity: 'error'|'warning', rule, message,
  moduleId|null, nodeId|null, span|null, evidence: [{ check, code, message }],
  causeStatus: 'confirmed'|'suspected'|'unknown', coverageLimit: boolean,
  affectedNodeIds: string[], impactPaths: [{ affectedNodeId, edges: [{fromId,toId,kind}] }] }
```

- `nodeId` is the narrowest statement or function containing the finding. Highlight it on the canvas and highlight `span` in the source pane.
- `evidence[]` can list several checks for one finding (for example `tsc TS2304` plus `reference-check`). Display it as "Source: tsc + reference check".
- `span === null` means no source location, typically a `build` finding at project level. Open its `evidence[].message` as check output.
- `coverageLimit: true` covers missing external packages and @types. Show these under coverage, not as module errors. They are never counted in `health.errors`.
- `rule: 'behavior-check-failed'` comes from a failing behavior check and has `causeStatus: 'suspected'`.
- **Show affected callers**: highlight `affectedNodeIds`. Each `impactPaths[i].edges` is an ordered list of real graph edges, from the affected node to the faulty symbol.

### Health labels

The map below is the whole contract. Always render the text label; color alone isn't enough.

| `health[id].label` | Color | Meaning |
|---|---|---|
| `Error` | red | The node has its own errors. Show "N errors · M warnings" from `errors` and `warnings`. |
| `Potentially affected` | amber | It reaches a faulty symbol through calls or imports. `affectedBy` lists the diagnostic ids. It adds no error count. |
| `Checks passed` | green | Behavior checks covering this module ran and passed in this revision. |
| `Checks unavailable` | gray | Checks exist but were skipped (for example, a dependency doesn't compile). |
| `Unchecked` | gray | No behavior check covers it. This is normal for imported projects before any Builder change. |
| `Checking` | blue | Reserved (`pending` checks). |
| `Build failed` | red, `app` only | Project bar badge. Clicking it opens the failed `check:compile` and any `category: 'build'` diagnostics. |

Feature and `app` counts already count each diagnostic id once. Use `health['app']` for the project bar and `health[featureId]` for feature groups.

## 4. Screens and the calls behind them

### Entry screen

**Try Shop**: `GET /projects/shop/snapshot`.

**Open a TypeScript project**: read the folder in the browser and post its files.

```ts
// <input type="file" webkitdirectory multiple onChange={...}>
const SKIP = /(^|\/)(node_modules|dist|build|\.git|coverage|brain)\//;
const KEEP = /\.(ts|tsx|mts|cts)$|(^|\/)(tsconfig[^/]*|package|codegraph)\.json$/;
async function readFolder(list: FileList) {
  const files = [];
  for (const f of Array.from(list)) {
    const p = (f as any).webkitRelativePath as string;   // "my-app/src/a.ts"
    if (SKIP.test(p) || !KEEP.test(p)) continue;
    files.push({ path: p, content: await f.text() });
  }
  return files;
}
const snapshot = await post('/projects/import', { displayName: rootName, files, stripRootFolder: true }); // 201
```

`stripRootFolder: true` removes the selected folder's name from every path. The backend also filters on its own and rejects absolute paths, escaping paths and duplicates. Skipped counts appear in `coverage.notes`. Store `snapshot.projectId`; the backend never writes to the user's folder.

**Refresh from folder** (imported projects): ask the user to reselect the folder, then call `POST /projects/:id/refresh` with `{ revision, files, stripRootFolder: true }`. The response is `{ changed, snapshot }`. When `changed` is false, the inputs were identical and the revision stays the same.

**Shop external edits**: the user can edit the Shop working copy (path in `GET /health` → `sample.workingCopyPath`). Poll `GET /projects/shop/status` every few seconds. When `workingCopyChanged` is true, show a "Source changed · Refresh" banner and call `POST /projects/shop/refresh` with `{ revision }`.

### Architecture flow (no model calls)

- **Overview**: draw `feature` nodes as groups and their `module` nodes inside them. Draw module→module `imports` edges, or aggregate `calls` edges by `moduleOf(fromId)` → `moduleOf(toId)`. Badges come from `health[moduleId]`.
- **Click a module**: center and zoom, show children with `kind === 'function'` and the `calls` edges among them plus edges to neighbor modules. Open the issue list filtered by `diagnostic.moduleId === moduleId`. Set the breadcrumb to `app label › module label`.
- **Function zoom**: show statement children (`parentId` chain) and the `flowEdges` between them. The `if` branches appear as `then` and `else` edges.
- **Click an issue**: select `nodeId` on the canvas, open `span.path` from `snapshot.files`, scroll to `span.startLine` and highlight through `endLine`. Show `message`, `evidence`, the path and lines, and a **Compare fixes** button.
- **Source → graph**: for a clicked line `L` in `path`, select the node with the smallest span where `span.path === path && startLine <= L <= endLine` (prefer statement, then function, then module).
- **Project context**: `GET /projects/:id/history?revision=<rev>` returns `{ revision, path: 'brain/history.md', markdown, requirements[], entries[] }`. Render the Markdown. It always matches the revision you request.
- **Add requirement**: `POST /projects/:id/requirements` with `{ revision, text, kind: 'requirement' | 'decision' }`. It returns a new snapshot with a new revision; Builder and Explorer receive these as constraints.

### AI Explorer

`POST /projects/:id/ask` with `{ revision, nodeId, question }` returns:

```ts
{ revision, nodeId, question, answer, citations: [{ nodeId, label, kind, span, reason }],
  droppedCitations: string[], missingEvidence: string[], origin: 'live'|'recorded',
  recordedQuestion?, fallbackReason? }
```

Make each citation a link that selects `nodeId` and opens `span`. Show `missingEvidence` when it isn't empty. When `origin === 'recorded'`, show a **Recorded example** badge with `recordedQuestion`.

Optional: `POST /projects/:id/feature-suggestions` with `{ revision }` returns `{ features: [{ name, description, moduleIds }], origin, note }`. These are labels only; they never change counts.

### AI Builder: repair (Developer Mode)

1. **Compare fixes**: `POST /projects/:id/options` with `{ revision, moduleId, intent: 'repair', issueId, brief }` returns `{ revision, origin, options: BuilderOption[] }`, with exactly 2 options for a repair.
2. **Option card**: shows `summary`, `rationale`, `tradeoff`, `affectedPaths`, `suggestedChecks` and the counts of `graphChanges`.
3. **Overlay**: draw `graphChanges.nodes` and `graphChanges.edges` over the current graph. Ids starting with `new:` are proposal-local nodes (`new:src/auth/session.ts`, `new:src/auth/session.ts#verifySession`). The `change` value is `added` (green), `modified` (amber outline), `removed` or `existing` (context only). Discarding restores the base view, which is local state only.
4. **Choose**: `POST /projects/:id/previews` with `{ revision, optionId }`. The backend generates the code, compiles it in a disposable copy, runs baseline and generated checks in a sandbox, then re-analyzes the candidate. The response is a `Preview`:

| Field | Render as |
|---|---|
| `files[]` (`path`, `status`, `patch`) and `diff` | Diff viewer (unified diff per file). |
| `tests[]` | The generated check files, read-only. |
| `checks[]` | Check list with status, `detail`, and `expected`/`actual` when present. |
| `actualGraphChanges` | The measured overlay. Prefer it over the proposed overlay after preview. Uses real ids. |
| `discrepancies[]` | Warnings when the generated code differs from the plan. The user should review the diff. |
| `activity[]` | `{ stage, status: planned \| completed \| failed, summary, fileRef?, checkRef? }`: the public Builder activity list (context → plan → generate → validate → correct → analyze → approve → integrate). |
| `canApply`, `blockedReasons[]` | Enable **Apply** only when `canApply` is true. Otherwise list the reasons. |
| `candidateDiagnostics[]` | Findings in the candidate. |
| `origin` | Show the **Recorded example** badge when `recorded`. |

5. **Apply**: `POST /projects/:id/apply` with `{ revision, proposalId, candidateDigest, requestId }`. Generate `requestId` with `crypto.randomUUID()` once per click and reuse it on retry. The response is `{ committedRevision, proposalId, receipt, replayed, activity, snapshot }`. Replace the whole snapshot. The issue clears and the graph gains the new nodes. A retry with the same `requestId` returns the same result with `replayed: true` and never writes history twice.
6. **Discard**: `DELETE /projects/:id/proposals/:proposalId`. Reload a preview with `GET /projects/:id/proposals/:proposalId`.

### Learning Studio: create a connected module

1. Select a healthy module and call `POST /options` with `{ revision, moduleId, intent: 'create-module', brief }`. The brief covers the new module's job, its inputs and outputs, and where it connects.
2. `POST /previews` returns `prediction: { question, candidateModuleIds }`. Before showing the measured overlay, ask the student to pick modules.
3. `POST /projects/:id/predictions` with `{ proposalId, predictedModuleIds }` returns `{ actualModuleIds, correct, missed, extra, score, paths: [{ moduleId, label, edges }] }`. Animate `paths[].edges` to show how each caller reaches the new module.
4. Apply as above, then let the student trace the new path on the real graph (for example Cart → Authentication → otp).
5. `POST /projects/shop/reset` with `{ revision, baseline: 'healthy' }` restores the exercise with a fresh revision (Shop only; `capabilities.reset`).

Developer and Learning modes are frontend state only. Switching modes keeps `projectId`, `revision` and the selected node. Learning Mode shows `activity[]` and the prediction step more prominently.

## 5. Other routes

| Method and route | Returns |
|---|---|
| `GET /health` (no `/api/v1` prefix) | Service status, compiler version, Shop revision and working-copy path, AI mode/model. |
| `GET /projects` | `{ projects: [{ projectId, displayName, projectKind, createdAt, activeRevision }] }`. |
| `GET /projects/:id/status` | `{ revision, sourceFingerprint, workingCopyChanged, projectKind }`. |

## 6. Recorded examples for building before connecting

`backend/examples/<name>.json` files contain `{ request, status, response }`. Put a data source interface in front of `fetch` so screens can run on these files first.

| File | Use it for |
|---|---|
| `snapshot-shop-healthy`, `reset` | Healthy map, all modules `Checks passed`. |
| `refresh-shop-broken` (`.response.snapshot`) | Authentication `Error`, Cart/Payment/User Profile `Potentially affected`, Products `Checks passed`, `Build failed`, impact paths. |
| `history-shop-healthy`, `history-shop-broken` | Project context panel. |
| `import-partial-coverage-with-error` | Imported project with partial coverage (missing `chalk`) and an unresolved reference. |
| `ask-cited-answer`, `ask-affected-module` | Explorer answers with citations. |
| `options-repair-two-architectures`, `options-create-module` | Option cards and overlays. |
| `preview-passing-repair`, `preview-passing-create-module`, `preview-failing-blocked` | Diff, checks (the failing one has `expected: 95`, `actual: 94`), activity, `canApply`. |
| `prediction-result` | Student prediction feedback. |
| `apply-repair`, `apply-create-module`, `apply-replayed-same-request` | Post-apply snapshots. |
| `error-*` | 400, 409, 422 and 503 envelopes. |

## 7. Three-minute demo against this API

1. **Import an unseen folder** (`POST /import`). Show its modules and a real edge. Edit a file to call a missing function, reselect the folder (`POST /refresh`), click the red module, then the issue, then the source line. Fix it, reselect, and watch the finding clear.
2. **Open Shop** (healthy). Edit `src/auth/auth.ts` in the working copy (for example, delete `verifySession`) and click Refresh. Authentication turns red, Cart, Payment and User Profile turn amber, Products stays green. Click **Show affected callers**.
3. **Compare fixes**: choose between the local helper and the new Session module, inspect the overlay, preview, review the diff and checks, then Apply. The graph gains `session`, the error clears and history records the decision.
4. **Learning**: Reset, select Authentication, then Create connected module ("Add email-based two-factor authentication…"). Predict, preview, Apply, and trace the new path.

## 8. Limits to show honestly

- TypeScript only. Imported projects are analyzed statically; their scripts and tests are never executed. Behavior checks run only for the Shop baseline suite and for Builder-generated checks, inside a Node permission sandbox: reads limited to the candidate copy, no file writes or child processes, 15 s timeout, no AI credentials in the environment.
- Apply writes to the app-managed copy, never to the user's original folder. Users can copy the diff from the preview.
- Live AI quality and latency depend on Gemini. Every AI response carries `origin`, and recorded material is only used for the exact source fingerprint and selection it was recorded for.
