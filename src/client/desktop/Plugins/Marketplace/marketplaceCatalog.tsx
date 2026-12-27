import { useCallback, useEffect, useMemo, useState } from "react";
import {
  LuBookOpen,
  LuCheck,
  LuDownload,
  LuFolderOpen,
  LuPlug,
  LuRefreshCw,
  LuSearch,
  LuSparkles,
  LuTrash2,
} from "react-icons/lu";
import { Markdown } from "../../Chat/module.js";
import { ManualMcpDialog } from "./MCP/manualMcpDialog.js";
import { ConfirmDialog, type ConfirmDialogState } from "../confirmDialog.js";
import { formatNumber, translate, translateCategoryLabel } from "../../I18n/i18n.js";

type CatalogType = "skill" | "mcp";
type Channel = "official" | "community" | "thirdparty" | "mine";
type ThirdPartySource = "clawhub" | "skillhub";
type CatalogEntry = {
  readonly id: string;
  readonly type: CatalogType | "plugin";
  readonly name: string;
  readonly description: string;
  readonly category: string;
  readonly source: string;
  readonly tags: readonly string[];
  readonly version: string;
  readonly installed: boolean;
  readonly managed: boolean;
  readonly installable: boolean;
  readonly envReady?: boolean;
  readonly requiresEnv?: readonly string[];
  readonly upstream?: ThirdPartySource;
  readonly downloads?: number;
  readonly updatedAt?: number;
  readonly author?: string;
  readonly updateAvailable?: boolean;
  readonly scope?: "user" | "workspace";
  readonly mcpStatus?: "connecting" | "ready" | "failed" | "unconfigured" | "needs_auth";
  readonly mcpEnabled?: boolean;
  readonly toolCount?: number;
  readonly oauthAuthorized?: boolean;
  readonly missingEnv?: readonly string[];
};

type ThirdPartySourceStatus = Partial<Record<ThirdPartySource, "ok" | "failed">>;
type ThirdPartyCursors = Partial<Record<ThirdPartySource, string>>;

