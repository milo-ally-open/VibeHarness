import { useCallback, useEffect, useState } from "react";
import { LuRefreshCw } from "react-icons/lu";
import { formatDate, translate } from "../../I18n/i18n.js";
import "./memorySettings.css";

type MemorySettings = {
  enabled: boolean;
  autoExtract: boolean;
};

export type MemoryActivityEntry = {
  at: string;
  scope: "user" | "project";
  name: string;
  action: "written" | "updated";
  workspace: string;
};

async function requestMemorySettings(
  method: "GET" | "POST",
  settings?: MemorySettings,
): Promise<MemorySettings> {
  const response = await fetch("/api/memory/settings", {
    method,
    headers: method === "POST" ? { "content-type": "application/json" } : undefined,
    body: method === "POST" ? JSON.stringify(settings) : undefined,
  });
  const body = await response.json() as Partial<MemorySettings> & { error?: string };
  if (!response.ok) throw new Error(body.error ?? `HTTP ${response.status}`);
  if (typeof body.enabled !== "boolean" || typeof body.autoExtract !== "boolean") {
    throw new Error(translate("memorySettings.invalidResponse"));
  }
  return { enabled: body.enabled, autoExtract: body.autoExtract };
}

export function MemorySettingsView({ onStartFreshSession }: { onStartFreshSession?: () => void | Promise<void> } = {}) {
  const [settings, setSettings] = useState<MemorySettings | null>(null);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [activityEntries, setActivityEntries] = useState<MemoryActivityEntry[]>([]);
  const [activityLoading, setActivityLoading] = useState(true);
  const [activityError, setActivityError] = useState(false);

  const refreshActivity = useCallback(async () => {
    setActivityLoading(true);
    setActivityError(false);
    try {
      const response = await fetch("/api/memory/activity");
      const body = await response.json() as { entries?: unknown };
      if (!response.ok || !Array.isArray(body.entries)) throw new Error("activity unavailable");
      const entries = body.entries.filter(isMemoryActivityEntry);
      setActivityEntries(entries);
    } catch {
      setActivityEntries([]);
      setActivityError(true);
    } finally {
      setActivityLoading(false);
    }
  }, []);

  useEffect(() => {
    let active = true;
    void requestMemorySettings("GET").then((next) => {
      if (active) setSettings(next);
    }).catch((cause) => {
      if (active) setError(cause instanceof Error ? cause.message : String(cause));
    }).finally(() => {
      if (active) setLoading(false);
    });
    return () => { active = false; };
  }, []);

  useEffect(() => {
    void refreshActivity();
  }, [refreshActivity]);

  async function update(patch: Partial<MemorySettings>) {
    if (!settings || saving) return;
    const next = { ...settings, ...patch };
    setSaving(true);
    setError("");
    setNotice("");
    try {
      const saved = await requestMemorySettings("POST", next);
      setSettings(saved);
      setNotice(translate("memorySettings.saved"));
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause));
    } finally {
      setSaving(false);
    }
  }

  const disabled = loading || saving || settings === null;
  return <div className="mc-settings__inner mc-memory-settings">
    <section className="mc-settings__section">
      <header>
        <h2>{translate("memorySettings.title")}</h2>
        <p>{translate("memorySettings.description")}</p>
      </header>
      <div className="mc-settings__card">
        <div className="mc-settings__row">
          <div>
            <strong>{translate("memorySettings.enabled")}</strong>
            <span>{translate("memorySettings.enabledDescription")}</span>
          </div>
          <label className="mc-plugin-toggle">
            <input
              type="checkbox"
              role="switch"
              aria-label={translate("memorySettings.enabled")}
              checked={settings?.enabled ?? false}
              disabled={disabled}
              onChange={(event) => void update({ enabled: event.target.checked })}
            />
            <span aria-hidden="true" />
          </label>
        </div>
        <div className="mc-settings__row">
          <div>
            <strong>{translate("memorySettings.autoExtract")}</strong>
            <span>{translate("memorySettings.autoExtractDescription")}</span>
          </div>
          <label className="mc-plugin-toggle">
            <input
              type="checkbox"
              role="switch"
              aria-label={translate("memorySettings.autoExtract")}
              checked={settings?.autoExtract ?? false}
              disabled={disabled || !settings?.enabled}
              onChange={(event) => void update({ autoExtract: event.target.checked })}
            />
            <span aria-hidden="true" />
          </label>
        </div>
        {loading && <p className="mc-memory-settings__status" role="status">{translate("memorySettings.loading")}</p>}
        {saving && <p className="mc-memory-settings__status" role="status">{translate("memorySettings.saving")}</p>}
        {notice && <p className="mc-learning__notice" role="status">{notice}</p>}
        {error && <p className="git-error" role="alert">{error}</p>}
        {!disabled && settings && !settings.enabled && <FreshContextNotice onStartFreshSession={onStartFreshSession} />}
      </div>
    </section>
    <MemoryActivityPanel
      entries={activityEntries}
      loading={activityLoading}
      error={activityError}
      onRefresh={() => void refreshActivity()}
    />
  </div>;
}

