import { expect, test } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";
import { automaticActivityOpenState, ToolActivityGroup } from "./toolActivityGroup.js";
import { ReasoningEventCard, ToolEventCard } from "./toolEventCard.js";

test("starts completed activity folded with a compact turn summary", () => {
  const markup = renderToStaticMarkup(<ToolActivityGroup
    events={[
      { type: "assistant_reasoning_stream", text: "I will inspect the files." },
      { type: "tool_result", callId: "read-1", tool: "read", result: "content" },
    ]}
    renderEvent={(event) => <span>{String(event.tool ?? event.text)}</span>}
  />);

  expect(markup).toContain("思考 1 次 · 工具 1 次");
  expect(markup).toContain('aria-expanded="false"');
  expect(markup).not.toContain("I will inspect the files.");
});

test("keeps live and finished activity collapsed unless the user changed its state", () => {
  expect(automaticActivityOpenState(2, false)).toBe(false);
  expect(automaticActivityOpenState(-1, false)).toBe(false);
  expect(automaticActivityOpenState(2, true)).toBeUndefined();
});

test("keeps the last action live between tool completion and the next response", () => {
  const events = [{ type: "tool_result", callId: "read-1", tool: "read", input: { path: "README.md" } }];
  const live = renderToStaticMarkup(<ToolActivityGroup events={events} running renderEvent={() => null} />);
  const finished = renderToStaticMarkup(<ToolActivityGroup events={events} renderEvent={() => null} />);
  expect(live).toContain('data-running="true"');
  expect(live).toContain("README.md");
  expect(live).not.toContain("本轮摘要");
  expect(finished).toContain("本轮摘要");
  expect(finished).not.toContain('data-running="true"');
});

test("renders readable Chinese in navigation activity URLs", () => {
  const markup = renderToStaticMarkup(<ToolActivityGroup running events={[{
    type: "tool_result", callId: "nav-1", tool: "mcp__browser_use__navigate_123456789a",
    input: { url: "https://www.bing.com/search?q=%E5%8E%9F%E7%A5%9E%26test" },
  }]} renderEvent={() => null} />);
  expect(markup).toContain("原神%26test");
  expect(markup).not.toContain("%E5%8E%9F");
});

test("renders plan steps as a standalone card outside the tool list", () => {
  const markup = renderToStaticMarkup(<ToolActivityGroup
    events={[{
      type: "tool_start",
      callId: "plan-1",
      tool: "update_plan",
      input: { steps: [{ title: "Inspect", status: "completed" }, { title: "Fix", status: "in_progress" }] },
    }, {
      type: "plan_updated",
      callId: "plan-1",
      steps: [{ title: "Inspect", status: "completed" }, { title: "Fix", status: "in_progress" }],
    }, {
      type: "tool_result",
      callId: "read-1",
      tool: "read",
      result: "content",
    }]}
    planCallId="plan-1"
    renderEvent={(event) => <span>{String(event.tool ?? event.type)}</span>}
  />);

  expect(markup).toContain("mc-taskcard");
  expect(markup).toContain("mc-taskcard__head");
  expect(markup).toContain('aria-expanded="true"');
  expect(markup).toContain("Inspect");
  expect(markup).toContain("Fix");
  expect(markup).toContain("1/2 步骤");
  expect(markup).toContain('data-paused="true"');
  expect(markup).not.toContain("mc-toolrow__spin");
  expect(markup).not.toContain("进行中");
  expect(markup).not.toContain("update_plan");

  const liveMarkup = renderToStaticMarkup(<ToolActivityGroup
    events={[{
      type: "plan_updated",
      callId: "plan-1",
      steps: [{ title: "Inspect", status: "completed" }, { title: "Fix", status: "in_progress" }],
    }]}
    planCallId="plan-1"
    running
    renderEvent={() => null}
  />);
  expect(liveMarkup).toContain("mc-toolrow__spin");
  expect(liveMarkup).not.toContain('data-paused="true"');
});

