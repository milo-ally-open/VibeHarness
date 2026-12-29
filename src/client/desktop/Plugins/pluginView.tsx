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
import { ConfirmDialog, type ConfirmDialogState } from "./confirmDialog.js";
import { translate } from "../I18n/i18n.js";

export type PluginCategory = "plugins" | "skills" | "mcp";

const categories = [
  { id: "plugins", label: "plugins.plugins", icon: LuPuzzle },
  { id: "skills", label: "plugins.skills", icon: LuSparkles },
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
  official: "plugins.official",
  community: "plugins.community",
  mine: "plugins.mine",
};

const extensionSourceLabels: Record<Extension["source"], string> = {
  user: "plugins.userExtension",
  workspace: "plugins.workspaceExtension",
  builtin: "plugins.builtinExtension",
};

export function PluginNavigation({
  category,
  onSelect,
}: {
  readonly category: PluginCategory;
  readonly onSelect: (category: PluginCategory) => void;
}) {
  return <section className="mc-panel mc-panel--conversations mc-plugin-nav">
    <h1>{translate("plugins.marketplace")}</h1>
    <p>{translate("plugins.marketplaceDescription")}</p>
    <nav className="mc-plugin-nav__categories" aria-label={translate("plugins.categories")}>
      {categories.map((item) => <button
        className="mc-plugin-nav__item"
        key={item.id}
        aria-current={category === item.id ? "page" : undefined}
        onClick={() => onSelect(item.id)}
      >
        <item.icon size={15} />
        <span>{translate(item.label)}</span>
      </button>)}
    </nav>
    <div className="mc-plugin-nav__note">
      {translate("plugins.note")}
    </div>
  </section>;
}

export function PluginView({ category, workspacePath, initialPluginId, onPluginDetailClosed }: {
  readonly category: PluginCategory;
  readonly workspacePath: string;
  readonly initialPluginId?: string;
  readonly onPluginDetailClosed?: () => void;
}) {
  if (category === "plugins") return <PluginExtensionView key={initialPluginId ?? ""} workspacePath={workspacePath}
    initialPluginId={initialPluginId} onPluginDetailClosed={onPluginDetailClosed} />;
  return <MarketplaceCatalog type={category === "skills" ? "skill" : "mcp"} />;
}

