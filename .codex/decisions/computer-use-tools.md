# Kernel Extension: ComputerUse Toolset

## Context
VibeHarness needed traditional desktop-level ComputerUse tools (`computer_screenshot`, `computer_mouse`, `computer_keyboard`, `computer_windows`) alongside `BrowserTool` so the Agent can inspect and operate arbitrary Windows desktop applications when connected to the Electron desktop host.

## Decision
Add `src/kernel/tools/ComputerTool/` (`computerHost.ts`, `computerTool.ts`, `computerTool.test.ts`) mirroring `BrowserTool`'s loopback HTTP bridge pattern:
- Reuses `VIBEHARNESS_BROWSER_HOST` + `VIBEHARNESS_BROWSER_HOST_TOKEN` via `/computer/command` with `desktop:computer_use` permission tags.
- Keeps the kernel tool plugin decoupled from Electron/OS specifics via `ComputerHostClient` (`ComputerHostToken`), so unit tests run cleanly without a GUI host and future OS drivers plug in transparently.
