# Move Browser Use and Computer Use to Official Marketplace Plugins

## Context
Previously `@vibeharness/agent.browser-tools` and `@vibeharness/agent.computer-tools` were registered as native built-in tools in `src/kernel/vibeharness.agent.json`.

## Decision
- Removed native `browserTool` and `computerTool` registrations from `src/kernel/vibeharness.agent.json` and `src/kernel/tools/module.ts`.
- Kept `BrowserHostClient` (`src/kernel/tools/BrowserTool/browserHost.ts`) and `ComputerHostClient` (`src/kernel/tools/ComputerTool/computerHost.ts`) as reusable host-bridge modules in `kernel`.
- Added `"browser"` and `"computer-use"` extension permissions to `src/kernel/extensions/` (`extensionTypes.ts`, `extensionManifest.ts`, `extensionLoader.ts`), exposing `api.browserHost` and `api.computerHost` to authorized plugins.
- Packaged Browser Use and Computer Use as official Marketplace plugins + skills under `resources/marketplace/plugins/browser-use` and `resources/marketplace/plugins/computer-use`.