export function MarketplaceCatalog({ type }: { readonly type: CatalogType }) {
  const [entries, setEntries] = useState<CatalogEntry[]>([]);
  const [icons, setIcons] = useState<Record<string, string>>({});
  const [channel, setChannel] = useState<Channel>("official");
  const [query, setQuery] = useState("");
  const [remoteQuery, setRemoteQuery] = useState("");
  const [upstream, setUpstream] = useState<"all" | ThirdPartySource>("all");
  const [sourceStatus, setSourceStatus] = useState<ThirdPartySourceStatus>({});
  const [cursors, setCursors] = useState<ThirdPartyCursors>({});
  const [loadingMore, setLoadingMore] = useState(false);
  const [details, setDetails] = useState<Record<string, string>>({});
  const [loading, setLoading] = useState(true);
  const [busyId, setBusyId] = useState("");
  const [error, setError] = useState("");
  const [manualMcpOpen, setManualMcpOpen] = useState(false);

  const refresh = useCallback(async (force = false) => {
    setLoading(true);
    try {
      if (channel === "thirdparty") {
        const params = new URLSearchParams();
        if (remoteQuery) params.set("query", remoteQuery);
        if (upstream !== "all") params.set("source", upstream);
        if (force) params.set("refresh", "1");
        const response = await fetch("/api/marketplace/thirdparty?" + params);
        const result = await response.json() as {
          items?: CatalogEntry[];
          icons?: Record<string, string>;
          sources?: ThirdPartySourceStatus;
          nextCursors?: ThirdPartyCursors;
          error?: string;
        };
        if (!response.ok) throw new Error(result.error ?? "HTTP " + response.status);
        setEntries((result.items ?? []).filter((entry) => entry.type === "skill"));
        setIcons(result.icons ?? {});
        setSourceStatus(result.sources ?? {});
        setCursors(result.nextCursors ?? {});
        setError("");
        return;
      }
      const params = new URLSearchParams();
      if (channel === "community") params.set("channel", "community");
      if (channel === "mine") params.set("channel", "mine");
      if (force && channel === "community") params.set("refresh", "1");
      const suffix = params.size > 0 ? "?" + params : "";
      const response = await fetch("/api/marketplace" + suffix);
      const result = await response.json() as {
        entries?: CatalogEntry[];
        icons?: Record<string, string>;
        error?: string;
      };
      if (!response.ok) throw new Error(result.error ?? "HTTP " + response.status);
      setEntries((result.entries ?? []).filter((entry) => entry.type === type));
      setIcons(result.icons ?? {});
      setSourceStatus({});
      setCursors({});
      setError("");
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause));
    } finally {
      setLoading(false);
    }
  }, [channel, remoteQuery, type, upstream]);

  useEffect(() => { void refresh(); }, [refresh]);

  useEffect(() => {
    if (channel !== "thirdparty") return;
    const timer = window.setTimeout(() => setRemoteQuery(query.trim()), 800);
    return () => window.clearTimeout(timer);
  }, [channel, query]);

  const [confirmDialog, setConfirmDialog] = useState<ConfirmDialogState | null>(null);

  useEffect(() => {
    if (type === "mcp" && channel === "thirdparty") setChannel("official");
  }, [channel, type]);

  const visibleEntries = useMemo(() => {
    const normalizedQuery = query.trim().toLowerCase();
    return entries.filter((entry) => {
      if (channel === "mine" && !entry.managed) return false;
      if (channel === "thirdparty") return true;
      const searchable = [
        entry.name,
        entry.id,
        entry.description,
        entry.category,
        ...entry.tags,
      ].join(" ").toLowerCase();
      return !normalizedQuery || searchable.includes(normalizedQuery);
    });
  }, [channel, entries, query]);

  const loadMore = async () => {
    if (!Object.keys(cursors).length || loadingMore || channel !== "thirdparty") return;
    setLoadingMore(true);
    try {
      const params = new URLSearchParams({ cursors: JSON.stringify(cursors) });
      if (remoteQuery) params.set("query", remoteQuery);
      if (upstream !== "all") params.set("source", upstream);
      const response = await fetch("/api/marketplace/thirdparty?" + params);
      const result = await response.json() as {
        items?: CatalogEntry[];
        icons?: Record<string, string>;
        sources?: ThirdPartySourceStatus;
        nextCursors?: ThirdPartyCursors;
        error?: string;
      };
      if (!response.ok) throw new Error(result.error ?? "HTTP " + response.status);
      setSourceStatus(result.sources ?? {});
      setCursors(result.nextCursors ?? {});
      setIcons((current) => ({ ...current, ...(result.icons ?? {}) }));
      setEntries((current) => {
        const known = new Set(current.map((entry) => entry.id));
        const additional = (result.items ?? []).filter((entry) => {
          if (entry.type !== "skill" || known.has(entry.id)) return false;
          known.add(entry.id);
          return true;
        });
        return [
          ...current,
          ...additional,
        ];
      });
      setError("");
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause));
    } finally {
      setLoadingMore(false);
    }
  };

  const showDetail = async (entry: CatalogEntry) => {
    if (details[entry.id] !== undefined) {
      setDetails((current) => {
        const next = { ...current };
        delete next[entry.id];
        return next;
      });
      return;
    }
    try {
      const params = new URLSearchParams({ type: entry.type, id: entry.id, channel });
      const detailUrl = channel === "thirdparty"
        ? "/api/marketplace/thirdparty/detail?" + new URLSearchParams({ id: entry.id })
        : "/api/marketplace/detail?" + params;
      const response = await fetch(detailUrl);
      const result = await response.json() as {
        detail?: string;
        error?: string;
      };
      if (!response.ok) throw new Error(result.error ?? "HTTP " + response.status);
      setDetails((current) => ({
        ...current,
        [entry.id]: result.detail ?? entry.description,
      }));
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause));
    }
  };

  const install = (entry: CatalogEntry) => {
    if (entry.type === "mcp") {
      setConfirmDialog({
        eyebrow: "VIBEHARNESS MCP",
        title: translate("market.installMcpTitle", { name: entry.name }),
        message: translate("market.installMcpMessage", { name: entry.name }),
        confirmLabel: translate("market.installMcp"),
        onConfirm: () => void mutate(entry, "install"),
      });
      return;
    }
    void mutate(entry, "install");
  };

  const importSkill = async (kind: "file" | "directory") => {
    if (!window.vibeHarness) {
      setError(translate("market.importSkillDesktop"));
      return;
    }
    setBusyId("manual-skill");
    try {
      const selection = await window.vibeHarness.selectSkillSource(kind);
      if (selection.cancelled || !selection.sourcePath) return;
      const response = await fetch("/api/marketplace/skills/import", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ sourcePath: selection.sourcePath }),
      });
      const result = await response.json() as { error?: string };
      if (!response.ok) throw new Error(result.error ?? "HTTP " + response.status);
      setError("");
      if (channel === "mine") await refresh();
      else setChannel("mine");
      window.dispatchEvent(new CustomEvent("vibe-harness:skills-changed"));
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause));
    } finally {
      setBusyId("");
    }
  };

  const uninstall = (entry: CatalogEntry) => {
    const itemType = type === "skill" ? "Skill" : "MCP";
    setConfirmDialog({
      eyebrow: type === "skill" ? "VIBEHARNESS SKILL" : "VIBEHARNESS MCP",
      title: translate("market.removeTitle", { name: entry.name }),
      message: translate("market.removeMessage", { type: itemType, name: entry.name }),
      confirmLabel: translate("market.remove"),
      danger: true,
      onConfirm: () => void mutate(entry, "uninstall"),
    });
  };

  const toggleManualMcp = async (entry: CatalogEntry) => {
    if (!entry.scope || entry.mcpEnabled === undefined) return;
    setBusyId(entry.id);
    setError("");
    try {
      const response = await fetch(`/api/mcp/servers/${encodeURIComponent(entry.id)}/enabled`, {
        method: "PATCH",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ scope: entry.scope, enabled: !entry.mcpEnabled }),
      });
      const result = await response.json() as { error?: string };
      if (!response.ok) throw new Error(result.error ?? "HTTP " + response.status);
      await refresh();
      window.dispatchEvent(new CustomEvent("vibe-harness:skills-changed"));
      if (entry.type === "plugin") {
        window.dispatchEvent(new CustomEvent("vibe-harness:extensions-changed"));
      }
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause));
    } finally {
      setBusyId("");
    }
  };

  const changeMcpAuthorization = async (
    entry: CatalogEntry,
    action: "authorize" | "revoke",
    force = false,
  ) => {
    setBusyId(entry.id);
    setError("");
    try {
      const response = await fetch(
        `/api/mcp/servers/${encodeURIComponent(entry.id)}/${action}`,
        {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ force }),
        },
      );
      const result = await response.json() as { error?: string };
      if (!response.ok) throw new Error(result.error ?? `HTTP ${response.status}`);
      await refresh();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause));
      await refresh();
    } finally {
      setBusyId("");
    }
  };

  const mutate = async (entry: CatalogEntry, action: "install" | "uninstall") => {
    setBusyId(entry.id);
    try {
      const endpoint = channel === "thirdparty" && action === "install"
        ? "/api/marketplace/thirdparty/install"
        : channel === "mine" && entry.type === "mcp" && entry.source === "manual"
          ? `/api/mcp/servers/${encodeURIComponent(entry.id)}?scope=${entry.scope ?? "user"}`
          : "/api/marketplace/" + action;
      const response = await fetch(endpoint, {
        method: channel === "mine" && entry.type === "mcp" && entry.source === "manual"
          ? "DELETE"
          : "POST",
        headers: { "content-type": "application/json" },
        ...(channel === "mine" && entry.type === "mcp" && entry.source === "manual"
          ? {}
          : { body: JSON.stringify({ id: entry.id, type: entry.type, channel }) }),
      });
      const result = await response.json() as { error?: string };
      if (!response.ok) throw new Error(result.error ?? "HTTP " + response.status);
      await refresh();
      window.dispatchEvent(new CustomEvent("vibe-harness:skills-changed"));
      if (entry.type === "plugin") {
        window.dispatchEvent(new CustomEvent("vibe-harness:extensions-changed"));
      }
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause));
    } finally {
      setBusyId("");
    }
  };

  const title = translate(type === "skill" ? "market.skill" : "market.mcp");
  const channelLabels: Record<Channel, string> = {
    official: translate("plugins.official"),
    community: translate("plugins.community"),
    thirdparty: translate("market.thirdParty"),
    mine: translate("plugins.mine"),
  };
  const icon = type === "skill" ? <LuBookOpen size={16} /> : <LuPlug size={16} />;

  return <section className="mc-plugin-view mc-market-catalog">
    <header className="mc-plugin-view__header">
      <div>
        <span className="inspector-eyebrow">{translate(type === "skill" ? "market.skillEyebrow" : "market.mcpEyebrow")}</span>
        <h1>{title}</h1>
        <p>{type === "skill"
          ? translate("market.skillHelp")
          : translate("market.mcpHelp")}
        </p>
      </div>
      <div className="mc-plugin-view__actions">
        {type === "skill" && channel === "mine" && <>
          <button className="btn-quiet" onClick={() => void importSkill("directory")} disabled={busyId !== ""}>
            <LuFolderOpen size={14} />{translate("market.importDirectory")}
          </button>
          <button className="btn-quiet" onClick={() => void importSkill("file")} disabled={busyId !== ""}>
            <LuSparkles size={14} />{translate("market.importSkill")}
          </button>
        </>}
        {type === "mcp" && channel === "mine" && <button
          className="btn-quiet"
          onClick={() => setManualMcpOpen(true)}
        ><LuPlug size={14} />{translate("market.addMcp")}</button>}
        <button className="btn-quiet" onClick={() => void refresh(true)} disabled={loading}>
          <LuRefreshCw size={14} className={loading ? "mc-plugin-view__spin" : undefined} />
          {translate("market.refresh")}
        </button>
      </div>
    </header>

    <label className="mc-plugin-search">
      <LuSearch size={16} />
      <input
        value={query}
        onChange={(event) => setQuery(event.target.value)}
        placeholder={translate("market.search", { type: title })}
      />
    </label>
    <nav className="mc-plugin-sources" aria-label={translate("market.sources", { type: title })}>
      {(Object.keys(channelLabels) as Channel[])
        .filter((item) => item !== "thirdparty" || type === "skill")
        .map((item) => (
        <button
          className={channel === item ? "is-active" : ""}
          key={item}
          onClick={() => setChannel(item)}
          aria-pressed={channel === item}
        >{channelLabels[item]}</button>
      ))}
    </nav>
    {channel === "thirdparty" && <>
      <nav className="mc-plugin-sources" aria-label={translate("market.thirdPartySkills")}>
        {([
          ["all", translate("market.allSources")],
          ["clawhub", "ClawHub"],
          ["skillhub", "SkillHub"],
        ] as const).map(([id, label]) => <button
          className={upstream === id ? "is-active" : ""}
          key={id}
          aria-pressed={upstream === id}
          onClick={() => setUpstream(id)}
        >{label}</button>)}
      </nav>
      {Object.entries(sourceStatus).some(([, status]) => status === "failed")
        && <p className="git-error" role="status">
          {Object.entries(sourceStatus)
            .filter(([, status]) => status === "failed")
            .map(([source]) => `${source}: ${translate("market.connectionFailed")}`)
            .join("；")}
        </p>}
    </>}
    {error && <p className="git-error" role="alert">{error}</p>}

    {loading ? <div className="mc-plugin-empty">{translate("market.loading")}</div>
      : visibleEntries.length === 0 ? <div className="mc-plugin-empty">
          {icon}
          <strong>{channel === "mine"
            ? translate("market.emptyMine", { type: title })
            : channel === "community" ? translate("market.emptyCommunity", { type: title })
              : channel === "thirdparty" ? translate("market.emptyThirdParty")
                : translate("market.emptyOfficial", { type: title })}</strong>
          <span>{channel === "mine"
            ? translate("market.managedHelp")
            : channel === "community"
              ? translate("market.communityHelp")
              : channel === "thirdparty"
                ? translate("market.thirdPartyHelp")
                : translate("market.mineHelp")}
          </span>
        </div>
          : <div className="mc-plugin-view__list">
            {visibleEntries.map((entry) => <article className="mc-plugin-card mc-market-card" key={entry.id}>
              <div className="mc-plugin-card__icon">
                {(icons[entry.type + ":" + entry.id] ?? icons["skill:" + entry.id])
                  ? <img src={icons[entry.type + ":" + entry.id] ?? icons["skill:" + entry.id]} alt="" />
                  : icon}
              </div>
              <div className="mc-plugin-card__body">
                <strong>{entry.name}</strong>
                <span>{translateCategoryLabel(entry.category)} · {entry.source} · v{entry.version}</span>
                <span>{entry.description}</span>
                {channel === "mine" && entry.type === "mcp" && entry.mcpStatus && <span>
                  {entry.mcpStatus === "ready" ? translate("market.connectedTools", { count: entry.toolCount ?? 0 })
                    : entry.mcpStatus === "failed" ? translate("market.connectionFailed")
                      : entry.mcpStatus === "needs_auth" ? translate("market.authorizationNeeded")
                        : entry.mcpStatus === "unconfigured" ? translate("market.credentialsNeeded") : translate("market.connecting")}
                  {entry.missingEnv?.length ? ` · ${translate("market.missing", { items: entry.missingEnv.join(", ") })}` : ""}
                </span>}
                {channel === "thirdparty" && <span>
                  {entry.author ? `${translate("market.author", { name: entry.author })} · ` : ""}
                  {entry.downloads === undefined ? "" : translate("market.downloads", { count: formatNumber(entry.downloads) })}
                </span>}
                {entry.updateAvailable && <span>{translate("market.updateAvailable")}</span>}
                {entry.type === "mcp" && entry.requiresEnv?.length
                  ? <span>{entry.envReady ? translate("market.environmentReady") : translate("market.configure", { items: entry.requiresEnv.join(", ") })}</span>
                  : null}
                {details[entry.id] !== undefined
                  && <div className="mc-market-card__detail">
                    <Markdown content={details[entry.id]!} />
                  </div>}
              </div>
              <div className="mc-market-card__actions">
                {channel === "mine" && entry.type === "mcp" && entry.source === "manual"
                  && entry.installed && <button
                    className="btn-quiet"
                    disabled={busyId === entry.id}
                    onClick={() => void toggleManualMcp(entry)}
                  >{entry.mcpEnabled === false ? translate("market.enable") : translate("market.disable")}</button>}
                {channel === "mine" && entry.type === "mcp" && entry.installed
                  && entry.mcpStatus === "needs_auth" && <button className="btn-quiet"
                    disabled={busyId === entry.id}
                    onClick={() => void changeMcpAuthorization(
                      entry,
                      "authorize",
                      entry.oauthAuthorized === true,
                    )}
                  >{busyId === entry.id ? translate("market.waitingAuthorization") : entry.oauthAuthorized ? translate("market.authorizeAgain") : translate("market.authorize")}</button>}
                {channel === "mine" && entry.type === "mcp" && entry.installed
                  && entry.oauthAuthorized
                  && <button className="btn-quiet"
                    disabled={busyId === entry.id}
                    onClick={() => void changeMcpAuthorization(entry, "revoke")}
                  >{translate("market.revoke")}</button>}
                {(channel !== "mine" || (entry.type === "skill" && entry.installed))
                  && <button className="btn-quiet" onClick={() => void showDetail(entry)}>
                    {details[entry.id] !== undefined ? translate("market.collapse") : translate("market.details")}
                  </button>}
                {channel === "mine" && !entry.installed
                  ? <span className="mc-market-card__installed">{translate("market.missingInstall")}</span>
                  : entry.installed
                  ? <span className="mc-market-card__installed"><LuCheck size={14} />{translate("market.installed")}</span>
                  : <button
                    className="btn-quiet"
                    disabled={!entry.installable || busyId === entry.id}
                    title={entry.installable ? undefined : translate("market.notAdapted")}
                    onClick={() => void install(entry)}
                  ><LuDownload size={14} />{busyId === entry.id ? translate("market.processing") : translate("market.install")}</button>}
                {entry.managed && <button
                  className="btn-quiet mc-plugin-remove"
                  disabled={busyId === entry.id}
                  onClick={() => void uninstall(entry)}
                ><LuTrash2 size={14} />{translate("market.remove")}</button>}
              </div>
            </article>)}
          </div>}
    {channel === "thirdparty" && Object.keys(cursors).length > 0 && <div className="mc-plugin-empty">
      <button className="btn-quiet" onClick={() => void loadMore()} disabled={loadingMore}>
        {loadingMore ? translate("market.loadingMore") : translate("market.loadMore")}
      </button>
    </div>}
    <ManualMcpDialog
      open={manualMcpOpen}
      onClose={() => setManualMcpOpen(false)}
      onPartialSaved={() => void refresh()}
      onSaved={() => {
        setManualMcpOpen(false);
        void refresh();
      }}
    />
    <ConfirmDialog dialog={confirmDialog} onClose={() => setConfirmDialog(null)} />
  </section>;
}
