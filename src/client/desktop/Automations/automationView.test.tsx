import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { renderToStaticMarkup } from "react-dom/server";
import { AutomationView, defaultAutomationModel, defaultAutomationPermission, defaultAutomationReasoning } from "./automationView.js";
import { translate } from "../I18n/i18n.js";

test("automation page renders the responsive scheduler shell and task creation control", () => {
  const html = renderToStaticMarkup(<AutomationView
    models={[{ id: "openai/test", displayName: "Test model", reasoningEfforts: [{ value: "high", label: "High" }] }]}
    currentModel="openai/test"
    currentReasoningEffort="high"
    onOpenSession={() => undefined}
    onConfirmFullAccess={() => undefined}
  />);
  expect(html).toContain("mc-automation-view");
  expect(html).toContain(translate("automation.create"));
  expect(html).toContain("mc-automation-list");
  expect(html).toContain(translate("automation.loading"));
});

test("automation styles provide theme-aware controls and responsive field/history layouts", () => {
  const css = readFileSync(new URL("../styles.css", import.meta.url), "utf8");
  expect(css).toContain(".mc-automation-editor__grid");
  expect(css).toContain("grid-template-columns: repeat(2, minmax(0, 1fr))");
  expect(css).toContain("color-scheme: inherit");
  expect(css).toContain(".mc-automation-field select option");
  expect(css).toContain("@media (max-width: 760px)");
  expect(css).toContain(".mc-automation-history__state[data-status=\"waiting_approval\"]");
});

test("new automations inherit chat defaults while legacy task edits retain safe service defaults", () => {
  expect(defaultAutomationPermission()).toBe("auto");
  expect(defaultAutomationModel(undefined, "openai/gpt-current")).toBe("openai/gpt-current");
  expect(defaultAutomationReasoning(undefined, "high")).toBe("high");
  expect(defaultAutomationPermission({ permissionMode: undefined })).toBe("ask");
  expect(defaultAutomationModel({ model: undefined }, "openai/gpt-current")).toBe("");
  expect(defaultAutomationReasoning({ reasoningEffort: undefined }, "high")).toBe("");
});