function PluginExtensionView({ workspacePath, initialPluginId, onPluginDetailClosed }: {
  readonly workspacePath: string;
  readonly initialPluginId?: string;
  readonly onPluginDetailClosed?: () => void;
}) {
  const workspaceFetch = useCallback((path: string, init: RequestInit = {}) => {
    const headers = new Headers(init.headers);
    if (workspacePath) headers.set("x-vibeharness-workspace", workspacePath);
    return fetch(path, { ...init, headers });
  }, [workspacePath]);
  const [extensions, setExtensions] = useState<Extension[]>([]);
  const [marketplacePlugins, setMarketplacePlugins] = useState<MarketplacePlugin[]>([]);
  const [communityPlugins, setCommunityPlugins] = useState<MarketplacePlugin[]>([]);
  const [marketplaceIcons, setMarketplaceIcons] = useState<Record<string, string>>({});
  const [extensionErrors, setExtensionErrors] = useState<string[]>([]);
  const [source, setSource] = useState<Source>("mine");
  const [search, setSearch] = useState("");
  const [loaded, setLoaded] = useState(false);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [confirmDialog, setConfirmDialog] = useState<ConfirmDialogState | null>(null);
  const [loading, setLoading] = useState(false);
  const [busyId, setBusyId] = useState("");
  const [importMenuOpen, setImportMenuOpen] = useState(false);
  const [selectedPluginId, setSelectedPluginId] = useState(initialPluginId ?? "");

  const refresh = useCallback(async (force = false) => {
    setLoading(true);
    const catalogParams = new URLSearchParams();
    if (source === "community") catalogParams.set("channel", "community");
    if (force && source === "community") catalogParams.set("refresh", "1");
    const catalogQuery = catalogParams.size > 0 ? "?" + catalogParams : "";
    // Installed extensions remain available when the marketplace cannot be reached.
    if (source !== "mine") void workspaceFetch("/api/marketplace" + catalogQuery).then(async (response) => {
      if (!response.ok) return;
      const catalog = await response.json() as { entries?: MarketplacePlugin[]; icons?: Record<string, string> };
      const plugins = (catalog.entries ?? []).filter((entry) => entry.type === "plugin");
      if (source === "community") setCommunityPlugins(plugins);
      else setMarketplacePlugins(plugins);
      setMarketplaceIcons(catalog.icons ?? {});
    }).catch(() => undefined);
    try {
      const response = await workspaceFetch("/api/extensions/refresh", { method: "POST" });
      const result = await response.json() as { extensions?: Extension[]; errors?: string[]; error?: string };
      if (!response.ok) throw new Error(result.error ?? `HTTP ${response.status}`);
      setExtensions(result.extensions ?? []);
      setExtensionErrors(result.errors ?? []);
      window.dispatchEvent(new Event("vibe-harness:extensions-changed"));
      setError("");
      setLoaded(true);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause));
    } finally {
      setLoading(false);
    }
  }, [source, workspaceFetch]);

  useEffect(() => { void refresh(); }, [refresh]);
  useEffect(() => {
    const update = () => {
      void workspaceFetch("/api/extensions").then(async (response) => {
        if (!response.ok) return;
        const result = await response.json() as { extensions?: Extension[]; errors?: string[] };
        setExtensions(result.extensions ?? []);
        setExtensionErrors(result.errors ?? []);
      }).catch(() => undefined);
    };
    window.addEventListener("vibe-harness:extension-discovery-changed", update);
    return () => window.removeEventListener("vibe-harness:extension-discovery-changed", update);
  }, [workspaceFetch]);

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

  const applyToggleExtension = async (extension: Extension) => {
    const enabled = !extension.enabled;
    setBusyId(extension.id);
    try {
      const response = await workspaceFetch(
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
      window.dispatchEvent(new CustomEvent("vibe-harness:extensions-changed"));
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause));
    } finally {
      setBusyId("");
    }
  };

  const toggleExtension = (extension: Extension) => {
    if (!extension.enabled) {
      setConfirmDialog({
        eyebrow: translate("plugins.eyebrow"),
        title: translate("plugins.enableConfirmTitle", { name: extension.name }),
        message: translate("plugins.enableConfirm", { name: extension.name }),
        confirmLabel: translate("plugins.enable"),
        onConfirm: () => void applyToggleExtension(extension),
      });
      return;
    }
    void applyToggleExtension(extension);
  };

  const importExtension = async (kind: "file" | "directory") => {
    setImportMenuOpen(false);
    if (!window.vibeHarness) {
      setError(translate("plugins.importDesktop"));
      return;
    }
    try {
      const selection = await window.vibeHarness.selectExtensionSource(kind);
      if (selection.cancelled || !selection.sourcePath) return;
      const response = await workspaceFetch("/api/extensions/import", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ sourcePath: selection.sourcePath }),
      });
      const result = await response.json() as { error?: string };
      if (!response.ok) throw new Error(result.error ?? `HTTP ${response.status}`);
      setSource("mine");
      setError("");
      await refresh();
      window.dispatchEvent(new CustomEvent("vibe-harness:extensions-changed"));
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause));
    }
  };

  const installCatalogPlugin = async (entry: { readonly id: string; readonly name?: string }) => {
    setBusyId(entry.id);
    setNotice("");
    try {
      const response = await workspaceFetch("/api/marketplace/install", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          type: "plugin",
          id: entry.id,
          ...(source === "community" ? { channel: "community" } : {}),
        }),
      });
      const result = await response.json() as { error?: string };
      if (!response.ok) throw new Error(result.error ?? `HTTP ${response.status}`);
      setError("");
      setNotice(translate("plugins.installNotice", { name: entry.name ?? entry.id }));
      await refresh(true);
      window.dispatchEvent(new CustomEvent("vibe-harness:extensions-changed"));
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause));
    } finally {
      setBusyId("");
    }
  };

  const performUninstallExtension = async (extension: Extension) => {
    setBusyId(extension.id);
    try {
      const response = await workspaceFetch(`/api/extensions/${encodeURIComponent(extension.id)}`, {
        method: "DELETE",
      });
      const result = await response.json() as { error?: string };
      if (!response.ok) throw new Error(result.error ?? `HTTP ${response.status}`);
      await refresh();
      setSelectedPluginId("");
      window.dispatchEvent(new CustomEvent("vibe-harness:extensions-changed"));
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause));
    } finally {
      setBusyId("");
    }
  };

  const uninstallExtension = (extension: Extension) => {
    setConfirmDialog({
      eyebrow: translate("plugins.eyebrow"),
      title: translate("plugins.removeTitle", { name: extension.name }),
      message: translate("plugins.uninstallConfirm", { name: extension.name }),
      confirmLabel: translate("plugins.remove"),
      danger: true,
      onConfirm: () => void performUninstallExtension(extension),
    });
  };

  if (selectedPluginId) {
    return <>
      <PluginDetail
        extension={selectedExtension}
        entry={selectedCatalogPlugin}
        iconUrl={marketplaceIcons[`plugin:${selectedPluginId}`]}
        busy={busyId === selectedPluginId}
        channel={source === "community" ? "community" : "official"}
        errorMessage={error}
        noticeMessage={notice}
        onBack={() => { setNotice(""); setSelectedPluginId(""); onPluginDetailClosed?.(); }}
        onInstall={(entry) => void installCatalogPlugin(entry)}
        onToggle={(extension) => {
          const current = extensions.find((item) => item.id === extension.id);
          if (current) toggleExtension(current);
        }}
        onUninstall={(extension) => {
          const current = extensions.find((item) => item.id === extension.id);
          if (current) uninstallExtension(current);
        }}
      />
      <ConfirmDialog dialog={confirmDialog} onClose={() => setConfirmDialog(null)} />
    </>;
  }

  return <section className="mc-plugin-view">
    <div className="mc-plugin-search mc-plugin-toolbar">
      <LuSearch size={16} />
      <input
        aria-label={translate("plugins.search")}
        value={search}
        onChange={(event) => setSearch(event.target.value)}
        placeholder={translate("plugins.search")}
      />
      <div className="mc-plugin-view__actions">
        <div className="mc-plugin-import">
          <button
            className="btn-quiet"
            onClick={() => setImportMenuOpen((open) => !open)}
            aria-expanded={importMenuOpen}
          >
            <LuUpload size={14} />
            {translate("plugins.import")}
          </button>
          {importMenuOpen && <div className="mc-plugin-import__menu">
            <button onClick={() => void importExtension("file")}>
              <LuUpload size={14} />{translate("plugins.importFile")}
            </button>
            <button onClick={() => void importExtension("directory")}>
              <LuFolderOpen size={14} />{translate("plugins.importDirectory")}
            </button>
          </div>}
        </div>
        <button className="btn-quiet" onClick={() => void refresh(true)} disabled={loading}>
          <LuRefreshCw size={14} className={loading ? "mc-plugin-view__spin" : undefined} />
          {translate("plugins.refresh")}
        </button>
      </div>
    </div>

    <nav className="mc-plugin-sources" aria-label={translate("plugins.sources")}>
      {(Object.keys(sourceLabels) as Source[]).map((item) => (
        <button
          className={source === item ? "is-active" : ""}
          key={item}
          onClick={() => setSource(item)}
          aria-pressed={source === item}
        >
          {translate(sourceLabels[item])}
        </button>
      ))}
    </nav>

    {error && <p className="git-error">{error}</p>}
    {extensionErrors.map((message) => <p className="git-error" key={message}>{message}</p>)}

    {(source === "mine" || source === "official") && visibleExtensions.length > 0 && <>
      <h2 className="mc-plugin-section-title">
        {translate("plugins.countSuffix", {
          title: translate(source === "mine" ? "plugins.installed" : "plugins.loaded"),
          count: visibleExtensions.length,
        })}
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
              <span>{extension.id} · {translate("plugins.version", { version: extension.version })} · {translate(extensionSourceLabels[extension.source])}</span>
              {extension.tools.length > 0 && <span>{translate("plugins.tools", { items: extension.tools.join(", ") })}</span>}
              {extension.commands && extension.commands.length > 0
                && <span>{translate("plugins.commands", { items: extension.commands.map((command) => `/${command}`).join(", ") })}</span>}
              {extension.error && <span className="mc-plugin-card__error">{extension.error}</span>}
            </div>
            <span className="mc-plugin-card__state" data-state={extension.state}>
              <i />{translate(extension.state === "active" ? "plugins.active" : extension.state === "failed" ? "plugins.failed" : "plugins.disabled")}
            </span>
            <label
              className="mc-plugin-toggle"
              title={translate(extension.enabled ? "plugins.disable" : "plugins.enable")}
              onClick={(event) => event.stopPropagation()}
            >
              <input
                aria-label={`${translate(extension.enabled ? "plugins.disable" : "plugins.enable")} ${extension.name}`}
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
            >{translate("plugins.remove")}</button>}
          </article>
        ))}
      </div>
    </>}

    {source === "mine" && loaded && visibleExtensions.length === 0 && (
      <div className="mc-plugin-empty">
        <LuPuzzle size={25} />
        <strong>{translate("plugins.noInstalled")}</strong>
        <span>{translate("plugins.noInstalledDescription")}</span>
      </div>
    )}
    {source === "official" && visibleMarketplacePlugins.length > 0 && <>
      <h2 className="mc-plugin-section-title">{translate("plugins.officialCatalog", { count: visibleMarketplacePlugins.length })}</h2>
      <div className="mc-plugin-view__market-grid">
        {visibleMarketplacePlugins.map((plugin) => <MarketplacePluginCard
          key={plugin.id}
          plugin={plugin}
          iconUrl={marketplaceIcons["plugin:" + plugin.id]}
          onOpen={() => setSelectedPluginId(plugin.id)}
        />)}
      </div>
    </>}
    {source === "official" && visibleMarketplacePlugins.length === 0
      && visibleExtensions.length === 0 && (
      <div className="mc-plugin-empty">
        <LuPuzzle size={25} />
        <strong>{translate("plugins.noOfficial")}</strong>
        <span>{translate("plugins.noOfficialDescription")}</span>
      </div>
    )}
    {source === "community" && (visibleMarketplacePlugins.length > 0 ? <>
      <h2 className="mc-plugin-section-title">{translate("plugins.communityCatalog", { count: visibleMarketplacePlugins.length })}</h2>
      <div className="mc-plugin-view__market-grid">
        {visibleMarketplacePlugins.map((plugin) => <MarketplacePluginCard
          key={plugin.id}
          plugin={plugin}
          iconUrl={marketplaceIcons["plugin:" + plugin.id]}
          community
          onOpen={() => setSelectedPluginId(plugin.id)}
        />)}
      </div>
    </> : <div className="mc-plugin-empty">
      <LuPuzzle size={25} />
      <strong>{translate("plugins.noCommunity")}</strong>
      <span>{translate("plugins.noCommunityDescription")}</span>
    </div>)}
    <ConfirmDialog dialog={confirmDialog} onClose={() => setConfirmDialog(null)} />
  </section>;
}

