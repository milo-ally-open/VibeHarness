---
name: computer-use
description: Control the desktop GUI via the computer_use MCP tools (screenshot, mouse move/click/double-click/triple-click/right-click/drag/scroll/down/up, keyboard type/key/hotkey/down/up, windows list/focus, wait).
---

# Computer Use Skill (`computer_use` MCP)

Use the `mcp__computer_use__*` tools provided by this plugin for desktop GUI automation:

1. **Observe**: Call `mcp__computer_use__screenshot` (and optionally `mcp__computer_use__windows` with `action: "list"`) to inspect logical screen dimensions and window bounds.
2. **Mouse**: Call `mcp__computer_use__mouse` in logical coordinates:
   - `move`, `left_click`, `right_click`, `double_click`, `triple_click`, `middle_click`
   - `mouse_down`, `mouse_up` (with `button`), `drag` (`toX`, `toY`), `scroll` (`deltaX`, `deltaY`)
   - Optional `modifiers: ["ctrl" | "shift" | "alt" | "meta"]` for modifier+click.
3. **Keyboard**: Call `mcp__computer_use__keyboard`:
   - `type` (`text`), `key` / `hotkey` (`keys`), `key_down` / `key_up` (`keys`).
4. **Wait & Verify**: Call `mcp__computer_use__wait` (`ms`) and `mcp__computer_use__screenshot` to verify the outcome.
