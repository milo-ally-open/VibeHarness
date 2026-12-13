import { expect, test } from "bun:test";
import {
  filterSlashCommands,
  filterSlashSkills,
  findSlashCommandQuery,
  encodeSkillReferencePrompt,
  encodePluginCommandPrompt,
  encodeTypedPluginCommand,
  insertSlashCommand,
  parsePluginCommandPrompt,
  parseSkillReferencePrompt,
} from "./slashCommands.js";

test("slash completion only activates for a command token at the start of the draft", () => {
  expect(findSlashCommandQuery("/sum")).toBe("sum");
  expect(findSlashCommandQuery("/SUM")).toBe("sum");
  expect(findSlashCommandQuery("/sum 2")).toBeNull();
  expect(findSlashCommandQuery("hello /sum")).toBeNull();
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
