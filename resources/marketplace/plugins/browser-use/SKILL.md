---
name: browser-use
description: Control VibeHarness's built-in browser via the browser_use MCP tools (navigate, snapshot, click/double-click/right-click, hover, scroll, drag, type, press, select, wait, screenshot, preview).
---

# Browser Use Skill (`browser_use` MCP)

Use the `mcp__browser_use__*` tools provided by this plugin to interact with web pages inside VibeHarness's built-in browser:

1. **Navigate / Preview**: `mcp__browser_use__navigate` (`url`) or `mcp__browser_use__preview` (`html` / `path`).
2. **Inspect**: `mcp__browser_use__snapshot` returns interactive element refs (`e0`, `e1`, ...) and bounding boxes.
3. **Interact**:
   - `mcp__browser_use__click`: left, right (`button: "right"`), middle, double-click (`clickCount: 2`), triple-click (`clickCount: 3`), and modifier+click (`modifiers: ["ctrl"]`).
   - `mcp__browser_use__hover`, `mcp__browser_use__scroll`, `mcp__browser_use__drag`.
   - `mcp__browser_use__type` (`clearFirst`, `submit`), `mcp__browser_use__press` (`keys`), `mcp__browser_use__select` (`value` / `label`).
4. **Wait & Verify**: `mcp__browser_use__wait` (`ms` / `selector` / `text`) and `mcp__browser_use__screenshot`.
