import { expect, mock, test } from "bun:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { setLocale } from "../I18n/i18n.js";
import { EventCard } from "./eventCard.js";
import { groupChatTurns } from "./messageTurns.js";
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

test("keeps plan output in the inspector during streaming and after persistence", () => {
  const markup = renderToStaticMarkup(createElement(ChatTimeline, {
    messages: [
      { role: "user", content: "Prepare a plan" },
      { role: "assistant", content: "Persisted plan text" },
    ],
    events: [{ type: "text_delta", text: "Live plan text", turnIndex: 1 }],
    running: true,
    hiddenPlanMessageIndex: 1,
    hiddenPlanTurnIndex: 1,
    renderEvent: (event) => createElement("span", null, String(event.text)),
  }));
  expect(markup).toContain("Prepare a plan");
  expect(markup).not.toContain("Persisted plan text");
  expect(markup).not.toContain("Live plan text");
});

test("renders one user-turn activity group and the final answer", () => {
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

  const responseIndex = markup.indexOf("The release date is listed on the official page.");
  expect(markup).toContain("思考 1 次 · 工具 1 次");
  expect(markup).toContain('aria-expanded="false"');
  expect(responseIndex).toBeGreaterThan(markup.indexOf("本轮摘要"));
  expect(markup).not.toContain("I should check the official source.");
  expect(markup).not.toContain("Searching the official source now.");
});

test("renders persisted tools with their own user round when the turn journal is partial", () => {
  const messages = [
    { role: "user", content: "First request" },
    { role: "assistant", content: "First answer" },
    { role: "user", content: "Second request" },
    {
      role: "assistant",
      content: "",
      toolCalls: [{ id: "second-tool", name: "read", arguments: { path: "second.txt" } }],
    },
    { role: "tool", name: "read", toolCallId: "second-tool", content: "second result" },
    { role: "assistant", content: "Second answer" },
    { role: "user", content: "Third request" },
    {
      role: "assistant",
      content: "",
      toolCalls: [{ id: "third-tool", name: "grep", arguments: { pattern: "third" } }],
    },
    { role: "tool", name: "grep", toolCallId: "third-tool", content: "third result" },
    { role: "assistant", content: "Third answer" },
  ];
  const events = buildPersistedTrajectoryRows(messages, [{
    runId: "only-recent-journal-entry",
    startedAt: "2026-12-14T10:00:00.000Z",
    endedAt: "2026-12-14T10:00:04.000Z",
    status: "completed",
  }]).map((row) => row.event).filter((event) => event.type === "tool_result");
  const markup = renderToStaticMarkup(createElement(ChatTimeline, {
    messages,
    events,
    running: false,
    renderEvent: (event) => createElement("span", null, `tool:${String(event.tool)}`),
  }));
  expect((markup.match(/class="mc-toolactivity"/g) ?? [])).toHaveLength(2);
  const activityGroups = [...markup.matchAll(/<section class="mc-toolactivity"/g)]
    .map((match) => match.index ?? -1);
  const secondAnswer = markup.indexOf("Second answer");
  const thirdAnswer = markup.indexOf("Third answer");
  expect(activityGroups[0]).toBeGreaterThan(markup.indexOf("First answer"));
  expect(activityGroups[0]).toBeLessThan(secondAnswer);
  expect(activityGroups[1]).toBeGreaterThan(secondAnswer);
  expect(activityGroups[1]).toBeLessThan(thirdAnswer);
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
    }),
    { closeUnfinished: true },
  ));
  const markup = renderToStaticMarkup(createElement(ChatTimeline, {
    messages,
    events,
    running: false,
    renderEvent: (event) => createElement("span", null, String(event.text ?? event.tool ?? event.type)),
  }));

  expect(markup.match(/class="mc-toolactivity"/g)).toHaveLength(1);
  expect(markup).toContain("思考 1 次 · 工具 1 次");
  expect(markup).toContain('aria-expanded="false"');
  expect(markup).not.toContain("I will inspect the implementation first.");
  expect(markup).toContain("The mode is persisted per session.");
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
      { type: "tool_start", callId: "plan-live", tool: "update_plan", input: { description: "Updating the plan" } },
    ],
    running: false,
    renderEvent: (event) => event.type === "plan_updated"
      ? null
      : createElement("span", null, String(event.text ?? event.tool ?? event.type)),
  }));

  expect((markup.match(/class="mc-toolactivity"/g) ?? [])).toHaveLength(1);
  const taskCard = markup.indexOf("mc-taskcard");
  const inspectStep = markup.indexOf("Inspect");
  const migrateStep = markup.indexOf("Migrate");
  const summary = markup.indexOf("本轮摘要");
  const reply = markup.indexOf("The migration plan is ready.");
  expect(taskCard).toBeGreaterThanOrEqual(0);
  expect(inspectStep).toBeGreaterThan(taskCard);
  expect(migrateStep).toBeGreaterThan(inspectStep);
  expect(summary).toBeGreaterThan(migrateStep);
  expect(reply).toBeGreaterThan(summary);
  expect(markup.match(/The migration plan is ready\./g)).toHaveLength(1);
});