function MarketplacePluginCard({
  plugin,
  iconUrl,
  community = false,
  onOpen,
}: {
  readonly plugin: MarketplacePlugin;
  readonly iconUrl?: string;
  readonly community?: boolean;
  readonly onOpen: () => void;
}) {
  return <article
    className="mc-market-plugin-card"
    role="button"
    tabIndex={0}
    aria-label={`${plugin.name} ${translate("plugins.details")}`}
    onClick={onOpen}
    onKeyDown={(event) => {
      if (event.target !== event.currentTarget) return;
      if (event.key === "Enter" || event.key === " ") {
        event.preventDefault();
        onOpen();
      }
    }}
  >
    <div className="mc-market-plugin-card__head">
      <div className="mc-plugin-card__icon">
        {iconUrl ? <img src={iconUrl} alt="" /> : <LuBlocks size={16} />}
      </div>
      <div className="mc-plugin-card__body">
        <strong>{plugin.name}</strong>
        <span>{plugin.category} · {community ? translate("plugins.community") : plugin.source} · v{plugin.version}</span>
      </div>
    </div>
    <p>{plugin.description}</p>
    <button
      className="btn-quiet"
      onClick={(event) => {
        event.stopPropagation();
        onOpen();
      }}
      title={translate(community ? "plugins.communityWarning" : "plugins.officialWarning")}
    >{plugin.installed ? translate("plugins.installedView") : translate("plugins.details")}</button>
  </article>;
}
