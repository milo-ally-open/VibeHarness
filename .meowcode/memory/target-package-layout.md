---
description: Target 7 → 9 package layout; kernel ships zero protocol adapters (user-corrected 2026-12-12)
type: project
created: 2026-12-12
---
Target package layout (decided 2026-12-12, corrected after user pushback):

- `system`: pure/isomorphic core; HMR moved out (no node:fs).
- `model`: **contracts only — no `./providers/*`, no protocol adapters in the kernel**. The user's principle: not binding to specific protocols is a feature; adapters are the developer's job because vendors don't always wrap a standard interface. Provider implementations live in user bundles and `examples/`.
- `tool`: add execution contract (parallelSafe/readOnly/timeout/maxOutputBytes) + middleware chain definition; no approval/budget policy.
- `context`: add default policy implementations (trim, pair repair, tool-schema cost, compaction).
- `loop`: contract-only forever; never add a loop-react package; loop implementations are bundles (examples).
- `runtime`: policy executor (event envelope/seq, budget, provider retry+fallback, approval wiring, session lock).
- `sdk`: add `./testing` (scripted provider, memory catalog, fake clock, provider conformance kit).
- New packages only: `hmr` (watcher, module loader, bundle hot swap) and `mcp` (MCP client → ToolProvider).
- `tools-builtin` deliberately deferred.

Consequence of "no protocol in kernel": the IR must stay extensible without kernel changes — opaque passthrough metadata on messages/requests so adapters can carry vendor fields (e.g. reasoning_content, cache markers) that the kernel never interprets. Migration order starts with the hmr split (pure move), not with providers.
