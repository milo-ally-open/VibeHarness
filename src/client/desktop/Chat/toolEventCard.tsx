import { useEffect, useId, useState } from "react";
import { createPortal } from "react-dom";
import {
  LuCircle,
  LuCircleCheck,
  LuCircleX,
  LuChevronRight,
  LuExternalLink,
  LuFolder,
  LuLoaderCircle,
  LuSparkles,
} from "react-icons/lu";
import { toolPreparingLabel, toolProgressPlaceholder, type ToolProgressSummary } from "./toolProgress.js";
import { Markdown } from "./markdown.js";
import {
  parseDirectoryOutput,
  parseDiagnosticOutput,
  parseAdmissionInput,
  parseBrowserPageSummary,
  parseBrowserSnapshot,
  parseEnhancementOutput,
  parseAskAnswers,
  parseAskQuestions,
  parseGitDiffOutput,
  parseGitStatusOutput,
  parseGrepOutput,
  parseMultiEditInput,
  parseNumberedOutput,
  parsePathOutput,
  parsePatchPreview,
  parseReadManyOutput,
  parseVideoFrameLabels,
  parseSpecOutput,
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

type ToolImage = { readonly mimeType: string; readonly data: string };

export function ReasoningEventCard({
  text,
  streaming = false,
}: {
  readonly text: string;
  readonly streaming?: boolean;
}) {
  const preview = text.split(/\s+/u).join(" ").replaceAll("**", "").trim().slice(-120);
  const [open, setOpen] = useState(streaming);
  const detailId = useId();
  return <div className="mc-toolrow mc-toolrow--reasoning" data-status={streaming ? "running" : "ok"}>
    <button className="mc-toolrow__head" type="button" aria-expanded={open} aria-controls={detailId} onClick={() => setOpen((value) => !value)}>
      <span className="mc-toolrow__icon mc-reasoning-card__icon" aria-hidden="true"><LuSparkles size={14} /></span>
      <span className="mc-toolrow__label">{streaming ? "思考中" : "思考过程"}</span>
      {preview && <span className="mc-toolrow__chip" title={preview}><span className="mc-toolrow__chiptext">{preview}</span></span>}
      <span className="mc-toolrow__meta"><span className="mc-toolrow__note">{streaming ? "生成中" : ""}</span></span>
      <LuChevronRight className="mc-toolrow__chev" size={13} data-open={open} aria-hidden="true" />
    </button>
    <div className="mc-toolrow__collapse" id={detailId} data-open={open}>
      <div className="mc-toolrow__collapse-inner">
        {open && <div className="mc-toolrow__body mc-reasoning-card__body"><Markdown content={text} /></div>}
      </div>
    </div>
  </div>;
}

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
    || stringValue(input.tool)
    || (tool === "update_plan" && Array.isArray(input.steps)
      ? `${input.steps.length} 个步骤`
      : "")
    || action;
  const names: Record<string, string> = {
    read: "读取文件",
    read_file: "读取文件",
    read_many: "批量读取",
    read_video: "读取视频",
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
    diagnostics: "代码诊断",
    git: "Git",
    list_directory: "列出目录",
    web_search: "网页搜索",
    web_fetch: "读取网页",
    task: "子 Agent",
    memory_read: "读取记忆",
    memory_write: "保存记忆",
    memory_delete: "删除记忆",
    ask_user: "询问用户",
    update_plan: "更新任务计划",
    spec: "查看工具规格",
    enhance: "改进工具",
    admit: "声明任务工作流",
    browser_navigate: "浏览器导航",
    browser_snapshot: "读取页面结构",
    browser_click: "点击页面元素",
    browser_type: "输入页面文本",
    browser_screenshot: "截取页面",
    browser_back: "浏览器后退",
    browser_reload: "重新加载页面",
    browser_preview: "预览页面",
    delete_file: "删除文件",
    move_file: "移动文件",
  };
  const title = names[tool] ?? tool;
  const resolvedDetail = tool === "move_file"
    ? [stringValue(input.from), stringValue(input.to)].filter(Boolean).join(" → ") || detail
    : detail;
  return [title, resolvedDetail].filter(Boolean).join(" · ");
}

