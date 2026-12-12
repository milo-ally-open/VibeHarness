---
description: Subagent spawns are capped at 8 per session and do not reset between turns, so plan lane gates around this
type: project
created: 2026-12-12
---
Subagent task spawns are capped at 8 starts per session (counted including nested subagents) and the budget does not reset on later turns — once exhausted, only the main agent can act. Because every governed lane needs up to three subagent roles (implementer, reviewer, verifier), budget can run out mid-gate; the agreed remedy is to continue in a fresh session rather than have the main agent bypass role gates. On 2026-12-12 the run stalled waiting for lane kernel-contracts G6 for exactly this reason.
