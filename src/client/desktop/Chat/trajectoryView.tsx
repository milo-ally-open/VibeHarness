import { useEffect, useMemo, useState } from "react";
import { LuLoaderCircle, LuX } from "react-icons/lu";
import {
  buildPersistedTrajectoryRows,
  buildTrajectoryRows,
  matchesTrajectoryQuery,
  type TrajectoryCheckpoint,
  type TrajectoryCompaction,
  type TrajectoryMessage,
  type TrajectoryRow,
  type TrajectoryTurn,
} from "./trajectoryRows.js";
import { loadTrajectoryToolCatalog, type TrajectoryToolDefinition } from "./toolCatalog.js";
import { filterPersistedToolDuplicates, type ToolLifecycleEvent } from "./toolEvents.js";
import "./trajectoryView.css";

type TurnGroup = { readonly index?: number; readonly rows: TrajectoryRow[] };
type Lane = "input" | "model" | "tool";
const lanes: readonly { id: Lane; label: string }[] = [
  { id: "input", label: "输入" },
  { id: "model", label: "模型" },
  { id: "tool", label: "工具" },
];

function pretty(value: unknown): string {
  if (typeof value === "string") return value;
  try { return JSON.stringify(value, null, 2) ?? String(value); } catch { return String(value); }
}

function firstLine(value: unknown, limit = 110): string {
  const text = typeof value === "string" ? value : pretty(value);
  const line = text.split("\n").find((part) => part.trim())?.trim() ?? "";
  return line.length > limit ? line.slice(0, limit) + "…" : line;
}

function durationLabel(ms: number): string {
  if (ms < 1_000) return Math.round(ms) + " ms";
  const seconds = ms / 1_000;
  return seconds < 60
    ? seconds.toFixed(1) + " 秒"
    : Math.floor(seconds / 60) + ":" + String(Math.floor(seconds % 60)).padStart(2, "0");
}

function clockLabel(value: unknown): string | undefined {
  if (typeof value !== "number" || !Number.isFinite(value)) return undefined;
  const date = new Date(value);
  const pad = (part: number, length = 2) => String(part).padStart(length, "0");
  return date.getFullYear() + "-" + pad(date.getMonth() + 1) + "-" + pad(date.getDate())
    + " " + pad(date.getHours()) + ":" + pad(date.getMinutes()) + ":" + pad(date.getSeconds())
    + "." + pad(date.getMilliseconds(), 3);
}

function eventIdentity(event: ToolLifecycleEvent): string | undefined {
  const type = String(event.type ?? "");
  if (typeof event.callId === "string") return type + ":" + event.callId;
  if (type === "user_message" || type === "assistant_stream" || type === "assistant_reasoning_stream") {
    return type + ":" + String(event.text ?? "");
  }
  return undefined;
}

function turnStatusLabel(status: string | undefined): string {
  if (status === "completed") return "成功";
  if (status === "aborted") return "已停止";
  if (status === "budget_exhausted") return "预算耗尽";
  if (status === "interrupted") return "应用中断";
  if (status === "error") return "失败";
  return "进行中";
}

