---
description: Decision 2026-12-12: HMR stays inside kernel/system behind a ./hmr subpath instead of becoming its own package
type: project
created: 2026-12-12
---
Decided 2026-12-12 to NOT create a separate `kernel/hmr` package (that earlier migration step was downgraded). HMR lives in `kernel/system/src/hmr` and is isolated by exposing `@vibeharness/system/hmr` while removing it from the root barrel export, so importing `@vibeharness/system` no longer pulls `node:crypto/fs/path/url` and the root entry stays isomorphic (sdk depends on system, so the root entry must be browser-safe). Split into its own package only if one of three criteria is met: (1) HMR needs a third-party dependency that must be isolated (currently only node builtins, e.g. no chokidar); (2) it needs an independent release cadence; (3) a second host type besides `runtime` (CLI, test tooling) needs to reuse it. `reload-manager.ts` implements system's `ReloadablePluginRuntime`, so extracting it would only add an hmr → system edge with negative benefit.
