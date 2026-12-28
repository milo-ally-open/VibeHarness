import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { renderToStaticMarkup } from "react-dom/server";
import { LuShieldAlert } from "react-icons/lu";
import { AutomationView, defaultAutomationModel, defaultAutomationPermission, defaultAutomationReasoning } from "./automationView.js";
import { translate } from "../I18n/i18n.js";
import { CustomSelect } from "../Settings/customSelect.js";
import { ProviderIcon } from "../Models/providerIcon.js";

test("automation page renders the responsive scheduler shell and task creation control", () => {
  const html = renderToStaticMarkup(<AutomationView
    models={[{ id: "openai/test", displayName: "Test model", reasoningEfforts: [{ value: "high", label: "High" }] }]}
    workspaces={[{ id: "ws-one", name: "Workspace One" }, { id: "ws-two", name: "Workspace Two" }]}
    currentWorkspaceId="ws-one"
    currentModel="openai/test"
    currentReasoningEffort="high"
    onOpenSession={() => undefined}
    onConfirmFullAccess={() => undefined}
  />);
  expect(html).toContain("mc-automation-view");
  expect(html).toContain(translate("automation.viewWorkspace"));
  expect(html).toContain("Workspace One");
  const component = readFileSync(new URL("./automationView.tsx", import.meta.url), "utf8");
  expect(component).toContain("translate(\"automation.taskWorkspace\")");
  expect(component).toContain("className=\"mc-automation-workspace__select\"");
  expect(component).toContain("options={workspaces.map((item) => ({ value: item.id, label: item.name }))}");
  expect(component).toContain("taskWorkspaceId");
  expect(component).toContain("selectedWorkspaceId");
  expect(component).toContain("request(\"/api/automations\", { method: \"POST\", body: JSON.stringify(body) }, taskWorkspaceId)");
  expect(component).toContain("disabled={editing !== null}");
  expect(component).toContain("x-vibeharness-workspace");
  expect(html).toContain(translate("automation.create"));
  expect(html).toContain("mc-automation-list");
  expect(html).toContain(translate("automation.loading"));
});

test("automation styles provide theme-aware controls and responsive field/history layouts", () => {
  const css = readFileSync(new URL("../styles.css", import.meta.url), "utf8");
  expect(css).toContain(".mc-automation-workspace > .mc-automation-workspace__select");
  expect(css).toContain(".mc-automation-editor__grid");
  expect(css).toContain("grid-template-columns: repeat(2, minmax(0, 1fr))");
  expect(css).toContain(".mc-automation-field > .mc-select__trigger");
  expect(css).toContain(".mc-automation-field > .mc-composer__access");
  expect(css).not.toContain(".mc-automation-field select");
  expect(css).toContain("@media (max-width: 760px)");
  expect(css).toContain(".mc-automation-history__state[data-status=\"waiting_approval\"]");
});

test("scheduler custom selects keep provider and permission icons in the selected value", () => {
  const html = renderToStaticMarkup(<>
    <CustomSelect
      value="openai/test"
      ariaLabel="Model"
      options={[{ value: "openai/test", label: "Test model", icon: <ProviderIcon provider="openai" size={16} /> }]}
      onChange={() => undefined}
    />
    <CustomSelect
      value="full"
      ariaLabel="Tool permissions"
      className="mc-composer__access"
      valueClassName="mc-composer__pilllabel"
      dataMode="full"
      options={[{ value: "full", label: "Full access", icon: <LuShieldAlert size={14} /> }]}
      onChange={() => undefined}
    />
  </>);
  expect(html).toContain("mc-select__trigger mc-composer__access");
  expect(html).toContain('data-mode="full"');
  expect(html).toContain("mc-composer__pilllabel");
  expect(html).toContain("Test model");
  expect(html).toContain("Full access");
  expect(html.match(/<svg/g)?.length).toBeGreaterThan(0);
});

test("new automations inherit chat defaults while legacy task edits retain safe service defaults", () => {
  expect(defaultAutomationPermission()).toBe("auto");
  expect(defaultAutomationModel(undefined, "openai/gpt-current")).toBe("openai/gpt-current");
  expect(defaultAutomationReasoning(undefined, "high")).toBe("high");
  expect(defaultAutomationPermission({ permissionMode: undefined })).toBe("ask");
  expect(defaultAutomationModel({ model: undefined }, "openai/gpt-current")).toBe("");
  expect(defaultAutomationReasoning({ reasoningEffort: undefined }, "high")).toBe("");
});
