# Remove Mandatory `admit` Tool Gating

## Context
Previously every new session defaulted to `"standard"` workflow profile and locked mutating/delegation tools (`write`, `edit`, `exec`, `task`, etc.) until the agent called the `admit` tool. Because workflows are designed and selected upfront by the human in the Workflow Architecture UI, requiring the agent to call `admit` on every task was redundant friction.

## Decision
- Removed `@vibeharness/agent.admit` from `src/kernel/vibeharness.agent.json` so the agent no longer sees or needs `admit`.
- Updated `src/kernel/architecture/Workflow/workflowSessions.ts`:
  - Default new session workflow profile to `"minimal"` (no gate overhead unless the user selects `"standard"`, `"complex"`, or a custom profile).
  - Removed the `beforeToolCall` lock on `WORKFLOW_ADMISSION_TOOLS`.
  - `context(sessionId)` auto-initializes human-configured gated workflows (`T1`) without requiring an agent `admit` call.
