import { useCallback, useEffect, useMemo, useState } from "react";
import {
  LuBlocks,
  LuFolderOpen,
  LuPlug,
  LuPuzzle,
  LuRefreshCw,
  LuSearch,
  LuSparkles,
  LuUpload,
} from "react-icons/lu";
import { MarketplaceCatalog } from "./Marketplace/marketplaceCatalog.js";
import { filterExtensionRows } from "./Extensions/extensionRows.js";
import { PluginDetail } from "./Marketplace/Plugins/pluginDetail.js";

export type PluginCategory = "plugins" | "skills" | "mcp";

const categories = [
  { id: "plugins", label: "插件", icon: LuPuzzle },
  { id: "skills", label: "Skills", icon: LuSparkles },
  { id: "mcp", label: "MCP", icon: LuPlug },
] as const;

type Extension = {
  id: string;
  name: string;
  version: string;
  source: "user" | "workspace" | "builtin";
  enabled: boolean;
  state: "active" | "disabled" | "failed";
  tools: string[];
  hooks?: string[];
  commands?: string[];
  managed: boolean;
  error?: string;
};

type MarketplacePlugin = {
  readonly id: string;
  readonly type: string;
  readonly name: string;
  readonly description: string;
  readonly category: string;
  readonly source: string;
  readonly version: string;
  readonly installed: boolean;
  readonly installable: boolean;
};

type Source = "official" | "community" | "mine";

const sourceLabels: Record<Source, string> = {
  official: "官方",
  community: "社区",
  mine: "我的",
};

const extensionSourceLabels: Record<Extension["source"], string> = {
  user: "用户扩展",
  workspace: "工作区扩展",
  builtin: "内置扩展",
};

export function PluginNavigation({
  category,
  onSelect,
}: {
  readonly category: PluginCategory;
  readonly onSelect: (category: PluginCategory) => void;
}) {
  return <section className="mc-panel mc-panel--conversations mc-plugin-nav">
    <h1>插件市场</h1>
    <p>发现并管理扩展，拓展 VibeHarness 的能力。</p>
    <nav className="mc-plugin-nav__categories" aria-label="市场类型">
      {categories.map((item) => <button
        className="mc-plugin-nav__item"
        key={item.id}
        aria-current={category === item.id ? "page" : undefined}
        onClick={() => onSelect(item.id)}
      >
        <item.icon size={15} />
        <span>{item.label}</span>
      </button>)}
    </nav>
    <div className="mc-plugin-nav__note">
      插件是独立扩展包，可以向 Agent 注册工具，并受运行时权限与生命周期管理。
    </div>
  </section>;
}

export function PluginView({ category }: { readonly category: PluginCategory }) {
  if (category === "plugins") return <PluginExtensionView />;
  return <MarketplaceCatalog type={category === "skills" ? "skill" : "mcp"} />;
}

