import { describe, expect, test } from "bun:test";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { setLocale } from "../I18n/i18n.js";
import { BranchSwitchErrorNotice, isGitCheckoutConflict } from "./branchSwitchError.js";

describe("isGitCheckoutConflict", () => {
  test("recognizes a structured conflict even when Git localizes its message", () => {
    expect(isGitCheckoutConflict("本地文件会被覆盖", "git_checkout_conflict")).toBe(true);
  });

  test("recognizes the local edits checkout protection message", () => {
    expect(isGitCheckoutConflict("error: Your local changes to the following files would be overwritten by checkout:\n  src/main.ts\nPlease commit your changes or stash them before you switch branches.\nAborting")).toBe(true);
  });

  test("does not classify unrelated git failures as checkout conflicts", () => {
    expect(isGitCheckoutConflict("fatal: not a git repository")).toBe(false);
  });

  test("shows a short localized conflict, a Git workbench action, and collapsed diagnostics", () => {
    setLocale("zh-CN");
    const markup = renderToStaticMarkup(React.createElement(BranchSwitchErrorNotice, {
      error: "Your local changes would be overwritten by checkout",
      onOpenGit: () => undefined,
      className: "mc-composer__branch-error",
    }));
    expect(markup).toContain("切换分支被阻止");
    expect(markup).toContain("打开 Git 工作台");
    expect(markup).toContain("mc-composer__branch-error");
    expect(markup).toContain("<details");
    expect(markup).not.toContain("open=\"\"");
  });
});
