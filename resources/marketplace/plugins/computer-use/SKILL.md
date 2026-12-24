---
name: computer-use
description: Capture desktop screenshots, move or click the mouse, type Unicode text or hotkeys, and list or focus visible desktop windows across Windows, macOS, and Linux.
---

# Computer Use Skill

Use the `computer_*` tools provided by the **Computer Use** plugin for desktop-level GUI automation:

1. **Observe first**: Call `computer_screenshot` (and optionally `computer_windows` with `action: "list"`) to inspect the current desktop state and logical screen dimensions.
2. **Mouse actions**: Call `computer_mouse` using logical screen coordinates from `computer_screenshot` (`move`, `left_click`, `right_click`, `double_click`, `middle_click`, `drag`, `scroll`).
3. **Keyboard actions**: Call `computer_keyboard` with `action: "type"` for Unicode text, or `action: "key"` / `"hotkey"` with `keys` (e.g. `["esc"]`, `["ctrl", "c"]`).
4. **Verify**: Take another `computer_screenshot` after actions to confirm the visual outcome.
