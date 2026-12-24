# Browser Use End-to-End Workflow Patterns

## 1. Form Fill & Submit Pattern
1. `navigate(url)` -> `snapshot()`
2. For each input: `type(ref="eN", text="...", clearFirst=true)`
3. For dropdowns: `select(ref="eM", label="...")`
4. Submit: `click(ref="eSubmit")` (or `submit=true` on the final `type`)
5. Verify state transition: `wait(text="...")` or `wait(selector="...")` -> `snapshot()` / `screenshot()`

## 2. Hover-to-Reveal Menu Pattern
1. `hover(ref="eMenuTrigger")`
2. `wait(selector=".dropdown-menu", timeoutMs=3000)`
3. `snapshot()` to capture newly mounted menu item `ref`s -> `click(ref="eMenuItem")`

## 3. Inline / Canvas Edit Pattern
1. `click(ref="eEditableCell", clickCount=2)` to enter edit mode
2. `press(keys=["ctrl", "a"])` -> `type(text="new value", submit=true)`
3. `screenshot()` to verify visual update

## 4. Local Workspace HTML Preview
- Use `preview(path="dist/index.html")` for workspace-relative files or `preview(html="...")` for quick isolated UI verification without touching disk.
