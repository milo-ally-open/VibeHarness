---
name: computer-use
description: Automate native desktop GUI interactions across Windows, macOS, and Linux via mcp__computer_use__* tools (screenshot, mouse, keyboard, windows, wait). Use when asked to inspect the desktop screen, click or double-click desktop icons or native app controls, drag, scroll, type text, send OS hotkeys, manage window focus, or wait for desktop applications to launch.
---

# Computer Use (`mcp__computer_use__*`)

Native TypeScript desktop automation backed by OS-level input APIs (`bun:ffi` `user32.dll`/`dwmapi.dll` on Windows, `cliclick`/JXA on macOS, `xdotool`/`wmctrl` on Linux) and Electron desktop capture.

## 1. Pre-Flight & Availability Guard
- Confirm `mcp__computer_use__screenshot`, `mouse`, `keyboard`, `windows`, and `wait` are present in the active tool surface.
- If missing, inform the user to enable **Computer Use** in **Marketplace -> Official**, then stop. Do not fabricate shell workarounds for GUI actions unless explicitly requested.

## 2. Deterministic Observe -> Act -> Verify Loop
1. **Enter Session & Observe**: Call `mcp__computer_use__session(action="enter")` (or `screenshot` directly, which auto-enters Computer Use takeover mode with glowing screen borders and `Esc` interrupt support). Always call `mcp__computer_use__screenshot` before targeting coordinates. Optionally call `mcp__computer_use__windows(action="list")` to inspect `foregroundWindow` and real visible windows (`zOrder`).
2. **Coordinate Space (Zero Manual Scaling)**: Pass pixel coordinates observed directly in the screenshot image (`coordinateSpace="image"`, default). Host scaling to logical/physical screen pixels is automatic. Pass `coordinateSpace="logical"` only when reusing coordinates returned by `windows(action="list")`.
3. **Act**: Execute one atomic `mouse`, `keyboard`, or `windows` call.
4. **Verify Feedback**: Inspect `feedback.foregroundWindow`, `feedback.windowUnderCursor`, and `logicalPos` in the tool response immediately. Confirm the intended window received focus or hit before sending follow-up keys.
5. **Wait, Re-Capture & Exit**: After launching an app (`double_click` or `enter`), call `mcp__computer_use__wait(windowTitle="...", timeoutMs=8000)` instead of blind polling, then call `screenshot` to confirm visual state. When the desktop task finishes, call `mcp__computer_use__session(action="exit")` to turn off the border glow. If any call reports that the user exited Computer Use mode via `Esc` / Stop, do NOT treat it as an Agent abort — desktop control was returned to the user, so you may explain/ask the user or call `mcp__computer_use__session(action="enter")` again when appropriate.

## 3. Atomic Tool Matrix

| Tool | Actions / Parameters | Notes |
| --- | --- | --- |
| `mcp__computer_use__screenshot` | `region?: { x, y, width, height }` | Returns PNG + `imageWidth x imageHeight` and `logicalWidth x logicalHeight`. |
| `mcp__computer_use__mouse` | `action`: `move`, `left_click`, `right_click`, `double_click`, `triple_click`, `middle_click`, `mouse_down`, `mouse_up`, `drag`, `scroll`<br>`x, y`, `toX?, toY?`, `deltaX?, deltaY?`, `button?`, `modifiers?`, `coordinateSpace?` | Native OS `SendInput` absolute coordinates; returns `feedback.foregroundWindow` and `feedback.windowUnderCursor`. |
| `mcp__computer_use__keyboard` | `action`: `type`, `key`, `hotkey`, `key_down`, `key_up`<br>`text?`, `keys?` | Always verify `foregroundWindow` before sending keys. |
| `mcp__computer_use__windows` | `action`: `list` \| `focus`, `title?` | Filters minimized/cloaked ghost windows. Pass `title="Desktop"` to focus desktop icons. |
| `mcp__computer_use__wait` | `ms?`, `windowTitle?`, `timeoutMs?` | Use `windowTitle` to wait for a newly launched window. |

## 4. Focus & Double-Click Protocol
- **Launching Desktop Icons**: Prefer `mouse(action="double_click", x, y)` directly on the icon center. If an icon is already selected and you want to open it via keyboard, call `windows(action="focus", title="Desktop")` first and verify `feedback.foregroundWindow`, then send `keyboard(action="key", keys=["enter"])`.
- **Preventing Focus Hijack**: Never assume a click outside the target window kept focus; check `feedback.foregroundWindow` after every action.
- **Safety**: Do not type passwords or secrets unless explicitly instructed by the user in the current turn, and never echo secrets in summaries.

## 5. Error Recovery Matrix

| Error Signal | Cause | Action |
| --- | --- | --- |
| `HTTP 401` / `Desktop host authentication failed` | Plugin bridge token out of sync with desktop host | Permanent until reloaded. Ask user to disable & re-enable `computer-use` in Marketplace or restart VibeHarness. |
| `Desktop host bridge unreachable` | Desktop host restarting or busy | Retry once after `wait(ms=1000)`; if still failing, report endpoint error. |
| `Timed out waiting for window` | App slow to start or minimized/backgrounded | Call `windows(action="list")` and `screenshot` to inspect actual state before retrying. |

For full key names, modifier combinations, and platform notes, read `references/atomic-operations.md` inside this plugin directory.
