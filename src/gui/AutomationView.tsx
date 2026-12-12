import { useCallback, useEffect, useState } from "react";
import {
  LuAlarmClock,
  LuHistory,
  LuPencil,
  LuPlay,
  LuPlus,
  LuRefreshCw,
  LuTrash2,
} from "react-icons/lu";

type ScheduleKind = "interval" | "daily" | "weekly" | "monthly" | "cron" | "once";
type Autonomy = "off" | "observe" | "auto";
type Automation = {
  id: string;
  title: string;
  prompt: string;
  cwd: string;
  kind: ScheduleKind;
  enabled: boolean;
  recurring: boolean;
  intervalMinutes?: number;
  time?: string;
  weekday?: number;
  dayOfMonth?: number;
  cron?: string;
  onceAt?: string;
  maxRuns?: number;
  nextRunAt: string | null;
  fireCount: number;
  autonomy: Autonomy;
  history: Array<{ at: string; status: string; error?: string }>;
};

const scheduleOptions: Array<[ScheduleKind, string]> = [
  ["interval", "间隔"], ["daily", "每天"], ["weekly", "每周"],
  ["monthly", "每月"], ["cron", "Cron"], ["once", "一次"],
];

async function request<T>(path: string, init?: RequestInit): Promise<T> {
  const response = await fetch(path, {
    ...init,
    headers: { "content-type": "application/json", ...init?.headers },
  });
  const result = await response.json() as T & { error?: string };
  if (!response.ok) throw new Error(result.error ?? `HTTP ${response.status}`);
  return result;
}

export function AutomationNavigation() {
  return <section className="mc-panel mc-panel--conversations mc-automation-nav">
    <h1>自动化</h1>
    <p>在指定时间把任务交给当前 Agent。</p>
    <div className="mc-automation-nav__item"><LuAlarmClock size={15} />定时任务</div>
    <div className="mc-plugin-nav__note">
      每项任务绑定当前工作区。定时触发和手动运行都会创建独立会话，并保留运行历史。
    </div>
  </section>;
}

