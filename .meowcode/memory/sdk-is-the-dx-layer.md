---
description: SDK is the intended DX layer; no separate agent-kit package — defaults/composition/adapters belong in kernel/sdk
created: 2026-12-12
---
The user's intent (stated 2026-12-12): `kernel/sdk` is meant to be the polished developer-facing layer — the place where ergonomics live. Do NOT propose a separate `@vibeharness/agent-kit` or put defaults/hosts/adapters in new top-level packages; that splits the story and leaves the SDK as a mere re-export barrel.

Implications:
- SDK owns: default service implementations (memory catalog, in-memory sessions, windowing context), `createAgent(...)` composition sugar, REPL/host helpers, optional protocol-adapter base (subpath, kernel stays protocol-free), and a `./testing` conformance kit.
- Kernel stays contract-only and must not depend on sdk (dependency-graph test enforces the direction).
- Examples must import only `@vibeharness/sdk`, never the underlying kernel packages — that is the acceptance test for SDK quality. If an example needs an underlying package, the SDK is missing something.
- Defaults must be explicit and overridable (`createAgent({ services })`), no implicit discovery/magic.
- Browser-safe defaults stay on the root entry; anything touching node:fs goes behind a `./node` subpath.
