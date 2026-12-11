<p align="center">
  <img src="docs/images/banner.png" alt="CodeGraph: see the architecture of a TypeScript project and follow every issue to its line" width="100%">
</p>

<h1 align="center">CodeGraph</h1>

<p align="center">
  <strong>A visual, AI-native workspace for understanding, repairing and extending TypeScript codebases.</strong>
</p>

<p align="center">
  The TypeScript compiler computes the architecture map, and every finding is pinned to its source line.<br>
  An AI change is applied only after the type check and the behavior checks pass, and only when you approve it.
</p>

<p align="center">
  <a href="#the-analysis-engine"><img src="https://img.shields.io/badge/analysis-TypeScript%206%20compiler%20API-3178C6?style=flat-square&logo=typescript&logoColor=white" alt="Analysis: TypeScript 6 compiler API"></a>
  <a href="#architecture"><img src="https://img.shields.io/badge/UI-React%2019%20%C2%B7%20React%20Flow%2013-61DAFB?style=flat-square&logo=react&logoColor=black" alt="UI: React 19 and React Flow 13"></a>
  <a href="#architecture"><img src="https://img.shields.io/badge/API-Fastify%205-000000?style=flat-square&logo=fastify&logoColor=white" alt="API: Fastify 5"></a>
  <a href="#quick-start"><img src="https://img.shields.io/badge/node-%E2%89%A5%2022.6-5FA04E?style=flat-square&logo=nodedotjs&logoColor=white" alt="Node 22.6 or newer"></a>
  <a href="#ai-that-has-to-prove-itself"><img src="https://img.shields.io/badge/AI-Gemini%2C%20optional-8E75B2?style=flat-square&logo=googlegemini&logoColor=white" alt="AI: Gemini, optional"></a>
  <a href="#verification"><img src="https://img.shields.io/badge/automated%20checks-79%20passing-2EA043?style=flat-square" alt="79 automated checks passing"></a>
  <a href="LICENSE"><img src="https://img.shields.io/badge/license-MIT-blue?style=flat-square" alt="MIT License"></a>
  <a href="#team"><img src="https://img.shields.io/badge/team-The%20Honoured%20Ones%20%C2%B7%20QQ--60-E15C65?style=flat-square" alt="Team The Honoured Ones"></a>
</p>

<p align="center">
  <a href="#see-it-work">See it work</a> ·
  <a href="#how-it-works">How it works</a> ·
  <a href="#quick-start">Quick start</a> ·
  <a href="#deploy-on-vercel">Deploy on Vercel</a> ·
  <a href="#evaluate-it-in-five-minutes">Evaluate it in five minutes</a> ·
  <a href="#verification">Verification</a> ·
  <a href="#api">API</a> ·
  <a href="#known-limitations">Limitations</a>
</p>

---

## At a glance

| | |
|---|---|
| **Input** | A folder on your machine with source code in any of 22 recognized languages. TypeScript, JavaScript, Python (including Jupyter notebooks), Java, COBOL, JCL, CICS BMS maps and SQL scripts are mapped today. TypeScript uses the folder's `package.json` and `tsconfig` files, Python its `requirements*.txt`, `pyproject.toml` and `.python-version`, Java its `pom.xml` or Gradle files, and CICS programs their `*.csd` resource definitions. Spring Boot `application*.properties`/`.yml`, `docker-compose.yml`, Prisma schemas and MyBatis mapper XML are read as configuration. Secret values in any file are masked before they are stored. Files in other languages (Go, C#, PL/I and others) are imported and listed per language, and the coverage notes say they are not on the map yet. Up to 5,000 files or 50 MiB. |
| **Output** | An interactive map at five levels (application → feature → module → function → statement). It shows compiler findings on the components they belong to, impact paths to the callers, behavior-check results and a project memory file, all from one analyzed revision. |
| **AI** | Gemini through a schema-validated adapter. **Explorer** answers questions about a component and cites source lines. **Builder** repairs an issue or creates a connected module. **Learning mode** asks you to predict a change's reach before showing it. |
| **Safety** | Builder candidates are type-checked and run against behavior checks in a Node permission sandbox before they can be applied. CodeGraph never writes to your folder; it works on a managed copy. |
| **Runs** | Locally: a Fastify API on `127.0.0.1:8787` and a Vite app on `localhost:5173`. Diagnosis, navigation, checks and the recorded AI examples need no API key. |
| **Built by** | **The Honoured Ones** (team number QQ-60) in a 17-hour hackathon build window, 3 to 4 December 2026: one backend developer and one frontend developer. |

## Why CodeGraph

Opening an unfamiliar codebase usually means reading files until a picture of its structure forms in your head. Compiler output is a flat list of `file:line` messages; it does not say which feature is broken or what depends on it. AI assistants now write the fixes, but they change code without showing what the change does to the architecture, and proving the change correct is left to you.

CodeGraph makes the architecture the interface:

- **Structure you can see.** The TypeScript compiler API builds the graph for every revision, so the map always matches the code.
- **Problems with their evidence.** A `?` on a component answers six questions: what is intended, what happens instead, why it is a problem, where, what else is affected and what evidence supports the finding.
- **AI that has to prove itself.** Builder draws the proposed architecture before any code is written. It then type-checks the candidate and runs the project's existing behavior checks plus new ones in a sandbox. A failing candidate cannot be applied.
- **Learning by prediction.** In Learning mode you predict which modules a new module will reach, then compare your answer with the measured graph.

## See it work

These are screenshots of the real app on the bundled **Shop** sample, a small store with Authentication, Products, Cart, Payment and User Profile modules. The AI responses come from the recorded examples shipped with the backend and carry a **Recorded example** label in the UI. With an API key, the same flow calls Gemini live. [`frontend/e2e/readme-shots.mjs`](frontend/e2e/readme-shots.mjs) regenerates every image.

### 1. The map is the home screen

<img src="docs/images/workspace.png" alt="Shop at revision r3 with Build failed: Identity has a red question mark, Checkout a dashed amber one, Catalog is green; the terminal lists the real requests" width="100%">

`verifySession` was deleted from Shop's working copy, and **Run analysis** published revision r3. Identity carries a red `?` because one of its modules has a finding. Checkout carries a dashed amber `?` because its modules call into the broken code, and Catalog stays green. The terminal shows only requests the client actually sent, with their real results (`build failed · 1 finding · 2/7 checks passed`).

### 2. Every `?` explains itself

<p align="center"><img src="docs/images/conflict-popover.png" alt="Conflict popover for the Identity feature listing intended behavior, the TS2304 error at src/auth/auth.ts:46, skipped checks, three affected modules and actions" width="68%"></p>

The intended behavior is quoted from a named source, here the responsibility declared in `codegraph.json`. The observed problem cites the compiler code (`TS2304`) and CodeGraph's reference check. Below them the popover lists the skipped behavior checks and the three modules that reach the broken code, each with the calls that lead there. From here you can inspect the source, trace the conflict, investigate the root cause or ask AI to explain or fix it.

### 3. From the architecture to the exact line

<img src="docs/images/statement-source.png" alt="Statement level of requireUser with the source viewer open at src/auth/auth.ts line 46 and the statement inspector showing intended and observed behavior" width="100%">

