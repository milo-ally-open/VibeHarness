---
name: computer-use
description: Control the desktop GUI via the computer_use MCP tools (screenshot, mouse move/click/double-click/triple-click/right-click/drag/scroll/down/up, keyboard type/key/hotkey/down/up, windows list/focus, wait).
---

# Computer Use Skill (`computer_use` MCP)

Use the `mcp__computer_use__*` tools provided by this plugin for desktop GUI automation:

1. **Observe**: Call `mcp__computer_use__screenshot` (and optionally `mcp__computer_use__windows` with `action: "list"`) to inspect screen dimensions, `foregroundWindow`, and visible windows.
2. **Mouse (No manual scaling needed)**: Call `mcp__computer_use__mouse` directly with **screenshot pixel coordinates** (`coordinateSpace: "image"`, default) or set `coordinateSpace: "logical"`:
   - `move`, `left_click`, `right_click`, `double_click`, `triple_click`, `middle_click`
   - `mouse_down`, `mouse_up` (with `button`), `drag` (`toX`, `toY`), `scroll` (`deltaX`, `deltaY`)
   - Optional `modifiers: ["ctrl" | "shift" | "alt" | "meta"]` for modifier+click.
   - Check the returned `feedback.foregroundWindow` and `feedback.windowUnderCursor` to verify focus/hit state.
3. **Keyboard & Focus**: Before sending keys, verify `foregroundWindow`; call `mcp__computer_use__windows(action="focus", title="Desktop")` to focus desktop icons before pressing `["enter"]`, or `title="..."` for a specific app:
   - `type` (`text`), `key` / `hotkey` (`keys`), `key_down` / `key_up` (`keys`).
4. **Wait & Verify**: Use `mcp__computer_use__wait(windowTitle="...", timeoutMs=8000)` to wait for a newly launched window, or `mcp__computer_use__wait(ms=500)` + `mcp__computer_use__screenshot`.
