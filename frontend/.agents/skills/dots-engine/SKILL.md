---
name: dots-engine
description: "Find and install Dots Engine components (dot matrix, examples) from its free shadcn registry. Use when the user asks for one of them in a React project, or to install, update or use an item from @dots-engine."
---

# Dots Engine

Source: https://dotsengine.dev/.well-known/agent-skills/dots-engine/SKILL.md (placed here per FRONTEND_PLAN.md).

Dot matrix loaders for React: 34 patterns, 7 layouts and 9 dot shapes on one engine, installed with the shadcn CLI.

## Install an item

`components.json` in this project already registers the registry:

```json
{ "registries": { "@dots-engine": "https://dotsengine.dev/r/{name}.json" } }
```

```bash
npx shadcn@latest add @dots-engine/dot-matrix
npx shadcn@latest search @dots-engine -q <word>
```

The CLI copies the source into `src/components/ui/<item>/`. Read the installed files before using them.

## Use the engine

```tsx
import { DotMatrix } from "@/components/ui/dot-matrix/dot-matrix";

<DotMatrix pattern="orbit" lattice="circle" size={24} aria-label="Loading" />;
```

In this project every loader goes through `src/components/JobStatus.tsx`. It maps job state to a pattern (`radar` for unknown-length analysis, `progressRing` with `value` for a measured transfer, `orbit` for other jobs, `check` and `cross` for the result). It pauses under reduced motion and leaves announcements to the app's single live region.

Reference pages (Markdown): https://dotsengine.dev/docs/api.md, https://dotsengine.dev/docs/patterns.md, https://dotsengine.dev/docs/states.md, https://dotsengine.dev/docs/colors.md, https://dotsengine.dev/docs/troubleshooting.md
