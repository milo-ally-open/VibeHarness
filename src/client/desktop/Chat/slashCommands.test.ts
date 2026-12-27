import { expect, test } from "bun:test";
import {
  filterSlashCommands,
  filterSlashSkills,
  findSlashCommandMatch,
  findSlashCommandQuery,
  encodeSkillReferencePrompt,
  bindSlashSkill,
  encodePluginCommandPrompt,
  encodeTypedPluginCommand,
  insertSlashCommand,
  mergeSlashSkills,
  modeChangesActiveRun,
  moveSlashCommandIndex,
  parsePluginCommandPrompt,
  parseSkillReferencePrompt,
  replaceSlashCommandMatch,
  MODE_SLASH_COMMANDS,
  parseModeSlashCommand,
  parseGoalSlashCommand,
  resolveComposerModeAfterSessionLoad,
  resolveLearnModeDraftTransition,
  resolveLearnModeSubmissionText,
  resolveModeChipExitDraft,
  visibleComposerMode,
  toggleComposerMode,
} from "./slashCommands.js";

test("built-in plan, goal, and learn slash commands match the native mode command behavior", () => {
  expect(filterSlashCommands(MODE_SLASH_COMMANDS, "").map(({ name }) => name))
    .toEqual(["goal", "learn", "plan"]);
  expect(MODE_SLASH_COMMANDS.find(({ name }) => name === "plan")?.description)
    .toContain("直接写在最终回复中");
  expect(MODE_SLASH_COMMANDS.find(({ name }) => name === "goal")?.description)
    .toContain("持续推进工作流");
  expect(MODE_SLASH_COMMANDS.find(({ name }) => name === "learn")?.description)
    .toContain("蒸馏");
  expect(parseModeSlashCommand("/plan")).toEqual({ mode: "plan", task: "" });
  expect(parseModeSlashCommand("/learn  把刚才的排查过程蒸馏成 skill")).toEqual({
    mode: "learn",
    task: "把刚才的排查过程蒸馏成 skill",
  });
  expect(parseModeSlashCommand("/goal   finish the migration\nverify tests ")).toEqual({
    mode: "goal",
    task: "finish the migration\nverify tests",
  });
  expect(parseModeSlashCommand("/planets are interesting")).toBeNull();
  expect(parseModeSlashCommand("/learning tips")).toBeNull();
  expect(parseModeSlashCommand("explain /plan")).toBeNull();
  expect(toggleComposerMode("default", "plan")).toBe("plan");
  expect(toggleComposerMode("default", "learn")).toBe("learn");
  expect(toggleComposerMode("learn", "learn")).toBe("default");
  expect(toggleComposerMode("plan", "plan")).toBe("default");
  expect(toggleComposerMode("plan", "goal")).toBe("goal");
  expect(modeChangesActiveRun("goal", "default")).toBe(true);
  expect(modeChangesActiveRun("learn", "default")).toBe(true);
  expect(modeChangesActiveRun("goal", "goal")).toBe(false);
  expect(modeChangesActiveRun("default", "plan")).toBe(true);
  expect(visibleComposerMode("default", "/plan")).toBe("plan");
  expect(visibleComposerMode("default", "/learn")).toBe("learn");
  expect(visibleComposerMode("default", "/goal inspect the workflow")).toBe("goal");
  expect(visibleComposerMode("goal", "/plan")).toBe("plan");
  expect(visibleComposerMode("plan", "/learn summarize steps")).toBe("learn");
  expect(visibleComposerMode("plan", "/goal inspect the workflow")).toBe("goal");
  expect(visibleComposerMode("default", "/planning")).toBe("default");
  expect(resolveComposerModeAfterSessionLoad({
    loadedMode: "default",
    currentMode: "plan",
    modeRevisionAtLoadStart: 2,
    currentModeRevision: 3,
  })).toEqual({ mode: "plan", persistToLoadedSession: true });
  expect(resolveComposerModeAfterSessionLoad({
    loadedMode: "goal",
    currentMode: "default",
    modeRevisionAtLoadStart: 2,
    currentModeRevision: 2,
  })).toEqual({ mode: "goal", persistToLoadedSession: false });
});

test("parses goal lifecycle commands without turning them into agent task text", () => {
  expect(parseGoalSlashCommand("/goal")).toEqual({ action: "open" });
  expect(parseGoalSlashCommand("/goal Set up the new release and verify it")).toEqual({
    action: "set",
    objective: "Set up the new release and verify it",
  });
  expect(parseGoalSlashCommand("/goal edit Replace the migration objective")).toEqual({
    action: "edit",
    objective: "Replace the migration objective",
  });
  expect(parseGoalSlashCommand("/goal pause")).toEqual({ action: "pause" });
  expect(parseGoalSlashCommand("/goal resume")).toEqual({ action: "resume" });
  expect(parseGoalSlashCommand("/goal clear")).toEqual({ action: "clear" });
  expect(parseGoalSlashCommand("Explain /goal to me")).toBeNull();
});

