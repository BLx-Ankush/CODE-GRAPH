# CBIT_hackthone · CodeGraph

A visual, AI-native environment for understanding, repairing and extending TypeScript codebases. Product scope lives in [MAIN_PLAN.md](MAIN_PLAN.md), [PRODUCT_PLAN.md](PRODUCT_PLAN.md) and [BACKEND_PLAN.md](BACKEND_PLAN.md). Frontend wiring is described in [FRONTEND_INTEGRATION.md](FRONTEND_INTEGRATION.md).

## Backend

Copy `backend/.env.example` to `backend/.env` and set `AI_API_KEY` for live Gemini. Leave the key empty to use only the recorded examples.

```
cd backend
npm ci
npm run demo
npm run verify:demo
```

`npm run demo` serves http://127.0.0.1:8787. `npm run verify:demo` runs the end-to-end workflow checks with recorded AI in a temporary data directory.

| Path | Responsibility |
|---|---|
| `src/analysis/` | TypeScript Compiler API analysis: graph, statements, control and data flow, diagnostics, impact paths, health. |
| `src/checks/` | Sandboxed behavior-check runner (Node permission model, timeout, no credentials). |
| `src/project/` | Import filtering, revisions, fingerprints, atomic publish, external-edit detection, crash recovery. |
| `src/ai/` | Gemini adapter with schema validation, retries, a fallback model, a recorded fallback and scoped context. |
| `src/builder/` | Options, generated previews, validation, Apply (idempotent), predictions. |
| `src/explorer.ts` | Cited answers and feature suggestions. |
| `sample/shop/` | Bundled healthy e-commerce sample (Authentication, Products, Cart, Payment, User Profile). |
| `examples/` | Recorded request/response pairs for frontend development. |
