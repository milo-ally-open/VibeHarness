# Context plugins use direct manifest entry points

The root-level `src/kernel/context/module.ts` barrel caused the kernel architecture tree to show an extra `module.ts` entry beside the context capability folders and hid which implementation each Agent plugin actually loads.

The runtime manifest now points each context plugin directly to its implementation (`Sessions/sessions.ts`, `Window/window.ts`, or `Cache/cacheDiagnostics.ts`). The public package API continues to export the same context capabilities from `src/kernel/index.ts`. This keeps plugin loading explicit, removes the redundant context barrel, and preserves the existing runtime/plugin contracts.
