import { useEffect, useMemo, useRef, useState } from "react";
import { LuCheck, LuCircleAlert, LuLoaderCircle } from "react-icons/lu";
import { ToolEventCard } from "./toolEventCard.js";
import { loadTrajectoryToolCatalog, type TrajectoryToolDefinition } from "./toolCatalog.js";
import {
  buildPersistedTrajectoryRows,
  buildTrajectoryRows,
  matchesTrajectoryQuery,
  type TrajectoryLane,
  type TrajectoryCompaction,
  type TrajectoryCheckpoint,
  type TrajectoryMessage,
  type TrajectoryRow,
  type TrajectoryTurn,
} from "./trajectoryRows.js";
import type { ToolLifecycleEvent } from "./toolEvents.js";
import "./trajectoryView.css";

const lanes: readonly { id: TrajectoryLane; label: string }[] = [
  { id: "input", label: "输入" },
  { id: "model", label: "模型" },
  { id: "tool", label: "工具" },
  { id: "runtime", label: "运行时" },
];

function StatusIcon({ row }: { readonly row: TrajectoryRow }) {
  if (row.status === "running") return <LuLoaderCircle className="trajectory-spinner" size={13} />;
  if (row.status === "failed") return <LuCircleAlert size={13} />;
  return <LuCheck size={13} />;
}

function RowDetails({
  row,
  toolDefinitions,
}: {
  readonly row: TrajectoryRow;
  readonly toolDefinitions: ReadonlyMap<string, TrajectoryToolDefinition>;
}) {
  if (row.lane === "tool") {
    const toolName = typeof row.event.tool === "string" ? row.event.tool : "";
    const definition = toolDefinitions.get(toolName);
    const fileChanges = Array.isArray(row.event.fileChanges)
      ? row.event.fileChanges as {
        readonly path?: string;
        readonly added?: number;
        readonly removed?: number;
      }[]
      : [];
    return <>
      <ToolEventCard event={row.event} compact />
      {definition ? <details className="trajectory-tool-schema">
        <summary>工具定义与参数 Schema</summary>
        <p>{definition.description}</p>
        <pre className="trajectory-detail">{JSON.stringify(definition.parameters, null, 2)}</pre>
      </details> : null}
      {fileChanges.length > 0 ? <ul className="trajectory-file-changes">
        {fileChanges.map((file, index) => <li key={`${file.path ?? "file"}-${index}`}>
          <code>{file.path ?? "未知路径"}</code>
          {typeof file.added === "number" && typeof file.removed === "number"
            ? <span>+{file.added} / −{file.removed}</span>
            : <span>行数不可用</span>}
        </li>)}
      </ul> : null}
    </>;
  }
  if (row.event.type === "checkpoint" && Array.isArray(row.event.files)) {
    return <ul className="trajectory-file-changes">
      {row.event.files.map((value) => {
        const file = value as { path?: string; added?: number; removed?: number };
        return <li key={String(file.path)}>
          <code>{file.path ?? "未知路径"}</code>
          {typeof file.added === "number" && typeof file.removed === "number"
            ? <span>+{file.added} / −{file.removed}</span>
            : <span>行数不可用</span>}
        </li>;
      })}
    </ul>;
  }
  const body = typeof row.event.text === "string"
    ? row.event.text
    : typeof row.event.error === "object" && row.event.error !== null
      ? String((row.event.error as { message?: string }).message ?? "运行错误")
      : JSON.stringify(row.event, null, 2);
  return <pre className="trajectory-detail">{body}</pre>;
}

function countForLane(rows: readonly TrajectoryRow[], lane: TrajectoryLane): number {
  return rows.filter((row) => row.lane === lane).length;
}