test("keeps a steer as a normal conversation bubble between the surrounding tool summaries", () => {
  const events = mergeToolLifecycleEvents([
    { type: "assistant_reasoning_stream", text: "Checking the official source", receivedAt: "2026-12-15T10:00:01.000Z" },
    { type: "tool_start", callId: "search-1", tool: "web_search", receivedAt: "2026-12-15T10:00:02.000Z" },
    { type: "tool_result", callId: "search-1", tool: "web_search", result: "First result", receivedAt: "2026-12-15T10:00:03.000Z" },
    { type: "steer_message", queueId: "steer-1", text: "Please verify the official title.", status: "delivered", receivedAt: "2026-12-15T10:00:04.000Z" },
    { type: "assistant_reasoning_stream", text: "Verifying the title", streaming: true, receivedAt: "2026-12-15T10:00:05.000Z" },
    { type: "tool_start", callId: "search-2", tool: "web_fetch", receivedAt: "2026-12-15T10:00:06.000Z" },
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
    defaultActivityOpen: true,
    renderEvent: (event) => createElement("span", null, String(event.text ?? event.tool ?? event.type)),
  }));

  expect((markup.match(/class="mc-toolactivity"/g) ?? [])).toHaveLength(2);
  expect(markup).not.toContain("鎬濊€?0 娆?");
  const firstGroup = markup.indexOf("mc-toolactivity__items");
  const firstThought = markup.indexOf("Checking the official source", firstGroup);
  const firstTool = markup.indexOf("web_search", firstGroup);
  const firstGroupEnd = markup.indexOf("</section>", firstGroup);
  const steer = markup.indexOf("Please verify the official title.");
  const secondThought = markup.indexOf("Verifying the title", steer);
  const secondTool = markup.indexOf("web_fetch", secondThought);
  const answer = markup.indexOf("The official page lists the release date.");
  expect(firstThought).toBeLessThan(firstTool);
  expect(firstTool).toBeLessThan(firstGroupEnd);
  expect(firstGroupEnd).toBeLessThan(steer);
  expect(steer).toBeLessThan(secondThought);
  expect(secondThought).toBeLessThan(secondTool);
  expect(secondTool).toBeLessThan(answer);
  expect(markup.match(/The official page lists the release date\./g)).toHaveLength(1);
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
  const answer = markup.indexOf("The page is about space exploration.");
  expect(markup).toContain("思考 1 次 · 工具 0 次");
  expect(markup).toContain('aria-expanded="false"');
  expect(markup).not.toContain("I should inspect the page details first.");
  expect(group).toBeGreaterThanOrEqual(0);
  expect(group).toBeLessThan(answer);
  expect(markup.match(/The page is about space exploration\./g)).toHaveLength(1);
  expect(markup.indexOf("I should inspect the page details first.", answer)).toBe(-1);
});

test("does not render a zero-thinking group for a run that only completed", () => {
  const markup = renderToStaticMarkup(createElement(ChatTimeline, {
    messages: [
      { role: "user", content: "What can you do?" },
      { role: "assistant", content: "I can help with many tasks." },
    ],
    events: [{ type: "done" }],
    running: false,
    renderEvent: (event) => createElement("span", null, String(event.type)),
  }));

  expect(markup).not.toContain("思考 0 次");
  expect(markup).not.toContain("class=\"mc-toolactivity\"");
  expect(markup).toContain("I can help with many tasks.");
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
  const reply = markup.indexOf("I checked the workspace.");
  expect(activity).toBeGreaterThanOrEqual(0);
  expect(markup).toContain("思考 1 次 · 工具 1 次");
  expect(markup).toContain('aria-expanded="false"');
  expect(activity).toBeLessThan(reply);
  expect(markup.match(/I checked the workspace\./g)).toHaveLength(1);
});

