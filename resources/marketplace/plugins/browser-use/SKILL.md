---
name: browser-use
description: Control the embedded VibeHarness Chromium browser via mcp__browser_use__* tools (navigate, snapshot, click, hover, scroll, drag, type, press, select, wait, screenshot, preview, back, forward, reload). Use when opening web pages, filling forms, clicking UI controls, inspecting DOM refs, previewing workspace HTML, or verifying live frontend behavior.
---

# Browser Use (`mcp__browser_use__*`)

Deterministic web automation inside the embedded VibeHarness browser panel.

## 1. Pre-Flight & Availability Guard
- Confirm `mcp__browser_use__*` tools are registered in the active tool surface.
- If missing, instruct the user to enable **Browser Use** in **Marketplace -> Official** and stop.

## 2. Snapshot-First Deterministic Loop
1. **Navigate / Preview**: Call `mcp__browser_use__navigate(url)` (HTTP/HTTPS) or `mcp__browser_use__preview(path | html)` (local workspace files/snippets).
2. **Inspect Structure (`snapshot` first)**: Call `mcp__browser_use__snapshot()` before interacting. `snapshot` returns compact interactive elements with stable `ref` IDs (`e0`, `e1`, ...) and bounding boxes, minimizing token cost compared to raw screenshots.
3. **Target by `ref` First**: Pass `ref` (e.g., `e4`) to `click`, `hover`, `type`, `select`, or `drag`. Use viewport `(x, y)` coordinates only for canvas/custom controls absent from the DOM snapshot.
4. **Explicit Waits Over Blind Retries**: After navigation, form submission, or async UI transitions, call `mcp__browser_use__wait(selector="..." | text="...")` instead of fixed sleeps or blind clicks.
5. **Visual Verification**: Call `mcp__browser_use__screenshot()` when layout, styling, canvas rendering, or non-DOM visual confirmation is needed, and re-run `snapshot()` whenever the DOM mutates.

## 3. Atomic Tool Matrix

| Tool | Purpose | Key Parameters |
| --- | --- | --- |
| `mcp__browser_use__navigate` | Open URL and wait for load | `url` (`http://` or `https://`) |
| `mcp__browser_use__snapshot` | Read interactive DOM tree & `ref` IDs | None (`readOnly`) |
| `mcp__browser_use__click` | Single/double/triple, left/right/middle click | `ref` or `x, y`; `button?`, `clickCount?`, `modifiers?` |
| `mcp__browser_use__hover` | Trigger hover menus & tooltips | `ref` or `x, y` |
| `mcp__browser_use__scroll` | Wheel scroll on page or target element | `deltaX?`, `deltaY?`, `ref?` or `x?, y?` |
| `mcp__browser_use__drag` | Drag-and-drop between elements/points | `fromRef` or `fromX, fromY`; `toRef` or `toX, toY` |
| `mcp__browser_use__type` | Input text into element or active focus | `text`, `ref?`, `clearFirst?`, `submit?` |
| `mcp__browser_use__press` | Send key or hotkey (`['ctrl', 'a']`) | `key?` or `keys?` |
| `mcp__browser_use__select` | Choose `<select>` option | `ref`, `value?` or `label?` |
| `mcp__browser_use__wait` | Wait for selector, text, or fixed ms | `selector?`, `text?`, `ms?`, `timeoutMs?` |
| `mcp__browser_use__screenshot` | Capture current viewport or full page | `fullPage?` |
| `mcp__browser_use__preview` | Serve local workspace file or inline HTML | `path?` or `html?` |
| `mcp__browser_use__back` / `forward` / `reload` | Session history & page refresh | None |

## 4. Safety & Auth Boundaries
- **No Credential Exfiltration**: Never write user passwords/tokens into workspace files, memory, or final summaries.
- **Anti-Bot / CAPTCHA**: If a page presents a CAPTCHA or human verification gate, stop and ask the user to complete it directly in the embedded browser panel.

## 5. Error Recovery Matrix

| Error Signal | Cause | Action |
| --- | --- | --- |
| `HTTP 401` / `Browser bridge authentication failed` | Plugin bridge token out of sync with desktop host | Permanent until reloaded. Ask user to disable & re-enable `browser-use` in Marketplace or restart VibeHarness. |
| `找不到元素 eN` | Page DOM updated since last snapshot | Re-run `snapshot()` to obtain fresh `ref` IDs; never guess `ref` numbers. |
| `Browser bridge unreachable` | Desktop host restarting | Wait briefly and retry once; if persistent, report the endpoint error. |

For multi-step patterns (forms, modals, dynamic lists, local preview verification), read `references/workflows.md` inside this plugin directory.
