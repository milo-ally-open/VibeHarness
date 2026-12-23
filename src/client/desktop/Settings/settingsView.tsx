import type { CSSProperties, ReactNode } from "react";
import { useEffect, useState } from "react";
import {
  LuBookOpen,
  LuBoxes,
  LuCheck,
  LuFolder,
  LuInfo,
  LuPalette,
  LuShieldCheck,
  LuSettings,
  LuSparkles,
  LuWrench,
  LuX,
} from "react-icons/lu";
import type { ApprovalRule } from "@vibeharness/agent";
import type { WallpaperKind, WallpaperSettings } from "../Background/wallpaper.js";
import "../Background/wallpaperSettings.css";
import { LearningView } from "../Learning/module.js";
import { McpSettingsView } from "./Mcp/mcpSettingsView.js";
import { SkillsView } from "./Skills/module.js";
import { ProviderFallbackView } from "./ProviderFallback/module.js";
import { CustomSelect } from "./customSelect.js";
import {
  ConnectionSettings,
  type BuiltInProviderController,
} from "./Connections/module.js";

type Model = { id: string; provider: string; displayName: string; reasoningEfforts?: Array<{ value: string; label?: string }>; recommendedReasoningEffort?: string };
type ProviderModel = { id: string; displayName?: string; vision?: boolean; reasoningEfforts?: Array<{ value: string; label?: string }>; recommendedReasoningEffort?: string };
type ProviderProfile = {
  id: string;
  name: string;
  baseUrl: string;
  apiFormat: "openai-responses" | "anthropic-messages";
  reasoningEffort?: string;
  reasoningSummary?: "none" | "auto" | "concise" | "detailed";
  models: ProviderModel[];
  hasApiKey: boolean;
};

export type SettingsSection = "general" | "appearance" | "models" | "approvals" | "learning" | "skills" | "tools" | "about";
export type ThemePreference = "system" | "light" | "dark";

const sections = [
  ["general", LuSettings, "常规"],
  ["appearance", LuPalette, "外观"],
  ["models", LuBoxes, "模型"],
  ["approvals", LuShieldCheck, "审批规则"],
  ["learning", LuSparkles, "学习"],
  ["skills", LuBookOpen, "Skills"],
  ["tools", LuWrench, "工具"],
  ["about", LuInfo, "关于"],
] as const;

type SettingsViewProps = {
  section: SettingsSection;
  onSection: (section: SettingsSection) => void;
  workspace: string;
  model: string;
  models: Model[];
  providers: ProviderProfile[];
  modelError: string;
  openAIController: BuiltInProviderController;
  googleController: BuiltInProviderController;
  anthropicController: BuiltInProviderController;
  deepSeekController: BuiltInProviderController;
  theme: ThemePreference;
  onTheme: (theme: ThemePreference) => void;
  wallpaper: WallpaperSettings | null;
  onWallpaperChange: (patch: Partial<WallpaperSettings>) => void;
  onImportWallpaper: (kind: WallpaperKind) => void;
  onRemoveWallpaper: (fileName: string) => void;
  onModel: (model: string) => void;
  onRefreshModels: () => void;
  onWorkspace: () => void;
  onSaveProvider: (input: {
    id?: string;
    name: string;
    baseUrl: string;
    apiFormat: "openai-responses" | "anthropic-messages";
    apiKey?: string;
    reasoningEffort?: string;
    reasoningSummary?: "none" | "auto" | "concise" | "detailed";
    models: ProviderModel[];
  }) => Promise<void>;
  onDeleteProvider: (id: string) => Promise<void>;
  onDiscoverProviderModels: (
    baseUrl: string,
    apiKey: string,
    apiFormat: "openai-responses" | "anthropic-messages",
  ) => Promise<{ models: ProviderModel[] }>;
  approvalRules: readonly ApprovalRule[];
  approvalRulesLoading: boolean;
  approvalRulesError: string;
  onRemoveApprovalRule: (id: string) => Promise<void>;
  onClearApprovalRules: () => Promise<void>;
  sessionId?: string;
};

export function SettingsNavigation({
  section,
  onSection,
}: Pick<SettingsViewProps, "section" | "onSection">) {
  return <nav className="mc-panel mc-panel--conversations mc-settings__nav" aria-label="设置分区">
    <h1 className="mc-settings__heading">设置</h1>
    <ul className="mc-settings__navlist">
      {sections.map(([id, Icon, label]) => <li key={id}>
        <button
          type="button"
          className="mc-settings__navitem"
          data-active={section === id}
          aria-current={section === id ? "page" : undefined}
          onClick={() => onSection(id)}
        >
          <Icon size={15} />
          {label}
        </button>
      </li>)}
    </ul>
  </nav>;
}

