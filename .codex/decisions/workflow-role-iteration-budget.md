# Workflow role iteration budgets

Workflow graph role nodes can set a per-child `maxIterations` value. This is a
reusable runtime control: the task tool forwards it through the subagent request,
the runner applies it to both initial and resumed child turns, and persisted
child context keeps the same limit across continuation. `undefined` keeps the
runtime default; `0` means unlimited, matching the root Agent control.

This changes the kernel contract because UI-only configuration cannot enforce a
child Agent limit. The option is part of the shared Agent runtime request and
can be reused by any host that delegates work, while keeping the existing
workflow budget and runtime conventions.