Double-click drills from feature to module to function to statement. Selecting the flagged statement opens `src/auth/auth.ts` at line 46 with the unresolved name underlined. The inspector shows the declared signature as intended behavior, the compiler message as observed behavior, and why no dependency edge exists.

### 4. Fix with AI, architecture first

<img src="docs/images/builder-options.png" alt="Builder offers two repairs; the chosen one, a new session module, is drawn on the canvas as a dashed proposed node before code is generated" width="100%">

Builder proposes two architectures for the same repair: a local helper inside Authentication, or a new Session module. Each card states its rationale, trade-off and files. The chosen option is drawn on the map as **Proposed · predicted, not generated**, before any code exists.

### 5. Nothing lands unverified

<img src="docs/images/candidate-review.png" alt="Candidate review: validation passed with 14 checks, newly generated session module and functions, modified modules, new dependencies, Accept and integrate" width="100%">

The generated candidate is type-checked with TypeScript 6.0.3 and run against the sample's existing behavior checks plus the checks Builder wrote: 14 of 14 passed. The new and modified components and the new dependencies come from analyzing the candidate itself, not from the model's description. The timeline records each observed step, including the candidate's digest.

### 6. Integrated, re-analyzed, remembered

<img src="docs/images/integrated.png" alt="After integration: build passed, the Identity feature now contains User Profile, Authentication and the new session module, with notices Issue cleared and Integrated" width="100%">

**Accept and integrate** writes exactly the tested candidate to the managed copy, re-analyzes it and publishes the next revision. The `?` is gone, the session module is on the map, and the decision is recorded in the project memory, `brain/history.md`.

### 7. Learning mode: predict first, then measure

<table>
  <tr>
    <td width="50%"><img src="docs/images/learning-predict.png" alt="Before applying a two-factor login change, the student marks which modules will reach the new modules"></td>
    <td width="50%"><img src="docs/images/learning-result.png" alt="The prediction scores 50 percent: Cart and Payment correct, Authentication and User Profile missed, measured paths traced on the canvas"></td>
  </tr>
</table>

The student asked Builder to "add email-based two-factor authentication without breaking the existing login". Before the measured graph is shown, they predict which existing modules will reach the new `email` and `otp` modules. The score compares the prediction with the paths measured in the candidate's graph (here 50%), and the canvas traces each path.

### 8. Any project, including this one

<img src="docs/images/self-analysis.png" alt="CodeGraph's own backend imported as a project: 6 features, 24 modules, build passed, analysis complete with 0 findings" width="100%">

Here CodeGraph's own backend (`backend/src` with its `package.json` and `tsconfig.json`) was imported through the folder picker. Its 26 files became 24 modules in 6 features, 143 functions, 1,489 statements, 79 import edges and 349 call edges, with 0 errors. npm installed its 7 declared packages, 58 with their dependencies, without being asked. The first import took 10.0 s including that install; with the packages cached it took 1.9 s.

## What's inside

