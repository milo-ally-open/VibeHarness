import { expect, test } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";
import { LearningView } from "./learningView.js";

test("renders workspace selector and active skill distillation controls without auto-learning or global scope toggle", () => {
  const html = renderToStaticMarkup(
    <LearningView
      workspace="E:/workspace/alpha"
      workspaces={["E:/workspace/alpha", "E:/workspace/beta"]}
      workspaceNames={{ "E:/workspace/alpha": "Alpha", "E:/workspace/beta": "Beta" }}
    />,
  );

  expect(html).toContain("主动学习");
  expect(html).toContain("保存到工作区");
  expect(html).toContain("Alpha · E:/workspace/alpha");
  expect(html).toContain("E:/workspace/alpha");
  expect(html).toContain("蒸馏当前对话");
  expect(html).toContain("刷新");
  expect(html).not.toContain('type="checkbox"');
  expect(html).not.toContain("自动学习");
  expect(html).not.toContain("全局（所有工作区可用）");
});
