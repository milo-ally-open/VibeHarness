---
description: Why HMR bundle cache lives under node_modules/.vibeharness-cache
type: project
created: 2026-12-12
---
Decision: HMR development-module bundles are emitted to `<cwd>/node_modules/.vibeharness-cache/<bundleHash>/` (configurable via `DevelopmentModuleLoaderOptions.cacheRoot`) instead of inside the watched source tree. Constraint driving it: bundling uses `packages: "external"`, so emitted files keep bare imports and must sit where `node_modules` resolution works — a temp dir (node:os tmpdir) fails with `Cannot find package '@vibeharness/system'` during `examples/vibe-coder-agent/main.ts --self-check`. Chosen in Dec 2026 while fixing this repo's P0 items.
