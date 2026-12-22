import { expect, mock, test } from "bun:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import {
  combinePersistedAndLiveToolEvents,
  mergeToolLifecycleEvents,
  removePersistedAssistantDuplicates,
} from "./toolEvents.js";
import { buildPersistedTrajectoryRows } from "./trajectoryRows.js";

mock.module("./markdown.js", () => ({
  Markdown: ({ content }: { readonly content: string }) => createElement("span", null, content),
}));
const { ChatTimeline } = await import("./messageTimeline.js");

test("renders persisted thinking and tool activity before the final answer", () => {
  const markup = renderToStaticMarkup(createElement(ChatTimeline, {
    messages: [
      { role: "user", content: "Search for the release date.", createdAt: "2026-12-15T10:00:00.000Z" },
      {
        role: "assistant",
        content: "Searching the official source now.",
        reasoning: "I should check the official source.",
        createdAt: "2026-12-15T10:00:01.000Z",
        toolCalls: [{ id: "search", name: "web_search", arguments: { query: "release date" } }],
      },
      { role: "tool", content: "Official result.", toolCallId: "search", name: "web_search" },
      { role: "assistant", content: "The release date is listed on the official page.", createdAt: "2026-12-15T10:00:03.000Z" },
    ],
    events: [
      { type: "tool_result", callId: "search", tool: "web_search", result: "Official result.", receivedAt: "2026-12-15T10:00:02.000Z" },
    ],
    running: false,
    renderEvent: (event) => createElement("span", null, String(event.text ?? event.tool ?? event.type)),
  }));

  const thoughtIndex = markup.indexOf("I should check the official source.");
  const toolIndex = markup.indexOf("web_search");
  const responseIndex = markup.indexOf("The release date is listed on the official page.");
  expect(thoughtIndex).toBeGreaterThanOrEqual(0);
  expect(toolIndex).toBeGreaterThan(thoughtIndex);
  expect(responseIndex).toBeGreaterThan(toolIndex);
  expect(markup.indexOf("Searching the official source now.")).toBeGreaterThan(toolIndex);
});

test("keeps hidden runtime mode notes out of the visible conversation", () => {
  const markup = renderToStaticMarkup(createElement(ChatTimeline, {
    messages: [
      { role: "user", content: "Plan this change." },
      {
        role: "developer",
        content: "Runtime context: [mode] plan",
        metadata: { "vibeharness.context-note": "session-mode", mode: "plan" },
      },
      { role: "assistant", content: "Here is the plan." },
    ],
    events: [],
    running: false,
    renderEvent: (event) => createElement("span", null, String(event.type)),
  }));

  expect(markup).toContain("Plan this change.");
  expect(markup).toContain("Here is the plan.");
  expect(markup).not.toContain("Runtime context: [mode] plan");
});

test("renders one final answer when the finished live stream is reconciled with saved history", () => {
  const messages = [
    { role: "user", content: "Inspect the mode implementation." },
    {
      role: "assistant",
      content: "",
      reasoning: "I will inspect the implementation first.",
      toolCalls: [{ id: "read-mode", name: "read", arguments: { path: "src/mode.ts" } }],
    },
    { role: "tool", name: "read", toolCallId: "read-mode", content: "The mode is persisted per session." },
    { role: "assistant", content: "The mode is persisted per session." },
  ];
  const persistedTools = buildPersistedTrajectoryRows(messages)
    .map((row) => row.event)
    .filter((event) => event.type === "tool_start" || event.type === "tool_result");
  const live = [
    { type: "assistant_reasoning_stream", text: "I will inspect the implementation first.", streaming: false },
    { type: "tool_start", callId: "read-mode", tool: "read", input: { path: "src/mode.ts" } },
    { type: "tool_result", callId: "read-mode", tool: "read", result: "The mode is persisted per session." },
    { type: "assistant_stream", text: "The mode is persisted per session.", streaming: false },
    { type: "done" },
  ];
  const events = removePersistedAssistantDuplicates(messages, mergeToolLifecycleEvents(
    combinePersistedAndLiveToolEvents(persistedTools, live, {
      preferPersistedOutcomes: true,
      discardUnmatchedLiveTools: true,
    }),
    { closeUnfinished: true },
  ));
  const markup = renderToStaticMarkup(createElement(ChatTimeline, {
    messages,
    events,
    running: false,
    renderEvent: (event) => createElement("span", null, String(event.text ?? event.tool ?? event.type)),
  }));

  expect(markup.match(/The mode is persisted per session\./g)).toHaveLength(1);
  expect(markup.match(/I will inspect the implementation first\./g)).toHaveLength(1);
  expect(markup.match(/class="mc-toolactivity"/g)).toHaveLength(1);
  expect(events.filter((event) => event.type === "tool_result")).toHaveLength(1);
  expect(events.filter((event) => event.type === "tool_start")).toHaveLength(0);
});

