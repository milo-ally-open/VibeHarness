import { expect, test } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";
import { LearningView } from "./learningView.js";

test("learning settings query the selected workspace without distillation or usage controls", () => {
  const html = renderToStaticMarkup(
    <LearningView
      workspace="E:/workspace/alpha"
      workspaces={["E:/workspace/alpha", "E:/workspace/beta"]}
      workspaceNames={{ "E:/workspace/alpha": "Alpha", "E:/workspace/beta": "Beta" }}
    />,
  );

  expect(html).toContain("学习");
  expect(html).toContain("查询工作区");
  expect(html).toContain("Alpha · E:/workspace/alpha");
  expect(html).toContain("E:/workspace/alpha");
  expect(html).toContain("刷新");
  expect(html).not.toContain("蒸馏当前对话");
  expect(html).not.toContain("今日模型调用");
  expect(html).not.toContain("蒸馏聚焦");
  expect(html).not.toContain("清除已学习内容");
  expect(html).not.toContain('type="checkbox"');
  expect(html).not.toContain("自动学习");
  expect(html).not.toContain("全局（所有工作区可用）");
});
