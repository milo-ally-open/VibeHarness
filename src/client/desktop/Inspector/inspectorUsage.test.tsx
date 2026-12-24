import { expect, test } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";
import { InspectorUsage } from "./inspectorUsage.js";

test("marks estimated token usage as a live estimate instead of provider-reported data", () => {
  const markup = renderToStaticMarkup(<InspectorUsage
    hitRate={null}
    inputTokens={120}
    outputTokens={18}
    cacheReadTokens={null}
    cacheWriteTokens={null}
    estimated
  />);

  expect(markup).toContain("Token 构成 · 实时估算");
  expect(markup).toContain("120");
  expect(markup).toContain("18");
});