export function FreshContextNotice({ onStartFreshSession }: { onStartFreshSession?: () => void | Promise<void> }) {
  return <div className="mc-memory-settings__fresh-chat">
    <p>{translate("memorySettings.historyNote")}</p>
    {onStartFreshSession && <button type="button" className="btn-quiet" onClick={() => void onStartFreshSession()}>
      {translate("memorySettings.startFreshChat")}
    </button>}
  </div>;
}

export function MemoryActivityPanel({
  entries,
  loading,
  error,
  onRefresh,
}: {
  entries: readonly MemoryActivityEntry[];
  loading: boolean;
  error: boolean;
  onRefresh: () => void;
}) {
  return <section className="mc-settings__section mc-memory-settings__activity">
    <header>
      <h2>{translate("memorySettings.activityTitle")}</h2>
      <p>{translate("memorySettings.activityDescription")}</p>
    </header>
    <div className="mc-settings__card">
      <div className="mc-settings__row mc-memory-settings__activity-toolbar">
        <strong>{translate("memorySettings.activityRecent")}</strong>
        <button type="button" className="btn-quiet" disabled={loading} onClick={onRefresh}>
          <LuRefreshCw size={13} />{translate("memorySettings.activityRefresh")}
        </button>
      </div>
      {loading
        ? <p className="mc-memory-settings__status" role="status">{translate("memorySettings.activityLoading")}</p>
        : error
          ? <div className="mc-memory-settings__activity-message" role="alert">
              <p>{translate("memorySettings.activityError")}</p>
              <button type="button" className="btn-quiet" onClick={onRefresh}>{translate("memorySettings.activityRetry")}</button>
            </div>
          : entries.length === 0
            ? <p className="mc-memory-settings__activity-empty">{translate("memorySettings.activityEmpty")}</p>
            : <ul className="mc-memory-settings__activity-list">{entries.map((entry, index) => (
                <li key={`${entry.at}:${entry.scope}:${entry.name}:${index}`}>
                  <div className="mc-memory-settings__activity-main">
                    <strong>{safeMemoryLabel(entry.name)}</strong>
                    <span>{entry.scope === "user"
                      ? translate("memorySettings.globalScope")
                      : translate("memorySettings.workspaceScope", { workspace: safeMemoryLabel(entry.workspace) })}</span>
                  </div>
                  <div className="mc-memory-settings__activity-meta">
                    <span data-action={entry.action}>{translate(entry.action === "written"
                      ? "memorySettings.activityWritten"
                      : "memorySettings.activityUpdated")}</span>
                    <time dateTime={entry.at}>{formatActivityTime(entry.at)}</time>
                  </div>
                </li>
              ))}</ul>}
    </div>
  </section>;
}

function isMemoryActivityEntry(value: unknown): value is MemoryActivityEntry {
  if (!value || typeof value !== "object") return false;
  const entry = value as Partial<MemoryActivityEntry>;
  return typeof entry.at === "string"
    && (entry.scope === "user" || entry.scope === "project")
    && typeof entry.name === "string"
    && (entry.action === "written" || entry.action === "updated")
    && typeof entry.workspace === "string";
}

function safeMemoryLabel(value: string): string {
  return value.split(/[\\/]/).filter(Boolean).at(-1) ?? translate("memorySettings.unnamed");
}

function formatActivityTime(value: string): string {
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return translate("memorySettings.activityUnknownTime");
  return formatDate(date, { dateStyle: "short", timeStyle: "short" });
}