export function SettingsContent(props: SettingsViewProps) {
  const { section } = props;
  return <div className="mc-settings__body">
    {section === "general" && <GeneralSettings {...props} />}
    {section === "appearance" && <AppearanceSettings {...props} />}
    {section === "models" && <>
      <ModelSettings {...props} />
      <ConnectionSettings {...props} />
    </>}
    {section === "approvals" && <ApprovalSettings {...props} />}
    {section === "learning" && <LearningView sessionId={props.sessionId} />}
    {section === "skills" && <SkillsView />}
    {section === "tools" && <div className="mc-settings__inner"><McpSettingsView /></div>}
    {section === "about" && <AboutSettings />}
  </div>;
}

function ApprovalSettings(props: SettingsViewProps) {
  return <div className="mc-settings__inner">
    <SettingSection
      title="工作区审批规则"
      description="仅对当前工作区生效。危险命令始终要求单次人工批准。"
    >
      {props.approvalRulesError && <p className="git-error">{props.approvalRulesError}</p>}
      {props.approvalRulesLoading ? <p className="muted-note">正在读取审批规则…</p>
        : props.approvalRules.length === 0
          ? <p className="muted-note">当前工作区没有已记住的审批规则。</p>
          : <ul className="mc-approval-rules">
              {props.approvalRules.map((rule) => <li key={rule.id}>
                <div>
                  <strong>{rule.tool}</strong>
                  <span>{rule.match.kind === "command-prefix" ? "命令前缀" : "精确命令"}：{rule.match.value}</span>
                </div>
                <button
                  type="button"
                  className="btn-quiet"
                  onClick={() => void props.onRemoveApprovalRule(rule.id)}
                >撤销</button>
              </li>)}
            </ul>}
      {props.approvalRules.length > 0 && <button
        type="button"
        className="btn-quiet"
        onClick={() => void props.onClearApprovalRules()}
      >清除本工作区全部规则</button>}
    </SettingSection>
  </div>;
}

function SettingSection({
  title,
  description,
  children,
}: {
  title: string;
  description?: string;
  children: ReactNode;
}) {
  return <section className="mc-settings__section">
    <header>
      <h2>{title}</h2>
      {description && <p>{description}</p>}
    </header>
    <div className="mc-settings__card">{children}</div>
  </section>;
}

function GeneralSettings(props: SettingsViewProps) {
  return <div className="mc-settings__inner">
    <SettingSection title="常规" description="配置当前工作区和新对话默认使用的模型。">
      <div className="mc-settings__row">
        <div><strong>工作区</strong><span>{props.workspace || "尚未选择工作区"}</span></div>
        <button className="mc-settings__button" onClick={props.onWorkspace}>
          <LuFolder size={14} />选择工作区
        </button>
      </div>
      <div className="mc-settings__row">
        <div><strong>默认模型</strong><span>新对话将使用此模型。</span></div>
        <CustomSelect
          ariaLabel="默认模型"
          value={props.model}
          placeholder="无可用模型"
          disabled={props.models.length === 0}
          options={props.models.map((model) => ({ value: model.id, label: model.displayName }))}
          onChange={props.onModel}
        />
      </div>
    </SettingSection>
  </div>;
}

