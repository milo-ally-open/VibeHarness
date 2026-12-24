---
name: control-browser
description: "Use when opening, navigating, inspecting, testing, clicking, typing, filling, screenshotting, or verifying web pages and local HTTP targets (localhost, 127.0.0.1, ::1) inside VibeHarness, including browser/web-UI automation, rendered-page scraping, frontend checks, and visible page-state reading. Prefer this over Computer Use for anything that stays inside a web page, unless the user explicitly asks for Computer Use."
---

# Browser Control (`browser-use` plugin)

Use this skill for browser and web-UI automation inside VibeHarness's built-in browser.

## Prerequisites

The browser tools are provided by the official **`browser-use` (Browser Use 浏览器自动化)** plugin in the VibeHarness Marketplace.

- If `browser_navigate`, `browser_snapshot`, `browser_click`, `browser_type`, and `browser_screenshot` are available in your tool list, use them directly.
- If they are **not** available in your tool list, stop and ask the user to install and enable **Browser Use 浏览器自动化 (`browser-use`)** in **插件市场 → 官方** (or enable it under **我的**), then retry. Do **not** look for `mcp__node_repl__js` or `browser-client.mjs` — VibeHarness does not use Node REPL for browser control.

## Core Workflow

1. **Navigate or Preview**
   - `browser_navigate({ url })`: Open an `http://` or `https://` URL (including `http://127.0.0.1:<port>` / `http://localhost:<port>`).
   - `browser_preview({ html, path, title })`: Preview inline HTML or a relative workspace HTML file.
2. **Inspect Interactive Elements**
   - `browser_snapshot({})`: Returns the current URL, title, and visible interactive elements with `ref` IDs (`e0`, `e1`, ...), labels, roles, values, and bounding boxes.
3. **Interact**
   - `browser_click({ ref })` or `browser_click({ x, y })`: Click a link, button, or input.
   - `browser_type({ ref, text, submit })`: Type text into an input (optionally set `submit: true` to press Enter).
   - `browser_back({})` / `browser_reload({})`: Navigate back or reload the current page.
4. **Verify Visually**
   - `browser_screenshot({ fullPage })`: Capture a screenshot of the built-in browser page to visually verify layout, state, and results.

## Guidelines

- Always inspect `browser_snapshot` before clicking or typing by `ref`, and re-snapshot after navigation or DOM updates because `ref` IDs are regenerated per snapshot.
- Never fall back to `curl`, `web_fetch`, or external system browsers for interactive web-UI tasks unless the user explicitly asks.
