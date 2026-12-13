import { expect, test } from "bun:test";
import {
  filterSlashCommands,
  findSlashCommandQuery,
  insertSlashCommand,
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
