---
description: MeowCode v1.6.0 source at .references/MeowCode is the parity reference kernel
type: reference
created: 2026-12-12
---
.references/MeowCode/ is a vendored copy of MeowCode v1.6.0 (2026-12-05, original repo D:\MeowCode), a Windows-first desktop AI coding agent. .references/MeowCode/ARCHITECTURE.md documents its architecture (desktop shell, agent, plugins, node:http server) with file:line citations. Used as the capability reference when reviewing the vibeharness kernel in packages/; its agent/ directory (agent-loop.ts, tool-catalog.ts, approval-rules.ts, compaction.ts, provider-fallback.ts, session-store.ts) is the source of the required behaviors.
