import { useEffect, useState } from "react";
import { LuArrowLeft, LuBlocks } from "react-icons/lu";
import { pluginDetailRequestUrl } from "./pluginDetailRequest.js";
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

  const name = extension?.name ?? entry?.name ?? id ?? "插件";
  const stateLabel = extension?.state === "active"
    ? "运行中"
    : extension?.state === "failed"
      ? "启动失败"
      : "已停用";

  return <section className="mc-plugin-detail">
    {errorMessage && <p className="git-error">{errorMessage}</p>}
    {noticeMessage && <p className="mc-plugin-detail__notice" role="status">{noticeMessage}</p>}
    <button className="btn-quiet mc-plugin-detail__back" onClick={onBack}>
      <LuArrowLeft size={15} />返回插件
    </button>
    <header className="mc-plugin-detail__header">
      <div className="mc-plugin-detail__icon">
        {iconUrl ? <img src={iconUrl} alt="" /> : <LuBlocks size={21} />}
      </div>
      <div>
        <span className="inspector-eyebrow">VIBEHARNESS PLUGIN</span>
        <h1>{name}</h1>
        <p>{id} · v{extension?.version ?? entry?.version}</p>
      </div>
      {extension && <span className="mc-plugin-card__state" data-state={extension.state}>
        <i />{stateLabel}
      </span>}
    </header>

    {extension ? <>
      <section className="mc-plugin-detail__section">
        <h2>插件状态</h2>
        <p>来源：{extension.source === "builtin" ? "内置" : extension.source === "workspace" ? "工作区" : "用户"}</p>
        <p>注册工具：{extension.tools.length ? extension.tools.join("、") : "暂无"}</p>
        <p>前置钩子：{extension.hooks?.length ? extension.hooks.join("、") : "暂无"}</p>
        <p>斜杠命令：{extension.commands?.length
          ? extension.commands.map((command) => `/${command}`).join("、")
          : "暂无"}</p>
        {extension.error && <p className="mc-plugin-card__error">{extension.error}</p>}
      </section>
      <div className="mc-plugin-detail__actions">
        <label className="mc-plugin-toggle" title={extension.enabled ? "停用插件" : "启用插件"}>
          <input
            aria-label={`${extension.enabled ? "停用" : "启用"} ${extension.name}`}
            type="checkbox"
            checked={extension.enabled}
            disabled={busy}
            onChange={() => onToggle(extension)}
          />
          <span />
        </label>
        <span>{extension.enabled ? "已启用" : "已停用"}</span>
        {extension.managed && <button
          className="btn-quiet mc-plugin-remove"
          disabled={busy}
          onClick={() => onUninstall(extension)}
        >移除插件</button>}
      </div>
    </> : entry ? <>
      <section className="mc-plugin-detail__section">
        <h2>插件说明</h2>
        <p>{entry.description || "暂无说明。"}</p>
        <p>分类：{entry.category || "未分类"} · 来源：{entry.source}</p>
        {loading && <p>正在读取详细说明…</p>}
        {description && <div className="mc-plugin-detail__usage">{description}</div>}
        {error && <p className="git-error">{error}</p>}
      </section>
      <section className="mc-plugin-detail__compatibility">
        <strong>{entry.installable ? "可安装" : "尚未兼容 VibeHarness"}</strong>
        <p>{entry.installable
          ? "该插件已声明兼容的 VibeHarness 原生扩展接口。"
          : "该目录插件使用旧版单文件格式；适配 VibeHarness 的扩展清单与权限声明后才能启用。"}</p>
      </section>
      <button
        className="btn-quiet"
        disabled={!entry.installable || busy}
        onClick={() => onInstall?.(entry)}
      >
        {busy ? "正在安装…" : entry.installable ? "安装插件" : "暂不可安装"}
      </button>
    </> : <p className="mc-plugin-empty">插件已不在当前运行时中。</p>}
  </section>;
}