test("keeps interrupted turn thoughts and tools interleaved and isolated from the next turn", () => {
  const sameTimestamp = "2026-12-26T06:20:00.000Z";
  const messages = [
    { role: "user", content: "先移动到微信，再双击。", createdAt: sameTimestamp },
    {
      role: "assistant",
      content: "",
      reasoning: "T1 thought 1",
      createdAt: sameTimestamp,
      toolCalls: [{ id: "t1-c1", name: "windows", arguments: { action: "list" } }],
    },
    { role: "tool", name: "windows", toolCallId: "t1-c1", content: "ok", createdAt: sameTimestamp },
    {
      role: "assistant",
      content: "",
      reasoning: "T1 thought 2",
      createdAt: sameTimestamp,
      toolCalls: [{ id: "t1-c2", name: "wait", arguments: { ms: 2000 } }],
    },
    {
      role: "tool",
      name: "wait",
      toolCallId: "t1-c2",
      content: "Tool call not executed: the turn was aborted.",
      isError: true,
      createdAt: sameTimestamp,
    },
    { role: "user", content: "继续", createdAt: "2026-12-26T06:20:10.000Z" },
  ];
  const persisted = buildPersistedTrajectoryRows(messages, [
    {
      runId: "run-1",
      startedAt: sameTimestamp,
      endedAt: "2026-12-26T06:20:05.000Z",
      status: "aborted",
      error: "Run cancelled by the user.",
    },
  ])
    .map((row) => row.event)
    .filter((event) =>
      event.type === "tool_start"
      || event.type === "tool_result"
      || (event.type === "turn_interrupted" && event.turnStatus === "aborted"));
  const live = [
    {
      type: "reasoning_delta",
      text: "T2 thought 1",
      receivedAt: Date.parse("2026-12-26T06:20:11.000Z"),
      turnIndex: 2,
    },
    {
      type: "tool_start",
      callId: "t2-c1",
      tool: "mouse",
      receivedAt: Date.parse("2026-12-26T06:20:12.000Z"),
      turnIndex: 2,
    },
  ];
  const events = removePersistedAssistantDuplicates(
    messages,
    mergeToolLifecycleEvents(
      combinePersistedAndLiveToolEvents(persisted, live, { preferPersistedOutcomes: false }),
      { closeUnfinished: false },
    ),
  );

  const grouped = groupChatTurns(messages, events);
  expect(grouped).toHaveLength(2);
  expect(grouped[0]?.items.flatMap((item) => {
    if (item.kind === "event") {
      return [item.event.type === "turn_interrupted" ? "stopped" : `tool:${String(item.event.callId)}`];
    }
    if (item.message.role === "assistant") return [`thought:${item.message.reasoning}`];
    if (item.message.role === "user") return ["user"];
    return [];
  })).toEqual([
    "user",
    "thought:T1 thought 1",
    "tool:t1-c1",
    "thought:T1 thought 2",
    "tool:t1-c2",
    "stopped",
  ]);
  expect(grouped[1]?.items.map((item) =>
    item.kind === "message" ? item.message.content : String(item.event.text ?? item.event.callId))).toEqual([
    "继续",
    "T2 thought 1",
    "t2-c1",
  ]);

  const collapsedLiveMarkup = renderToStaticMarkup(createElement(ChatTimeline, {
    messages,
    events,
    running: true,
    renderEvent: (event) => createElement("span", null,
      event.type === "turn_interrupted"
        ? "本轮已停止"
        : String(event.text ?? event.tool ?? event.type)),
  }));
  const collapsedTurnTwo = collapsedLiveMarkup.slice(collapsedLiveMarkup.indexOf("继续"));
  expect(collapsedTurnTwo).toContain('aria-expanded="false"');
  expect(collapsedTurnTwo).not.toContain("T2 thought 1");

  const markup = renderToStaticMarkup(createElement(ChatTimeline, {
    messages,
    events,
    running: true,
    defaultActivityOpen: true,
    renderEvent: (event) => createElement("span", null,
      event.type === "turn_interrupted"
        ? "本轮已停止"
        : String(event.text ?? event.tool ?? event.type)),
  }));

  const turnTwoUser = markup.indexOf("继续");
  const turnOneHtml = markup.slice(0, turnTwoUser);
  const turnTwoHtml = markup.slice(turnTwoUser);

  expect(turnOneHtml).toContain("思考 2 次 · 工具 2 次");
  expect(turnOneHtml).toContain("失败 1 项");
  expect(turnOneHtml).not.toContain("T2 thought 1");
  expect(turnOneHtml).not.toContain("mouse");
  expect(turnTwoHtml).toContain("T2 thought 1");
  expect(turnTwoHtml).toContain("mouse");
  expect(turnTwoHtml).not.toContain("本轮已停止");
  expect(turnTwoHtml).not.toContain("wait");
});

