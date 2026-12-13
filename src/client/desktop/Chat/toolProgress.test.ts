import { expect, test } from "bun:test";
import { toolPreparingLabel, toolProgressTarget } from "./toolProgress.js";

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