export function AutomationView() {
  const [items, setItems] = useState<Automation[] | null>(null);
  const [editing, setEditing] = useState<Automation | null | undefined>();
  const [error, setError] = useState("");
  const [busyId, setBusyId] = useState("");
  const [title, setTitle] = useState("");
  const [prompt, setPrompt] = useState("");
  const [kind, setKind] = useState<ScheduleKind>("daily");
  const [time, setTime] = useState("09:00");
  const [intervalMinutes, setIntervalMinutes] = useState("60");
  const [weekday, setWeekday] = useState("1");
  const [dayOfMonth, setDayOfMonth] = useState("1");
  const [cron, setCron] = useState("0 9 * * 1-5");
  const [onceAt, setOnceAt] = useState("");
  const [maxRuns, setMaxRuns] = useState("");
  const [autonomy, setAutonomy] = useState<Autonomy>("auto");

  const refresh = useCallback(async () => {
    try {
      const result = await request<{ automations: Automation[] }>("/api/automations");
      setItems(result.automations);
      setError("");
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause));
    }
  }, []);

  useEffect(() => { void refresh(); }, [refresh]);
  useEffect(() => {
    const events = new EventSource("/api/events");
    events.addEventListener("automations", () => { void refresh(); });
    events.addEventListener("automation-error", (event) => {
      const message = JSON.parse((event as MessageEvent<string>).data) as { error?: string };
      setError(message.error ?? "自动化任务运行失败。");
      void refresh();
    });
    return () => events.close();
  }, [refresh]);

  function beginEdit(item?: Automation) {
    setEditing(item ?? null);
    setTitle(item?.title ?? "");
    setPrompt(item?.prompt ?? "");
    setKind(item?.kind ?? "daily");
    setTime(item?.time ?? "09:00");
    setIntervalMinutes(String(item?.intervalMinutes ?? 60));
    setWeekday(String(item?.weekday ?? 1));
    setDayOfMonth(String(item?.dayOfMonth ?? 1));
    setCron(item?.cron ?? "0 9 * * 1-5");
    setOnceAt(item?.onceAt ? toLocalDateTime(item.onceAt) : toLocalDateTime(new Date(Date.now() + 15 * 60_000).toISOString()));
    setMaxRuns(item?.maxRuns ? String(item.maxRuns) : "");
    setAutonomy(item?.autonomy ?? "auto");
  }

  async function save() {
    setBusyId("save");
    try {
      const body: Record<string, unknown> = {
        ...(editing ? { id: editing.id } : {}),
        title,
        prompt,
        kind,
        enabled: editing?.enabled ?? true,
        recurring: kind !== "once",
        autonomy,
      };
      if (kind === "interval") body.intervalMinutes = Number(intervalMinutes);
      if (["daily", "weekly", "monthly"].includes(kind)) body.time = time;
      if (kind === "weekly") body.weekday = Number(weekday);
      if (kind === "monthly") body.dayOfMonth = Number(dayOfMonth);
      if (kind === "cron") body.cron = cron;
      if (kind === "once") body.onceAt = new Date(onceAt).toISOString();
      if (maxRuns.trim()) body.maxRuns = Number(maxRuns);
      await request("/api/automations", { method: "POST", body: JSON.stringify(body) });
      setEditing(undefined);
      await refresh();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause));
    } finally {
      setBusyId("");
    }
  }

  async function action(id: string, path: string, init?: RequestInit) {
    setBusyId(id);
    try {
      await request(path, init);
      await refresh();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause));
    } finally {
      setBusyId("");
    }
  }

  return <section className="mc-automation-view">
    <header className="mc-automation-view__header">
      <div><span className="inspector-eyebrow">AGENT SCHEDULER</span><h1>自动化</h1><p>按计划运行任务，并追踪每次触发结果。</p></div>
      <div className="mc-automation-view__actions">
        <button className="btn-quiet" onClick={() => void refresh()}><LuRefreshCw size={14} />刷新</button>
        <button className="mc-settings__button mc-settings__button--primary" onClick={() => beginEdit()}><LuPlus size={14} />新建任务</button>
      </div>
    </header>
    {error && <p className="git-error">{error}</p>}
    {editing !== undefined && <section className="mc-automation-editor">
      <h2>{editing ? "编辑任务" : "新建定时任务"}</h2>
      <label>任务名称<input value={title} maxLength={80} onChange={(event) => setTitle(event.target.value)} placeholder="例如：检查每日构建" /></label>
      <label>任务指令<textarea rows={4} value={prompt} onChange={(event) => setPrompt(event.target.value)} placeholder="告诉 Agent 每次运行时要完成什么" /></label>
      <label>运行频率<select value={kind} onChange={(event) => setKind(event.target.value as ScheduleKind)}>{scheduleOptions.map(([value, label]) => <option key={value} value={value}>{label}</option>)}</select></label>
      {kind === "interval" && <label>间隔分钟<input type="number" min={1} max={525600} value={intervalMinutes} onChange={(event) => setIntervalMinutes(event.target.value)} /></label>}
      {["daily", "weekly", "monthly"].includes(kind) && <label>时间<input type="time" value={time} onChange={(event) => setTime(event.target.value)} /></label>}
      {kind === "weekly" && <label>星期<select value={weekday} onChange={(event) => setWeekday(event.target.value)}>{["周日", "周一", "周二", "周三", "周四", "周五", "周六"].map((day, index) => <option value={index} key={day}>{day}</option>)}</select></label>}
      {kind === "monthly" && <label>每月几号<input type="number" min={1} max={31} value={dayOfMonth} onChange={(event) => setDayOfMonth(event.target.value)} /></label>}
      {kind === "cron" && <label>Cron 表达式<input value={cron} onChange={(event) => setCron(event.target.value)} placeholder="分 时 日 月 周" /></label>}
      {kind === "once" && <label>运行时间<input type="datetime-local" value={onceAt} onChange={(event) => setOnceAt(event.target.value)} /></label>}
      <label>运行次数上限（可选）<input type="number" min={1} value={maxRuns} onChange={(event) => setMaxRuns(event.target.value)} placeholder="不限" /></label>
      <label>自主级别<select value={autonomy} onChange={(event) => setAutonomy(event.target.value as Autonomy)}><option value="auto">自动执行</option><option value="observe">仅记录计划</option><option value="off">停用触发</option></select></label>
      <div className="mc-automation-editor__actions">
        <span>任务仅在当前工作区的 Agent BFF 中执行。</span>
        <button className="btn-quiet" onClick={() => setEditing(undefined)}>取消</button>
        <button className="mc-settings__button mc-settings__button--primary" disabled={busyId === "save" || !title.trim() || !prompt.trim()} onClick={() => void save()}>{busyId === "save" ? "保存中…" : "保存任务"}</button>
      </div>
    </section>}
    {items === null && <p className="muted-note">正在加载任务…</p>}
    {items?.length === 0 && <div className="mc-automation-empty"><LuAlarmClock size={22} /><strong>还没有定时任务</strong><span>新建一项任务，Agent 就会按计划在当前工作区运行。</span></div>}
    <div className="mc-automation-list">{(items ?? []).map((item) => (
      <article className="mc-automation-card" key={item.id}>
        <div className="mc-automation-card__top"><div className="mc-automation-card__icon"><LuAlarmClock size={16} /></div><div className="mc-automation-card__title"><strong>{item.title}</strong><span>{describeSchedule(item)} · {item.autonomy === "auto" ? "自动" : item.autonomy === "observe" ? "观察" : "关闭"}</span></div><span className="mc-automation-card__status" data-enabled={item.enabled}>{item.enabled ? "已启用" : "已停用"}</span></div>
        <p className="mc-automation-card__prompt">{item.prompt}</p>
        <div className="mc-automation-card__meta"><span>{item.nextRunAt ? `下次运行：${new Date(item.nextRunAt).toLocaleString()}` : "没有待运行时间"}</span><span>已触发 {item.fireCount} 次</span>{item.history[0] && <span><LuHistory size={13} />最近：{historyLabel(item.history[0].status)} · {new Date(item.history[0].at).toLocaleString()}</span>}</div>
        <div className="mc-automation-card__actions">
          <button className="btn-quiet" disabled={busyId === item.id} onClick={() => void action(item.id, `/api/automations/${encodeURIComponent(item.id)}/run`, { method: "POST", body: "{}" })}><LuPlay size={13} />立即运行</button>
          <button className="btn-quiet" onClick={() => beginEdit(item)}><LuPencil size={13} />编辑</button>
          <button className="btn-quiet" disabled={busyId === item.id} onClick={() => void action(item.id, `/api/automations/${encodeURIComponent(item.id)}/toggle`, { method: "POST", body: JSON.stringify({ enabled: !item.enabled }) })}>{item.enabled ? "停用" : "启用"}</button>
          <button className="btn-quiet mc-settings__button--danger" disabled={busyId === item.id} onClick={() => { if (window.confirm(`删除任务“${item.title}”？`)) void action(item.id, `/api/automations/${encodeURIComponent(item.id)}`, { method: "DELETE" }); }}><LuTrash2 size={13} />删除</button>
        </div>
      </article>
    ))}</div>
  </section>;
}

function toLocalDateTime(value: string): string {
  const date = new Date(value);
  const pad = (part: number) => String(part).padStart(2, "0");
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}T${pad(date.getHours())}:${pad(date.getMinutes())}`;
}

function describeSchedule(item: Automation): string {
  if (item.kind === "interval") return `每 ${item.intervalMinutes} 分钟`;
  if (item.kind === "daily") return `每天 ${item.time}`;
  if (item.kind === "weekly") return `每周${["日", "一", "二", "三", "四", "五", "六"][item.weekday ?? 0]} ${item.time}`;
  if (item.kind === "monthly") return `每月 ${item.dayOfMonth} 日 ${item.time}`;
  if (item.kind === "cron") return `Cron ${item.cron}`;
  return `一次性 ${item.onceAt ? new Date(item.onceAt).toLocaleString() : ""}`;
}

function historyLabel(status: string): string {
  if (status === "ok") return "完成";
  if (status === "error") return "失败";
  if (status === "missed") return "错过";
  return "运行中";
}