function AppearanceSettings(props: SettingsViewProps) {
  const choices: Array<[ThemePreference, string]> = [
    ["system", "跟随系统"],
    ["light", "浅色"],
    ["dark", "深色"],
  ];
  const activeWallpaper = props.wallpaper?.items.find((item) =>
    item.fileName === props.wallpaper?.active);
  const carouselPoolSize = activeWallpaper
    ? props.wallpaper?.items.filter((item) => item.kind === activeWallpaper.kind).length ?? 0
    : 0;
  return <div className="mc-settings__inner">
    <SettingSection
      title="主题"
      description="选择 VibeHarness 的界面明暗模式。"
    >
      <div className="mc-settings__choice-row" aria-label="界面主题">
        {choices.map(([value, label]) => (
          <button
            key={value}
            className="mc-settings__choice"
            data-selected={props.theme === value}
            aria-pressed={props.theme === value}
            onClick={() => props.onTheme(value)}
          >
            <span>{label}</span>
            {props.theme === value && <LuCheck size={15} />}
          </button>
        ))}
      </div>
    </SettingSection>
    <SettingSection
      title="背景"
      description="导入图片或视频作为主界面背景，并调整面板透明度。"
    >
      <div className="mc-wallpaper__toolbar">
        <button className="mc-settings__button" onClick={() => props.onImportWallpaper("image")}>
          导入图片
        </button>
        <button className="mc-settings__button" onClick={() => props.onImportWallpaper("video")}>
          导入视频
        </button>
        {props.wallpaper && <button
          className="mc-settings__button"
          aria-pressed={props.wallpaper.enabled}
          onClick={() => props.onWallpaperChange({ enabled: !props.wallpaper?.enabled })}
        >
          {props.wallpaper.enabled ? "关闭背景" : "启用背景"}
        </button>}
      </div>
      {props.wallpaper ? <>
        <div className="mc-wallpaper__grid">
          {props.wallpaper.items.map((item) => (
            <div
              className="mc-wallpaper__item"
              data-active={props.wallpaper?.active === item.fileName}
              key={item.fileName}
            >
              <button
                className="mc-wallpaper__select"
                onClick={() => props.onWallpaperChange({ active: item.fileName })}
                title={item.fileName}
              >
                {item.kind === "image"
                  ? <img src={`vibe-media://wallpaper/${encodeURIComponent(item.fileName)}`} alt="" />
                  : <video
                    src={`vibe-media://wallpaper/${encodeURIComponent(item.fileName)}#t=0.1`}
                    muted
                    preload="metadata"
                  />}
                <span>{item.kind === "image" ? "图片" : "视频"}</span>
              </button>
              <button
                className="mc-wallpaper__remove"
                aria-label={`删除背景 ${item.fileName}`}
                title="删除背景"
                onClick={() => props.onRemoveWallpaper(item.fileName)}
              >
                <LuX size={13} />
              </button>
            </div>
          ))}
        </div>
        <div className="mc-wallpaper__controls">
          <label>
            <span>背景透明度</span>
            <input
              type="range"
              min="0.05"
              max="1"
              step="0.05"
              value={props.wallpaper.opacity}
              style={rangeStyle(props.wallpaper.opacity, 0.05, 1)}
              onChange={(event) => props.onWallpaperChange({ opacity: Number(event.target.value) })}
            />
          </label>
          <label>
            <span>背景亮度</span>
            <input
              type="range"
              min="0.2"
              max="2"
              step="0.05"
              value={props.wallpaper.brightness}
              style={rangeStyle(props.wallpaper.brightness, 0.2, 2)}
              onChange={(event) => props.onWallpaperChange({ brightness: Number(event.target.value) })}
            />
          </label>
          <label>
            <span>背景模糊</span>
            <input
              type="range"
              min="0"
              max="40"
              step="1"
              value={props.wallpaper.blur}
              style={rangeStyle(props.wallpaper.blur, 0, 40)}
              onChange={(event) => props.onWallpaperChange({ blur: Number(event.target.value) })}
            />
          </label>
          <label>
            <span>面板不透明度</span>
            <input
              type="range"
              min="0.2"
              max="1"
              step="0.05"
              value={props.wallpaper.uiOpacity}
              style={rangeStyle(props.wallpaper.uiOpacity, 0.2, 1)}
              onChange={(event) => props.onWallpaperChange({ uiOpacity: Number(event.target.value) })}
            />
          </label>
          <label className="mc-wallpaper__toggle">
            <span>自动轮播</span>
            <input
              type="checkbox"
              checked={props.wallpaper.carousel.enabled}
              onChange={(event) => props.onWallpaperChange({
                carousel: { ...props.wallpaper!.carousel, enabled: event.target.checked },
              })}
              disabled={carouselPoolSize < 2}
            />
          </label>
          {props.wallpaper.carousel.enabled && <label>
            <span>轮播间隔（秒）</span>
            <input
              type="number"
              min="5"
              max="3600"
              step="5"
              value={props.wallpaper.carousel.intervalSec}
              onChange={(event) => props.onWallpaperChange({
                carousel: {
                  ...props.wallpaper!.carousel,
                  intervalSec: Math.max(5, Number(event.target.value) || 5),
                },
              })}
            />
          </label>}
          {activeWallpaper?.kind === "video"
            && <label className="mc-wallpaper__toggle">
              <span>视频声音</span>
              <input
                type="checkbox"
                checked={props.wallpaper.videoSound}
                onChange={(event) => props.onWallpaperChange({ videoSound: event.target.checked })}
              />
            </label>}
        </div>
      </> : <p className="mc-wallpaper__empty">尚未导入背景。选择图片或视频后即可预览。</p>}
    </SettingSection>
  </div>;
}

