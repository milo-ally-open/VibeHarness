import { LuArrowDown, LuCheck, LuExternalLink, LuFolder, LuLoaderCircle, LuX } from "react-icons/lu";
import { toolPreparingLabel, toolProgressPlaceholder, type ToolProgressSummary } from "./toolProgress.js";
import { Markdown } from "./markdown.js";
import {
  parseDirectoryOutput,
  parseGitDiffOutput,
  parseGitStatusOutput,
  parseGrepOutput,
  parseMultiEditInput,
  parsePathOutput,
  parsePatchPreview,
  parseWebFetchOutput,
  parseWebSearchOutput,
} from "./toolOutput.js";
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
  const detail = path
    || command
    || stringValue(input.pattern)
    || stringValue(input.query)
    || stringValue(input.url)
    || stringValue(input.description).slice(0, 100)
    || stringValue(input.task).slice(0, 100)
    || stringValue(input.name)
    || action;
  const names: Record<string, string> = {
    read: "读取文件",
    read_file: "读取文件",
    write: "写入文件",
    write_file: "写入文件",
    edit: "编辑文件",
    edit_file: "编辑文件",
    multi_edit: "批量编辑",
    apply_patch: "应用补丁",
    patch: "应用补丁",
    exec: "运行命令",
    run_command: "运行命令",
    list_dir: "列出目录",
    glob: "查找文件",
    grep: "搜索内容",
    git: "Git",
    list_directory: "列出目录",
    web_search: "网页搜索",
    web_fetch: "读取网页",
    task: "子 Agent",
    memory_read: "读取记忆",
    memory_write: "保存记忆",
    memory_delete: "删除记忆",
  };
  const title = names[tool] ?? tool;
  return [title, detail].filter(Boolean).join(" · ");
}

function renderGrepMatches(result: string, input: Record<string, unknown>) {
  const parsed = parseGrepOutput(result);
  const pattern = stringValue(input.pattern).toLocaleLowerCase();
  if (parsed.matches.length === 0) return <pre className="tool-card__output">{result}</pre>;

  return (
    <div className="tool-card__match-list">
      {parsed.matches.map((match, index) => {
        const text = match.text;
        const offset = pattern ? text.toLocaleLowerCase().indexOf(pattern) : -1;
        return (
          <div className="tool-card__match" key={`${match.file}-${match.line}-${index}`}>
            <span className="tool-card__match-location">
              {match.file}:{match.line}
            </span>
            <span>
              {offset < 0 ? text : <>
                {text.slice(0, offset)}
                <mark>{text.slice(offset, offset + pattern.length)}</mark>
                {text.slice(offset + pattern.length)}
              </>}
            </span>
          </div>
        );
      })}
      {parsed.notes.map((note, index) => (
        <p className="tool-card__note" key={`note-${index}`}>{note}</p>
      ))}
    </div>
  );
}

function renderGitOutput(action: string, result: string) {
  if (action === "status") {
    const parsed = parseGitStatusOutput(result);
    const groups = [
      { label: "暂存", entries: parsed.staged },
      { label: "未暂存", entries: parsed.unstaged },
      { label: "未跟踪", entries: parsed.untracked },
      { label: "冲突", entries: parsed.conflicted },
    ].filter((group) => group.entries.length > 0);

    if (groups.length === 0 && parsed.notes.length === 0) {
      return <p className="tool-card__note">{parsed.clean ? "工作区干净" : result || "等待工具输出…"}</p>;
    }

    return <div className="tool-card__git-status">
      {parsed.header ? <p className="tool-card__note">{parsed.header}</p> : null}
      {groups.map((group) => <section className="tool-card__git-section" key={group.label}>
        <div className="tool-card__label">{group.label} · {group.entries.length}</div>
        {group.entries.map((entry) => <div
          className="tool-card__git-file"
          key={`${entry.index}${entry.worktree}-${entry.path}`}
        >
          <code>{entry.index}{entry.worktree}</code>
          <span>{entry.path}</span>
        </div>)}
      </section>)}
      {parsed.notes.map((note, index) => <p className="tool-card__note" key={index}>{note}</p>)}
    </div>;
  }

  if (action === "diff" && result) {
    const parsed = parseGitDiffOutput(result);
    return <div className="tool-card__git-diff">
      <div className="tool-card__git-summary">
        <span>+{parsed.added}</span>
        <span>−{parsed.removed}</span>
      </div>
      <div className="tool-card__git-lines">
        {parsed.lines.map((line, index) => <div
          className={`tool-card__git-line tool-card__git-line--${line.kind}`}
          key={`${index}-${line.text}`}
        >
          <span>{line.oldLine ?? ""}</span>
          <span>{line.newLine ?? ""}</span>
          <code>{line.text}</code>
        </div>)}
      </div>
    </div>;
  }

  return <pre className="tool-card__output">{result || "等待工具输出…"}</pre>;
}

