import { expect, test } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";
import { InspectorTools } from "./inspectorTools.js";
import { translate } from "../I18n/i18n.js";

test("inspector tool buttons no longer show unsupported keyboard shortcut hints", () => {
  const noop = () => undefined;
  const html = renderToStaticMarkup(<InspectorTools
    onOpenWorkspace={noop}
    onOpenQuickOpen={noop}
    onRevealWorkspace={noop}
    onOpenSearch={noop}
    onOpenReview={noop}
    onOpenSubagents={noop}
    onOpenGoal={noop}
    onOpenPlan={noop}
    onOpenSideChat={noop}
    onOpenTerminal={noop}
    onOpenBrowser={noop}
  />);
  expect(html).toContain(translate("tool.files"));
  expect(html).toContain(translate("tool.search"));
  expect(html).toContain(translate("tool.terminal"));
  expect(html).not.toContain("<kbd>");
  expect(html).not.toContain("Ctrl+");
});
