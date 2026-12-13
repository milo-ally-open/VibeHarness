import { useCallback, useEffect, useMemo, useState } from "react";
import { LuBlocks, LuFolderOpen, LuPuzzle, LuRefreshCw, LuSearch, LuUpload } from "react-icons/lu";

type Extension = {
  id: string;
  name: string;
  version: string;
  source: "user" | "workspace" | "builtin";
  enabled: boolean;
  state: "active" | "disabled" | "failed";
  tools: string[];
  managed: boolean;
  error?: string;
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

export function PluginNavigation() {
  return <section className="mc-panel mc-panel--conversations mc-plugin-nav">
    <h1>插件市场</h1>
    <p>发现并管理扩展，拓展 VibeHarness 的能力。</p>
    <div className="mc-plugin-nav__item" aria-current="page">
      <LuPuzzle size={15} />
      <span>插件</span>
    </div>
    <div className="mc-plugin-nav__note">
      插件是独立扩展包，可以向 Agent 注册工具，并受运行时权限与生命周期管理。
    </div>
  </section>;
}

export function PluginView() {
  const [extensions, setExtensions] = useState<Extension[]>([]);
  const [extensionErrors, setExtensionErrors] = useState<string[]>([]);
  const [source, setSource] = useState<Source>("official");
  const [search, setSearch] = useState("");
  const [loaded, setLoaded] = useState(false);
  const [error, setError] = useState("");
  const [loading, setLoading] = useState(false);
  const [busyId, setBusyId] = useState("");
  const [importMenuOpen, setImportMenuOpen] = useState(false);

  const refresh = useCallback(async () => {
    setLoading(true);
    try {
      const response = await fetch("/api/extensions/refresh", { method: "POST" });
      const result = await response.json() as {
        extensions?: Extension[];
        errors?: string[];
        error?: string;
      };
      if (!response.ok) throw new Error(result.error ?? `HTTP ${response.status}`);
      setExtensions(result.extensions ?? []);
      setExtensionErrors(result.errors ?? []);
      setError("");
      setLoaded(true);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause));
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => { void refresh(); }, [refresh]);

  const visibleExtensions = useMemo(() => {
    const query = search.trim().toLowerCase();
    return extensions.filter((extension) => {
      if (source === "official" && extension.source !== "builtin") return false;
      if (source === "community") return false;
      if (source === "mine" && extension.source === "builtin") return false;
      const searchable = `${extension.name} ${extension.id} ${extension.tools.join(" ")}`;
      return !query || searchable.toLowerCase().includes(query);
    });
  }, [extensions, search, source]);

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
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause));
    } finally {
      setBusyId("");
    }
  };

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
        <button className="btn-quiet" onClick={() => void refresh()} disabled={loading}>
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

    {source === "mine" && visibleExtensions.length > 0 && <>
      <h2 className="mc-plugin-section-title">已安装插件（{visibleExtensions.length}）</h2>
      <div className="mc-plugin-view__list">
        {visibleExtensions.map((extension) => (
          <article className="mc-plugin-card" key={extension.id}>
            <div className="mc-plugin-card__icon"><LuBlocks size={16} /></div>
            <div className="mc-plugin-card__body">
              <strong>{extension.name}</strong>
              <span>{extension.id} · 版本 {extension.version} · {extensionSourceLabels[extension.source]}</span>
              {extension.tools.length > 0 && <span>工具：{extension.tools.join("、")}</span>}
              {extension.error && <span className="mc-plugin-card__error">{extension.error}</span>}
            </div>
            <span className="mc-plugin-card__state" data-state={extension.state}>
              <i />{extension.state === "active" ? "运行中" : extension.state === "failed" ? "启动失败" : "已停用"}
            </span>
            <label className="mc-plugin-toggle" title={extension.enabled ? "停用插件" : "启用插件"}>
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
              onClick={() => void uninstallExtension(extension)}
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
    {(source === "official" || source === "community") && (
      <div className="mc-plugin-empty">
        <LuPuzzle size={25} />
        <strong>{source === "official" ? "官方插件目录尚未配置" : "社区插件目录尚未配置"}</strong>
        <span>接入插件目录服务后，可在此浏览并安装扩展。</span>
      </div>
    )}
  </section>;
}
