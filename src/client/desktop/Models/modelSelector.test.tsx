import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { renderToStaticMarkup } from "react-dom/server";
import { translateReasoningEffort } from "../I18n/i18n.js";
import { ModelSelector } from "./modelSelector.js";

test("model selector keeps effort in the trigger and exposes the effort submenu instead of a slider", () => {
  const html = renderToStaticMarkup(<ModelSelector
    models={[
      {
        id: "openai/model-a",
        provider: "openai",
        displayName: "GPT model A",
        reasoningEfforts: [{ value: "low" }, { value: "medium" }, { value: "high" }, { value: "extra_high" }],
        recommendedReasoningEffort: "medium",
      },
    ]}
    selectedId="openai/model-a"
    reasoningEffort="high"
    onSelect={() => undefined}
    onReasoningEffortChange={() => undefined}
    onManage={() => undefined}
  />);
  expect(html).toContain("GPT model A");
  expect(html).toContain(translateReasoningEffort("high", "High"));
  expect(html).toContain("mc-model-trigger__effort");

  const source = readFileSync(new URL("./modelSelector.tsx", import.meta.url), "utf8");
  expect(source).toContain("mc-model-effort-popover");
  expect(source).toContain("model.intensity");
  expect(source).toContain("role=\"option\"");
  expect(source).not.toContain("type=\"range\"");
  expect(source).not.toContain("model.thinkingEffort");
  expect(source).not.toContain("mc-model-popover__effort-open");
});
