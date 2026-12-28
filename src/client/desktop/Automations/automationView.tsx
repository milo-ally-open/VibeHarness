import { requestConfirmation } from "../Dialogs/confirmation.js";
import { useCallback, useEffect, useState } from "react";
import {
  LuAlarmClock,
  LuHistory,
  LuExternalLink,
  LuChevronDown,
  LuSquare,
  LuPencil,
  LuPlay,
  LuPlus,
  LuRefreshCw,
  LuTrash2,
} from "react-icons/lu";
import { formatDate, intlLocale, translate } from "../I18n/i18n.js";

type ScheduleKind = "interval" | "daily" | "weekly" | "monthly" | "cron" | "once";
type Autonomy = "off" | "observe" | "auto";
type PermissionMode = "read-only" | "ask" | "auto" | "full";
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
  model?: string;
  reasoningEffort?: string;
  permissionMode?: "read-only" | "ask" | "auto" | "full";
  nextRunAt: string | null;
  fireCount: number;
  autonomy: Autonomy;
  history: Array<{ at: string; status: string; error?: string; sessionId?: string; scheduledAt?: string; trigger?: "manual" | "schedule" }>;
  decisions?: Array<{ at: string; triggerId: string; scheduledAt: string; trigger: "manual" | "schedule"; outcome: string; sessionId?: string; result?: "ok" | "error"; error?: string }>;
};
type AutomationModel = {
  readonly id: string;
  readonly displayName: string;
  readonly reasoningEfforts?: readonly { readonly value: string; readonly label?: string }[];
  readonly recommendedReasoningEffort?: string;
};

const scheduleOptions: Array<[ScheduleKind, string]> = [
  ["interval", "automation.interval"], ["daily", "automation.daily"], ["weekly", "automation.weekly"],
  ["monthly", "automation.monthly"], ["cron", "automation.cron"], ["once", "automation.once"],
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
    <h1>{translate("automation.title")}</h1>
    <p>{translate("automation.navDescription")}</p>
    <div className="mc-automation-nav__item"><LuAlarmClock size={15} />{translate("automation.scheduled")}</div>
    <div className="mc-plugin-nav__note">
      {translate("automation.navNote")}
    </div>
  </section>;
}