export function TrajectoryView({
  events,
  messages,
  turns,
  compactions,
  checkpoints,
  running,
}: {
  readonly events: readonly ToolLifecycleEvent[];
  readonly messages: readonly TrajectoryMessage[];
  readonly turns: readonly TrajectoryTurn[];
  readonly compactions: readonly TrajectoryCompaction[];
  readonly checkpoints: readonly TrajectoryCheckpoint[];
  readonly running: boolean;
}) {
  const rows = useMemo(
    () => {
      const history = buildPersistedTrajectoryRows(messages, turns, {
        compactions,
        checkpoints,
      });
      const activeTurn = running ? Math.max(turns.length + 1, 1) : undefined;
      const live = buildTrajectoryRows(events).map((row) => ({
        ...row,
        ...(activeTurn === undefined ? {} : { turnIndex: activeTurn }),
      }));
      return [...history, ...live];
    },
    [checkpoints, compactions, events, messages, running, turns],
  );
  const groups = useMemo(() => {
    const result: Array<{ turnIndex?: number; rows: TrajectoryRow[] }> = [];
    const byTurn = new Map<number | "unassigned", { turnIndex?: number; rows: TrajectoryRow[] }>();
    for (const row of rows) {
      const key = row.turnIndex ?? "unassigned";
      let group = byTurn.get(key);
      if (!group) {
        group = { turnIndex: row.turnIndex, rows: [] };
        byTurn.set(key, group);
        result.push(group);
      }
      group.rows.push(row);
    }
    return result;
  }, [rows]);
  const [expanded, setExpanded] = useState<Set<string>>(() => new Set());
  const [query, setQuery] = useState("");
  const [toolDefinitions, setToolDefinitions] = useState<ReadonlyMap<string, TrajectoryToolDefinition>>(
    () => new Map(),
  );
  const listRef = useRef<HTMLDivElement>(null);
  const followTailRef = useRef(true);
  useEffect(() => {
    const controller = new AbortController();
    void loadTrajectoryToolCatalog(controller.signal)
      .then((tools) => setToolDefinitions(new Map(tools.map((tool) => [tool.name, tool]))))
      .catch(() => setToolDefinitions(new Map()));
    return () => controller.abort();
  }, []);
  useEffect(() => {
    const list = listRef.current;
    if (list && followTailRef.current) list.scrollTop = list.scrollHeight;
  }, [rows.length, rows.at(-1)?.summary, rows.at(-1)?.status]);
  const toggle = (key: string) => setExpanded((current) => {
    const next = new Set(current);
    if (next.has(key)) next.delete(key);
    else next.add(key);
    return next;
  });

  const visibleGroups = groups
    .map((group) => ({
      ...group,
      rows: group.rows.filter((row) => matchesTrajectoryQuery(row, query)),
    }))
    .filter((group) => group.rows.length > 0);

  if (rows.length === 0) {
    return <p className="muted-note">发送消息后，这里会记录会话内容和实时工具调用。</p>;
  }

  const toolCount = countForLane(rows, "tool");
  return <div className="trajectory">
    <div className="trajectory-summary" aria-label="轨迹摘要">
      {lanes.map((lane) => <div className="trajectory-summary__lane" data-lane={lane.id} key={lane.id}>
        <span>{lane.label}</span>
        <strong>{countForLane(rows, lane.id)}</strong>
      </div>)}
      <span className="trajectory-summary__total">{toolCount} 次工具调用</span>
    </div>
    <label className="trajectory-filter">
      <span>筛选轨迹</span>
      <input
        type="search"
        value={query}
        aria-label="筛选轨迹"
        placeholder="搜索工具、路径、输入和结果…"
        onChange={(event) => setQuery(event.currentTarget.value)}
      />
    </label>
    <div
      className="trajectory-list"
      aria-live="polite"
      ref={listRef}
      onScroll={(event) => {
        const list = event.currentTarget;
        followTailRef.current = list.scrollHeight - list.clientHeight - list.scrollTop < 32;
      }}
    >
      {visibleGroups.length === 0
        ? <p className="muted-note">{query ? "没有匹配的轨迹记录。" : "暂无轨迹记录。"}</p>
        : visibleGroups.map((group, groupIndex) => <section className="trajectory-turn" key={group.turnIndex ?? `run-${groupIndex}`}>
        {group.turnIndex !== undefined ? <header className="trajectory-turn__header">
          <strong>第 {group.turnIndex} 轮</strong>
          {group.rows[0]?.turnStatus ? <span>{turnStatusLabel(group.rows[0].turnStatus)}</span> : null}
          {group.rows[0]?.turnDurationMs !== undefined ? <time>{formatDuration(group.rows[0].turnDurationMs)}</time> : null}
          {running && group.turnIndex === turns.length + 1 ? <span>进行中</span> : null}
        </header> : null}
        {group.rows.map((row) => <article
          className="trajectory-row"
          data-lane={row.lane}
          data-status={row.status}
          key={row.key}
        >
        <button
          className="trajectory-row__toggle"
          type="button"
          aria-expanded={expanded.has(row.key)}
          onClick={() => toggle(row.key)}
        >
          <span className="trajectory-row__status"><StatusIcon row={row} /></span>
          <span className="trajectory-row__copy">
            <strong>{row.label}</strong>
            {row.summary ? <small>{row.summary}</small> : null}
          </span>
          {row.durationMs !== undefined ? <time>{row.durationMs < 1000
            ? `${row.durationMs} ms`
            : `${(row.durationMs / 1000).toFixed(1)} s`}</time> : null}
        </button>
        {expanded.has(row.key) ? <div className="trajectory-row__detail">
          <RowDetails row={row} toolDefinitions={toolDefinitions} />
        </div> : null}
        </article>)}
      </section>)}
    </div>
    {running ? <div className="trajectory-live"><LuLoaderCircle className="trajectory-spinner" size={13} /> 正在接收运行事件</div> : null}
  </div>;
}

function turnStatusLabel(status: string): string {
  if (status === "completed") return "已完成";
  if (status === "aborted") return "已停止";
  if (status === "budget_exhausted") return "预算耗尽";
  if (status === "interrupted") return "已中断";
  return "失败";
}

function formatDuration(durationMs: number): string {
  if (durationMs < 1000) return `${durationMs} ms`;
  const seconds = durationMs / 1000;
  return `${seconds < 60 ? seconds.toFixed(1) : `${Math.floor(seconds / 60)}:${String(Math.floor(seconds % 60)).padStart(2, "0")}`} s`;
}
