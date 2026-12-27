import { expect, test } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";
import { InspectorSpeedCurve } from "./inspectorSpeedCurve.js";

test("labels curve sample count as model calls rather than tool calls", () => {
  const emptyMarkup = renderToStaticMarkup(<InspectorSpeedCurve samples={[]} />);
  expect(emptyMarkup).toContain("完成模型调用后显示速度曲线。");

  const activeMarkup = renderToStaticMarkup(<InspectorSpeedCurve samples={[210.4, 285.1, 312.0]} />);
  expect(activeMarkup).toContain("生成速度 · Token/s");
  expect(activeMarkup).toContain("3 次模型调用");
});
