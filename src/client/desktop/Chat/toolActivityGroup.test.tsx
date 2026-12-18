import { expect, test } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";
import { ToolActivityGroup } from "./toolActivityGroup.js";

test("keeps the latest completed tool activity expanded after the run ends", () => {
  const markup = renderToStaticMarkup(<ToolActivityGroup
    events={[
      { type: "tool_result", callId: "read-1", tool: "read", result: "content" },
    ]}
    running={false}
    defaultOpen
    renderEvent={(event) => <span>{String(event.tool)}</span>}
  />);

  expect(markup).toContain('aria-expanded="true"');
  expect(markup).toContain("read");
});

test("keeps older completed tool activity collapsed by default", () => {
  const markup = renderToStaticMarkup(<ToolActivityGroup
    events={[
      { type: "tool_result", callId: "read-1", tool: "read", result: "content" },
    ]}
    running={false}
    renderEvent={(event) => <span>{String(event.tool)}</span>}
  />);

  expect(markup).toContain('aria-expanded="false"');
  expect(markup).not.toContain("<span>read</span>");
});