export function AutomationView({
  models = [],
  currentModel = "",
  currentReasoningEffort = "",
  onOpenSession,
  onConfirmFullAccess,
}: {
  readonly models?: readonly AutomationModel[];
  readonly currentModel?: string;
  readonly currentReasoningEffort?: string;
  readonly onOpenSession?: (sessionId: string) => void;
  readonly onConfirmFullAccess?: (title: string, onConfirmed: () => void) => void;
}) {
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
  const [model, setModel] = useState(currentModel);
  const [reasoningEffort, setReasoningEffort] = useState(currentReasoningEffort);
  const [permissionMode, setPermissionMode] = useState<"read-only" | "ask" | "auto" | "full">("auto");
  const [expandedHistory, setExpandedHistory] = useState<Record<string, boolean>>({});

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
      setError(message.error ?? translate("automation.error"));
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
    setModel(defaultAutomationModel(item, currentModel));
    setReasoningEffort(defaultAutomationReasoning(item, currentReasoningEffort));
    setPermissionMode(defaultAutomationPermission(item));
  }

  async function save(confirmedFullAccess = false) {
    if (permissionMode === "full" && editing?.permissionMode !== "full" && !confirmedFullAccess) {
      if (onConfirmFullAccess) {
        onConfirmFullAccess(title.trim() || translate("automation.title"), () => { void save(true); });
        return;
      }
      setError(translate("automation.fullAccessConfirmRequired"));
      return;
    }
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
        permissionMode,
        ...(permissionMode === "full" ? { fullAccessConfirmed: confirmedFullAccess || editing?.permissionMode === "full" } : {}),
        ...(model ? { model } : {}),
        ...(reasoningEffort ? { reasoningEffort } : {}),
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
      <div><span className="inspector-eyebrow">{translate("automation.eyebrow")}</span><h1>{translate("automation.title")}</h1><p>{translate("automation.description")}</p></div>
      <div className="mc-automation-view__actions">
        <button className="btn-quiet" onClick={() => void refresh()}><LuRefreshCw size={14} />{translate("automation.refresh")}</button>
        <button className="mc-settings__button mc-settings__button--primary" onClick={() => beginEdit()}><LuPlus size={14} />{translate("automation.create")}</button>
      </div>
    </header>
    {error && <p className="git-error">{error}</p>}
    {editing !== undefined && <section className="mc-automation-editor">
      <h2>{translate(editing ? "automation.edit" : "automation.createScheduled")}</h2>
      <label className="mc-automation-field mc-automation-field--wide"><span>{translate("automation.name")}</span><input value={title} maxLength={80} onChange={(event) => setTitle(event.target.value)} placeholder={translate("automation.namePlaceholder")} /></label>
      <label className="mc-automation-field mc-automation-field--wide"><span>{translate("automation.instructions")}</span><textarea rows={4} value={prompt} onChange={(event) => setPrompt(event.target.value)} placeholder={translate("automation.instructionsPlaceholder")} /></label>
      <label className="mc-automation-field"><span>{translate("automation.frequency")}</span><select value={kind} onChange={(event) => setKind(event.target.value as ScheduleKind)}>{scheduleOptions.map(([value, label]) => <option key={value} value={value}>{translate(label)}</option>)}</select></label>
      {kind === "interval" && <label className="mc-automation-field"><span>{translate("automation.intervalMinutes")}</span><input type="number" min={1} max={525600} value={intervalMinutes} onChange={(event) => setIntervalMinutes(event.target.value)} /></label>}
      {["daily", "weekly", "monthly"].includes(kind) && <label className="mc-automation-field"><span>{translate("automation.time")}</span><input type="time" value={time} onChange={(event) => setTime(event.target.value)} /></label>}
      {kind === "weekly" && <label className="mc-automation-field"><span>{translate("automation.weekday")}</span><select value={weekday} onChange={(event) => setWeekday(event.target.value)}>{localizedWeekdays().map((day, index) => <option value={index} key={day}>{day}</option>)}</select></label>}
      {kind === "monthly" && <label className="mc-automation-field"><span>{translate("automation.monthDay")}</span><input type="number" min={1} max={31} value={dayOfMonth} onChange={(event) => setDayOfMonth(event.target.value)} /></label>}
      {kind === "cron" && <label className="mc-automation-field mc-automation-field--wide"><span>{translate("automation.cron")}</span><input value={cron} onChange={(event) => setCron(event.target.value)} placeholder={translate("automation.cronPlaceholder")} /></label>}
      {kind === "once" && <label className="mc-automation-field"><span>{translate("automation.runAt")}</span><input type="datetime-local" value={onceAt} onChange={(event) => setOnceAt(event.target.value)} /></label>}
      <label className="mc-automation-field"><span>{translate("automation.maxRuns")}</span><input type="number" min={1} value={maxRuns} onChange={(event) => setMaxRuns(event.target.value)} placeholder={translate("automation.unlimited")} /></label>
      <label className="mc-automation-field"><span>{translate("automation.model")}</span><select value={model} onChange={(event) => { const next = event.target.value; setModel(next); const nextModel = models.find((entry) => entry.id === next); setReasoningEffort(nextModel?.recommendedReasoningEffort ?? nextModel?.reasoningEfforts?.[0]?.value ?? ""); }}><option value="">{translate("automation.modelDefault")}</option>{models.map((entry) => <option key={entry.id} value={entry.id}>{entry.displayName}</option>)}</select></label>
      <label className="mc-automation-field"><span>{translate("automation.reasoningEffort")}</span><select value={reasoningEffort} onChange={(event) => setReasoningEffort(event.target.value)} disabled={!models.find((entry) => entry.id === model)?.reasoningEfforts?.length}><option value="">{translate("automation.reasoningDefault")}</option>{(models.find((entry) => entry.id === model)?.reasoningEfforts ?? []).map((effort) => <option key={effort.value} value={effort.value}>{effort.label ?? effort.value}</option>)}</select></label>
      <label className="mc-automation-field"><span>{translate("automation.permissionMode")}</span><select value={permissionMode} onChange={(event) => setPermissionMode(event.target.value as "read-only" | "ask" | "auto" | "full")}><option value="read-only">{translate("main.readOnly")}</option><option value="ask">{translate("main.askEveryTime")}</option><option value="auto">{translate("main.workspaceAuto")}</option><option value="full">{translate("main.fullAccess")}</option></select><small>{translate(permissionMode === "full" ? "automation.permissionFullHelp" : permissionMode === "auto" ? "automation.permissionAutoHelp" : permissionMode === "read-only" ? "automation.permissionReadOnlyHelp" : "automation.permissionAskHelp")}</small></label>
      <label className="mc-automation-field"><span>{translate("automation.autonomy")}</span><select value={autonomy} onChange={(event) => setAutonomy(event.target.value as Autonomy)}><option value="auto">{translate("automation.auto")}</option><option value="observe">{translate("automation.observe")}</option><option value="off">{translate("automation.off")}</option></select><small>{translate("automation.autonomyHelp")}</small></label>
      <div className="mc-automation-editor__actions">
        <span>{translate("automation.scope")}</span>
        <button className="btn-quiet" onClick={() => setEditing(undefined)}>{translate("automation.cancel")}</button>
        <button className="mc-settings__button mc-settings__button--primary" disabled={busyId === "save" || !title.trim() || !prompt.trim()} onClick={() => void save()}>{translate(busyId === "save" ? "automation.saving" : "automation.save")}</button>
      </div>
    </section>}
    {items === null && <p className="muted-note">{translate("automation.loading")}</p>}
    {items?.length === 0 && <div className="mc-automation-empty"><LuAlarmClock size={22} /><strong>{translate("automation.empty")}</strong><span>{translate("automation.emptyDescription")}</span></div>}
    <div className="mc-automation-list">{(items ?? []).map((item) => {
      const decisionOnly = (item.decisions ?? []).filter((decision) => !item.history.some((entry) => (decision.sessionId && entry.sessionId === decision.sessionId) || (entry.scheduledAt === decision.scheduledAt && entry.trigger === decision.trigger)));
      const runHistory = [...item.history, ...decisionOnly.map((decision) => ({ at: decision.at, status: decision.outcome === "executed" ? decision.result ?? "started" : decision.outcome === "failed" ? "error" : decision.outcome, sessionId: decision.sessionId, error: decision.error, trigger: decision.trigger }))].sort((left, right) => Date.parse(right.at) - Date.parse(left.at));
      const latest = runHistory[0];
      return <article className="mc-automation-card" key={item.id}>
        <div className="mc-automation-card__top"><div className="mc-automation-card__icon"><LuAlarmClock size={16} /></div><div className="mc-automation-card__title"><strong>{item.title}</strong><span>{describeSchedule(item)} · {translate(item.autonomy === "auto" ? "automation.auto" : item.autonomy === "observe" ? "automation.observe" : "automation.off")}</span></div><span className="mc-automation-card__status" data-enabled={item.enabled}>{translate(item.enabled ? "automation.enabled" : "automation.disabled")}</span></div>
        <p className="mc-automation-card__prompt">{item.prompt}</p>
        <div className="mc-automation-card__badges"><span>{translate("automation.model")}: {item.model ? models.find((entry) => entry.id === item.model)?.displayName ?? item.model : translate("automation.modelDefault")}</span><span>{translate("automation.permissionMode")}: {item.permissionMode === "full" ? translate("main.fullAccess") : item.permissionMode === "auto" ? translate("main.workspaceAuto") : item.permissionMode === "read-only" ? translate("main.readOnly") : translate("main.askEveryTime")}</span>{item.reasoningEffort && <span>{translate("automation.reasoningEffort")}: {item.reasoningEffort}</span>}</div>
        <div className="mc-automation-card__meta"><span>{item.nextRunAt ? translate("automation.nextRun", { time: formatDate(new Date(item.nextRunAt), { dateStyle: "short", timeStyle: "short" }) }) : translate("automation.noNextRun")}</span><span>{translate("automation.triggered", { count: item.fireCount })}</span>{latest && <span><LuHistory size={13} />{translate("automation.recent", { status: historyLabel(latest.status) })} · {formatDate(new Date(latest.at), { dateStyle: "short", timeStyle: "short" })}</span>}</div>
        <div className="mc-automation-card__actions">
          <button type="button" className="btn-quiet" disabled={busyId === item.id} onClick={() => void action(item.id, `/api/automations/${encodeURIComponent(item.id)}/run`, { method: "POST", body: "{}" })}><LuPlay size={13} />{translate("automation.runNow")}</button>
          {latest?.sessionId && onOpenSession && <button type="button" className="btn-quiet" onClick={() => onOpenSession(latest.sessionId!)}><LuExternalLink size={13} />{translate("automation.openSession")}</button>}
          <button type="button" className="btn-quiet" onClick={() => setExpandedHistory((current) => ({ ...current, [item.id]: !current[item.id] }))}><LuChevronDown size={13} />{translate("automation.history", { count: runHistory.length })}</button>
          {latest?.sessionId && (latest.status === "started" || latest.status === "waiting_approval") && <button type="button" className="btn-quiet" onClick={() => void action(item.id, `/api/sessions/${encodeURIComponent(latest.sessionId!)}/abort`, { method: "POST", body: "{}" })}><LuSquare size={13} />{translate("automation.stopRun")}</button>}
          <button className="btn-quiet" onClick={() => beginEdit(item)}><LuPencil size={13} />{translate("automation.edit")}</button>
          <button className="btn-quiet" disabled={busyId === item.id} onClick={() => void action(item.id, `/api/automations/${encodeURIComponent(item.id)}/toggle`, { method: "POST", body: JSON.stringify({ enabled: !item.enabled }) })}>{translate(item.enabled ? "automation.disableAction" : "automation.enableAction")}</button>
          <button className="btn-quiet mc-settings__button--danger" disabled={busyId === item.id} onClick={async () => { if (await requestConfirmation({ message: translate("automation.deleteConfirm", { title: item.title }), danger: true })) void action(item.id, `/api/automations/${encodeURIComponent(item.id)}`, { method: "DELETE" }); }}><LuTrash2 size={13} />{translate("automation.delete")}</button>
        </div>
        {expandedHistory[item.id] && <ol className="mc-automation-history">{runHistory.map((entry, index) => <li key={`${entry.sessionId ?? "none"}-${entry.at}-${index}`}>
          <span className="mc-automation-history__state" data-status={entry.status}>{historyLabel(entry.status)}</span>
          <time>{formatDate(new Date(entry.at), { dateStyle: "short", timeStyle: "short" })}</time>
          <span>{translate(entry.trigger === "manual" ? "automation.manualTrigger" : "automation.scheduledTrigger")}</span>
          {entry.error && <span className="mc-automation-history__error">{entry.error}</span>}
          {entry.sessionId && onOpenSession && <button type="button" className="btn-quiet" onClick={() => onOpenSession(entry.sessionId!)}><LuExternalLink size={13} />{translate("automation.openSession")}</button>}
        </li>)}</ol>}

      </article>;
    })}</div>
  </section>;
}

