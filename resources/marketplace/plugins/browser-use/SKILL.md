---
name: browser-use
description: Control the built-in VibeHarness browser to navigate URLs, inspect interactive snapshots, click elements, type text, capture screenshots, and preview local HTML.
---

# Browser Use Skill

Use the `browser_*` tools provided by the **Browser Use** plugin to interact with web pages and local HTTP apps inside VibeHarness:

1. **Navigate**: Call `browser_navigate` with an `http://` or `https://` URL (or `browser_preview` for local HTML / workspace HTML files).
2. **Inspect**: Call `browser_snapshot` to get interactive element refs (`e0`, `e1`, ...), labels, and bounding boxes.
3. **Act**: Use `browser_click` (by `ref` or `x`/`y` coordinates) and `browser_type` (with `submit: true` when submitting a form).
4. **Verify**: Call `browser_screenshot` to visually inspect the rendered page, or `browser_back` / `browser_reload` to navigate history.
