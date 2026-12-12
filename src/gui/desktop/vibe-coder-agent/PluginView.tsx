import { useCallback, useEffect, useState } from "react";
import { LuBlocks, LuRefreshCw } from "react-icons/lu";

type RuntimePlugin = {
  name: string;
  version: string;
  state: string;
  enabled: boolean;
  watched: boolean;
};

const stateLabels: Record<string, string> = {
  active: "运行中",
  pending: "等待依赖",
  failed: "启动失败",
  disposed: "已卸载",
};

export function PluginNavigation() {
  return <section className="mc-panel mc-panel--conversations mc-plugin-nav">
    <h1>插件</h1>
    <p>当前 Agent Runtime 装配的插件</p>
    <div className="mc-plugin-nav__item" aria-current="page">
      <LuBlocks size={15} />
      <span>运行时插件</span>
    </div>
    <div className="mc-plugin-nav__note">
      插件来自 Agent package 的 bundle manifest。开发模式下，源码变更由 system 执行验证后热重载。
    </div>
  </section>;
}

export function PluginView() {
  const [plugins, setPlugins] = useState<RuntimePlugin[] | null>(null);
  const [error, setError] = useState("");
  const [loading, setLoading] = useState(false);

  const refresh = useCallback(async () => {
    setLoading(true);
    try {
      const response = await fetch("/api/plugins");
      const result = await response.json() as {
        plugins?: RuntimePlugin[];
        error?: string;
      };
      if (!response.ok) throw new Error(result.error ?? `HTTP ${response.status}`);
      setPlugins(result.plugins ?? []);
      setError("");
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause));
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => { void refresh(); }, [refresh]);

  return <section className="mc-plugin-view">
    <header className="mc-plugin-view__header">
      <div>
        <span className="inspector-eyebrow">AGENT RUNTIME</span>
        <h1>插件</h1>
        <p>查看当前 Agent bundle 中插件的生命周期与热重载状态。</p>
      </div>
      <button className="btn-quiet" onClick={() => void refresh()} disabled={loading}>
        <LuRefreshCw size={14} className={loading ? "mc-plugin-view__spin" : undefined} />
        刷新
      </button>
    </header>
    {error && <p className="git-error">{error}</p>}
    {plugins === null && !error && <p className="muted-note">正在读取运行时插件…</p>}
    {plugins?.length === 0 && <p className="muted-note">当前 Agent 没有已加载插件。</p>}
    <div className="mc-plugin-view__list">
      {(plugins ?? []).map((plugin) => (
        <article className="mc-plugin-card" key={plugin.name}>
          <div className="mc-plugin-card__icon"><LuBlocks size={16} /></div>
          <div className="mc-plugin-card__body">
            <strong>{plugin.name}</strong>
            <span>版本 {plugin.version}</span>
          </div>
          <span className="mc-plugin-card__state" data-state={plugin.state}>
            <i />{stateLabels[plugin.state] ?? plugin.state}
          </span>
          {plugin.watched && <span className="mc-plugin-card__watch">HMR 监听中</span>}
          {!plugin.enabled && <span className="mc-plugin-card__disabled">已停用</span>}
        </article>
      ))}
    </div>
  </section>;
}
