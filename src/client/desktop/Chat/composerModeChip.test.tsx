import { expect, test } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";
import { ComposerModeChip } from "./composerModeChip.js";
import { visibleComposerMode } from "./slashCommands.js";

test("the selected plan, goal, and learn modes have persistent composer chips", () => {
  const plan = renderToStaticMarkup(<ComposerModeChip mode="plan" onExit={() => undefined} />);
  const goal = renderToStaticMarkup(<ComposerModeChip mode="goal" onExit={() => undefined} />);
  const learn = renderToStaticMarkup(<ComposerModeChip mode="learn" onExit={() => undefined} />);
  const normal = renderToStaticMarkup(<ComposerModeChip mode="default" onExit={() => undefined} />);

  expect(plan).toContain("计划模式");
  expect(plan).toContain("mc-modebadge");
  expect(plan).toContain('data-mode="plan"');
  expect(plan).toContain("计划模式已启用");
  expect(goal).toContain("目标模式");
  expect(goal).toContain('data-mode="goal"');
  expect(goal).toContain("目标模式已启用");
  expect(learn).toContain("主动学习");
  expect(learn).toContain('data-mode="learn"');
  expect(learn).toContain("主动学习已启用");
  expect(normal).toBe("");
});

test("typing /plan, /goal, and /learn immediately exposes the matching composer mode", () => {
  expect(visibleComposerMode("default", "/plan ")).toBe("plan");
  expect(visibleComposerMode("default", "/goal task details")).toBe("goal");
  expect(visibleComposerMode("default", "/learn distill workflow")).toBe("learn");
  expect(visibleComposerMode("plan", "/goal ")).toBe("goal");
  expect(visibleComposerMode("plan", "/learn ")).toBe("learn");
  expect(visibleComposerMode("goal", "ordinary message")).toBe("goal");
});