test("marks only the current action while keeping thought and tool details expandable", () => {
  const activity = renderToStaticMarkup(<ToolActivityGroup
    defaultOpen
    running
    events={[
      { type: "assistant_reasoning_stream", text: "Checking files.", streaming: false },
      { type: "tool_start", callId: "read-1", tool: "read", input: { path: "src/app.ts" } },
    ]}
    renderEvent={(event) => event.type === "assistant_reasoning_stream"
      ? <ReasoningEventCard text={String(event.text)} />
      : <ToolEventCard event={event} />}
  />);

  expect(activity.match(/data-current="true"/g)).toHaveLength(1);
  expect(activity).toContain('aria-current="step"');
  expect(activity).toContain('aria-expanded="true"');
  expect(activity.match(/aria-expanded="false"/g)).toHaveLength(2);
  expect(activity).toContain("mc-toolactivity__summary-label");
  expect(activity).toContain("读取文件");
  expect(activity).toContain("src/app.ts");
  expect(activity).toContain("mc-toolrow__head");
});

test("shows live reasoning status without auto-expanding its details", () => {
  const markup = renderToStaticMarkup(<ReasoningEventCard
    text="Checking the current implementation."
    streaming
  />);

  expect(markup).toContain('aria-expanded="false"');
  expect(markup).toContain('data-status="running"');
  expect(markup).not.toContain("生成中");
  expect(markup).toContain("Checking the current implementation.");
});

test("shows the current thought and its live state in the collapsed fold title", () => {
  const markup = renderToStaticMarkup(<ToolActivityGroup
    running
    events={[{
      type: "assistant_reasoning_stream",
      text: "Resuming sequential reads.",
      streaming: true,
    }]}
    renderEvent={(event) => <ReasoningEventCard text={String(event.text)} streaming={event.streaming === true} />}
  />);

  expect(markup).toContain("思考中");
  expect(markup).toContain("Resuming sequential reads.");
  expect(markup).toContain('data-running="true"');
  expect(markup).not.toContain("生成中");
  expect(markup).toContain('aria-expanded="false"');
});

test("shows a live tool with its full detail and animated text instead of a running badge", () => {
  const detail = "src/client/desktop/Chat/toolActivityGroup.tsx";
  const markup = renderToStaticMarkup(<ToolActivityGroup
    running
    events={[{ type: "tool_start", callId: "read-1", tool: "read", input: { path: detail } }]}
    renderEvent={(event) => <ToolEventCard event={event} />}
  />);

  expect(markup).toContain(detail);
  expect(markup).toContain('data-running="true"');
  expect(markup).not.toContain("运行中");
  expect(markup).toContain('aria-expanded="false"');
});

test("tracks the trailing edge of long streaming reasoning in the live summary row just like the reasoning card", () => {
  const prefix = "INITIAL_FROZEN_PREFIX_SHOULD_SCROLL_OUT_";
  const filler = "middle reasoning step ".repeat(10);
  const suffix = "LATEST_STREAMING_TOKENS_AT_TAIL";
  const longText = `${prefix}${filler}${suffix}`;

  const summaryMarkup = renderToStaticMarkup(<ToolActivityGroup
    running
    events={[{
      type: "assistant_reasoning_stream",
      text: longText,
      streaming: true,
    }]}
    renderEvent={(event) => <ReasoningEventCard text={String(event.text)} streaming={event.streaming === true} />}
  />);
  const cardMarkup = renderToStaticMarkup(<ReasoningEventCard text={longText} streaming />);

  expect(summaryMarkup).toContain(suffix);
  expect(summaryMarkup).not.toContain(prefix);
  expect(cardMarkup).toContain(suffix);
  expect(cardMarkup).not.toContain(prefix);
});

test("keeps queued and delivered steer messages visible in the conversation", () => {
  expect(automaticActivityOpenState(-1, false, 1)).toBe(true);
  const markup = renderToStaticMarkup(<ToolActivityGroup
    running
    events={[{ type: "steer_message", queueId: "steer-open", text: "Do this after the next tool", status: "delivered" }]}
    renderEvent={(event) => <span>{String(event.text)}</span>}
  />);
  expect(markup).toContain('aria-expanded="true"');
  expect(markup).toContain("Do this after the next tool");
});