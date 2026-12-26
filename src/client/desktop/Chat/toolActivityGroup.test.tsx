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
  expect(markup).toContain("mc-toolrow__spin");
  expect(markup).toContain("Checking the current implementation.");
});

test("shows the current thought and its live state in the collapsed fold title", () => {
  const markup = renderToStaticMarkup(<ToolActivityGroup
    events={[{
      type: "assistant_reasoning_stream",
      text: "Resuming sequential reads.",
      streaming: true,
    }]}
    renderEvent={(event) => <ReasoningEventCard text={String(event.text)} streaming={event.streaming === true} />}
  />);

  expect(markup).toContain("思考中");
  expect(markup).toContain("Resuming sequential reads.");
  expect(markup).toContain("生成中");
  expect(markup).toContain('aria-expanded="false"');
});
