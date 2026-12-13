import { expect, test } from "bun:test";
import {
  toolPreparingLabel,
  toolProgressPlaceholder,
  toolProgressTarget,
} from "./toolProgress.js";

test("labels task, write, edit, and general tool preparation", () => {
  expect(toolPreparingLabel({ count: 2, names: ["task", "task"] }))
    .toBe("正在准备 2 个子 Agent");
  expect(toolPreparingLabel({ count: 1, names: ["write"] })).toBe("正在准备写入");
  expect(toolPreparingLabel({ count: 1, names: ["multi_edit"] })).toBe("正在准备修改");
  expect(toolPreparingLabel({ count: 2, names: ["read", "grep"] }))
    .toBe("正在准备 2 个工具调用");
});

test("shows the target path only after the model has completed it", () => {
  expect(toolProgressTarget({ count: 1, names: ["write"], path: "src/main.ts" }))
    .toBe("正在准备写入 · src/main.ts");
  expect(toolProgressTarget({ count: 1, names: ["write"] })).toBeUndefined();
  expect(toolPreparingLabel({ count: 0 })).toBeNull();
});

test("creates a temporary write/edit row only for a consistent tool batch", () => {
  expect(toolProgressPlaceholder({
    count: 1,
    names: ["write"],
    path: "src/main.ts",
  })).toEqual({ tool: "write", path: "src/main.ts" });
  expect(toolProgressPlaceholder({ count: 2, names: ["edit", "multi_edit"] }))
    .toEqual({ tool: "edit" });
  expect(toolProgressPlaceholder({ count: 2, names: ["write", "read"] })).toBeNull();
  expect(toolProgressPlaceholder({ count: 1, names: ["write"] })).toEqual({ tool: "write" });
});