function RowDetails({
  row,
  turn,
  step,
  definitions,
}: {
  readonly row: TrajectoryRow;
  readonly turn: TurnGroup;
  readonly step: number;
  readonly definitions: ReadonlyMap<string, TrajectoryToolDefinition>;
}) {
  const event = row.event;
  const toolName = typeof event.tool === "string" ? event.tool : row.lane === "tool" ? row.label : "";
  const definition = toolName ? definitions.get(toolName) : undefined;
  const startedAt = clockLabel(event.startedAt ?? event.receivedAt);
  const output = event.result ?? event.error;
  const sections = row.lane === "tool"
    ? [
        { label: "输入", value: event.input },
        ...(output === undefined ? [] : [{ label: "输出", value: output }]),
      ]
    : row.lane === "model"
      ? [{ label: row.label === "思考" ? "思考" : "输出", value: event.text ?? event.error }]
      : [{ label: "详情", value: event.text ?? event.error ?? event }];
  const currentStatus = row.status === "failed" ? "失败" : row.status === "running" ? "运行中" : "成功";

  return <>
    <dl className="mc-traj__kv">
      <dt>回合</dt><dd>#{turn.index ?? "—"}{turn.rows[0]?.summary ? " · " + turn.rows[0].summary : ""}</dd>
      <dt>状态</dt><dd data-status={row.status === "failed" ? "error" : row.status}>{turnStatusLabel(row.turnStatus) === "进行中" ? currentStatus : turnStatusLabel(row.turnStatus)}</dd>
      {toolName && <><dt>工具</dt><dd data-lane="tool">{toolName}</dd></>}
      {startedAt && <><dt>时间</dt><dd>{startedAt}</dd></>}
      {row.durationMs !== undefined && <><dt>耗时</dt><dd>{durationLabel(row.durationMs)}</dd></>}
      {turn.rows[0]?.turnDurationMs !== undefined && row.lane !== "tool" && <>
        <dt>回合耗时</dt><dd>{durationLabel(turn.rows[0].turnDurationMs)}</dd>
      </>}
    </dl>
    <div className="mc-traj__insbody">
      {sections.map((section, index) => <details
        className="mc-traj__insblock"
        key={section.label + "-" + index}
        open={index === 0}
      >
        <summary>{section.label}</summary>
        <pre>{section.value === undefined ? "（无内容）" : pretty(section.value)}</pre>
      </details>)}
      {definition && <details className="mc-traj__insblock mc-traj__insblock--schema">
        <summary>Schema · {definition.name}</summary>
        <p className="mc-traj__insdesc">{definition.description}</p>
        <pre>{pretty(definition.parameters)}</pre>
      </details>}
      <details className="mc-traj__insblock">
        <summary>原始事件 · 第 {step} 步</summary>
        <pre>{pretty(event)}</pre>
      </details>
    </div>
  </>;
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
  const history = useMemo(() => buildPersistedTrajectoryRows(messages, turns, {
    compactions,
    checkpoints,
  }), [checkpoints, compactions, messages, turns]);
  const historicalIdentities = useMemo(() => new Set(
    history.map((row) => eventIdentity(row.event)).filter((value): value is string => Boolean(value)),
  ), [history]);
  const liveRows = useMemo(() => {
    const activeTurn = running ? Math.max(turns.length + 1, 1) : undefined;
    const persistedTools = history
      .map((row) => row.event)
      .filter((event) => event.type === "tool_start" || event.type === "tool_result");
    const reconciledEvents = filterPersistedToolDuplicates(persistedTools, events, {
      preferPersistedOutcomes: !running,
    });
    return buildTrajectoryRows(reconciledEvents)
      .filter((row) => !historicalIdentities.has(eventIdentity(row.event) ?? ""))
      .map((row) => ({ ...row, ...(activeTurn === undefined ? {} : { turnIndex: activeTurn }) }));
  }, [events, historicalIdentities, history, running, turns.length]);
  const rows = useMemo(() => [...history, ...liveRows], [history, liveRows]);
  const groups = useMemo(() => {
    const grouped: TurnGroup[] = [];
    const lookup = new Map<number | "unassigned", TurnGroup>();
    for (const row of rows) {
      const key = row.turnIndex ?? "unassigned";
      let group = lookup.get(key);
      if (!group) {
        group = { ...(row.turnIndex === undefined ? {} : { index: row.turnIndex }), rows: [] };
        lookup.set(key, group);
        grouped.push(group);
      }
      const turn = row.turnIndex === undefined ? undefined : turns[row.turnIndex - 1];
      const turnDuration = turn?.endedAt
        ? Date.parse(turn.endedAt) - Date.parse(turn.startedAt)
        : undefined;
      group.rows.push({
        ...row,
        ...(turn?.status === undefined ? {} : { turnStatus: turn.status }),
        ...(turnDuration === undefined || !Number.isFinite(turnDuration)
          ? {}
          : { turnDurationMs: Math.max(0, turnDuration) }),
      });
    }
    return grouped;
  }, [rows, turns]);
  const [query, setQuery] = useState("");
  const [collapsed, setCollapsed] = useState<Set<number | "unassigned">>(() => new Set());
  const [selectedKey, setSelectedKey] = useState<string | null>(null);
  const [definitions, setDefinitions] = useState<ReadonlyMap<string, TrajectoryToolDefinition>>(
    () => new Map(),
  );
  useEffect(() => {
    const controller = new AbortController();
    void loadTrajectoryToolCatalog(controller.signal)
      .then((tools) => setDefinitions(new Map(tools.map((tool) => [tool.name, tool]))))
      .catch(() => setDefinitions(new Map()));
    return () => controller.abort();
  }, []);

  const filtered = useMemo(() => {
    const needle = query.trim();
    if (!needle) return groups;
    return groups.map((group) => ({
      ...group,
      rows: group.rows.filter((row) => matchesTrajectoryQuery(row, needle)),
    })).filter((group) => group.rows.length > 0);
  }, [groups, query]);
  const timelineRows = filtered.flatMap((group) => group.rows.filter((row) =>
    row.lane === "input" || row.lane === "model" || row.lane === "tool"));
  const selected = selectedKey
    ? groups.flatMap((group) => group.rows.map((row, index) => ({ row, group, step: index + 1 })))
      .find((item) => item.row.key === selectedKey)
    : undefined;
  const totalCalls = rows.filter((row) => row.lane === "tool").length;
  const totalDuration = groups.reduce((sum, group) => sum + (group.rows[0]?.turnDurationMs ?? 0), 0);
  const allCollapsed = filtered.length > 0 && filtered.every((group) => collapsed.has(group.index ?? "unassigned"));
  const toggleTurn = (index: number | "unassigned") => setCollapsed((current) => {
    const next = new Set(current);
    if (next.has(index)) next.delete(index);
    else next.add(index);
    return next;
  });

  return <div className="mc-traj">
    <div className="mc-traj__main">
      <div className="mc-traj__bar">
        <span className="mc-traj__stats">{groups.length} 轮 · {totalCalls} 次调用 · {durationLabel(totalDuration)}</span>
        <input
          className="mc-traj__filter"
          value={query}
          placeholder="筛选…"
          aria-label="筛选轨迹"
          onChange={(event) => setQuery(event.currentTarget.value)}
        />
        <button
          type="button"
          className="mc-traj__bulk"
          onClick={() => setCollapsed(allCollapsed ? new Set() : new Set(filtered.map((group) => group.index ?? "unassigned")))}
        >{allCollapsed ? "展开全部" : "折叠全部"}</button>
      </div>
      <div className="mc-traj__strip" role="group" aria-label="运行时间线">
        {lanes.map((lane) => <div key={lane.id} className="mc-traj__lane" data-lane={lane.id}>
          <span className="mc-traj__lanelabel">{lane.label}</span>
          <div className="mc-traj__laneticks">
            {timelineRows.map((row) => <span
              key={row.key}
              className="mc-traj__slot"
              data-empty={row.lane !== lane.id ? "true" : undefined}
            >{row.lane === lane.id && <button
              type="button"
              className="mc-traj__tick"
              data-lane={row.lane}
              data-status={row.status}
              data-active={row.key === selectedKey ? "true" : undefined}
              title={row.label + (row.summary ? " · " + row.summary : "")}
              aria-label={row.label + " " + row.summary}
              onClick={() => setSelectedKey(row.key)}
            />}</span>)}
          </div>
        </div>)}
      </div>
      <div className="mc-traj__ledger">
        {filtered.length === 0 && <p className="mc-traj__empty">{query ? "没有匹配的轨迹记录。" : "发送消息后，这里会记录会话内容和实时工具调用。"}</p>}
        {filtered.map((group, groupOffset) => {
          const key = group.index ?? "unassigned";
          const isCollapsed = collapsed.has(key);
          const title = firstLine(group.rows.find((row) => row.lane === "input")?.summary ?? group.rows[0]?.summary ?? "新对话", 80);
          const status = group.rows.find((row) => row.turnStatus)?.turnStatus;
          const duration = group.rows[0]?.turnDurationMs;
          return <section key={String(key)} className="mc-traj__turn">
            <button
              type="button"
              className="mc-traj__turnhead"
              aria-expanded={!isCollapsed}
              onClick={() => toggleTurn(key)}
            >
              <span className="mc-traj__turnno">{group.index ?? groupOffset + 1}</span>
              <span className="mc-traj__turnlabel">{title}</span>
              <span className="mc-traj__turnmeta">{group.rows.length} 条{duration === undefined ? "" : " · " + durationLabel(duration)}{status ? " · " + turnStatusLabel(status) : ""}</span>
            </button>
            {!isCollapsed && group.rows.map((row) => <button
              key={row.key}
              type="button"
              className="mc-traj__row"
              data-lane={row.lane}
              data-status={row.status === "failed" ? "error" : row.status}
              data-selected={row.key === selectedKey ? "true" : undefined}
              onClick={() => setSelectedKey((current) => current === row.key ? null : row.key)}
            >
              <span
                className="mc-traj__dot"
                data-lane={row.lane}
                data-status={row.status === "failed" ? "error" : row.status}
                aria-hidden="true"
              />
              <span className="mc-traj__name">{row.label}</span>
              <span className="mc-traj__summary">{row.summary}</span>
              {row.durationMs !== undefined && <span className="mc-traj__dur">{durationLabel(row.durationMs)}</span>}
            </button>)}
          </section>;
        })}
      </div>
    </div>
    {selected && <aside className="mc-traj__inspector" aria-label="轨迹详情">
      <header className="mc-traj__inshead">
        <span className="mc-traj__inskind" data-lane={selected.row.lane}>{selected.row.lane === "input" ? "输入" : selected.row.lane === "model" ? "模型" : selected.row.lane === "tool" ? "工具" : "运行时"}</span>
        <span className="mc-traj__institle">{selected.row.label}</span>
        <span className="mc-traj__insstepmeta">第 {selected.group.index ?? "—"} 轮 · 第 {selected.step} 步</span>
        <button className="mc-traj__insclose" type="button" aria-label="关闭详情" onClick={() => setSelectedKey(null)}><LuX size={15} /></button>
      </header>
      <RowDetails row={selected.row} turn={selected.group} step={selected.step} definitions={definitions} />
    </aside>}
    {running && <div className="mc-traj__live"><LuLoaderCircle className="trajectory-spinner" size={13} /> 正在接收运行事件</div>}
  </div>;
}