test("never renders new turn summary or reply above the latest user message when history begins mid-turn", () => {
  const messages = [
    {
      role: "assistant",
      content: "Orphan truncated tail",
      reasoning: "Old truncated thought",
      createdAt: "2026-12-26T09:00:00.000Z",
    },
    { role: "user", content: "First visible prompt", createdAt: "2026-12-26T09:01:00.000Z" },
    {
      role: "assistant",
      content: "First visible reply",
      reasoning: "First visible thought",
      createdAt: "2026-12-26T09:01:05.000Z",
    },
    { role: "user", content: "Second visible prompt", createdAt: "2026-12-26T09:02:00.000Z" },
  ];
  const events = [
    {
      type: "assistant_reasoning_stream",
      text: "New turn live thought",
      turnIndex: 2,
      receivedAt: Date.parse("2026-12-26T09:02:01.000Z"),
    },
    {
      type: "tool_start",
      callId: "calc-call",
      tool: "calculator",
      turnIndex: 2,
      receivedAt: Date.parse("2026-12-26T09:02:02.000Z"),
    },
    {
      type: "assistant_stream",
      text: "New turn live reply",
      turnIndex: 2,
      receivedAt: Date.parse("2026-12-26T09:02:03.000Z"),
    },
  ];

  const markup = renderToStaticMarkup(createElement(ChatTimeline, {
    messages,
    events,
    running: true,
    defaultActivityOpen: true,
    renderEvent: (event) => createElement("span", null, String(event.text ?? event.tool ?? event.type)),
  }));

  const secondPromptIndex = markup.indexOf("Second visible prompt");
  expect(secondPromptIndex).toBeGreaterThan(-1);
  const aboveSecondPrompt = markup.slice(0, secondPromptIndex);
  const belowSecondPrompt = markup.slice(secondPromptIndex);

  expect(aboveSecondPrompt).not.toContain("New turn live thought");
  expect(aboveSecondPrompt).not.toContain("calculator");
  expect(aboveSecondPrompt).not.toContain("New turn live reply");
  expect(belowSecondPrompt).toContain("New turn live thought");
  expect(belowSecondPrompt).toContain("calculator");
  expect(belowSecondPrompt).toContain("New turn live reply");
});