function renderTextDiff(oldText: string, newText: string, label?: string) {
  return <div className="tool-card__edit-preview">
    {label ? <div className="tool-card__label">{label}</div> : null}
    <div className="tool-card__diff">
      <pre className="tool-card__removed">{oldText || "（空）"}</pre>
      <pre className="tool-card__added">{newText || "（空）"}</pre>
    </div>
  </div>;
}

function renderMultiEdit(input: Record<string, unknown>) {
  const parsed = parseMultiEditInput(input);
  return <div className="tool-card__file-previews">
    {parsed.error ? <p className="tool-card__note">{parsed.error}</p> : null}
    {parsed.groups.map((group) => <section className="tool-card__file-section" key={group.path}>
      <div className="tool-card__file-path">{group.path}</div>
      {group.edits.map((edit, index) => <div key={index}>
        {renderTextDiff(
          edit.oldText,
          edit.newText,
          group.edits.length > 1 ? `编辑 ${index + 1}` : undefined,
        )}
        {edit.replaceAll ? <p className="tool-card__note">替换所有匹配项</p> : null}
      </div>)}
    </section>)}
  </div>;
}

function renderPatchPreview(input: Record<string, unknown>) {
  const parsed = parsePatchPreview(stringValue(input.patch));
  return <div className="tool-card__file-previews">
    {parsed.error ? <p className="tool-card__note">{parsed.error}</p> : null}
    {parsed.operations.map((operation, index) => <section
      className="tool-card__file-section"
      key={`${operation.path}-${index}`}
    >
      <div className="tool-card__file-path">
        <span>{operation.path}</span>
        <small>{operation.kind === "add" ? "新增" : operation.kind === "delete" ? "删除" : "更新"}</small>
      </div>
      {operation.kind === "add"
        ? <pre className="tool-card__added">{operation.addedLines.join("\n")}</pre>
        : operation.kind === "update"
          ? operation.hunks.map((hunk, hunkIndex) => <div key={hunkIndex}>
            {renderTextDiff(hunk.oldText, hunk.newText)}
          </div>)
          : null}
    </section>)}
  </div>;
}

function stripMemoryFrontmatter(content: string): string {
  if (!content.startsWith("---\n")) return content;
  const end = content.indexOf("\n---", 4);
  return end < 0 ? content : content.slice(end + 4).replace(/^\n+/, "");
}

