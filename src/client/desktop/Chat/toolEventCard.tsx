import { LuArrowDown, LuCheck, LuLoaderCircle, LuX } from "react-icons/lu";
import { toolPreparingLabel, toolProgressPlaceholder, type ToolProgressSummary } from "./toolProgress.js";
import "./toolEventCard.css";

type ToolEvent = Record<string, unknown> & {
  readonly type?: string;
  readonly tool?: string;
  readonly callId?: string;
  readonly input?: unknown;
  readonly result?: string;
  readonly isError?: boolean;
};

function record(value: unknown): Record<string, unknown> {
  return value && typeof value === "object" && !Array.isArray(value)
    ? value as Record<string, unknown>
    : {};
}

function stringValue(value: unknown): string {
  return typeof value === "string" ? value : "";
}

function serialize(value: unknown): string {
  try {
    return typeof value === "string" ? value : JSON.stringify(value, null, 2) ?? String(value);
  } catch {
    return String(value);
  }
}

function label(tool: string, input: Record<string, unknown>): string {
  const path = stringValue(input.path);
  const command = stringValue(input.command);
  const action = stringValue(input.action);
  const names: Record<string, string> = {
    read: "读取文件",
    read_file: "读取文件",
    write: "写入文件",
    write_file: "写入文件",
    edit: "编辑文件",
    edit_file: "编辑文件",
    multi_edit: "批量编辑",
    apply_patch: "应用补丁",
    exec: "运行命令",
    run_command: "运行命令",
    git: "Git",
    grep: "搜索内容",
    glob: "查找文件",
    list_directory: "列出目录",
    web_search: "网页搜索",
    web_fetch: "读取网页",
  };
  const title = names[tool] ?? tool;
  return [title, path || command || action].filter(Boolean).join(" · ");
}

function renderStructuredBody(tool: string, input: Record<string, unknown>, result: string) {
  if (tool === "read" || tool === "read_file" || tool === "exec" || tool === "run_command") {
    const terminal = tool === "exec" || tool === "run_command";
    const className = terminal
      ? "tool-card__output tool-card__output--terminal"
      : "tool-card__output";
    return (
      <pre className={className}>
        {result || "等待工具输出…"}
      </pre>
    );
  }

  if (tool === "write" || tool === "write_file") {
    const content = stringValue(input.content);
    return <div className="tool-card__section">
      <div className="tool-card__label">写入内容</div>
      <pre className="tool-card__output">{content || result || "等待工具输出…"}</pre>
      {content && result ? <p className="tool-card__result">{result}</p> : null}
    </div>;
  }

  if (tool === "edit" || tool === "edit_file") {
    return <div className="tool-card__diff">
      <pre className="tool-card__removed">{stringValue(input.oldString) || "（空）"}</pre>
      <pre className="tool-card__added">{stringValue(input.newString) || "（空）"}</pre>
      {result ? <p className="tool-card__result">{result}</p> : null}
    </div>;
  }

  const parameters = Object.entries(input).filter(([, value]) => value !== undefined);
  return <div className="tool-card__structured">
    {parameters.map(([key, value]) => <div className="tool-card__parameter" key={key}>
      <span>{key}</span>
      <pre>{serialize(value)}</pre>
    </div>)}
    <div className="tool-card__label">结果</div>
    <pre className="tool-card__output">{result || "等待工具输出…"}</pre>
  </div>;
}

export function ToolEventCard({ event, compact = false }: {
  readonly event: ToolEvent;
  readonly compact?: boolean;
}) {
  const input = record(event.input);
  const tool = stringValue(event.tool) || "Tool";
  const running = event.type === "tool_start";
  const failed = !running && event.isError === true;
  const result = stringValue(event.result);
  const images = Array.isArray(event.images)
    ? event.images.filter((value): value is { mimeType: string; data: string } => {
        const item = record(value);
        return typeof item.mimeType === "string"
          && /^image\/(png|jpeg|webp|gif)$/.test(item.mimeType)
          && typeof item.data === "string";
      })
    : [];

  const summaryClassName = failed
    ? "tool-card__summary tool-card__summary--failed"
    : "tool-card__summary";
  const cardClassName = compact ? "tool-card tool-card--compact" : "tool-card";

  return (
    <details className={cardClassName}>
      <summary className={summaryClassName}>
        {running ? (
          <>
            <LuLoaderCircle className="tool-card__spinner" size={14} />
            <span>{label(tool, input)}</span>
            <small>运行中</small>
          </>
        ) : failed ? (
          <>
            <LuX size={14} />
            <span>{label(tool, input)}</span>
            <small>失败</small>
          </>
        ) : (
          <>
            <LuCheck size={14} />
            <span>{label(tool, input)}</span>
            <small>已完成</small>
          </>
        )}
        {running ? <LuArrowDown size={13} /> : null}
      </summary>
      <div className="tool-card__body">
        {renderStructuredBody(tool, input, result)}
        {images.map((image, index) => (
          <img
            className="tool-card__image"
            key={`${event.callId ?? tool}-${index}`}
            src={`data:${image.mimeType};base64,${image.data}`}
            alt={`工具结果图片 ${index + 1}`}
          />
        ))}
      </div>
    </details>
  );
}

export function ToolPreparationCard({ progress }: {
  readonly progress: ToolProgressSummary;
}) {
  const placeholder = toolProgressPlaceholder(progress);
  if (placeholder) {
    return <ToolEventCard
      event={{
        type: "tool_start",
        tool: placeholder.tool,
        input: placeholder.path ? { path: placeholder.path } : {},
      }}
    />;
  }

  return (
    <div className="tool-event tool-event--running" role="status">
      <summary>
        <LuLoaderCircle className="tool-event__spinner" size={14} />
        {toolPreparingLabel(progress)}
        <span>准备中</span>
      </summary>
    </div>
  );
}