| Capability | What it does | Code |
|---|---|---|
| Compiler-derived graph | Five levels with resolved `calls` and `imports` edges, control flow between statements (`next`, `then`, `else`, `body`, `case`, `catch`, `finally`) and data flows. Features come from `codegraph.json` or from folders. | [`backend/src/analysis/analyze.ts`](backend/src/analysis/analyze.ts) |
| Findings and impact | Compiler diagnostics plus a reference check, merged per source occurrence. Impact paths follow real call and import edges back to the callers. Health labels per component. | [`analysis/impact.ts`](backend/src/analysis/impact.ts) |
| Honest coverage | A missing npm package becomes a coverage note with its reason, not a conflict. A missing local import becomes a dependency finding on the module that imports it, and a failure without a location stays at project level. | [`analyze.ts`](backend/src/analysis/analyze.ts), [`project/deps.ts`](backend/src/project/deps.ts) |
| JavaScript and HTTP routes | `.js` and `.jsx` modules are mapped. Hono, Express, Fastify and Koa handlers become functions named after their route, such as `GET /cases/:id`. | [`analyze.ts`](backend/src/analysis/analyze.ts), [`project/paths.ts`](backend/src/project/paths.ts) |
| Frameworks, data and security | Routes with their full mounted path (Spring MVC/WebFlux, JAX-RS, Flask, FastAPI, Django and DRF, Express, Koa, Hono, NestJS, Next.js). Tables from JPA, Spring Data, MyBatis, JDBC, SQLAlchemy, SQLModel, Django, Prisma, TypeORM, Mongoose, Sequelize, Drizzle and SQL strings; databases from Spring profiles, compose services, Prisma and Django settings. Kafka, RabbitMQ, JMS, SQS, Celery and BullMQ endpoints, caches, data files and model checkpoints, pretrained models, LLM and tracking services. Access rules on each route from Spring Security, method security, FastAPI dependencies, login/JWT decorators, DRF permissions, NestJS guards and Express middleware. | [`java/spring.ts`](backend/src/analysis/java/spring.ts), [`python/frameworks.ts`](backend/src/analysis/python/frameworks.ts), [`ts-frameworks.ts`](backend/src/analysis/ts-frameworks.ts), [`frameworks/config.ts`](backend/src/analysis/frameworks/config.ts) |
| Connections between languages | HTTP calls (RestTemplate, WebClient, Feign, requests/httpx, fetch, axios, superagent and the project's own wrappers) matched to the routes of every language, programs started with `ProcessBuilder`, `subprocess` or `child_process` matched to their script, and tables, topics, queues and files two languages share. Each link lists both ends, the rule and its evidence, and the Explorer can explain it. | [`frameworks/links.ts`](backend/src/analysis/frameworks/links.ts) |
| npm packages | The packages a project declares are installed before analysis, without install scripts, into a cache shared by projects and candidates. | [`project/deps.ts`](backend/src/project/deps.ts) |
| Revisions and memory | Each analysis publishes revision `rN` atomically together with `brain/history.md`. The UI drops any answer for a revision you are no longer viewing. | [`project/projects.ts`](backend/src/project/projects.ts), [`history.ts`](backend/src/history.ts) |
| Explorer | Answers a question about the selected component, with citations into the same revision. | [`explorer.ts`](backend/src/explorer.ts), [`ai/context.ts`](backend/src/ai/context.ts) |
| Builder | Options, candidate generation, validation, up to two correction rounds and Apply. | [`builder/builder.ts`](backend/src/builder/builder.ts) |
| Learning mode | Hides the measured graph until you submit a prediction, then scores it against the measured paths. | [`builder.ts`](backend/src/builder/builder.ts) (`predict`), [`BuildActivityPanel.tsx`](frontend/src/components/workspace/BuildActivityPanel.tsx) |
| Sandboxed checks | Each check file runs in its own Node process under the permission model, with no secrets in its environment and a 15 s timeout. | [`checks/runner.ts`](backend/src/checks/runner.ts) |
| AI provider | zod schemas sent to Gemini as response schemas, semantic validation, retries, a fallback model and labeled recordings. | [`ai/provider.ts`](backend/src/ai/provider.ts), [`ai/gemini.ts`](backend/src/ai/gemini.ts) |
| Workspace UI | React Flow canvas with Dagre layout per connected group. Dragged positions are saved per project and view, and large levels reveal components in batches. Also: Architecture, Dependencies and Impact edge modes, a source viewer, and a terminal with Problems, Output and Tests tabs. | [`frontend/src/components/workspace`](frontend/src/components/workspace), [`frontend/src/graph`](frontend/src/graph) |
| Example mode | The UI replays the backend's 25 recorded API responses with no backend running, labeled **Example data**. | [`frontend/src/api/examples.ts`](frontend/src/api/examples.ts), [`backend/examples`](backend/examples) |
| Project management | Import, re-analyze from the folder, reset the sample, export the graph as PNG, and remove imported projects from the entry screen. | [`EntryScreen.tsx`](frontend/src/components/EntryScreen.tsx), [`ProjectHeader.tsx`](frontend/src/components/workspace/ProjectHeader.tsx) |

## How it works

```mermaid
flowchart TB
    subgraph IMPORT["1 · Import"]
        direction LR
        F["Your folder<br/>TS, JS, package.json, tsconfig"] -->|"read in the browser,<br/>never written"| I["Import filter<br/>5,000 files, 50 MiB,<br/>secrets and bundles skipped"]
        I --> C["Managed copy<br/>DATA_DIR/projects/ID/working"]
    end
    subgraph ANALYZE["2 · Analyze: every revision and every AI candidate"]
        direction LR
        D["npm install<br/>registry only, no scripts,<br/>shared cache"] --> A["TypeScript compiler API<br/>nodes, edges, flow,<br/>diagnostics, impact"]
        A --> K["Behavior checks<br/>permission sandbox"]
    end
    subgraph WORK["3 · Work on the map"]
        direction LR
        R[("Revision rN<br/>snapshot + brain/history.md")] --> W["Workspace<br/>map, source, terminal, AI"]
        W -->|"Fix with AI or<br/>create a module"| B["Builder<br/>options, then a candidate"]
        B -.->|"you approve a<br/>passing candidate"| R
    end
    IMPORT --> ANALYZE
    ANALYZE --> WORK
    WORK -.->|"Builder's candidate copy<br/>goes through the same pipeline"| ANALYZE
```

### The analysis engine

- **No disk access during analysis.** A custom compiler host serves the imported files from memory. Installed packages are mounted virtually at `<package dir>/node_modules`, and their parsed declaration files are cached across analyses.
- **The project's own configuration.** CodeGraph reads the root `tsconfig.json`. Its `include` and `exclude` lists are ignored, because every submitted file is analyzed. Without a `tsconfig.json`, it uses `strict`, ES2022, ESNext modules and Bundler resolution. `allowJs` is on, and JavaScript is type-checked only when the project sets `checkJs`.
- **Stable ids.** Every node has an id that the UI, the AI context, the impact paths and saved positions all share: `feature:Identity`, `module:src/auth/auth.ts`, `fn:src/auth/auth.ts#requireUser`, `stmt:src/auth/auth.ts#requireUser/0`. Route handlers keep their route text, for example `fn:src/index.ts#GET /cases`.
- **Findings with evidence.** Each diagnostic carries its rule, severity, exact span, cause status (`confirmed`, `suspected` or `unknown`), its evidence (for example `tsc TS2304` plus `reference-check`) and the impact paths to everything that reaches it.
- **Health you can read without color.** Modules are labeled **Error**, **Potentially affected**, **Checking**, **Checks passed**, **Checks unavailable** or **Unchecked**. The application shows **Build failed** when the type check fails.

### Conflict markers

A filled red `?` marks a finding in the component itself, and a red ring marks one inside a child. A dashed amber `?` marks a component that reaches a finding through calls or imports. With several findings, the marker widens to show the count.

| State | Meaning |
|---|---|
| Detected here | A finding sits in this component itself. |
| Inside | A child component holds the finding. Follow the markers inward. |
| Potentially affected | Reaches a finding through resolved calls or imports. |
| Suspected cause | The evidence shows the symptom but has not established the cause. |
| Test failed | A behavior check covering this component failed. |
| Unchecked | No behavior check covers it. No finding does not mean proven correct. |

The red icon at the bottom left of the canvas opens this legend with the real count for each state at the current level, and each state works as a focus filter.

### AI that has to prove itself

```mermaid
sequenceDiagram
    actor U as You
    participant W as Workspace
    participant B as Builder
    participant M as Gemini
    participant S as Sandbox
    U->>W: Fix with AI on a ?
    W->>B: POST /options (revision, module, issue)
    B->>M: scoped context: module, neighbors, issue, requirements
    M-->>B: two options as schema-checked JSON
    B-->>W: options with proposed graph changes
    U->>W: Generate and validate
    W->>B: POST /previews (revision, option)
    B->>M: generate edits and new behavior checks
    B->>S: type check, existing checks, new checks on a copy
    S-->>B: observed results
    B-->>W: diff, measured graph changes, checks, canApply, digest
    U->>W: Accept and integrate
    W->>B: POST /apply (revision, proposal, digest, requestId)
    B->>B: same revision? same digest? working copy unchanged?
    B-->>W: new revision, receipt, re-analyzed snapshot
```

A model response has to pass these gates before anything reaches your code:

1. **Shape.** Each AI call sends a zod schema to Gemini as its response schema and parses the answer with the same schema. Invalid output is sent back once with the list of problems.
2. **Meaning.** Edits must target existing TypeScript sources or declare a new file, must stay out of reserved folders, and new graph nodes must use the `new:` prefix. Generated tests must import the project's own modules.
3. **Compiles.** The candidate may not introduce a compile error the base revision did not have.
4. **Behaves.** Every behavior check must pass, existing and generated alike. At least one generated check must have run, and no check file may be skipped because of compile errors.
5. **Corrects itself, visibly.** When validation fails in live mode, the observed failures go back to the model for up to two correction rounds, and each round appears in the timeline.
6. **Shows what it measured.** The proposed graph changes are compared with the candidate's measured graph, and any discrepancy is listed.
7. **Applies only what was tested.** Apply requires the candidate's sha256 digest, the same base revision, an unchanged working copy and your click. It writes a recovery record first, so a crash mid-apply is completed at the next start. A retried request with the same `requestId` returns the original receipt.

When the provider is unavailable, CodeGraph uses a recorded response only if it was recorded for the same source fingerprint, operation and selection, and labels it **Recorded example**. Otherwise the request returns `PROVIDER_UNAVAILABLE`, and diagnosis and navigation keep working.

<details>
<summary><strong>Sandboxed behavior checks: what a check can and cannot do</strong></summary>

<br>

Each check file is compiled to CommonJS and run as `node --experimental-permission --allow-fs-read=<candidate> --allow-fs-read=<installed packages>` with a 15 s timeout. The verification step *Behavior checks run sandboxed* runs a probe check through the real runner and asserts that:

| Attempt from inside a check | Result |
|---|---|
| Import and run the candidate's code | allowed |
| Write any file | `ERR_ACCESS_DENIED` |
| Read a file outside the candidate and its packages | `ERR_ACCESS_DENIED` |
| Start a child process | `ERR_ACCESS_DENIED` |
| Read the service's secrets (`AI_API_KEY`, `GEMINI_API_KEY`, others) | not present: the environment holds only `PATH`, `NODE_ENV` and the variables Windows requires |

Network access is **not** restricted: Node 22's permission model does not cover it. See [Known limitations](#known-limitations).

</details>

<details>
<summary><strong>Revisions, staleness and crash safety</strong></summary>

<br>

- Every analysis publishes `rN` into `revisions/rN.staging` and renames it into place, so a half-written revision is never active.
- Every mutating or AI request carries the revision the user is looking at. A mismatch returns `409 STALE_REVISION` with the active revision, and the UI reloads and drops late answers, including AI answers.
- Before options, previews and Apply, the working copy's fingerprint (sha256 over paths and contents, with line endings normalized) is compared with the revision. An outside edit publishes an observed-edit revision and rejects the stale action.
- Apply writes `recovery.json` before touching files, verifies that the written files match the tested candidate's fingerprint, and records a receipt. A restart completes an interrupted Apply.
- `brain/history.md` is regenerated with each revision. It holds the revision and fingerprint, features and modules with their public interfaces, requirements and decisions, open issues with their evidence, and the change history.

</details>

<details>
<summary><strong>What an imported folder becomes</strong></summary>

<br>

- TypeScript files (`.ts`, `.tsx`, `.mts`, `.cts`) are type-checked and mapped. JavaScript files (`.js`, `.jsx`, `.mjs`, `.cjs`) are mapped as modules with their functions, imports and calls, and type-checked only when the project sets `checkJs`. Minified files, scripts in `public/`, `static/` or `vendor/`, and scripts over 512 KB are left out as bundles or static assets. A folder still needs at least one TypeScript file.
- HTTP route handlers (`app.get('/cases/:id', async (c) => …)` in Hono, Express, Fastify or Koa, plus `use`, `onError` and `notFound`) become functions named after their route, so an API's endpoints and the services they call are visible.
- Tests and build or tool configs (`*.config.js|ts`) are compiled but not shown as modules; the snapshot's notes name them. Images, HTML, SQL and docs are not part of the map.
- `node_modules`, `dist`, `build`, `out`, `.git`, `coverage`, `brain` and framework caches (`.next`, `.turbo`, `.wrangler`, `.vercel`, `.netlify`, `.svelte-kit`) are skipped, and so are secret-like files such as `.env`.

</details>

<details>
<summary><strong>npm packages of imported projects</strong></summary>

<br>

The browser uploads a folder without `node_modules`. Without its packages, every use of zod, Hono, React, or Workers and Node globals would type-check as an error the real project does not have, and behavior checks could not load packages. So before the analysis, the backend installs the packages that the folder's `package.json` files declare.

- Only `package.json` files that own TypeScript sources are installed, and only registry packages: no `file:`, `link:`, `workspace:`, git or URL specs, and none of the project's own package names.
- The install runs `npm install --ignore-scripts --omit=optional`, so no package code runs during it. The lockfile and `.npmrc` are not uploaded, so versions follow the semver ranges and private registries cannot be reached.
- Installs are cached in `<DATA_DIR>/deps/<hash>`, keyed by the dependency list and shared by projects, re-analyses and Builder candidates. A package the registry refuses (a private scope or a typo) is left out and the rest still installs. A failed install is retried after 10 minutes; meanwhile the analysis runs without the packages, and the snapshot says so.
- The analysis mounts the packages at `<dir>/node_modules`. Behavior checks link them into their sandbox, where they are readable.
- Snapshots carry a `dependencies` summary (status and package counts). A revision analyzed before this feature existed shows **Re-analyze with packages**, which calls `POST /refresh` without files to re-analyze the managed copy.

| Variable | Default | |
|---|---|---|
| `DEPS_INSTALL` | on | `off` analyzes without installing packages. |
| `DEPS_DIR` | `<DATA_DIR>/deps` | Install cache. |
| `DEPS_TIMEOUT_MS` | 240000 | Per install. |

</details>

<details>
<summary><strong>Removing an imported project</strong></summary>

<br>

The entry screen lists every project on the service. Imported projects have a remove button that asks for confirmation in place. `DELETE /api/v1/projects/:id` returns 204 and deletes what CodeGraph keeps for the project in `<DATA_DIR>/projects/<id>`: the managed copy, revisions, AI options and proposals, receipts and generated checks.

- The folder the project was imported from is never touched. The shared package cache in `<DATA_DIR>/deps` stays, because other projects use it.
- The bundled Shop sample returns 409 `SAMPLE_PROJECT`; use **Reset exercise** instead. An unknown id returns 404.
- The data folder is first moved to `<DATA_DIR>/tmp` in a single rename, so a half-deleted project never loads after a restart, and leftovers are cleared at startup. If a program holds a file in the folder, the request returns 409 `PROJECT_BUSY` and the project stays as it was.

</details>

## Architecture

```mermaid
flowchart TB
    subgraph Browser["Browser: React 19, Vite 8"]
        UI["Workspace<br/>React Flow canvas, source viewer,<br/>terminal, AI panel"]
        ST["zustand store<br/>revision guard, saved positions"]
        LC["LiveClient"]
        EC["ExampleClient<br/>recorded responses"]
    end
    subgraph API["Backend: Fastify 5 on 127.0.0.1:8787"]
        RT["REST routes /api/v1"]
        PR["Projects<br/>revisions, locks, recovery"]
        AN["Analysis<br/>TypeScript 6 compiler API"]
        CK["Check runner<br/>Node permission model"]
        DP["Package installer<br/>npm, shared cache"]
        BL["Builder"]
        EX["Explorer"]
        AI["AI provider<br/>Gemini, recordings"]
    end
    DISK[("DATA_DIR, default ~/.codegraph-data<br/>projects, deps, recordings")]
    UI --> ST
    ST --> LC
    ST --> EC
    LC --> RT
    RT --> PR
    RT --> BL
    RT --> EX
    PR --> DP
    PR --> AN
    PR --> CK
    BL --> AI
    BL --> CK
    BL --> PR
    EX --> AI
    PR --> DISK
    AI --> DISK
```

| Layer | Stack |
|---|---|
| Analysis | TypeScript 6.0.3 compiler API with an in-memory compiler host, `diff` for patches |
| Backend | Node 22.6+, Fastify 5, zod 4 for every request body and every AI response, tsx |
| AI | Gemini REST API with structured JSON output (`gemini-flash-latest`, falling back to `gemini-flash-lite-latest` when the primary is rate-limited or unavailable) |
| Frontend | React 19, Vite 8, React Flow 13 (`@xyflow/react`), Dagre, zustand, OpenUI components and layouts, lucide icons, the Dots Engine loader |
| Tests | Backend workflow scripts on `fastify.inject`, Vitest, Playwright driving an installed Chrome or Edge |

<details>
<summary><strong>Data on disk</strong></summary>

<br>

```text
~/.codegraph-data/                 (DATA_DIR)
├── projects/<id>/
│   ├── project.json, manifest.json
│   ├── working/                   managed copy; Apply writes here; brain/history.md
│   ├── revisions/rN/              snapshot.json, record.json, history.md
│   ├── suite/                     baseline and Builder-generated behavior checks
│   ├── options/, proposals/       Builder state
│   └── receipts/                  one per Apply requestId
├── deps/<hash>/                   npm installs shared by projects
├── recordings/                    live AI responses by source fingerprint
└── tmp/                           scratch space for analyses and removals
```

</details>

## Quick start

You need **Node.js 22.6 or newer** and npm. The browser tests also need an installed Chrome or Edge.

```bash
git clone https://github.com/ADEEP13/CBIT_hackthone.git
cd CBIT_hackthone

# Terminal 1: the API on http://127.0.0.1:8787
cd backend
npm ci
npm run demo

# Terminal 2: the app on http://localhost:5173
cd frontend
npm ci
npm run dev
```

`npm run demo` prints the path of Shop's editable working copy. Open http://localhost:5173 and choose **Try Shop**, or **Open a TypeScript project** to import a folder of your own.

| Setup | What you get |
|---|---|
| No API key (the default) | Import, the map, findings, source, checks, history and project management. Explorer and Builder use the recorded examples for the Shop exercise; on other projects they are unavailable and say so. |
| `AI_API_KEY` in `backend/.env`, or a key added in **Settings** | Live Gemini for Explorer and Builder on any project. Open **Settings** (the gear on the entry screen, or **Settings** in the workspace sidebar), paste the key and choose **Test and save**. Gemini checks the key first, and it replaces the current one only if Gemini accepts it. Rotating a key takes effect on the next AI request, with no restart. The alternative is copying `backend/.env.example` to `backend/.env` and setting the key there. |
| Frontend only: `http://localhost:5173/?source=example` | No backend at all. The UI replays the backend's recorded responses, and every screen is labeled **Example data**. |

| Variable | Default | |
|---|---|---|
| `AI_API_KEY` (or `GEMINI_API_KEY`) | empty | Enables live AI. A key saved in **Settings** (`DATA_DIR/settings.json`) takes precedence over this one, and so do saved model names over `AI_MODEL` and `AI_FALLBACK_MODEL`. |
| `ALLOWED_ORIGINS` | empty | Extra browser origins allowed to call the API, comma-separated. The Vite dev server and `vite preview` on `localhost` and `127.0.0.1`, and same-origin pages, are always allowed. |
| `MAX_FILES`, `MAX_MIB` | 5000, 50 | Import limits: accepted files, and their total size in MiB. |
| `AI_MODE` | `live` | `recorded` never calls the model. |
| `AI_MODEL`, `AI_FALLBACK_MODEL` | `gemini-flash-latest`, `gemini-flash-lite-latest` | The fallback is used when the primary is rate-limited or unavailable. |
| `AI_TIMEOUT_MS` | 120000 | Per model call. |
| `PORT`, `HOST` | `8787`, `127.0.0.1` | |
| `DATA_DIR` | `~/.codegraph-data` | Projects, package cache and recordings. |
| `TEST_TIMEOUT_MS` | 15000 | Per behavior-check file. |
| `DEPS_INSTALL`, `DEPS_DIR`, `DEPS_TIMEOUT_MS` | on, `<DATA_DIR>/deps`, 240000 | See [npm packages](#how-it-works). |

## Deploy on Vercel

[`vercel.json`](vercel.json) deploys the repository as one Vercel project with two [services](https://vercel.com/docs/services) on one domain:

| Service | Root | Built as | Public path |
|---|---|---|---|
| `backend` | `backend/` | Fastify on Vercel Functions, entry [`backend/server.ts`](backend/server.ts) | `/api/*`, for example `/api/health` and `/api/v1/projects` |
| `frontend` | `frontend/` | Vite static build (`dist/`) | everything else |

The browser calls the backend on its own origin under `/api`, so there is no CORS hop and no service binding: the backend never calls the frontend, and the frontend's code runs in the browser. The backend function also bundles `backend/sample/`, the check reporter and TypeScript's `lib.*.d.ts` files, which the analysis reads at runtime.

- **Import the repository** in Vercel. It detects both services from `vercel.json`; no other settings are needed.
- **Environment variables** (Project → Settings → Environment Variables): set `AI_API_KEY` to enable live Gemini, or leave it unset so AI answers only from the recorded Shop examples. `AI_MODEL`, `AI_MODE` and the other variables in [Quick start](#quick-start) work the same way.
- **Run it locally the way Vercel does:** `npx vercel dev --local` from the repository root serves both services on one port and applies the same rewrites. It runs the frontend in Vite's `vercel` mode, which [`frontend/.env.vercel`](frontend/.env.vercel) points at its own origin.

What changes on Vercel, compared with running locally:

- **State lasts as long as one function instance.** Vercel Functions can write only to their own `/tmp`, which other instances cannot see and which is cleared when the instance stops. CodeGraph keeps its data in `/tmp/codegraph-data` there, so the Shop sample resets to healthy on every cold start. Imported projects and AI proposals disappear, and two instances do not share them.
- **Requests and responses are limited to 4.5 MB**, so folders larger than that cannot be imported, and very large snapshots cannot be returned.
- **npm installs for imported projects depend on npm being present in the function runtime.** Without it, the analysis runs without packages and says so in its coverage notes.
- **The API is public.** It has no authentication, so with `AI_API_KEY` set, anyone who can open the deployment can spend your Gemini quota. Settings are read-only on Vercel (`SETTINGS_READ_ONLY`), so set the key in the project's environment variables. Turn on [Deployment Protection](https://vercel.com/docs/deployment-protection) for anything other than a short-lived demo.

## Evaluate it in five minutes

**Without a backend (two minutes).** Run only the frontend and open `http://localhost:5173/?source=example`. Choose **Try Shop**, then **Run analysis**: the recordings move Shop from r1 to a broken r4. Click the `?` on Identity and choose **Fix with AI**. Then choose **Generate and validate** on option 2 (the recordings hold a candidate for that option only), and finally **Accept and integrate**.

**With the live service (five minutes).**

1. Start both servers ([Quick start](#quick-start)), open http://localhost:5173 and choose **Try Shop**. The map is healthy and the build passes.
2. In the working copy that `npm run demo` printed, open `src/auth/auth.ts` and delete lines 45 to 54: the `verifySession` function and the blank line after it. The header shows **Source changed · analyze**; click it or **Run analysis**. Identity turns red, Checkout amber, Catalog stays green, and Problems lists one error.
3. Click the `?` on Identity and read the six sections. Choose **Fix with AI**, then **Generate and validate** on option 2 (the Session module). Review the 14 checks and choose **Accept and integrate**. The `?` disappears and a new revision is published. **Project → Project context (brain/history.md)** shows the recorded decision.
4. Choose **Project → Reset exercise** and set the mode to **Guided · Learning**. Double-click Identity, select Authentication, switch to **Builder** and send *"Add email-based two-factor authentication without breaking the existing login"*. Choose **Start build**, then **Generate and validate**. Before the measured graph appears, mark the modules you expect to reach the new code, choose **Submit prediction** and compare.
5. Choose **Close project**, then **Open a TypeScript project** and pick a folder of your own. You will see its packages install, then its map.

Without an API key, steps 3 and 4 use the recorded examples. A recording only applies to the exact source it was recorded for, so in step 2 delete exactly those lines. With `AI_API_KEY` set, edit however you like.

## Verification

All results below come from runs on 4 December 2026 (Windows 11, Node 22.22.1). The two backend workflow scripts and the unit tests need no network and no API key. Run the browser checks from `frontend/` while `npm run dev` is running there.

| Layer | Command | Checks | What they prove |
|---|---|---|---|
| Backend workflow | `cd backend && npm run verify:demo` | 17 | Import, analysis, findings that appear and clear, impact paths, honest coverage, JavaScript mapping, rejected imports, project removal, the check sandbox, Builder gates, outside edits, crash recovery and provider outages. Runs against a temporary data directory. |
| Frontend units | `cd frontend && npm test` | 45 | Graph model, conflict states, layout and packing, prompt classification, file filtering, syntax highlighting, focus policy, and names in each language's terms, with same-named components told apart. |
| Browser, example data | `node e2e/run.mjs --mode example` | 23 | The whole demo on recorded data, plus dragging, saved positions, keyboard use and reduced motion. |
| Browser, live service | `node e2e/run.mjs --mode live --scratch <dir>` | 5 | Importing an unseen folder, a fix that clears its `?`, the Shop repair end to end, and removing a project. Needs a backend with `AI_MODE=recorded` and a scratch `DATA_DIR`. |
| Browser, real repository | `node e2e/run.mjs --mode real --project <id>` | 7 | A large imported repository stays readable: no overlapping components, large levels split into folders or batches, thousands of findings grouped. The run used an import with 188 modules and 7,064 diagnostics. Read-only. |
| Browser, offline | `node e2e/run.mjs --mode offline` | 1 | With the service down, the entry screen offers **Retry** and **Try example**. |
| Backend settings | `cd backend && npm run verify:settings` | 13 | Against a local stand-in for Gemini: a rejected key is never saved, a valid key is used by the next AI call without a restart, rotation, rate-limited keys, model checks, untested saves when Gemini is unreachable, persistence across restarts, fallback to the environment key, the origin policy, read-only mode on Vercel, and no response ever containing a key. |
| Backend languages | `cd backend && npm run verify:languages` | 7 | Unanalyzed languages are imported and reported. A folder with nothing analyzable is refused, with a message naming what it contains. A registered adapter shares features with TypeScript. Resources go into one external group. Edges to unknown nodes are dropped and counted. A failing adapter leaves the rest of the map. Build status never claims an unchecked language. Maven and Gradle layouts group correctly. |
| Backend Python | `cd backend && npm run verify:python` | 7 | A ground-truth project: every call edge with its confidence and rule, and no extra edges. Also checked: imports, packages, notebooks, entry points, control flow, data flow, and findings that are real (a syntax error from CPython, a missing module, a missing name, an undefined name, an unknown method on `self`). Without an interpreter, the parser still reports the syntax error and the build is not claimed. |
| Backend Java | `cd backend && npm run verify:java` | 6 | A Spring-style ground-truth project: every call edge with its confidence and rule, and no extra edges. Covers interface dispatch to two implementations, abstract template methods, overloads chosen by argument type, constructor chaining, static calls, method references and outer-class calls. Also checked: imports, packages, inheritance, roles, routes, Javadoc, control flow, data flow, and findings that are real (a syntax error, a missing project type, an undefined method, an unknown method on a project type). The build is not claimed without javac. |
| Backend mainframe | `cd backend && npm run verify:mainframe` | 6 | Two ground-truth projects, batch and CICS: every edge with its confidence and rule, and no extra edges. Covers `PERFORM THRU`, `GO TO`, `ALTER`, fall-through, copybooks, static and dynamic `CALL`, a `REDEFINES` menu table, CICS `LINK`/`XCTL`/`READ`/`SEND MAP`/`RETURN TRANSID`, CSD files and transactions, SQL tables, MQ queues, IMS DL/I segments, a JCL job with a procedure, a conditional step, IDCAMS, TSO `RUN PROGRAM`, an IMS region and DD-to-file binding. Also checked: features skip member-type folders, control flow, `CALL USING` and `COMMAREA` data flow, resources, and findings that are real (an undefined paragraph, a missing copybook, an `IF` with no `ENDIF`, a step with no program). |
| Backend frameworks | `cd backend && npm run verify:frameworks` | 5 | A polyglot ground truth (Spring Boot service, FastAPI service with ML scripts, Express app with Prisma, SQL schema, docker-compose): every framework edge with its confidence and rule, and every connection between languages, with nothing extra. Also checked: secrets masked in the stored copy, full route paths, access rules, database and resource labels, and the HTTP summary. |
| Browser, settings | `node e2e/run.mjs --mode settings` | 6 | Settings from the entry screen and the workspace: rejected key, test and save, rotation while a project is open, Save without testing, removal, Escape. Needs a backend started with `AI_BASE_URL=http://127.0.0.1:8799/v1beta`, no key and a scratch `DATA_DIR`; the mode runs the stand-in itself. |
| Static checks | `npm run typecheck` in both packages; `npm run build` in `frontend` | | Strict TypeScript in both packages and a production build. |

<details>
<summary><strong>Every claim in this README, and the check that proves it</strong></summary>

<br>

| Claim | Code | Proven by |
|---|---|---|
| The map comes from the compiler, with the project's own modules and edges | `analysis/analyze.ts` | `verify:demo`: *Sample opens healthy with real modules, edges, checks and memory*; *Unfamiliar folder imports with its own modules, edges and zero AI calls* |
| A finding lands on its line and clears after the fix | `analyze.ts`, `projects.ts` (`refresh`) | `verify:demo`: *Introduced missing reference appears on the right line, then clears after the fix*; e2e live: *Analyze folder after a fix clears the ?* |
| Callers are marked through real edges only | `analysis/impact.ts` | `verify:demo`: *Breaking Authentication in the working copy marks the root cause and affected callers* (asserts every impact path uses existing edges) |
| Missing packages and imports are reported, not invented | `analyze.ts`, `project/deps.ts` | `verify:demo`: *Missing local import, external package and location-free build failure are reported honestly*; e2e example: *Imported example: partial coverage is not a conflict* |
| JavaScript is mapped and route handlers become functions | `analyze.ts`, `project/paths.ts` | `verify:demo`: *Mixed TypeScript and JavaScript: JS modules, route handlers as functions, tool configs hidden* |
| A failing candidate cannot be applied | `builder/builder.ts` | `verify:demo`: *An incorrect candidate is blocked by real failing checks*; e2e example: *Guided prompt: clarifies, then builds; failing candidate blocks Accept* |
| An outside edit invalidates a pending change | `projects.ts` (`ensureFresh`) | `verify:demo`: *Student creates connected modules: predict, external edit is rejected, then validated Apply* |
| Apply is idempotent and survives a crash | `projects.ts` (`commitApply`, `recover`) | `verify:demo`: *Interrupted Apply is completed after restart and a retry returns one receipt* |
| A repair can be compared, discarded and applied | `builder.ts` | `verify:demo`: *Repair: two architectures compared, local preview discarded, Session module applied* |
| AI outages degrade honestly | `ai/provider.ts` | `verify:demo`: *Provider outage: recorded example is labeled, unmatched requests return PROVIDER_UNAVAILABLE, diagnosis still works* |
| Explorer cites the same revision | `explorer.ts` | `verify:demo`: *Explorer answers a node question with citations into the same revision* |
| Checks are sandboxed and get no secrets | `checks/runner.ts` | `verify:demo`: *Behavior checks run sandboxed: no file writes, processes or reads outside the candidate, and no secrets* |
| Learning mode hides the measured graph until you predict | `builder.ts` (`predict`), `store.ts` | e2e example: *15 Learning mode: predict before the measured graph, then integrate* |
| Positions persist and only explicit actions re-arrange | `state/positions.ts`, `graph/layout.ts` | e2e example: *Drag a node…*, *Manual position survives selection, popover, Explorer/Builder, a chat answer, navigation and reload*, *Reset manual layout and Auto-arrange happen only on request* |
| Large repositories stay readable | `graph/layout.ts`, `graph/pack.ts` | e2e real: *Largest feature: grouped into real folders, readable, no overlap*; *Folder level: progressive disclosure keeps existing positions* |
| The terminal shows only real requests | `api/logging.ts` | e2e example: *Terminal shows only real requests* |
| Removing a project deletes only CodeGraph's data | `projects.ts` (`remove`) | `verify:demo`: *Removing an imported project deletes only its data, stays removed after a restart and spares the sample*; e2e live: *Remove the imported folder from the entry screen* |

</details>

## API

Base URL `http://127.0.0.1:8787/api/v1`. Every body is JSON and validated with zod. Errors share one envelope: `{ code, message, revision, ...extra }`.

| Method and route | Purpose |
|---|---|
| `GET /api/health` (also `/health`) | Compiler version, Node version, AI mode, sample revision, data directory |
| `GET /projects` · `DELETE /projects/:id` | List projects with their active revision · remove an imported project |
| `POST /projects/import` | Import a folder as `{ displayName, files[], stripRootFolder }` |
| `GET /projects/:id/snapshot` · `GET /projects/:id/status` | The analyzed revision · whether the working copy changed |
| `POST /projects/:id/refresh` | Re-analyze from re-selected files or from the managed copy |
| `GET /projects/:id/history` · `POST /projects/:id/requirements` | `brain/history.md` · record a requirement or decision |
| `POST /projects/:id/reset` | Restore the Shop sample's healthy baseline |
| `POST /projects/:id/ask` · `POST /projects/:id/feature-suggestions` | Explorer answer with citations · AI feature names that cite their modules |
| `POST /projects/:id/options` · `POST /projects/:id/previews` | Builder options · a generated and validated candidate |
| `GET` / `DELETE /projects/:id/proposals/:proposalId` | Read or discard a proposal |
| `POST /projects/:id/predictions` · `POST /projects/:id/apply` | Score a Learning-mode prediction · apply a passing candidate |
| `GET` / `PUT /settings/ai` | The AI key's source and last four characters, plus the models · save a new key or models (`{ apiKey?, model?, fallbackModel?, verify? }`), tested with Gemini first unless `verify` is `false` |
| `POST /settings/ai/test` · `DELETE /settings/ai/key` | Test the key in use · remove the saved key so the environment's key, if any, takes over |

| HTTP | `code` | Meaning |
|---|---|---|
| 400 | `VALIDATION`, `INVALID_SELECTION`, `INVALID_IMPORT`, `EMPTY_PROJECT` | The request or the folder cannot be used as sent. |
| 403 | `ORIGIN_NOT_ALLOWED`, `SETTINGS_READ_ONLY` | A web page on another origin tried to change something, or settings were changed on Vercel, where they are read-only. |
| 404 | `NOT_FOUND` | The project, option, proposal or node no longer exists. |
| 409 | `STALE_REVISION` | The source moved; `revision` holds the active one. |
| 409 | `REQUEST_CONFLICT`, `ALREADY_APPLIED`, `SAMPLE_PROJECT`, `PROJECT_BUSY` | An Apply `requestId` reused for a different Apply, a proposal that was already applied, an attempt to remove the sample, a data folder in use. |
| 413 | `LIMIT_EXCEEDED` | More accepted files or bytes than the limits (5,000 files and 50 MiB by default; `MAX_FILES` and `MAX_MIB` change them). |
| 422 | `BLOCKED_APPROVAL` | Apply refused, with `blockedReasons[]`. |
| 422 | `KEY_REJECTED`, `MODEL_NOT_FOUND`, `NO_KEY` | Gemini refused the new key, has no such model, or there is no key to test. Nothing was saved; `test` holds the result. |
| 502 | `KEY_TEST_UNREACHABLE` | Gemini could not be reached to test the change. Nothing was saved; resend with `verify: false` to save untested. |
| 503 | `PROVIDER_UNAVAILABLE` | No model access and no recording for this exact source and selection. |

[`FRONTEND_INTEGRATION.md`](FRONTEND_INTEGRATION.md) documents every field, and [`backend/examples`](backend/examples) holds a recorded request and response for each flow.

## Repository layout

```text
CBIT_hackthone/
├── backend/                     Fastify API and analysis engine
│   ├── src/
│   │   ├── analysis/            workspace.ts (all languages into one graph), languages.ts and registry.ts (recognized and analyzed languages), groups.ts (features), adapter.ts (the analyzer contract), analyze.ts and ts-frameworks.ts (TypeScript and JavaScript), java/, python/, mainframe/, sql/, frameworks/ (configuration, SQL, secrets, cross-language links), impact.ts (impact paths, health)
│   │   ├── ai/                  Gemini adapter, schema validation, recordings, scoped context
│   │   ├── builder/             options, candidates, validation gates, Apply, predictions
│   │   ├── checks/              sandboxed behavior-check runner
│   │   ├── project/             import filter, npm installs, revisions, recovery, removal
│   │   ├── explorer.ts          cited answers and feature suggestions
│   │   ├── history.ts           brain/history.md
│   │   └── app.ts, routes-ai.ts HTTP routes; main.ts starts it locally
│   ├── server.ts                the entry Vercel runs (see Deploy on Vercel)
│   ├── sample/                  the Shop sample, its behavior checks, recorded Builder material
│   ├── examples/                25 recorded request and response pairs
│   └── scripts/                 verify-demo.ts, verify-builder.ts, live-smoke.ts, export-examples.ts
├── frontend/                    React 19 workspace
│   ├── src/
│   │   ├── api/                 live client, example client, request log, folder reader
│   │   ├── graph/               graph model, conflict states, layout and packing, explanations
│   │   ├── state/               zustand store, saved node positions, prompt classification
│   │   ├── components/          entry screen and workspace panels
│   │   └── openui/              OpenUI Lang layouts and component library
│   ├── e2e/                     Playwright checks (example, live, real, offline) and screenshot scripts
│   └── CONTRACT_NOTES.md        where the frontend met gaps in the backend contract, and how each was handled
├── docs/images/                 README screenshots, generated by frontend/e2e/readme-shots.mjs
├── vercel.json                  the two Vercel services and their public routes
├── LICENSE                      MIT
├── MAIN_PLAN.md                 scope, acceptance checks and demo plan
├── PRODUCT_PLAN.md              user-visible behavior
├── BACKEND_PLAN.md              operations and records
├── FRONTEND_PLAN.md             workspace design
├── FRONTEND_INTEGRATION.md      API guide for the frontend
└── .agents/skills/              agent skills used while designing the UI (not part of the runtime)
```

## Design decisions

| Decision | Why | Alternative we rejected |
|---|---|---|
| The compiler builds the graph, not a model | The map and the findings must be exact and reproducible, and the type checker resolves calls across files | Diagrams drawn by an LLM, which drift and can invent edges |
| Proposed architecture first, code second | Choosing between a local helper and a new module is cheap on the map and expensive in a diff | Generating code first and reviewing the diff |
| Apply only the tested candidate, identified by digest | What you approve is byte for byte what was validated | Regenerating or re-merging at Apply time |
| Every request carries the revision on screen | Late or stale answers can never change what you see | Last write wins |
| Recordings keyed by source fingerprint, always labeled | The demo works offline without pretending to be live | Canned answers that ignore the code |
| Install packages before analysis, without scripts | Without packages every import is a false error. While testing on a real Hono and React project, a live model proposed a fix for such an error, and the validation gate blocked it. | Only downgrading package errors to notes (kept as the fallback when an install fails) |
| Positions saved per project and view; layout only on request | Your mental map stays where you left it | Re-running the layout on every change |
| Dagre per connected group, packed toward the canvas shape | Large levels stay readable instead of becoming long strips | One global Dagre run; ELK |
| A managed copy, never your folder | Safe experiments and a reset at any time | Editing files in place |

## Known limitations

- **Analyzers so far.** TypeScript and JavaScript go through the TypeScript compiler; JavaScript is type-checked only with `checkJs`. Python and Java are parsed with tree-sitter and resolved by CodeGraph. Python resolution covers imports, calls through types, annotations, inheritance and PyTorch `model(x)` calls; its syntax is compiled with the CPython on `PATH` when there is one (`PYTHON_BIN` picks it, `PYTHON_COMPILE=off` skips it). Java resolution covers packages, imports, declared and `var` types, overloads, constructors, `this`/`super`, outer classes, static imports, method references and inheritance. Calls on an interface or abstract type link to the declaration exactly and to each project implementation as inferred (Spring injection works this way). Spring stereotypes, request mappings and JAX-RS paths become roles and routes. `javac` does not run, so a Java-only project shows **Not compiled**. COBOL, JCL, BMS and CSD files are read by parsers written for CodeGraph. A COBOL program becomes a module with its paragraphs and sections; `PERFORM` (with `THRU`), `GO TO`, `ALTER`, fall-through, `COPY`, `CALL` and `EXEC CICS LINK`/`XCTL` become edges. A call through a data name links to every program the name can hold (its `VALUE`, a `MOVE`, or a `REDEFINES` table), marked inferred. Embedded SQL tables, IMS DL/I segments, MQ queues, CICS files, maps and transactions become resources. A JCL job becomes a module with one node per step; `EXEC PGM`, procedures, `IF`/`ELSE` conditions, IDCAMS control statements and DD data sets are drawn, and a program's `SELECT … ASSIGN` is bound to the data set its step's DD names. No COBOL compiler runs, so mainframe code also shows **Not compiled**. SQL scripts are read for the tables they create, change and query. On top of each language, a framework catalog adds routes, tables, databases, queues, topics, caches, files, models, outside services and access rules; a relationship is **exact** only when the source names its target, and **inferred** when it comes from a framework convention or a name or URL match. An HTTP call becomes a link to a route only when its path matches one; a call to an outside host is drawn to that host. Calls CodeGraph cannot resolve with certainty are counted in the coverage notes, not guessed. Every other recognized language is imported, counted and named in the coverage notes, but is not on the map until its analyzer exists. Builder still changes TypeScript only.
- **Frameworks not yet read.** Spring Cloud Gateway routes in YAML, gRPC and `.proto` services, GraphQL schemas and resolvers, OpenAPI files, Thymeleaf and Jinja templates, Kubernetes manifests, Go and C# code. An HTTP base URL that only an environment variable sets is counted as unknown, not guessed.
- **Imported projects' own tests are compiled, not run.** Behavior checks run for the Shop sample's suite and for checks Builder generates, which then join the project's suite.
- **Checks can reach the network.** The sandbox blocks file writes, outside reads, child processes and secrets, but Node 22's permission model does not restrict network access.
- **Approximate package versions.** Lockfiles and `.npmrc` are not uploaded, so versions follow the semver ranges and private registries are unreachable.
- **Local and single-user.** The API has no authentication. It binds to `127.0.0.1` and is meant for one person on one machine. Browser pages on other origins are refused for every change (`ORIGIN_NOT_ALLOWED`) and get no CORS access to responses, but any program running on the machine can call it.
- **API key at rest.** A key saved in Settings is stored as plain text in `DATA_DIR/settings.json` inside your user profile. The file is owner-only where the platform supports file modes. It is never returned by the API, written to logs or readable by behavior checks. A desktop build would move the key to the operating system's keychain.
- **Synchronous AI calls.** Live calls take 5 to 80 s, and Builder's stages are reported when each request returns, not streamed.
- **Recorded AI matches exact states.** Without an API key, AI works only for the Shop states the recordings were made for.
- **Verified on Windows.** All runs above used Windows 11 with Node 22. macOS and Linux should work (symlinks replace junctions there) but were not part of these runs.

## Roadmap

- Stream Builder stages to the timeline with server-sent events
- Network-isolated behavior checks
- Lockfile-aware package installs
- Runtime traces next to the static graph
- Cloning remote repositories and multi-project workspaces
- Continuous integration that runs the verification suite on every push

## Team

**The Honoured Ones** · team number **QQ-60**

Two developers built CodeGraph: one owned the backend and the analysis engine, the other the frontend and the interaction design.

## Acknowledgements

Built on [TypeScript](https://www.typescriptlang.org/), [Fastify](https://fastify.dev/), [zod](https://zod.dev/), [React](https://react.dev/), [React Flow](https://reactflow.dev/), [Dagre](https://github.com/dagrejs/dagre), [zustand](https://github.com/pmndrs/zustand), [OpenUI](https://github.com/thesysdev/openui), [lucide](https://lucide.dev/), [Vite](https://vite.dev/), [Vitest](https://vitest.dev/), [Playwright](https://playwright.dev/) and the [Gemini API](https://ai.google.dev/).

## Further reading

- [`MAIN_PLAN.md`](MAIN_PLAN.md), [`PRODUCT_PLAN.md`](PRODUCT_PLAN.md), [`BACKEND_PLAN.md`](BACKEND_PLAN.md) and [`FRONTEND_PLAN.md`](FRONTEND_PLAN.md): the plans the product was built against
- [`FRONTEND_INTEGRATION.md`](FRONTEND_INTEGRATION.md): the API contract with examples
- [`frontend/README.md`](frontend/README.md): workspace regions, graph layout, keyboard use and the browser checks
- [`frontend/CONTRACT_NOTES.md`](frontend/CONTRACT_NOTES.md): where the frontend met gaps in the contract and how each was handled

## License

CodeGraph is released under the [MIT License](LICENSE), © 2026 The Honoured Ones.

Third-party code in this repository keeps its own license. The Stageshow agent skill in [`.agents/skills/stageshow`](.agents/skills/stageshow) is MIT-licensed; see its [`LICENSE`](.agents/skills/stageshow/LICENSE) and [`NOTICE.md`](.agents/skills/stageshow/NOTICE.md). The dot-matrix loader in [`frontend/src/components/ui/dot-matrix`](frontend/src/components/ui/dot-matrix) was installed from the [Dots Engine](https://dotsengine.dev/) registry under that project's terms.

---

<p align="center">
  <strong>Built by The Honoured Ones</strong> · Team QQ-60
  <br>
  <em>CodeGraph: see the architecture, follow every issue to its line, and let AI change code only after the checks pass.</em>
</p>