test("renders inline compaction status outside ToolActivityGroup in conversation flow", () => {
  setLocale("en");
  try {
    const messages = [
      { role: "user", content: "Summarize this repo", createdAt: "2026-12-29T10:00:00.000Z" },
      {
        role: "assistant",
        content: "",
        createdAt: "2026-12-29T10:00:03.000Z",
        toolCalls: [{ id: "read-1", name: "read", arguments: { path: "README.md" } }],
      },
      { role: "tool", name: "read", toolCallId: "read-1", content: "hello" },
      { role: "assistant", content: "Done summarizing.", createdAt: "2026-12-29T10:00:05.000Z" },
    ];
    const runningEvents = mergeToolLifecycleEvents([
      { type: "compaction_started", id: "cmp-live", receivedAt: Date.parse("2026-12-29T10:00:01.000Z"), turnIndex: 1 },
      { type: "tool_result", callId: "read-1", tool: "read", receivedAt: Date.parse("2026-12-29T10:00:04.000Z"), turnIndex: 1 },
    ]);
    const runningMarkup = renderToStaticMarkup(createElement(ChatTimeline, {
      messages,
      events: runningEvents,
      running: true,
      renderEvent: (event) => createElement(EventCard, { event }),
    }));

    expect(runningMarkup).toContain('class="mc-compaction" data-status="running"');
    expect(runningMarkup).toContain("mc-compaction__spin");
    expect(runningMarkup).toContain("Compacting earlier messages…");
    expect(runningMarkup.indexOf("Summarize this repo")).toBeLessThan(runningMarkup.indexOf("mc-compaction"));
    expect(runningMarkup.indexOf("mc-compaction")).toBeLessThan(runningMarkup.indexOf("mc-toolactivity"));
    expect(runningMarkup.indexOf("mc-toolactivity")).toBeLessThan(runningMarkup.indexOf("Done summarizing."));

    const completedEvents = mergeToolLifecycleEvents([
      { type: "compaction_started", id: "cmp-live", receivedAt: Date.parse("2026-12-29T10:00:01.000Z"), turnIndex: 1 },
      { type: "compaction_completed", id: "cmp-live", receivedAt: Date.parse("2026-12-29T10:00:02.000Z"), turnIndex: 1 },
      { type: "tool_result", callId: "read-1", tool: "read", receivedAt: Date.parse("2026-12-29T10:00:04.000Z"), turnIndex: 1 },
    ]);
    const completedMarkup = renderToStaticMarkup(createElement(ChatTimeline, {
      messages,
      events: completedEvents,
      running: false,
      renderEvent: (event) => createElement(EventCard, { event }),
    }));

    expect(completedMarkup).toContain('class="mc-compaction" data-status="completed"');
    expect(completedMarkup).not.toContain("mc-compaction__spin");
    expect(completedMarkup).toContain("Compacted earlier messages");
  } finally {
    setLocale("zh-CN");
  }
});

test("places manual compaction after the latest assistant reply", () => {
  setLocale("zh-CN");
  const messages = [
    { role: "user", content: "First question", createdAt: "2026-12-29T10:00:00.000Z" },
    { role: "assistant", content: "First answer", createdAt: "2026-12-29T10:00:02.000Z" },
  ];
  const persisted = buildPersistedTrajectoryRows(messages, [], {
    compactions: [{
      id: "manual-1",
      startedAt: "2026-12-29T10:01:00.000Z",
      endedAt: "2026-12-29T10:01:01.000Z",
      providerId: "openai",
      status: "completed",
    }],
  }).map((row) => row.event).filter((event) => event.type === "compaction");

  const markup = renderToStaticMarkup(createElement(ChatTimeline, {
    messages,
    events: persisted,
    running: false,
    renderEvent: (event) => createElement(EventCard, { event }),
  }));

  expect(markup).toContain("已压缩更早的消息");
  expect(markup.indexOf("First answer")).toBeLessThan(markup.indexOf("mc-compaction"));
});

test("renders absolute timestamps on user and assistant messages and per-turn checkpoint card", () => {
  setLocale("en");
  try {
    const messages = [
      { role: "user", content: "Update app", createdAt: "2026-12-29T16:34:00" },
      { role: "assistant", content: "Updated app.", createdAt: "2026-12-29T16:35:00" },
    ];
    const turns = [{ runId: "run-edit", startedAt: "2026-12-29T16:34:00" }];
    const checkpoints = [{
      id: "cp-edit",
      runId: "run-edit",
      createdAt: "2026-12-29T16:34:30",
      status: "complete" as const,
      files: [{ path: "src/app.ts", restorable: true, changed: true, added: 3, removed: 1 }],
    }];
    const markup = renderToStaticMarkup(createElement(ChatTimeline, {
      messages,
      events: [],
      running: false,
      turns,
      checkpoints,
      renderEvent: (event) => createElement(EventCard, { event }),
    }));

    expect(markup).toContain("16:34");
    expect(markup).toContain("16:35");
    expect((markup.match(/class="mc-message-time"/g) ?? [])).toHaveLength(2);
    expect(markup).toContain("Edited 1 file");
    expect(markup.indexOf("Updated app.")).toBeLessThan(markup.indexOf("mc-turncheckpoint"));
  } finally {
    setLocale("zh-CN");
  }
});