test("slash completion activates at start or after whitespace, but not directly after non-whitespace", () => {
  expect(findSlashCommandQuery("/sum")).toBe("sum");
  expect(findSlashCommandQuery("/SUM")).toBe("sum");
  expect(findSlashCommandQuery("/sum 2")).toBeNull();
  expect(findSlashCommandQuery("dd /")).toBe("");
  expect(findSlashCommandQuery("dd /sum")).toBe("sum");
  expect(findSlashCommandQuery("antigravity 一样。 /")).toBe("");
  expect(findSlashCommandQuery("line1\n/plan")).toBe("plan");
  expect(findSlashCommandQuery("dd/")).toBeNull();
  expect(findSlashCommandQuery("中文/sum")).toBeNull();
  expect(findSlashCommandQuery("https://example.com/path")).toBeNull();

  const mid = findSlashCommandMatch("hello /st world", 9);
  expect(mid).toEqual({ start: 6, caret: 9, query: "st" });
  expect(replaceSlashCommandMatch("hello /st world", mid, insertSlashCommand("status"))).toEqual({
    text: "hello /status world",
    caret: 13,
  });
  expect(replaceSlashCommandMatch("dd /pl", findSlashCommandMatch("dd /pl", 6), "")).toEqual({
    text: "dd ",
    caret: 3,
  });
});

test("slash completion filters registered commands and inserts an argument-ready token", () => {
  const commands = [
    { name: "summarize", source: "plugin:summary" },
    { name: "status", description: "Show status", source: "plugin:git" },
  ];
  expect(filterSlashCommands(commands, "st")).toEqual([
    expect.objectContaining({ name: "status", description: "Show status" }),
  ]);
  expect(insertSlashCommand("status")).toBe("/status ");
});

test("slash command keyboard selection wraps across commands and skills", () => {
  expect(moveSlashCommandIndex(0, "previous", 4)).toBe(3);
  expect(moveSlashCommandIndex(3, "next", 4)).toBe(0);
  expect(moveSlashCommandIndex(8, "next", 0)).toBe(0);
});

test("plugin commands use a marked prompt and preserve their identity for rendering", () => {
  const command = {
    name: "review",
    source: "plugin:reviewer",
    pluginName: "Code Reviewer",
  };
  const prompt = encodePluginCommandPrompt(command, "src/main.ts");

  expect(prompt).toBe(
    "【插件命令】Code Reviewer · reviewer · review\n\n/review src/main.ts",
  );
  expect(encodeTypedPluginCommand("/review src/main.ts", [command])).toBe(prompt);
  expect(encodeTypedPluginCommand("/unknown", [command])).toBe("/unknown");
  expect(parsePluginCommandPrompt(prompt)).toEqual({
    label: "Code Reviewer",
    pluginId: "reviewer",
    command: "review",
    body: "/review src/main.ts",
  });
});

test("slash search matches command descriptions and plugin display names", () => {
  const commands = [
    { name: "ship", source: "plugin:release", pluginName: "Release Helper" },
    { name: "review", source: "workspace", description: "Inspect security" },
    { name: "check", source: "plugin:checks", description: "Inspect CI" },
  ];

  expect(filterSlashCommands(commands, "inspect").map((item) => item.name))
    .toEqual(["review", "check"]);
  expect(filterSlashCommands(commands, "release").map((item) => item.name))
    .toEqual(["ship"]);
});

test("skill choices search metadata and encode multiple references into the prompt", () => {
  const skills = [
    {
      id: "frontend-design",
      name: "Frontend Design",
      description: "Build polished UI",
      source: "official",
      installed: false,
    },
    {
      id: "security-review",
      name: "Security Review",
      description: "Inspect application risks",
      source: "project",
      installed: true,
    },
  ];

  expect(filterSlashSkills(skills, "application").map((skill) => skill.id))
    .toEqual(["security-review"]);
  expect(filterSlashSkills(skills, "").map((skill) => skill.id))
    .toEqual(["security-review", "frontend-design"]);
  const prompt = encodeSkillReferencePrompt(skills, "Review this page.");
  expect(parseSkillReferencePrompt(prompt)).toEqual({
    skills: [
      { name: "Frontend Design", id: "frontend-design" },
      { name: "Security Review", id: "security-review" },
    ],
    body: "Review this page.",
  });
});

test("keeps the selected Skill location through discovery, binding and prompt rendering", () => {
  const installed = [{
    name: "review", description: "Review", source: "project",
    path: "folder/.agents/skills/review/SKILL.md",
    absolutePath: "E:/Project with spaces/.agents/skills/review/SKILL.md",
  }];
  const choice = mergeSlashSkills({ installedSkills: installed })[0]!;
  expect(choice.path).toBe(installed[0]!.absolutePath);
  const bound = bindSlashSkill(choice, installed)!;
  const prompt = encodeSkillReferencePrompt([bound], "Review the code");
  expect(prompt).toContain(installed[0]!.absolutePath);
  expect(parseSkillReferencePrompt(prompt)).toEqual({
    skills: [{ name: "review", id: "review", path: installed[0]!.absolutePath }],
    body: "Review the code",
  });
  const moved = [{ ...installed[0]!, absolutePath: "E:/Moved/.agents/skills/review/SKILL.md" }];
  expect(bindSlashSkill(choice, moved)?.path).toBe(moved[0]!.absolutePath);
  expect(bindSlashSkill(choice, [])).toBeUndefined();
  expect(bindSlashSkill({ ...choice, id: "review", name: "Catalog Review" }, [
    { ...installed[0]!, name: "custom-name" },
  ])?.name).toBe("custom-name");
});

