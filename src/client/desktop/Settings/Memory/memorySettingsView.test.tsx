import { expect, test } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";
import { FreshContextNotice, MemoryActivityPanel, MemorySettingsView } from "./memorySettingsView.js";

test("memory settings explain and expose separate master and automatic extraction controls", () => {
  const html = renderToStaticMarkup(<MemorySettingsView />);

  expect(html).toContain("记忆");
  expect(html).toContain("加载保存的上下文");
  expect(html).toContain("AGENTS.md/CLAUDE.md");
  expect(html).toContain("当前会话历史不会清除");
  expect(html).toContain("自动提取长期记忆");
  expect(html).toContain('role="switch"');
  expect(html).toContain('aria-label="加载保存的上下文"');
  expect(html).toContain('aria-label="自动提取长期记忆"');
  expect(html).toContain("正在读取记忆设置");
  expect(html).toContain("正在读取自动记忆记录");
});

test("memory activity shows safe metadata without full paths", () => {
  const html = renderToStaticMarkup(<MemoryActivityPanel
    loading={false}
    error={false}
    onRefresh={() => undefined}
    entries={[{
      at: "2026-12-27T12:30:00.000Z",
      scope: "project",
      name: "E:\\private\\project-alpha\\memory\\review-notes.md",
      action: "updated",
      workspace: "E:\\private\\project-alpha",
    }, {
      at: "2026-12-27T12:35:00.000Z",
      scope: "user",
      name: "C:\\Users\\private\\global-notes.md",
      action: "written",
      workspace: "C:\\Users\\private\\should-not-show",
    }]}
  />);

  expect(html).toContain("review-notes.md");
  expect(html).toContain("project-alpha");
  expect(html).toContain("已更新");
  expect(html).toContain("global-notes.md");
  expect(html).toContain("全局记忆");
  expect(html).not.toContain("E:\\private");
  expect(html).not.toContain("C:\\Users\\private");
  expect(html).not.toContain("memory\\review-notes");
});

test("disabled saved context explains session history and offers a fresh chat", () => {
  const html = renderToStaticMarkup(<FreshContextNotice onStartFreshSession={() => undefined} />);

  expect(html).toContain("当前会话已发送的消息");
  expect(html).toContain("新建空白会话");
  expect(html).toContain('class="mc-memory-settings__fresh-chat"');
});

test("memory activity has loading, empty, and safe error states", () => {
  const panel = (loading: boolean, error: boolean) => renderToStaticMarkup(
    <MemoryActivityPanel entries={[]} loading={loading} error={error} onRefresh={() => undefined} />,
  );

  expect(panel(true, false)).toContain("正在读取自动记忆记录");
  expect(panel(false, false)).toContain("还没有自动记忆变更记录");
  expect(panel(false, true)).toContain("暂时无法读取自动记忆记录");
  expect(panel(false, true)).toContain("重试");
});
