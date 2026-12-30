import { describe, expect, test } from "bun:test";
import { attachmentReferences } from "./composerAttachments.js";
import { parseUserMessage, replaceUserMessageBody, userMessagePlainText } from "./userReferences.js";

describe("parseUserMessage", () => {
  test("leaves ordinary user text unchanged", () => {
    expect(parseUserMessage("帮我解释这个函数")).toEqual({
      command: null,
      attachments: [],
      chips: [],
      body: "帮我解释这个函数",
    });
  });

  test("parses attachment, skill, and plugin headers before the body", () => {
    expect(parseUserMessage([
      "【附件】src/ · E:/project/src/",
      "【技能引用】前端规范 · frontend-rules",
      "【插件引用】自动提交 · auto-commit",
      "",
      "检查这个工作区",
    ].join("\n"))).toEqual({
      command: null,
      attachments: [{ name: "src", path: "E:/project/src/", isDirectory: true }],
      chips: [
        { kind: "skill", id: "frontend-rules", name: "前端规范" },
        { kind: "plugin", id: "auto-commit", name: "自动提交" },
      ],
      body: "检查这个工作区",
    });
  });

  test("parses plugin command headers and following attachment lines", () => {
    expect(parseUserMessage([
      "【插件命令】部署 · deploy-plugin · deploy",
      "【附件】release/ · E:/project/release/",
      "",
      "/deploy production",
    ].join("\n"))).toEqual({
      command: {
        name: "部署",
        pluginId: "deploy-plugin",
        command: "deploy",
      },
      attachments: [{ name: "release", path: "E:/project/release/", isDirectory: true }],
      chips: [],
      body: "/deploy production",
    });
  });

  test("shows composer file references as attachment chips without changing the Agent message format", () => {
    const references = attachmentReferences([
      { name: "spec.pdf", path: "docs/spec.pdf" },
      { name: "budget.xlsx", path: "reports/final budget.xlsx" },
      { name: "src", path: "src/" },
    ]);
    const message = `Please inspect these files.\n\n${references}`;
    const parsed = parseUserMessage(message);
    expect(parsed).toEqual({
      command: null,
      attachments: [
        { name: "spec.pdf", path: "docs/spec.pdf" },
        { name: "final budget.xlsx", path: "reports/final budget.xlsx" },
        { name: "src", path: "src/", isDirectory: true },
      ],
      chips: [],
      body: "Please inspect these files.",
    });
    expect(userMessagePlainText(message)).toBe("Please inspect these files.");
    expect(replaceUserMessageBody(message, "Review the file contents"))
      .toBe(`Review the file contents\n\n${references}`);
  });

  test("restores quoted file names containing a quote", () => {
    const path = 'docs/a"b.md';
    const message = `Open it\n\n${attachmentReferences([{ name: "a", path }])}`;
    expect(parseUserMessage(message).attachments).toEqual([{
      name: 'a"b.md',
      path,
    }]);
  });

  test("preserves POSIX backslashes in quoted workspace file names", () => {
    const path = String.raw`docs/a\b.md`;
    const message = `Open it\n\n${attachmentReferences([{ name: "a\\b.md", path }])}`;
    expect(parseUserMessage(message).attachments).toEqual([{ name: "a\\b.md", path }]);
  });

  test("keeps quoted references in authored prose unless the whole trailing section is file references", () => {
    const message = 'The syntax example is @"docs/example.md" and should stay visible.';
    expect(parseUserMessage(message)).toEqual({
      command: null,
      attachments: [],
      chips: [],
      body: message,
    });
  });

  test("copies authored text and preserves a header-only message", () => {
    expect(userMessagePlainText("【技能引用】前端规范 · frontend-rules\n\n修正布局"))
      .toBe("修正布局");
    const headerOnly = "【附件】main.ts · E:/project/main.ts";
    expect(userMessagePlainText(headerOnly)).toBe(headerOnly);
  });

  test("edits only the authored body and preserves structured references", () => {
    const original = "【附件】src/ · E:/project/src/\n【技能引用】前端规范 · frontend-rules\n\n修正布局";
    expect(replaceUserMessageBody(original, "重新检查组件\n"))
      .toBe("【附件】src/ · E:/project/src/\n【技能引用】前端规范 · frontend-rules\n\n重新检查组件");
    expect(replaceUserMessageBody("旧请求", "新请求")).toBe("新请求");
  });
});
