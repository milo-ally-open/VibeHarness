---
name: browser-use
description: "Control VibeHarness's built-in browser to open URLs, inspect interactive snapshots, click elements, type text, capture screenshots, and preview local HTML."
---

# Browser Use (`browser-use` plugin)

Use this skill for browser and web-UI automation inside VibeHarness's built-in browser.

## Prerequisites

The browser tools are provided by the official **`browser-use` (Browser Use 浏览器自动化)** plugin in the VibeHarness Marketplace:
- If `browser_navigate`, `browser_snapshot`, `browser_click`, `browser_type`, and `browser_screenshot` are available in your tool list, use them directly.
- If they are **not** available, ask the user to install and enable **Browser Use 浏览器自动化 (`browser-use`)** in **插件市场 → 官方**, then retry.

## Core Workflow

1. **Navigate or Preview**: `browser_navigate({ url })` for `http://` / `https://` URLs, or `browser_preview({ html, path, title })` for local HTML.
2. **Inspect**: `browser_snapshot({})` to get current URL, title, and visible interactive elements with `ref` IDs (`e0`, `e1`, ...) and bounding boxes.
3. **Interact**: `browser_click({ ref })` or `browser_click({ x, y })`, `browser_type({ ref, text, submit })`, `browser_back({})`, `browser_reload({})`.
4. **Verify**: `browser_screenshot({ fullPage })` to visually inspect the rendered page.
