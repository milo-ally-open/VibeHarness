import { useEffect, useState } from "react";
import { LuArrowLeft, LuBlocks } from "react-icons/lu";
import { pluginDetailRequestUrl } from "./pluginDetailRequest.js";
import { translate, translateCategoryLabel } from "../../../I18n/i18n.js";
import "./pluginDetail.css";

export type PluginDetailExtension = {
  readonly id: string;
  readonly name: string;
  readonly version: string;
  readonly source: "user" | "workspace" | "builtin";
  readonly enabled: boolean;
  readonly state: "active" | "disabled" | "failed";
  readonly tools: readonly string[];
  readonly hooks?: readonly string[];
  readonly commands?: readonly string[];
  readonly managed: boolean;
  readonly error?: string;
};

export type PluginDetailEntry = {
  readonly id: string;
  readonly name: string;
  readonly description: string;
  readonly category: string;
  readonly source: string;
  readonly version: string;
  readonly installable: boolean;
};

export function PluginDetail({
  extension,
  entry,
  iconUrl,
  busy,
  channel,
  errorMessage,
  noticeMessage,
  onBack,
  onInstall,
  onToggle,
  onUninstall,
}: {
  readonly extension?: PluginDetailExtension;
  readonly entry?: PluginDetailEntry;
  readonly iconUrl?: string;
  readonly busy: boolean;
  readonly channel: "official" | "community";
  readonly errorMessage: string;
  readonly noticeMessage?: string;
  readonly onBack: () => void;
  readonly onInstall?: (entry: PluginDetailEntry) => void;
  readonly onToggle: (extension: PluginDetailExtension) => void;
  readonly onUninstall: (extension: PluginDetailExtension) => void;
}) {
  const [description, setDescription] = useState("");
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState("");
  const id = extension?.id ?? entry?.id;

  useEffect(() => {
    if (!entry || !id) return;
    const controller = new AbortController();
    setLoading(true);
    setDescription("");
    setError("");
    void fetch(pluginDetailRequestUrl(id, channel), { signal: controller.signal })
      .then(async (response) => {
        const result = await response.json() as { detail?: string; error?: string };
        if (!response.ok) throw new Error(result.error ?? `HTTP ${response.status}`);
        setDescription(result.detail ?? "");
      })
      .catch((cause: unknown) => {
        if (!controller.signal.aborted) {
          setError(cause instanceof Error ? cause.message : String(cause));
        }
      })
      .finally(() => {
        if (!controller.signal.aborted) setLoading(false);
      });
    return () => controller.abort();
  }, [entry, id, channel]);

  const name = extension?.name ?? entry?.name ?? id ?? translate("pluginDetail.defaultName");
  const stateLabel = extension?.state === "active"
    ? translate("pluginDetail.active")
    : extension?.state === "failed"
      ? translate("pluginDetail.failed")
      : translate("pluginDetail.disabled");

  return <section className="mc-plugin-detail">
    {errorMessage && <p className="git-error">{errorMessage}</p>}
    {noticeMessage && <p className="mc-plugin-detail__notice" role="status">{noticeMessage}</p>}
    <button className="btn-quiet mc-plugin-detail__back" onClick={onBack}>
      <LuArrowLeft size={15} />{translate("pluginDetail.back")}
    </button>
    <header className="mc-plugin-detail__header">
      <div className="mc-plugin-detail__icon">
        {iconUrl ? <img src={iconUrl} alt="" /> : <LuBlocks size={21} />}
      </div>
      <div>
        <span className="inspector-eyebrow">{translate("plugins.eyebrow")}</span>
        <h1>{name}</h1>
        <p>{id} · v{extension?.version ?? entry?.version}</p>
      </div>
      {extension && <span className="mc-plugin-card__state" data-state={extension.state}>
        <i />{stateLabel}
      </span>}
    </header>

    {extension ? <>
      <section className="mc-plugin-detail__section">
        <h2>{translate("pluginDetail.status")}</h2>
        <p>{translate("pluginDetail.source", { source: translate(extension.source === "builtin" ? "plugins.builtinExtension" : extension.source === "workspace" ? "plugins.workspaceExtension" : "plugins.userExtension") })}</p>
        <p>{translate("pluginDetail.tools", { items: extension.tools.length ? extension.tools.join(", ") : translate("pluginDetail.none") })}</p>
        <p>{translate("pluginDetail.hooks", { items: extension.hooks?.length ? extension.hooks.join(", ") : translate("pluginDetail.none") })}</p>
        <p>{translate("pluginDetail.commands", { items: extension.commands?.length
          ? extension.commands.map((command) => `/${command}`).join(", ")
          : translate("pluginDetail.none") })}</p>
        {extension.error && <p className="mc-plugin-card__error">{extension.error}</p>}
      </section>
      <div className="mc-plugin-detail__actions">
        <label className="mc-plugin-toggle" title={translate(extension.enabled ? "pluginDetail.disable" : "pluginDetail.enable")}>
          <input
            aria-label={`${translate(extension.enabled ? "pluginDetail.disable" : "pluginDetail.enable")} ${extension.name}`}
            type="checkbox"
            checked={extension.enabled}
            disabled={busy}
            onChange={() => onToggle(extension)}
          />
          <span />
        </label>
        <span>{extension.enabled ? translate("pluginDetail.enabled") : translate("pluginDetail.disabled")}</span>
        {extension.managed && <button
          className="btn-quiet mc-plugin-remove"
          disabled={busy}
          onClick={() => onUninstall(extension)}
        >{translate("pluginDetail.remove")}</button>}
      </div>
    </> : entry ? <>
      <section className="mc-plugin-detail__section">
        <h2>{translate("pluginDetail.description")}</h2>
        <p>{entry.description || translate("pluginDetail.noDescription")}</p>
        <p>{translate("pluginDetail.categorySource", {
          category: entry.category ? translateCategoryLabel(entry.category) : "—",
          source: entry.source,
        })}</p>
        {loading && <p>{translate("pluginDetail.loading")}</p>}
        {description && <div className="mc-plugin-detail__usage">{description}</div>}
        {error && <p className="git-error">{error}</p>}
      </section>
      <section className="mc-plugin-detail__compatibility">
        <strong>{translate(entry.installable ? "pluginDetail.installable" : "pluginDetail.incompatible")}</strong>
        <p>{entry.installable
          ? translate("pluginDetail.compatibleHelp")
          : translate("pluginDetail.incompatibleHelp")}</p>
      </section>
      <button
        className="btn-quiet"
        disabled={!entry.installable || busy}
        onClick={() => onInstall?.(entry)}
      >
        {busy ? translate("pluginDetail.installing") : entry.installable ? translate("pluginDetail.install") : translate("pluginDetail.notInstallable")}
      </button>
    </> : <p className="mc-plugin-empty">{translate("pluginDetail.missing")}</p>}
  </section>;
}
