
- [kernel-parity-with-meowcode](kernel-parity-with-meowcode.md) — Goal: bring the kernel/ workspace up to parity with the MeowCode reference kernel

- [meowcode-reference-kernel](meowcode-reference-kernel.md) — MeowCode v1.6.0 source at .references/MeowCode is the parity reference kernel

- [hmr-cache-in-node-modules](hmr-cache-in-node-modules.md) — Why HMR bundle cache lives under node_modules/.vibeharness-cache

- [tool-surface-kernel-isolation](tool-surface-kernel-isolation.md) — task/meta tool surfaces must be isolated by the kernel, not by callers

- [deepseek-mini-agent-thinking-disabled](deepseek-mini-agent-thinking-disabled.md) — Why the deepseek-mini-agent example sends thinking disabled instead of using reasoning mode

- [deepseek-api-docs](deepseek-api-docs.md) — DeepSeek API documentation pages used as the reference for the mini-agent provider

- [package-boundary-principle](package-boundary-principle.md) — Package boundaries in kernel/ are defined by replaceability, not by mirroring MeowCode's layout

- [target-package-layout](target-package-layout.md) — Target 7 → 9 package layout; kernel ships zero protocol adapters (user-corrected 2026-12-12)

- [kernel-capabilities-as-tokens](kernel-capabilities-as-tokens.md) — Design goal: mirror MeowCode's kernel capabilities as overridable tokens/contracts while keeping the kernel programmable

- [hmr-stays-in-system-subpath](hmr-stays-in-system-subpath.md) — Decision 2026-12-12: HMR stays inside kernel/system behind a ./hmr subpath instead of becoming its own package

- [usage-accounting-in-kernel-analytics-out](usage-accounting-in-kernel-analytics-out.md) — Decision 2026-12-12: token accounting and budget enforcement live in the kernel; analytics live outside it

- [sdk-is-the-dx-layer](sdk-is-the-dx-layer.md) — SDK is the intended DX layer; no separate agent-kit package — defaults/composition/adapters belong in kernel/sdk

- [plugin-suffix-naming-convention](plugin-suffix-naming-convention.md) — Naming rule: drop redundant 'Plugin' suffixes from factory/export names; keep them on kernel plugin primitives

- [meow-agent-port-goal](meow-agent-port-goal.md) — Goal: port MeowCode src/agent into VibeHarness by architecture-standard rewrite, not 1:1 copy

- [governed-run-admit-gates](governed-run-admit-gates.md) — Mutating tools require admit() first; each lane must clear G4 implement / G5 review / G6 verify

- [subagent-budget-per-session](subagent-budget-per-session.md) — Subagent spawns are capped at 8 per session and do not reset between turns, so plan lane gates around this

- [repo-docs-in-chinese](repo-docs-in-chinese.md) — VibeHarness user-facing docs are written in Simplified Chinese

- [resume-mode-does-not-register-gates](resume-mode-does-not-register-gates.md) — Resuming an existing subagent does not satisfy governance gates; gates need fresh spawns in a new session

- [meow-agent-reference-bundle](meow-agent-reference-bundle.md) — examples/meow-agent is the MeowCode-style reference bundle proving the port on the kernel