function rangeStyle(value: number, min: number, max: number): CSSProperties {
  const progress = max > min ? ((value - min) / (max - min)) * 100 : 0;
  return { "--range-progress": `${Math.max(0, Math.min(100, progress))}%` } as CSSProperties;
}

function ModelSettings(props: SettingsViewProps) {
  const [editing, setEditing] = useState<ProviderProfile | null | undefined>();
  const providers = new Map<string, Model[]>();
  for (const model of props.models) {
    const group = providers.get(model.provider) ?? [];
    group.push(model);
    providers.set(model.provider, group);
  }

  return <div className="mc-settings__inner">
    <SettingSection
      title="模型目录"
      description="管理供应商、可用模型和新对话默认使用的模型。"
    >
      <div className="mc-settings__toolbar">
        <strong>已配置 {props.models.length} 个模型</strong>
        <button className="mc-settings__button" onClick={() => setEditing(null)}>
          添加供应商
        </button>
      </div>
      {props.providers.map((provider) => (
        <section className="mc-settings__provider" key={provider.id}>
          <div className="mc-settings__provider-head">
            <div>
              <h3>{provider.name}</h3>
              <span>{provider.apiFormat === "anthropic-messages" ? "Anthropic Messages" : "OpenAI Responses"} · {provider.baseUrl}</span>
            </div>
            <div className="mc-settings__provider-actions">
              <button className="mc-settings__button" onClick={() => setEditing(provider)}>
                编辑
              </button>
              <button
                className="mc-settings__button mc-settings__button--danger"
                onClick={() => void props.onDeleteProvider(provider.id)}
              >删除</button>
            </div>
          </div>
          <p>{provider.models.length} 个模型 · API Key {provider.hasApiKey ? "已保存" : "未设置"}</p>
        </section>
      ))}
      {editing !== undefined && <ProviderEditor
        key={editing?.id ?? "new-provider"}
        profile={editing}
        onCancel={() => setEditing(undefined)}
        onSave={props.onSaveProvider}
        onDiscover={props.onDiscoverProviderModels}
      />}
      {props.models.length === 0
        ? <p className="mc-settings__empty">当前没有可用模型。请配置模型服务后重试。</p>
        : [...providers].map(([provider, models]) => (
          <section className="mc-settings__provider" key={provider}>
            <h3>{provider}</h3>
            {models.map((model) => (
              <button
                key={model.id}
                className="mc-settings__model"
                data-active={props.model === model.id}
                aria-pressed={props.model === model.id}
                onClick={() => props.onModel(model.id)}
              >
                <span>{model.displayName}</span>
                {props.model === model.id && (
                  <span className="mc-settings__active">当前</span>
                )}
              </button>
            ))}
          </section>
        ))}
    </SettingSection>
    <SettingSection
      title="备用模型"
      description="开启后，临时供应商故障时可自动尝试兼容模型。每回合最多切换两次，超过 45 秒停止尝试。"
    >
      <ProviderFallbackView />
    </SettingSection>
  </div>;
}