test("keeps plan state in the same ordered activity group before the final reply", () => {
  const markup = renderToStaticMarkup(createElement(ChatTimeline, {
    messages: [
      { role: "user", content: "Plan the migration." },
      { role: "assistant", content: "The migration plan is ready." },
    ],
    events: [
      { type: "assistant_reasoning_stream", text: "Breaking this into steps." },
      {
        type: "tool_result",
        callId: "plan-1",
        tool: "update_plan",
        input: { steps: [{ title: "Inspect", status: "completed" }, { title: "Migrate", status: "pending" }] },
        result: "Plan updated.",
      },
      {
        type: "plan_updated",
        callId: "plan-1",
        sessionId: "plan-session",
        steps: [{ title: "Inspect", status: "completed" }, { title: "Migrate", status: "pending" }],
      },
    ],
    running: false,
    renderEvent: (event) => event.type === "plan_updated"
      ? null
      : createElement("span", null, String(event.text ?? event.tool ?? event.type)),
  }));

  expect((markup.match(/class="mc-toolactivity"/g) ?? [])).toHaveLength(1);
  const thought = markup.indexOf("Breaking this into steps.");
  const tool = markup.indexOf("update_plan");
  const progress = markup.indexOf("1/2 项完成");
  const reply = markup.indexOf("The migration plan is ready.");
  expect(thought).toBeGreaterThanOrEqual(0);
  expect(tool).toBeGreaterThan(thought);
  expect(progress).toBeGreaterThan(tool);
  expect(reply).toBeGreaterThan(progress);
  expect(markup.match(/The migration plan is ready\./g)).toHaveLength(1);
});

test("keeps interleaved thinking, tools, and a steer in one activity group before the answer", () => {
  const events = mergeToolLifecycleEvents([
    { type: "assistant_reasoning_stream", text: "Checking the official source", receivedAt: "2026-12-15T10:00:01.000Z" },
    { type: "tool_start", callId: "search-1", tool: "web_search", receivedAt: "2026-12-15T10:00:02.000Z" },
    { type: "tool_result", callId: "search-1", tool: "web_search", result: "First result", receivedAt: "2026-12-15T10:00:03.000Z" },
    { type: "steer_message", queueId: "steer-1", text: "Please verify the official title.", status: "delivered", receivedAt: "2026-12-15T10:00:04.000Z" },
    { type: "assistant_reasoning_stream", text: "Verifying the title", receivedAt: "2026-12-15T10:00:05.000Z" },
    { type: "tool_start", callId: "search-2", tool: "web_fetch", receivedAt: "2026-12-15T10:00:06.000Z" },
    { type: "tool_result", callId: "search-2", tool: "web_fetch", result: "Official page", receivedAt: "2026-12-15T10:00:07.000Z" },
  ]);
  const markup = renderToStaticMarkup(createElement(ChatTimeline, {
    messages: [
      { role: "user", content: "Search for the release date.", createdAt: "2026-12-15T10:00:00.000Z" },
      {
        role: "assistant",
        content: "The official page lists the release date.",
        reasoning: "Checking the official source\nVerifying the title",
        createdAt: "2026-12-15T10:00:08.000Z",
      },
    ],
    events,
    running: false,
    renderEvent: (event) => createElement("span", null, String(event.text ?? event.tool ?? event.type)),
  }));

  expect((markup.match(/class="mc-toolactivity"/g) ?? [])).toHaveLength(1);
  expect(markup).toContain("执行工具 2 次 · 思考 2 次");
  const firstThought = markup.indexOf("Checking the official source");
  const firstTool = markup.indexOf("web_search");
  const steer = markup.indexOf("Please verify the official title.");
  const secondThought = markup.indexOf("Verifying the title");
  const secondTool = markup.indexOf("web_fetch");
  const answer = markup.indexOf("The official page lists the release date.");
  expect(firstThought).toBeLessThan(firstTool);
  expect(firstTool).toBeLessThan(steer);
  expect(steer).toBeLessThan(secondThought);
  expect(secondThought).toBeLessThan(secondTool);
  expect(secondTool).toBeLessThan(answer);
  expect(markup.match(/The official page lists the release date\./g)).toHaveLength(1);
  expect(markup.match(/Checking the official source/g)).toHaveLength(1);
  expect(markup.match(/Verifying the title/g)).toHaveLength(1);
  expect(markup.indexOf("Verifying the title", answer)).toBe(-1);
});