function toLocalDateTime(value: string): string {
  const date = new Date(value);
  const pad = (part: number) => String(part).padStart(2, "0");
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}T${pad(date.getHours())}:${pad(date.getMinutes())}`;
}

function describeSchedule(item: Automation): string {
  if (item.kind === "interval") return translate("automation.everyMinutes", { count: item.intervalMinutes ?? 0 });
  if (item.kind === "daily") return `${translate("automation.daily")} ${item.time}`;
  if (item.kind === "weekly") return translate("automation.weekdayAt", { day: localizedWeekdays()[item.weekday ?? 0], time: item.time ?? "" });
  if (item.kind === "monthly") return translate("automation.monthDayAt", { day: item.dayOfMonth ?? 1, time: item.time ?? "" });
  if (item.kind === "cron") return `Cron ${item.cron}`;
  return translate("automation.onceAt", { time: item.onceAt ? formatDate(new Date(item.onceAt), { dateStyle: "short", timeStyle: "short" }) : "" });
}

function historyLabel(status: string): string {
  if (status === "ok") return translate("automation.done");
  if (status === "error") return translate("automation.failed");
  if (status === "aborted") return translate("automation.aborted");
  if (status === "waiting_approval") return translate("automation.waitingApproval");
  if (status === "observed") return translate("automation.observe");
  if (status === "skipped") return translate("automation.off");
  if (status === "uncertain") return translate("automation.uncertain");
  if (status === "missed") return translate("automation.missed");
  return translate("automation.running");
}

function localizedWeekdays(): string[] {
  const formatter = new Intl.DateTimeFormat(intlLocale(), { weekday: "short", timeZone: "UTC" });
  return Array.from({ length: 7 }, (_, day) => formatter.format(new Date(Date.UTC(2023, 0, 1 + day))));
}

export function defaultAutomationPermission(item?: Pick<Automation, "permissionMode">): PermissionMode {
  return item ? item.permissionMode ?? "ask" : "auto";
}

export function defaultAutomationModel(item: Pick<Automation, "model"> | undefined, currentModel: string): string {
  return item ? item.model ?? "" : currentModel;
}

export function defaultAutomationReasoning(item: Pick<Automation, "reasoningEffort"> | undefined, currentReasoning: string): string {
  return item ? item.reasoningEffort ?? "" : currentReasoning;
}
