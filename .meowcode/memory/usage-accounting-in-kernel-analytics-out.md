---
description: Decision 2026-12-12: token accounting and budget enforcement live in the kernel; analytics live outside it
type: project
created: 2026-12-12
---
Decision (2026-12-12, user-approved): "numbers into the kernel, curves out of the kernel". Kernel owns Usage normalization, per-run aggregation (runtime.usage(runId)), usage AgentEvents, and budget enforcement (TurnBudget → budget_exhausted, BudgetExceededError, hard stop at the model-call boundary). Analytics — cache hit rate, cost curves, prompt-prefix diagnostics — stay out of the kernel as SDK pure functions (sumUsage/cacheHitRate/estimateCost, price table supplied by caller) and event consumers, because vendor pricing/cache semantics change monthly, analysis failures must not affect a turn, and keeping it external avoids MeowCode's pattern of welding cache diagnostics into the runtime class.