test("learn mode auto-loads a default prompt when entered empty, clears it on exit if untouched, and falls back when sent empty", () => {
  const defaultPrompt = "Review the current conversation and distill reusable skills.";

  expect(resolveLearnModeDraftTransition({
    previousMode: "default",
    nextMode: "learn",
    draft: "",
    defaultPrompt,
  })).toEqual({
    text: defaultPrompt,
    caret: defaultPrompt.length,
  });

  // Custom draft text is preserved when entering learn mode.
  expect(resolveLearnModeDraftTransition({
    previousMode: "default",
    nextMode: "learn",
    draft: "Focus on debugging Windows paths",
    defaultPrompt,
  })).toBeNull();

  // Leaving learn mode clears an untouched auto-filled prompt, but keeps edited drafts.
  expect(resolveLearnModeDraftTransition({
    previousMode: "learn",
    nextMode: "default",
    draft: defaultPrompt,
    defaultPrompt,
  })).toEqual({ text: "", caret: 0 });
  expect(resolveLearnModeDraftTransition({
    previousMode: "learn",
    nextMode: "plan",
    draft: `${defaultPrompt}\nFocus on build scripts.`,
    defaultPrompt,
  })).toBeNull();

  // Sending in learn mode with an empty draft falls back to the default prompt.
  expect(resolveLearnModeSubmissionText({
    mode: "learn",
    content: "",
    defaultPrompt,
  })).toBe(defaultPrompt);
  expect(resolveLearnModeSubmissionText({
    mode: "learn",
    content: "  ",
    defaultPrompt,
    hasImages: true,
  })).toBe("  ");
  expect(resolveLearnModeSubmissionText({
    mode: "plan",
    content: "",
    defaultPrompt,
  })).toBe("");

  expect(resolveModeChipExitDraft({
    mode: "learn",
    draft: defaultPrompt,
    defaultLearnPrompt: defaultPrompt,
  })).toEqual({ text: "", caret: 0 });
  expect(resolveModeChipExitDraft({
    mode: "default",
    draft: "/learn",
    defaultLearnPrompt: defaultPrompt,
  })).toEqual({ text: "", caret: 0 });
  expect(resolveModeChipExitDraft({
    mode: "learn",
    draft: "Keep custom focus",
    defaultLearnPrompt: defaultPrompt,
  })).toBeNull();
});

test("filterSlashCommands retains mode, workspace, and plugin commands beyond 8 items", () => {
  const pluginCommands = Array.from({ length: 10 }, (_, index) => ({
    name: `cmd-${index + 1}`,
    description: `Plugin command ${index + 1}`,
    source: `plugin:p${index + 1}`,
  }));
  const filtered = filterSlashCommands([...MODE_SLASH_COMMANDS, ...pluginCommands], "");
  expect(filtered).toHaveLength(13);
  expect(filtered.slice(0, 3).map((item) => item.name)).toEqual(["goal", "learn", "plan"]);
  expect(filtered.some((item) => item.name === "cmd-10")).toBe(true);
});

test("mergeSlashSkills renders installed/distilled skills immediately without waiting on remote catalogs and preserves installed metadata", () => {
  const installed = [
    { name: "local-video-access", description: "Inspect local videos", source: "project" },
    { name: "browser-use", description: "Control browser locally", source: "user" },
  ];

  const immediate = mergeSlashSkills({ installedSkills: installed });
  expect(immediate).toEqual([
    { id: "local-video-access", name: "local-video-access", description: "Inspect local videos", source: "project", installed: true },
    { id: "browser-use", name: "browser-use", description: "Control browser locally", source: "user", installed: true },
  ]);

  const withCatalogs = mergeSlashSkills({
    installedSkills: installed,
    officialEntries: [
      {
        id: "browser-use",
        type: "skill",
        name: "浏览器控制 (Browser Use)",
        description: "Catalog description",
        source: "official",
        installed: false,
        installable: true,
      },
      {
        id: "frontend-design",
        type: "skill",
        name: "Frontend Design",
        description: "Design polished pages",
        source: "official",
        installed: false,
        installable: true,
      },
    ],
    communityEntries: [
      {
        id: "community-helper",
        type: "skill",
        name: "Community Helper",
        description: "Remote catalog skill",
        source: "community",
        installed: false,
        installable: true,
        channel: "community",
      },
    ],
  });

  expect(withCatalogs.find((item) => item.id === "browser-use")).toEqual({
    id: "browser-use",
    name: "browser-use",
    description: "Control browser locally",
    source: "user",
    installed: true,
  });
  expect(withCatalogs.find((item) => item.id === "frontend-design")?.installed).toBe(false);
  expect(withCatalogs.find((item) => item.id === "community-helper")?.channel).toBe("community");
});
