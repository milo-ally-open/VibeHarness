---
description: task/meta tool surfaces must be isolated by the kernel, not by callers
type: project
created: 2026-12-12
---
Constraint: the `task` and `meta` tool surfaces (`ToolSurface` in @vibeharness/tool) must be enforced as truly separate catalogs inside the runtime kernel (SurfaceScopedToolCatalog rejects cross-surface list/execute), not by callers passing a `surface` argument to one shared catalog. Reason: the example agent relied on passing `surface` through, so a caller mistake silently crossed the boundary; the boundary is a kernel guarantee. Consumer code (examples/vibe-coder-agent/loop/react.ts) must dispatch each tool call to the catalog matching its surface.
