import { useCallback, useEffect, useMemo, useState } from "react";
import {
  LuBookOpen,
  LuCheck,
  LuDownload,
  LuPlug,
  LuRefreshCw,
  LuSearch,
  LuTrash2,
} from "react-icons/lu";
import { Markdown } from "../../Chat/module.js";

type CatalogType = "skill" | "mcp";
type Channel = "official" | "community" | "mine";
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
};

const channelLabels: Record<Channel, string> = {
  official: "官方",
  community: "社区",
  mine: "我的",
};

export function MarketplaceCatalog({ type }: { readonly type: CatalogType }) {
  const [entries, setEntries] = useState<CatalogEntry[]>([]);
  const [icons, setIcons] = useState<Record<string, string>>({});
  const [channel, setChannel] = useState<Channel>("official");
  const [query, setQuery] = useState("");
  const [details, setDetails] = useState<Record<string, string>>({});
  const [loading, setLoading] = useState(true);
  const [busyId, setBusyId] = useState("");
  const [error, setError] = useState("");

  const refresh = useCallback(async (force = false) => {
    setLoading(true);
    try {
      const params = new URLSearchParams();
      if (channel === "community") params.set("channel", "community");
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
      setError("");
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause));
    } finally {
      setLoading(false);
    }
  }, [channel, type]);

  useEffect(() => { void refresh(); }, [refresh]);

  const visibleEntries = useMemo(() => {
    const normalizedQuery = query.trim().toLowerCase();
    return entries.filter((entry) => {
      if (channel === "mine" && !entry.managed) return false;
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
      const response = await fetch("/api/marketplace/detail?" + params);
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

  const install = async (entry: CatalogEntry) => {
    if (entry.type === "mcp" && !window.confirm(
      "安装 MCP“" + entry.name + "”会写入用户配置并尝试连接该服务。只安装你信任的来源。",
    )) return;
    await mutate(entry, "install");
  };

  const uninstall = async (entry: CatalogEntry) => {
    const itemType = type === "skill" ? " Skill" : " MCP";
    if (!window.confirm("确定移除市场管理的" + itemType + "“" + entry.name + "”吗？")) return;
    await mutate(entry, "uninstall");
  };

  const mutate = async (entry: CatalogEntry, action: "install" | "uninstall") => {
    setBusyId(entry.id);
    try {
      const response = await fetch("/api/marketplace/" + action, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ id: entry.id, type: entry.type }),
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

  const title = type === "skill" ? "Skills" : "MCP";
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
      <button className="btn-quiet" onClick={() => void refresh(true)} disabled={loading}>
        <LuRefreshCw size={14} className={loading ? "mc-plugin-view__spin" : undefined} />
        刷新
      </button>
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
      {(Object.keys(channelLabels) as Channel[]).map((item) => (
        <button
          className={channel === item ? "is-active" : ""}
          key={item}
          onClick={() => setChannel(item)}
          aria-pressed={channel === item}
        >{channelLabels[item]}</button>
      ))}
    </nav>
    {error && <p className="git-error" role="alert">{error}</p>}

    {loading ? <div className="mc-plugin-empty">正在读取市场目录…</div>
      : visibleEntries.length === 0 ? <div className="mc-plugin-empty">
          {icon}
          <strong>{channel === "mine"
            ? "还没有由市场安装的" + title
            : channel === "community" ? "社区目录中没有匹配的" + title : "官方目录中没有匹配的" + title}</strong>
          <span>{channel === "mine"
            ? "从官方目录安装的项目会显示在这里。"
            : channel === "community"
              ? "可调整搜索词，或刷新社区目录。社区条目目前仅支持浏览。"
              : "可调整搜索词，或切换到“我的”查看已安装项目。"}
          </span>
        </div>
          : <div className="mc-plugin-view__list">
            {visibleEntries.map((entry) => <article className="mc-plugin-card mc-market-card" key={entry.id}>
              <div className="mc-plugin-card__icon">
                {icons[entry.type + ":" + entry.id]
                  ? <img src={icons[entry.type + ":" + entry.id]} alt="" />
                  : icon}
              </div>
              <div className="mc-plugin-card__body">
                <strong>{entry.name}</strong>
                <span>{entry.category} · {entry.source} · v{entry.version}</span>
                <span>{entry.description}</span>
                {entry.type === "mcp" && entry.requiresEnv?.length
                  ? <span>{entry.envReady ? "所需环境变量已配置" : "需要配置：" + entry.requiresEnv.join("、")}</span>
                  : null}
                {details[entry.id] !== undefined
                  && <div className="mc-market-card__detail">
                    <Markdown content={details[entry.id]!} />
                  </div>}
              </div>
              <div className="mc-market-card__actions">
                <button className="btn-quiet" onClick={() => void showDetail(entry)}>
                  {details[entry.id] !== undefined ? "收起" : "详情"}
                </button>
                {entry.installed
                  ? <span className="mc-market-card__installed"><LuCheck size={14} />已安装</span>
                  : <button
                    className="btn-quiet"
                    disabled={!entry.installable || busyId === entry.id}
                    title={entry.installable ? undefined : channel === "community"
                      ? "社区条目的安全安装与所有权生命周期尚未接入。"
                      : "该插件仍使用 MeowCode 专属运行时 API。"}
                    onClick={() => void install(entry)}
                  ><LuDownload size={14} />{busyId === entry.id ? "处理中" : channel === "community" ? "暂不可安装" : "安装"}</button>}
                {entry.managed && <button
                  className="btn-quiet mc-plugin-remove"
                  disabled={busyId === entry.id}
                  onClick={() => void uninstall(entry)}
                ><LuTrash2 size={14} />移除</button>}
              </div>
            </article>)}
          </div>}
  </section>;
}