function renderNumberedOutput(output: string) {
  const parsed = parseNumberedOutput(output);
  if (parsed.lines.length === 0) return <pre className="tool-card__output">{output}</pre>;
  return <div className="tool-card__numbered-output">
    {parsed.lines.map((line) => <div className="tool-card__numbered-line" key={line.number}>
      <span>{line.number}</span>
      <code>{line.text || " "}</code>
    </div>)}
    {parsed.notes.map((note, index) => <p className="tool-card__note" key={index}>{note}</p>)}
  </div>;
}

function renderReadMany(output: string, running: boolean) {
  if (!output) return <p className="tool-card__note">{running ? "等待工具输出…" : "没有可显示的文件内容。"}</p>;
  return <div className="tool-card__file-previews">
    {parseReadManyOutput(output).map((section, index) => <section
      className="tool-card__file-section"
      key={`${section.path}-${index}`}
    >
      {section.path ? <div className="tool-card__file-path">{section.path}</div> : null}
      {renderNumberedOutput(section.output)}
    </section>)}
  </div>;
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

function renderAskUser(input: Record<string, unknown>, result: string, running: boolean) {
  const questions = parseAskQuestions(input);
  const answers = parseAskAnswers(result);
  if (questions.length === 0) {
    return <pre className="tool-card__output">{result || "等待用户回答…"}</pre>;
  }

  return <div className="tool-card__ask-list">
    {questions.map((question, index) => {
      const answer = answers[index]?.trim() ?? "";
      return <section className="tool-card__ask-item" key={`${index}-${question.question}`}>
        <p>{question.question}</p>
        {!answer && question.options.length > 0 ? <div className="tool-card__ask-options">
          {question.options.map((option, optionIndex) => <div
            className="tool-card__ask-option"
            key={`${option}-${optionIndex}`}
          >
            <span>{option}</span>
            {question.descriptions[optionIndex]
              ? <small>{question.descriptions[optionIndex]}</small>
              : null}
          </div>)}
        </div> : null}
        <div className={`tool-card__ask-answer${answer ? "" : " tool-card__ask-answer--empty"}`}>
          {answer || (running ? "等待用户回答…" : "未回答")}
        </div>
      </section>;
    })}
  </div>;
}

function renderAdmission(input: Record<string, unknown>, result: string, running: boolean) {
  const preview = parseAdmissionInput(input);
  return <div className="tool-card__admission">
    <div className="tool-card__admission-meta">
      {preview.tier ? <span>{preview.tier}</span> : null}
      {preview.taskShape ? <span>{preview.taskShape}</span> : null}
    </div>
    {preview.lanes.length > 0 ? <div className="tool-card__admission-lanes">
      {preview.lanes.map((lane, index) => <section
        className="tool-card__admission-lane"
        key={`${lane.id}-${index}`}
      >
        <strong>{lane.id || `Lane ${index + 1}`}</strong>
        {lane.objective ? <p>{lane.objective}</p> : null}
        {lane.ownedPaths.length > 0 ? <small>路径：{lane.ownedPaths.join("、")}</small> : null}
        {lane.verificationCommands.length > 0
          ? <small>验证：{lane.verificationCommands.join(" · ")}</small>
          : null}
      </section>)}
    </div> : null}
    <p className="tool-card__note">
      {result || (running ? "正在检查工作流声明…" : "未返回工作流结果。")}
    </p>
  </div>;
}

function renderPlan(input: Record<string, unknown>, result: string, running: boolean) {
  const steps = Array.isArray(input.steps)
    ? input.steps.flatMap((value) => {
        const step = record(value);
        const title = stringValue(step.title).trim();
        const status = stringValue(step.status);
        return title && ["pending", "in_progress", "completed", "cancelled"].includes(status)
          ? [{ title, status }]
          : [];
      })
    : [];
  if (steps.length === 0) {
    return <p className="tool-card__note">{result || (running ? "正在更新计划…" : "没有可显示的步骤。")}</p>;
  }
  const explanation = stringValue(input.explanation).trim();
  return <div className="tool-card__plan">
    {steps.map((step, index) => <div
      className="tool-card__plan-step"
      data-status={step.status}
      key={`${index}:${step.title}`}
    >
      {step.status === "completed"
        ? <LuCircleCheck size={14} aria-hidden="true" />
        : step.status === "in_progress"
          ? <LuLoaderCircle size={14} className="mc-toolrow__spin" aria-hidden="true" />
          : step.status === "cancelled"
            ? <LuCircleX size={14} aria-hidden="true" />
            : <LuCircle size={14} aria-hidden="true" />}
      <span>{step.title}</span>
      <small>{step.status === "in_progress" ? "进行中"
        : step.status === "completed" ? "已完成"
          : step.status === "cancelled" ? "已取消"
            : "待处理"}</small>
    </div>)}
    {explanation ? <p className="tool-card__note">{explanation}</p> : null}
  </div>;
}

function renderSpec(result: string, running: boolean) {
  const preview = parseSpecOutput(result);
  if (!preview) {
    return <pre className="tool-card__output">{result || (running ? "正在读取工具规格…" : "没有可显示的工具规格。")}</pre>;
  }

  if (preview.kind === "catalog") {
    return <div className="tool-card__spec">
      <div className="tool-card__label">可检查工具 · {preview.tools.length}</div>
      <div className="tool-card__spec-tools">
        {preview.tools.map((tool, index) => <div
          className="tool-card__spec-tool"
          key={`${String(tool.name ?? "tool")}-${index}`}
        >
          <strong>{String(tool.name ?? "未知工具")}</strong>
          <span>{String(tool.description ?? "")}</span>
          <small>
            {tool.programmable === true ? "可编程接口已声明" : "不可编程"}
            {Array.isArray(record(tool.program).capabilities)
              ? ` · ${(record(tool.program).capabilities as unknown[]).length} 项能力`
              : ""}
          </small>
        </div>)}
      </div>
      {preview.recentCalls.length > 0 ? (
        <div className="tool-card__label">最近工具调用 · {preview.recentCalls.length}</div>
      ) : null}
      {preview.recentCalls.map((call, index) => <p className="tool-card__note" key={index}>
        {String(call.toolId ?? "工具")} · {call.succeeded === true ? "成功" : "失败"}
        {typeof call.summary === "string" ? ` · ${call.summary}` : ""}
      </p>)}
    </div>;
  }

  const name = String(preview.tool.name ?? preview.tool.id ?? "目标工具");
  const capabilities = Array.isArray(preview.program.capabilities)
    ? preview.program.capabilities.filter((item): item is string => typeof item === "string")
    : [];
  const constraints = Array.isArray(preview.program.constraints)
    ? preview.program.constraints.filter((item): item is string => typeof item === "string")
    : [];
  return <div className="tool-card__spec">
    <div className="tool-card__spec-heading">
      <strong>{name}</strong>
      <span>{preview.programmable ? "可通过 ToolProgram 编程" : "只读检查"}</span>
    </div>
    <p className="tool-card__note">{String(preview.tool.description ?? "")}</p>
    {capabilities.length > 0 ? <section>
      <div className="tool-card__label">支持的改进</div>
      <div className="tool-card__spec-badges">
        {capabilities.map((capability) => <code key={capability}>{capability}</code>)}
      </div>
    </section> : null}
    {constraints.length > 0 ? <section>
      <div className="tool-card__label">限制</div>
      {constraints.map((constraint, index) => <p className="tool-card__note" key={index}>{constraint}</p>)}
    </section> : null}
    {preview.state !== undefined ? <section>
      <div className="tool-card__label">当前状态</div>
      <pre className="tool-card__output">{serialize(preview.state)}</pre>
    </section> : null}
    {preview.observations.length > 0 ? <section>
      <div className="tool-card__label">近期观察 · {preview.observations.length}</div>
      {preview.observations.map((observation, index) => <p className="tool-card__note" key={index}>
        {String(observation.runId ?? "运行")} · {observation.succeeded === true ? "成功" : "失败"}
        {typeof observation.summary === "string" ? ` · ${observation.summary}` : ""}
      </p>)}
    </section> : null}
  </div>;
}

function renderEnhancement(result: string, running: boolean) {
  const preview = parseEnhancementOutput(result);
  if (!preview) {
    return <pre className="tool-card__output">{result || (running ? "正在验证改进候选…" : "没有可显示的改进结果。")}</pre>;
  }
  return <div className="tool-card__enhancement">
    <strong>{preview.committed ? "候选版本已验证并激活" : "候选版本未激活"}</strong>
    <span>目标工具：{preview.toolId}</span>
    <small>当前版本：{preview.version}</small>
  </div>;
}

function renderBrowserAction(
  tool: string,
  input: Record<string, unknown>,
  result: string,
  running: boolean,
) {
  if (tool === "browser_snapshot") {
    const snapshot = parseBrowserSnapshot(result);
    if (snapshot.nodes.length === 0 && snapshot.notes.length === 0) {
      const content = result || (running
        ? "正在读取页面结构…"
        : "没有可显示的页面结构。");
      return <pre className="tool-card__output">{content}</pre>;
    }
    return <div className="tool-card__browser">
      <div className="tool-card__browser-page">
        {snapshot.title ? <strong>{snapshot.title}</strong> : null}
        {snapshot.url ? <span>{snapshot.url}</span> : null}
        {snapshot.viewport ? <small>视口 {snapshot.viewport}</small> : null}
      </div>
      {snapshot.nodes.length > 0 ? <div className="tool-card__browser-nodes">
        {snapshot.nodes.map((node) => <div className="tool-card__browser-node" key={node.ref}>
          <code>{node.ref}</code>
          <div>
            <strong>{node.name || `<${node.tag}>`}</strong>
            <small>
              {[node.role, node.inputType ? `type=${node.inputType}` : "", node.bounds]
                .filter(Boolean)
                .join(" · ")}
            </small>
            {node.href ? <span>{node.href}</span> : null}
            {node.value ? <span>值：{node.value}</span> : null}
          </div>
        </div>)}
      </div> : null}
      {snapshot.notes.map((note, index) => <p className="tool-card__note" key={index}>{note}</p>)}
    </div>;
  }

  const summary = parseBrowserPageSummary(result);
  const parameters = Object.entries(input).filter(([, value]) => value !== undefined && value !== "");
  return <div className="tool-card__browser">
    {parameters.length > 0 ? <div className="tool-card__browser-params">
      {parameters.map(([key, value]) => {
        const text = typeof value === "string" ? value : serialize(value);
        const truncatedHtml = key === "html" && text.length > 2_000;
        return <div className="tool-card__browser-param" key={key}>
          <small>{key === "url" ? "网址" : key === "ref" ? "页面元素" : key === "text" ? "输入文本" : key}</small>
          <pre>{truncatedHtml ? `${text.slice(0, 2_000)}\n…` : text}</pre>
          {truncatedHtml ? <details>
            <summary>查看完整 HTML（{text.length} 字符）</summary>
            <pre>{text}</pre>
          </details> : null}
        </div>;
      })}
    </div> : null}
    {summary.message ? <p className="tool-card__browser-message">{summary.message}</p> : null}
    {summary.url || summary.title ? <div className="tool-card__browser-page">
      {summary.title ? <strong>{summary.title}</strong> : null}
      {summary.url ? <span>{summary.url}</span> : null}
    </div> : null}
    {summary.notes.map((note, index) => <p className="tool-card__note" key={index}>{note}</p>)}
    {!summary.message && !summary.url && !summary.title && result
      ? <pre className="tool-card__output">{result}</pre>
      : null}
    {!result && running
      ? <p className="tool-card__note">等待浏览器返回结果…</p>
      : null}
  </div>;
}

function renderStructuredBody(
  tool: string,
  input: Record<string, unknown>,
  result: string,
  running = false,
) {
  if (tool === "read" || tool === "read_file") {
    return renderNumberedOutput(result || "等待工具输出…");
  }

  if (tool === "exec" || tool === "run_command") {
    return (
      <pre className="tool-card__output tool-card__output--terminal">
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

  if (tool === "ask_user") return renderAskUser(input, result, running);

  if (tool === "admit") return renderAdmission(input, result, running);

  if (tool === "update_plan") return renderPlan(input, result, running);

  if (tool === "spec") return renderSpec(result, running);

  if (tool === "enhance") return renderEnhancement(result, running);

  if (tool === "read_many") return renderReadMany(result, running);

  if (tool === "read_video") {
    const mode = stringValue(input.mode) || "meta";
    const timestamps = Array.isArray(input.timestamps)
      ? input.timestamps.filter((value): value is string => typeof value === "string")
      : [];
    return <div className="tool-card__video">
      <div className="tool-card__video-meta">
        <strong>{stringValue(input.path) || "视频文件"}</strong>
        <span>{mode === "meta" ? "媒体信息" : mode === "storyboard" ? "九宫格分镜" : "指定时间帧"}</span>
      </div>
      {timestamps.length > 0 ? <p className="tool-card__note">时间点：{timestamps.join(" · ")}</p> : null}
      <pre className="tool-card__output">{result || (running ? "正在分析视频…" : "没有视频分析结果。")}</pre>
    </div>;
  }

  if (tool.startsWith("browser_")) {
    return renderBrowserAction(tool, input, result, running);
  }

  if (tool === "delete_file") {
    return <div className="tool-card__file-path">
      <span>{stringValue(input.path)}</span>
      <small>{result || (running ? "正在删除…" : "已删除")}</small>
    </div>;
  }

  if (tool === "move_file") {
    return <div className="tool-card__move-preview">
      <div className="tool-card__file-path">
        <span>{stringValue(input.from)}</span><small>原路径</small>
      </div>
      <div className="tool-card__move-arrow" aria-hidden="true">↓</div>
      <div className="tool-card__file-path">
        <span>{stringValue(input.to)}</span><small>目标路径</small>
      </div>
      {result ? <p className="tool-card__note">{result}</p> : null}
    </div>;
  }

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

  if (tool === "diagnostics") {
    const parsed = parseDiagnosticOutput(result);
    if (parsed.diagnostics.length === 0) {
      return <div className="tool-card__diagnostics">
        <pre className="tool-card__output">{result || "等待工具输出…"}</pre>
      </div>;
    }

    const groups = new Map<string, typeof parsed.diagnostics[number][]>();
    for (const diagnostic of parsed.diagnostics) {
      const group = groups.get(diagnostic.file) ?? [];
      group.push(diagnostic);
      groups.set(diagnostic.file, group);
    }

    return <div className="tool-card__diagnostics">
      {[...groups].map(([file, diagnostics]) => <section key={file}>
        <button
          className="tool-card__diagnostic-file"
          type="button"
          onClick={() => window.dispatchEvent(new CustomEvent("vibe-request-workspace-file", {
            detail: { path: file },
          }))}
        >
          {file}
        </button>
        {diagnostics.map((diagnostic, index) => <div
          className={`tool-card__diagnostic tool-card__diagnostic--${diagnostic.severity}`}
          key={`${diagnostic.line}-${diagnostic.column}-${index}`}
        >
          <span>{diagnostic.line}:{diagnostic.column}</span>
          <strong>{diagnostic.severity}{diagnostic.code ? ` ${diagnostic.code}` : ""}</strong>
          <p>{diagnostic.message}</p>
        </div>)}
      </section>)}
      {parsed.notes.map((note, index) => <p className="tool-card__note" key={index}>{note}</p>)}
    </div>;
  }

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
    ? event.images.filter((value): value is ToolImage => {
        const item = record(value);
        return typeof item.mimeType === "string"
          && /^image\/(png|jpeg|webp|gif)$/.test(item.mimeType)
          && typeof item.data === "string";
      })
    : [];
  const videoMode = stringValue(input.mode);
  const videoFrames = tool === "read_video"
    ? parseVideoFrameLabels(result).filter((frame) => !frame.failed)
    : [];
  const [zoomImage, setZoomImage] = useState<ToolImage | null>(null);
  const [open, setOpen] = useState(false);
  const detailId = useId();

  useEffect(() => {
    if (!zoomImage) return;
    const closeOnEscape = (keyboardEvent: KeyboardEvent) => {
      if (keyboardEvent.key === "Escape") setZoomImage(null);
    };
    window.addEventListener("keydown", closeOnEscape);
    return () => window.removeEventListener("keydown", closeOnEscape);
  }, [zoomImage]);

  const operation = label(tool, {});
  const detail = label(tool, input).replace(`${operation} · `, "");
  const hasFailurePreview = [
    "edit", "edit_file", "multi_edit", "patch", "apply_patch", "ask_user", "delete_file", "move_file",
  ]
    .includes(tool);

  return (
    <div className="mc-toolrow" data-status={running ? "running" : failed ? "failed" : "ok"}
      data-compact={compact || undefined}>
      <button
        className="mc-toolrow__head"
        type="button"
        aria-expanded={open}
        aria-controls={detailId}
        onClick={() => setOpen((value) => !value)}
      >
        <span className="mc-toolrow__icon" aria-hidden="true">
          {running
            ? <LuLoaderCircle size={16} className="mc-toolrow__spin" />
            : failed ? <LuCircleX size={16} /> : <LuCircleCheck size={16} />}
        </span>
        <span className="mc-toolrow__label">{operation}</span>
        {detail && detail !== operation ? <span className="mc-toolrow__chip" title={detail}>
          <span className="mc-toolrow__chiptext">{detail}</span>
        </span> : null}
        <span className="mc-toolrow__meta">
          <span className="mc-toolrow__note">{running ? "运行中" : failed ? "失败" : "已完成"}</span>
        </span>
        <LuChevronRight size={14} className="mc-toolrow__chev" data-open={open} aria-hidden="true" />
      </button>
      <div className="mc-toolrow__collapse" id={detailId} data-open={open}>
        <div className="mc-toolrow__collapse-inner">
        {open ? <div className="mc-toolrow__body tool-card__body">
        {failed
          ? <>
            {hasFailurePreview ? renderStructuredBody(tool, input, result) : null}
            <pre className="tool-card__output tool-card__output--error">{result}</pre>
          </>
          : renderStructuredBody(tool, input, result, running)}
        {images.length > 0 ? <div className={tool === "read_video"
          ? "tool-card__image-gallery tool-card__image-gallery--video"
          : "tool-card__image-gallery"}>
          {images.map((image, index) => {
            const caption = tool !== "read_video"
              ? `工具结果图片 ${index + 1}`
              : videoMode === "storyboard"
                ? "3×3 视频分镜"
                : `帧 ${videoFrames[index]?.index ?? index + 1}${videoFrames[index]?.timestamp
                  ? ` · ${videoFrames[index]!.timestamp}`
                  : ""}`;
            return <button
              className="tool-card__image-button"
              key={`${event.callId ?? tool}-${index}`}
              type="button"
              title={`${caption}（点击放大）`}
              onClick={() => setZoomImage(image)}
            >
              <img
                className="tool-card__image"
                src={`data:${image.mimeType};base64,${image.data}`}
                alt={caption}
                loading="lazy"
              />
              {tool === "read_video" && videoMode !== "storyboard"
                ? <small>{caption}</small>
                : null}
            </button>;
          })}
        </div> : null}
        </div> : null}
        </div>
      </div>
      {zoomImage ? createPortal(
        <div
          className="tool-card__image-zoom"
          role="dialog"
          aria-modal="true"
          aria-label="工具图片预览"
          onClick={() => setZoomImage(null)}
        >
          <img
            src={`data:${zoomImage.mimeType};base64,${zoomImage.data}`}
            alt="放大的工具结果图片"
          />
        </div>,
        document.body,
      ) : null}
    </div>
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