test("places persisted-only reasoning inside the activity group before the answer", () => {
  const markup = renderToStaticMarkup(createElement(ChatTimeline, {
    messages: [
      { role: "user", content: "Summarize this page." },
      {
        role: "assistant",
        content: "The page is about space exploration.",
        reasoning: "I should inspect the page details first.",
      },
    ],
    events: [],
    running: false,
    renderEvent: (event) => createElement("span", null, String(event.text ?? event.tool ?? event.type)),
  }));

  const group = markup.indexOf("class=\"mc-toolactivity\"");
  const thought = markup.indexOf("I should inspect the page details first.");
  const answer = markup.indexOf("The page is about space exploration.");
  expect(markup).toContain("思考 1 次");
  expect(group).toBeGreaterThanOrEqual(0);
  expect(group).toBeLessThan(thought);
  expect(thought).toBeLessThan(answer);
  expect(markup.match(/I should inspect the page details first\./g)).toHaveLength(1);
  expect(markup.match(/The page is about space exploration\./g)).toHaveLength(1);
  expect(markup.indexOf("I should inspect the page details first.", answer)).toBe(-1);
});

test("keeps a final reply after same-run activity when persisted timestamps are stale", () => {
  const markup = renderToStaticMarkup(createElement(ChatTimeline, {
    messages: [
      { role: "user", content: "Inspect the workspace.", createdAt: "2026-12-15T10:00:00.000Z" },
      { role: "assistant", content: "I checked the workspace.", createdAt: "2026-12-15T10:00:01.000Z" },
    ],
    events: [
      { type: "assistant_reasoning_stream", text: "Checking the workspace", receivedAt: "2026-12-15T10:00:02.000Z" },
      { type: "tool_start", callId: "list-1", tool: "list_dir", receivedAt: "2026-12-15T10:00:03.000Z" },
      { type: "tool_result", callId: "list-1", tool: "list_dir", receivedAt: "2026-12-15T10:00:04.000Z" },
    ],
    running: false,
    renderEvent: (event) => createElement("span", null, String(event.text ?? event.tool ?? event.type)),
  }));

  expect((markup.match(/class="mc-toolactivity"/g) ?? [])).toHaveLength(1);
  const activity = markup.indexOf("class=\"mc-toolactivity\"");
  const thought = markup.indexOf("Checking the workspace");
  const tool = markup.indexOf("list_dir");
  const reply = markup.indexOf("I checked the workspace.");
  expect(activity).toBeGreaterThanOrEqual(0);
  expect(activity).toBeLessThan(thought);
  expect(thought).toBeLessThan(tool);
  expect(tool).toBeLessThan(reply);
  expect(markup.match(/I checked the workspace\./g)).toHaveLength(1);
});