function PluginExtensionView() {
  const [extensions, setExtensions] = useState<Extension[]>([]);
  const [marketplacePlugins, setMarketplacePlugins] = useState<MarketplacePlugin[]>([]);
  const [communityPlugins, setCommunityPlugins] = useState<MarketplacePlugin[]>([]);
  const [marketplaceIcons, setMarketplaceIcons] = useState<Record<string, string>>({});
  const [extensionErrors, setExtensionErrors] = useState<string[]>([]);
  const [source, setSource] = useState<Source>("official");
  const [search, setSearch] = useState("");
  const [loaded, setLoaded] = useState(false);
  const [error, setError] = useState("");
  const [loading, setLoading] = useState(false);
  const [busyId, setBusyId] = useState("");
  const [importMenuOpen, setImportMenuOpen] = useState(false);
  const [selectedPluginId, setSelectedPluginId] = useState("");

  const refresh = useCallback(async (force = false) => {
    setLoading(true);
    try {
      const catalogParams = new URLSearchParams();
      if (source === "community") catalogParams.set("channel", "community");
      if (force && source === "community") catalogParams.set("refresh", "1");
      const catalogQuery = catalogParams.size > 0 ? "?" + catalogParams : "";
      const [response, catalogResponse] = await Promise.all([
        fetch("/api/extensions/refresh", { method: "POST" }),
        fetch("/api/marketplace" + catalogQuery),
      ]);
      const result = await response.json() as {
        extensions?: Extension[];
        errors?: string[];
        error?: string;
      };
      const catalog = await catalogResponse.json() as {
        entries?: MarketplacePlugin[];
        icons?: Record<string, string>;
      };
      if (!response.ok) throw new Error(result.error ?? `HTTP ${response.status}`);
      setExtensions(result.extensions ?? []);
      window.dispatchEvent(new Event("vibe-harness:extensions-changed"));
      const plugins = (catalog.entries ?? []).filter((entry) => entry.type === "plugin");
      if (source === "community") setCommunityPlugins(plugins);
      else setMarketplacePlugins(plugins);
      setMarketplaceIcons(catalog.icons ?? {});
      setExtensionErrors(result.errors ?? []);
      setError("");
      setLoaded(true);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause));
    } finally {
      setLoading(false);
    }
  }, [source]);

  useEffect(() => { void refresh(); }, [refresh]);

  const visibleExtensions = useMemo(() => {
    return filterExtensionRows(extensions, source, search);
  }, [extensions, search, source]);

  const visibleMarketplacePlugins = useMemo(() => {
    const query = search.trim().toLowerCase();
    const catalog = source === "community" ? communityPlugins : marketplacePlugins;
    return catalog.filter((plugin) =>
      !query || `${plugin.id} ${plugin.name} ${plugin.description} ${plugin.category}`
        .toLowerCase().includes(query),
    );
  }, [communityPlugins, marketplacePlugins, search, source]);

  const selectedExtension = extensions.find((item) => item.id === selectedPluginId);
  const selectedCatalogPlugin = [...marketplacePlugins, ...communityPlugins]
    .find((item) => item.id === selectedPluginId);

  const toggleExtension = async (extension: Extension) => {
    const enabled = !extension.enabled;
    if (enabled && !window.confirm(
      `启用“${extension.name}”会执行该扩展中的代码。仅启用你信任的扩展。`,
    )) return;
    setBusyId(extension.id);
    try {
      const response = await fetch(
        `/api/extensions/${encodeURIComponent(extension.id)}/enabled`,
        {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ enabled }),
        },
      );
      const result = await response.json() as { extension?: Extension; error?: string };
      if (!response.ok) {
        throw new Error(result.extension?.error ?? result.error ?? `HTTP ${response.status}`);
      }
      if (result.extension) {
        setExtensions((current) => current.map((item) =>
          item.id === result.extension!.id ? result.extension! : item,
        ));
      }
      setError("");
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause));
    } finally {
      setBusyId("");
    }
  };

  const importExtension = async (kind: "file" | "directory") => {
    setImportMenuOpen(false);
    if (!window.vibeHarness) {
      setError("插件导入需要通过桌面应用选择本地文件。");
      return;
    }
    try {
      const selection = await window.vibeHarness.selectExtensionSource(kind);
      if (selection.cancelled || !selection.sourcePath) return;
      const response = await fetch("/api/extensions/import", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ sourcePath: selection.sourcePath }),
      });
      const result = await response.json() as { error?: string };
      if (!response.ok) throw new Error(result.error ?? `HTTP ${response.status}`);
      setSource("mine");
      setError("");
      await refresh();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause));
    }
  };

  const uninstallExtension = async (extension: Extension) => {
    if (!window.confirm(`确定从 VibeHarness 移除插件“${extension.name}”吗？`)) return;
    setBusyId(extension.id);
    try {
      const response = await fetch(`/api/extensions/${encodeURIComponent(extension.id)}`, {
        method: "DELETE",
      });
      const result = await response.json() as { error?: string };
      if (!response.ok) throw new Error(result.error ?? `HTTP ${response.status}`);
      await refresh();
      setSelectedPluginId("");
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause));
    } finally {
      setBusyId("");
    }
  };

  if (selectedPluginId) {
    return <PluginDetail
      extension={selectedExtension}
      entry={selectedCatalogPlugin}
      iconUrl={marketplaceIcons[`plugin:${selectedPluginId}`]}
      busy={busyId === selectedPluginId}
      channel={source === "community" ? "community" : "official"}
      errorMessage={error}
      onBack={() => setSelectedPluginId("")}
      onToggle={(extension) => {
        const current = extensions.find((item) => item.id === extension.id);
        if (current) void toggleExtension(current);
      }}
      onUninstall={(extension) => {
        const current = extensions.find((item) => item.id === extension.id);
        if (current) void uninstallExtension(current);
      }}
    />;
  }

  return <section className="mc-plugin-view">
    <header className="mc-plugin-view__header">
      <div>
        <span className="inspector-eyebrow">VIBEHARNESS EXTENSIONS</span>
        <h1>插件市场</h1>
        <p>发现、安装并管理可扩展 Agent 能力的插件。</p>
      </div>
      <div className="mc-plugin-view__actions">
        <div className="mc-plugin-import">
          <button
            className="btn-quiet"
            onClick={() => setImportMenuOpen((open) => !open)}
            aria-expanded={importMenuOpen}
          >
            <LuUpload size={14} />
            导入
          </button>
          {importMenuOpen && <div className="mc-plugin-import__menu">
            <button onClick={() => void importExtension("file")}>
              <LuUpload size={14} />导入入口文件
            </button>
            <button onClick={() => void importExtension("directory")}>
              <LuFolderOpen size={14} />导入插件目录
            </button>
          </div>}
        </div>
        <button className="btn-quiet" onClick={() => void refresh(true)} disabled={loading}>
          <LuRefreshCw size={14} className={loading ? "mc-plugin-view__spin" : undefined} />
          刷新
        </button>
      </div>
    </header>

    <label className="mc-plugin-search">
      <LuSearch size={16} />
      <input
        value={search}
        onChange={(event) => setSearch(event.target.value)}
        placeholder="搜索插件"
      />
    </label>

    <nav className="mc-plugin-sources" aria-label="插件来源">
      {(Object.keys(sourceLabels) as Source[]).map((item) => (
        <button
          className={source === item ? "is-active" : ""}
          key={item}
          onClick={() => setSource(item)}
          aria-pressed={source === item}
        >
          {sourceLabels[item]}
        </button>
      ))}
    </nav>

    {error && <p className="git-error">{error}</p>}
    {extensionErrors.map((message) => <p className="git-error" key={message}>{message}</p>)}

    {(source === "mine" || source === "official") && visibleExtensions.length > 0 && <>
      <h2 className="mc-plugin-section-title">
        {source === "mine" ? "已安装插件" : "已加载插件"}（{visibleExtensions.length}）
      </h2>
      <div className="mc-plugin-view__list">
        {visibleExtensions.map((extension) => (
          <article
            className="mc-plugin-card mc-plugin-card--interactive"
            key={extension.id}
            onClick={() => setSelectedPluginId(extension.id)}
          >
            <div className="mc-plugin-card__icon"><LuBlocks size={16} /></div>
            <div className="mc-plugin-card__body">
              <strong>{extension.name}</strong>
              <span>{extension.id} · 版本 {extension.version} · {extensionSourceLabels[extension.source]}</span>
              {extension.tools.length > 0 && <span>工具：{extension.tools.join("、")}</span>}
              {extension.commands && extension.commands.length > 0
                && <span>命令：{extension.commands.map((command) => `/${command}`).join("、")}</span>}
              {extension.error && <span className="mc-plugin-card__error">{extension.error}</span>}
            </div>
            <span className="mc-plugin-card__state" data-state={extension.state}>
              <i />{extension.state === "active" ? "运行中" : extension.state === "failed" ? "启动失败" : "已停用"}
            </span>
            <label
              className="mc-plugin-toggle"
              title={extension.enabled ? "停用插件" : "启用插件"}
              onClick={(event) => event.stopPropagation()}
            >
              <input
                aria-label={`${extension.enabled ? "停用" : "启用"} ${extension.name}`}
                type="checkbox"
                checked={extension.enabled}
                disabled={busyId === extension.id}
                onChange={() => void toggleExtension(extension)}
              />
              <span />
            </label>
            {extension.managed && <button
              className="btn-quiet mc-plugin-remove"
              disabled={busyId === extension.id}
              onClick={(event) => {
                event.stopPropagation();
                void uninstallExtension(extension);
              }}
            >移除</button>}
          </article>
        ))}
      </div>
    </>}

    {source === "mine" && loaded && visibleExtensions.length === 0 && (
      <div className="mc-plugin-empty">
        <LuPuzzle size={25} />
        <strong>还没有已安装的插件</strong>
        <span>用户目录或工作区扩展目录中发现的插件会显示在这里。</span>
      </div>
    )}
    {source === "official" && visibleMarketplacePlugins.length > 0 && <>
      <h2 className="mc-plugin-section-title">官方目录（{visibleMarketplacePlugins.length}）</h2>
      <div className="mc-plugin-view__list">
        {visibleMarketplacePlugins.map((plugin) => <article
          className="mc-plugin-card mc-plugin-card--interactive"
          key={plugin.id}
          onClick={() => setSelectedPluginId(plugin.id)}
        >
          <div className="mc-plugin-card__icon">
            {marketplaceIcons["plugin:" + plugin.id]
              ? <img src={marketplaceIcons["plugin:" + plugin.id]} alt="" />
              : <LuBlocks size={16} />}
          </div>
          <div className="mc-plugin-card__body">
            <strong>{plugin.name}</strong>
            <span>{plugin.category} · {plugin.source} · v{plugin.version}</span>
            <span>{plugin.description}</span>
          </div>
          <button
            className="btn-quiet"
            onClick={(event) => {
              event.stopPropagation();
              setSelectedPluginId(plugin.id);
            }}
            title="该插件仍使用 MeowCode 专属运行时 API，移植适配后即可安装。"
          >查看详情</button>
        </article>)}
      </div>
    </>}
    {source === "official" && visibleMarketplacePlugins.length === 0
      && visibleExtensions.length === 0 && (
      <div className="mc-plugin-empty">
        <LuPuzzle size={25} />
        <strong>官方插件目录没有插件</strong>
        <span>可刷新目录，或切换到“我的”管理本机扩展。</span>
      </div>
    )}
    {source === "community" && (visibleMarketplacePlugins.length > 0 ? <>
      <h2 className="mc-plugin-section-title">社区目录（{visibleMarketplacePlugins.length}）</h2>
      <div className="mc-plugin-view__list">
        {visibleMarketplacePlugins.map((plugin) => <article
          className="mc-plugin-card mc-plugin-card--interactive"
          key={plugin.id}
          onClick={() => setSelectedPluginId(plugin.id)}
        >
          <div className="mc-plugin-card__icon">
            {marketplaceIcons["plugin:" + plugin.id]
              ? <img src={marketplaceIcons["plugin:" + plugin.id]} alt="" />
              : <LuBlocks size={16} />}
          </div>
          <div className="mc-plugin-card__body">
            <strong>{plugin.name}</strong>
            <span>{plugin.category} · 社区 · v{plugin.version}</span>
            <span>{plugin.description}</span>
          </div>
          <button
            className="btn-quiet"
            onClick={(event) => {
              event.stopPropagation();
              setSelectedPluginId(plugin.id);
            }}
            title="社区插件使用 MeowCode 专属运行时 API；兼容适配和权限审查尚未完成。"
          >查看详情</button>
        </article>)}
      </div>
    </> : <div className="mc-plugin-empty">
      <LuPuzzle size={25} />
      <strong>社区插件目录没有匹配项目</strong>
      <span>可调整搜索词，或刷新社区目录。</span>
    </div>)}
  </section>;
}
