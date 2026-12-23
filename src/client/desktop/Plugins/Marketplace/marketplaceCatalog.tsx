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

const channelLabels: Record<Channel, string> = {
  official: "官方",
  community: "社区",
  thirdparty: "第三方",
  mine: "我的",
};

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
        title: `安装「${entry.name}」`,
        message: "安装 MCP「" + entry.name + "」会写入用户配置并尝试连接该服务。只安装你信任的来源。",
        confirmLabel: "安装 MCP",
        onConfirm: () => void mutate(entry, "install"),
      });
      return;
    }
    void mutate(entry, "install");
  };

  const importSkill = async (kind: "file" | "directory") => {
    if (!window.vibeHarness) {
      setError("手动导入 Skill 需要通过桌面应用选择本地文件。");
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
      title: `移除「${entry.name}」`,
      message: "确定移除市场管理的 " + itemType + "「" + entry.name + "」吗？",
      confirmLabel: "移除",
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
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause));
    } finally {
      setBusyId("");
    }
  };

  const title = type === "skill" ? "技能" : "MCP";
  const icon = type === "skill" ? <LuBookOpen size={16} /> : <LuPlug size={16} />;

  return <section className="mc-plugin-view mc-market-catalog">
    <header className="mc-plugin-view__header">
      <div>
        <span className="inspector-eyebrow">VIBEHARNESS MARKETPLACE</span>
        <h1>{title}</h1>
        <p>{type === "skill"
          ? "浏览官方操作指南，安装后即可加入 Agent 的可用 Skill。"
          : "浏览官方 MCP 服务配置。安装前会提示连接行为。"}
        </p>
      </div>
      <div className="mc-plugin-view__actions">
        {type === "skill" && channel === "mine" && <>
          <button className="btn-quiet" onClick={() => void importSkill("directory")} disabled={busyId !== ""}>
            <LuFolderOpen size={14} />导入目录
          </button>
          <button className="btn-quiet" onClick={() => void importSkill("file")} disabled={busyId !== ""}>
            <LuSparkles size={14} />导入 SKILL.md
          </button>
        </>}
        {type === "mcp" && channel === "mine" && <button
          className="btn-quiet"
          onClick={() => setManualMcpOpen(true)}
        ><LuPlug size={14} />添加 MCP</button>}
        <button className="btn-quiet" onClick={() => void refresh(true)} disabled={loading}>
          <LuRefreshCw size={14} className={loading ? "mc-plugin-view__spin" : undefined} />
          刷新
        </button>
      </div>
    </header>

    <label className="mc-plugin-search">
      <LuSearch size={16} />
      <input
        value={query}
        onChange={(event) => setQuery(event.target.value)}
        placeholder={"搜索" + title}
      />
    </label>
    <nav className="mc-plugin-sources" aria-label={title + " 来源"}>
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
      <nav className="mc-plugin-sources" aria-label="第三方 Skill 来源">
        {([
          ["all", "全部来源"],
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
            .map(([source]) => `${source} 暂不可用`)
            .join("；")}
        </p>}
    </>}
    {error && <p className="git-error" role="alert">{error}</p>}

    {loading ? <div className="mc-plugin-empty">正在读取市场目录…</div>
      : visibleEntries.length === 0 ? <div className="mc-plugin-empty">
          {icon}
          <strong>{channel === "mine"
            ? "还没有由市场安装的" + title
            : channel === "community" ? "社区目录中没有匹配的" + title
              : channel === "thirdparty" ? "第三方目录中没有匹配的 Skill"
                : "官方目录中没有匹配的" + title}</strong>
          <span>{channel === "mine"
            ? "由 VibeHarness 管理的 Skills 和 MCP 会显示在这里。"
            : channel === "community"
              ? "可调整搜索词，或刷新社区目录。社区条目目前仅支持浏览。"
              : channel === "thirdparty"
                ? "可调整搜索词，或切换 ClawHub、SkillHub 来源。"
                : "可调整搜索词，或切换到“我的”查看已安装项目。"}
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
                <span>{entry.category} · {entry.source} · v{entry.version}</span>
                <span>{entry.description}</span>
                {channel === "mine" && entry.type === "mcp" && entry.mcpStatus && <span>
                  {entry.mcpStatus === "ready" ? `已连接 · ${entry.toolCount ?? 0} 个工具`
                    : entry.mcpStatus === "failed" ? "连接失败"
                      : entry.mcpStatus === "needs_auth" ? "需要授权"
                        : entry.mcpStatus === "unconfigured" ? "待配置凭据" : "连接中"}
                  {entry.missingEnv?.length ? ` · 缺少 ${entry.missingEnv.join("、")}` : ""}
                </span>}
                {channel === "thirdparty" && <span>
                  {entry.author ? `作者 ${entry.author} · ` : ""}
                  {entry.downloads === undefined ? "" : `${entry.downloads.toLocaleString()} 次下载`}
                </span>}
                {entry.updateAvailable && <span>有新版本可用</span>}
                {entry.type === "mcp" && entry.requiresEnv?.length
                  ? <span>{entry.envReady ? "所需环境变量已配置" : "需要配置：" + entry.requiresEnv.join("、")}</span>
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
                  >{entry.mcpEnabled === false ? "启用" : "停用"}</button>}
                {channel === "mine" && entry.type === "mcp" && entry.installed
                  && entry.mcpStatus === "needs_auth" && <button className="btn-quiet"
                    disabled={busyId === entry.id}
                    onClick={() => void changeMcpAuthorization(
                      entry,
                      "authorize",
                      entry.oauthAuthorized === true,
                    )}
                  >{busyId === entry.id ? "等待授权…" : entry.oauthAuthorized ? "重新授权" : "授权"}</button>}
                {channel === "mine" && entry.type === "mcp" && entry.installed
                  && entry.oauthAuthorized
                  && <button className="btn-quiet"
                    disabled={busyId === entry.id}
                    onClick={() => void changeMcpAuthorization(entry, "revoke")}
                  >解除授权</button>}
                {(channel !== "mine" || (entry.type === "skill" && entry.installed))
                  && <button className="btn-quiet" onClick={() => void showDetail(entry)}>
                    {details[entry.id] !== undefined ? "收起" : "详情"}
                  </button>}
                {channel === "mine" && !entry.installed
                  ? <span className="mc-market-card__installed">已缺失</span>
                  : entry.installed
                  ? <span className="mc-market-card__installed"><LuCheck size={14} />已安装</span>
                  : <button
                    className="btn-quiet"
                    disabled={!entry.installable || busyId === entry.id}
                    title={entry.installable ? undefined : "该插件尚未适配 VibeHarness 原生扩展接口。"}
                    onClick={() => void install(entry)}
                  ><LuDownload size={14} />{busyId === entry.id ? "处理中" : "安装"}</button>}
                {entry.managed && <button
                  className="btn-quiet mc-plugin-remove"
                  disabled={busyId === entry.id}
                  onClick={() => void uninstall(entry)}
                ><LuTrash2 size={14} />移除</button>}
              </div>
            </article>)}
          </div>}
    {channel === "thirdparty" && Object.keys(cursors).length > 0 && <div className="mc-plugin-empty">
      <button className="btn-quiet" onClick={() => void loadMore()} disabled={loadingMore}>
        {loadingMore ? "正在加载…" : "加载更多"}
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
