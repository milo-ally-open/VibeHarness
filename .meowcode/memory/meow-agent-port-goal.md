---
description: Goal: port MeowCode src/agent into VibeHarness by architecture-standard rewrite, not 1:1 copy
type: project
created: 2026-12-12
---
Active goal (started 2026-12-12): reimplement the capabilities of MeowCode's src/agent (203 files, ~63,507 lines incl. tests) inside VibeHarness following its own architecture standards — kernel contracts (model error/retry policy, tool execution middleware, context compaction policy, subagent contract), then runtime policy enforcement, then a reference bundle (examples/meow-agent). The kernel may be adjusted where gaps appear. A 1:1 port is explicitly out of scope; the user asked for an architectural-level port.
