# Internal goal continuation input role

## Decision

The Agent loop accepts an optional `messageRole` (`user` or `developer`). Goal-mode continuation segments use `developer` so they remain durable session context without fabricating user-authored messages.

## Motivation

Goal execution is hosted as multiple runtime segments under one HTTP/SSE request so each segment can be evaluated against durable goal state and the same remaining workflow budget. The loop needs a reusable, explicit input-origin contract: otherwise a server continuation would be appended as a user message, enter user-learning samples, and trigger user file-mention parsing. The optional field preserves existing callers as user input and keeps this behavior in the reusable loop API rather than special-casing the desktop.

## Scope

The ReAct loop appends the selected role and only records user-origin inputs in user learning and file-mention context. Images remain user-only. Existing callers default to `user`.