function ProviderEditor({
  profile,
  onCancel,
  onSave,
  onDiscover,
}: {
  profile: ProviderProfile | null;
  onCancel: () => void;
  onSave: SettingsViewProps["onSaveProvider"];
  onDiscover: SettingsViewProps["onDiscoverProviderModels"];
}) {
  const [name, setName] = useState(profile?.name ?? "");
  const [baseUrl, setBaseUrl] = useState(profile?.baseUrl ?? "");
  const [apiFormat, setApiFormat] = useState<"openai-responses" | "anthropic-messages">(profile?.apiFormat ?? "openai-responses");
  const [apiKey, setApiKey] = useState("");
  const [reasoningEffort, setReasoningEffort] = useState(profile?.reasoningEffort ?? "");
  const [reasoningSummary, setReasoningSummary] = useState(
    profile?.reasoningSummary ?? "none",
  );
  const [modelIds, setModelIds] = useState(profile?.models.map((model) => model.id).join("\n") ?? "");
  const [visionModelIds, setVisionModelIds] = useState(
    profile?.models.filter((model) => model.vision).map((model) => model.id).join("\n") ?? "",
  );
  const [discoveredModels, setDiscoveredModels] = useState(new Map<string, ProviderModel>());
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  async function discover() {
    setBusy(true);
    setError("");
    try {
      const result = await onDiscover(baseUrl, apiKey, apiFormat);
      setDiscoveredModels(new Map(result.models.map((model) => [model.id, model])));
      setModelIds(result.models.map((model) => model.id).join("\n"));
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause));
    } finally {
      setBusy(false);
    }
  }

  async function save() {
    setBusy(true);
    setError("");
    try {
      const models = modelIds.split(/[\n,]/).map((id) => id.trim()).filter(Boolean);
      const existingModels = new Map(profile?.models.map((model) => [model.id, model]));
      const visionModels = new Set(
        visionModelIds.split(/[\n,]/).map((id) => id.trim()).filter(Boolean),
      );
      await onSave({
        ...(profile ? { id: profile.id } : {}),
        name,
        baseUrl,
        apiFormat,
        ...(apiKey ? { apiKey } : {}),
        ...(reasoningEffort ? { reasoningEffort } : {}),
        reasoningSummary,
        models: models.map((id) => ({
          ...existingModels.get(id),
          ...discoveredModels.get(id),
          id,
          vision: visionModels.has(id),
        })),
      });
      onCancel();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause));
    } finally {
      setBusy(false);
    }
  }

  return <section className="mc-provider-editor">
    <header><h3>{profile ? "编辑供应商" : "添加模型供应商"}</h3><p>选择 API 协议，填写端点和密钥，再添加或自动发现模型。</p></header>
    <label>名称<input value={name} onChange={(event) => setName(event.target.value)} placeholder="例如：本地模型服务" /></label>
    <label>API 格式<CustomSelect
      ariaLabel="API 格式"
      value={apiFormat}
      options={[
        { value: "openai-responses", label: "OpenAI Responses API" },
        { value: "anthropic-messages", label: "Anthropic Messages API" },
      ]}
      onChange={(value) => setApiFormat(value as typeof apiFormat)}
    /></label>
    <label>API Base URL<input value={baseUrl} onChange={(event) => setBaseUrl(event.target.value)} placeholder="https://api.example.com/v1" /></label>
    <label>API Key<input type="password" autoComplete="new-password" value={apiKey} onChange={(event) => setApiKey(event.target.value)} placeholder={profile?.hasApiKey ? "留空以保留已保存的 Key" : "API Key（可选）"} /></label>
    <label>模型 ID<textarea rows={4} value={modelIds} onChange={(event) => setModelIds(event.target.value)} placeholder="每行一个模型 ID，也可自动发现" /></label>
    <label>支持图片输入的模型 ID<textarea
      rows={3}
      value={visionModelIds}
      onChange={(event) => setVisionModelIds(event.target.value)}
      placeholder="每行一个支持视觉输入的模型 ID"
    /></label>
    <label>Responses 推理强度（留空使用服务商默认）
      <input
        value={reasoningEffort}
        onChange={(event) => setReasoningEffort(event.target.value)}
        placeholder="例如：low、medium、high"
      />
    </label>
    <label>推理摘要（需要配置推理强度才会请求）
      <CustomSelect
        ariaLabel="推理摘要"
        value={reasoningSummary}
        options={[
          { value: "none", label: "关闭（默认）" },
          { value: "auto", label: "自动" },
          { value: "concise", label: "简洁" },
          { value: "detailed", label: "详细" },
        ]}
        onChange={(value) => setReasoningSummary(
          value as "none" | "auto" | "concise" | "detailed",
        )}
      />
    </label>
    {error && <p className="mc-provider-editor__error">{error}</p>}
    <div className="mc-provider-editor__actions">
      <button className="mc-settings__button" disabled={busy || !baseUrl} onClick={() => void discover()}>
        {busy ? "处理中…" : "发现模型"}
      </button>
      <span />
      <button className="mc-settings__button" disabled={busy} onClick={onCancel}>取消</button>
      <button className="mc-settings__button mc-settings__button--primary" disabled={busy || !name || !baseUrl || !modelIds.trim()} onClick={() => void save()}>
        保存 Provider
      </button>
    </div>
  </section>;
}

function AboutSettings() {
  return <div className="mc-settings__inner">
    <SettingSection title="关于 VibeHarness" description="面向可编程 Agent Runtime 的桌面工作台。">
      <div className="mc-settings__row">
        <div>
          <strong>运行环境</strong>
          <span>桌面应用使用 Electron；也可以在浏览器中连接本地服务。</span>
        </div>
      </div>
      <div className="mc-settings__row">
        <div>
          <strong>Agent 内核</strong>
          <span>由 VibeHarness kernel 契约和当前工作区 Runtime 组合运行。</span>
        </div>
      </div>
    </SettingSection>
  </div>;
}