function renderTask(input: Record<string, unknown>, result: string) {
  const mode = stringValue(input.mode);
  const task = stringValue(input.task);
  const agentId = stringValue(input.agent_id);
  const role = stringValue(input.role);
  const laneId = stringValue(input.laneId);
  return <div className="tool-card__task">
    <div className="tool-card__task-meta">
      <span>{mode === "wait" ? "等待子 Agent" : "委派任务"}</span>
      {role ? <small>{role}</small> : null}
      {laneId ? <small>Lane {laneId}</small> : null}
      {agentId ? <small>{agentId}</small> : null}
    </div>
    {task ? <pre className="tool-card__output">{task}</pre> : null}
    {result ? <Markdown content={result} /> : <p className="tool-card__note">等待子 Agent 返回结果…</p>}
  </div>;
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

  if (tool === "multi_edit") return renderMultiEdit(input);

  if (tool === "patch" || tool === "apply_patch") return renderPatchPreview(input);

  if (tool === "task") return renderTask(input, result);

  if (tool === "memory_read") {
    const content = stripMemoryFrontmatter(result);
    return <div className="tool-card__memory">
      <div className="tool-card__fetch-meta">
        <span>{stringValue(input.name)}</span>
        <span>{stringValue(input.scope)}</span>
      </div>
      {content ? <Markdown content={content} /> : <p className="tool-card__note">没有可显示的记忆内容。</p>}
    </div>;
  }

  if (tool === "memory_write" || tool === "memory_delete") {
    return <div className="tool-card__memory">
      <div className="tool-card__fetch-meta">
        <span>{stringValue(input.name)}</span>
        <span>{stringValue(input.scope)}</span>
      </div>
      <pre className="tool-card__output">{result || "等待工具输出…"}</pre>
    </div>;
  }

  if (tool === "list_dir") {
    const parsed = parseDirectoryOutput(result);
    if (parsed.entries.length === 0) {
      return <pre className="tool-card__output">{result || "等待工具输出…"}</pre>;
    }
    return <div className="tool-card__entry-list">
      {parsed.entries.map((entry) => <div
        className="tool-card__entry"
        key={`${entry.kind}-${entry.name}`}
      >
        {entry.kind === "dir" ? <LuFolder size={14} /> : <span className="tool-card__file-icon">F</span>}
        <span>{entry.name}</span>
        {entry.kind === "dir" ? <small>目录</small> : null}
      </div>)}
      {parsed.notes.map((note, index) => <p className="tool-card__note" key={index}>{note}</p>)}
    </div>;
  }

  if (tool === "glob") {
    const parsed = parsePathOutput(result);
    if (parsed.paths.length === 0) {
      return <pre className="tool-card__output">{result || "等待工具输出…"}</pre>;
    }
    return <div className="tool-card__entry-list">
      {parsed.paths.map((path) => <div className="tool-card__entry" key={path}>
        <span className="tool-card__file-icon">F</span>
        <span>{path}</span>
      </div>)}
      {parsed.notes.map((note, index) => <p className="tool-card__note" key={index}>{note}</p>)}
    </div>;
  }

  if (tool === "grep") return renderGrepMatches(result, input);

  if (tool === "web_search") {
    const parsed = parseWebSearchOutput(result);
    if (parsed.results.length === 0) {
      return <pre className="tool-card__output">{result || "等待工具输出…"}</pre>;
    }
    return <div className="tool-card__web-results">
      {parsed.results.map((item, index) => <a
        className="tool-card__web-result"
        href={item.url}
        key={`${item.url}-${index}`}
        rel="noreferrer"
        target="_blank"
      >
        <span className="tool-card__web-title">{item.title}</span>
        <span className="tool-card__web-url">
          {new URL(item.url).hostname}
          <LuExternalLink size={12} />
        </span>
        {item.excerpt ? <span className="tool-card__web-excerpt">{item.excerpt}</span> : null}
      </a>)}
      {parsed.notes.map((note, index) => <p className="tool-card__note" key={index}>{note}</p>)}
    </div>;
  }

  if (tool === "web_fetch") {
    const parsed = parseWebFetchOutput(result);
    if (!parsed.url && !parsed.body) {
      return <pre className="tool-card__output">{result || "等待工具输出…"}</pre>;
    }
    return <div className="tool-card__web-fetch">
      {parsed.url ? <div className="tool-card__fetch-meta">
        <a href={parsed.url} rel="noreferrer" target="_blank">{parsed.url}</a>
        {parsed.status ? <span>HTTP {parsed.status}</span> : null}
      </div> : null}
      {parsed.body ? <Markdown content={parsed.body} /> : null}
      {parsed.truncated ? <p className="tool-card__note">页面内容已截断</p> : null}
    </div>;
  }

  if (tool === "git") {
    return renderGitOutput(stringValue(input.action), result);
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
  const hasFailurePreview = ["edit", "edit_file", "multi_edit", "patch", "apply_patch"]
    .includes(tool);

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
        {failed
          ? <>
            {hasFailurePreview ? renderStructuredBody(tool, input, result) : null}
            <pre className="tool-card__output tool-card__output--error">{result}</pre>
          </>
          : renderStructuredBody(tool, input, result)}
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
