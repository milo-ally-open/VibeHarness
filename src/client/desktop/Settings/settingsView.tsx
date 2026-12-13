import type { ReactNode } from "react";
import { useEffect, useState } from "react";
import {
  LuBookOpen,
  LuBoxes,
  LuCable,
  LuCheck,
  LuFolder,
  LuInfo,
  LuPalette,
  LuShieldCheck,
  LuSettings,
  LuSparkles,
} from "react-icons/lu";
import type { ApprovalRule } from "@vibeharness/agent";
import { LearningView } from "../Learning/module.js";
import { McpSettingsView } from "./Mcp/mcpSettingsView.js";
import { SkillsView } from "./Skills/module.js";
import { ProviderFallbackView } from "./ProviderFallback/module.js";

type Model = { id: string; provider: string; displayName: string };
type ProviderProfile = {
  id: string;
  name: string;
  baseUrl: string;
  reasoningEffort?: string;
  reasoningSummary?: "none" | "auto" | "concise" | "detailed";
  models: Array<{ id: string; displayName?: string; vision?: boolean }>;
  hasApiKey: boolean;
};

export type SettingsSection = "general" | "appearance" | "models" | "connections" | "approvals" | "learning" | "skills" | "about";
export type ThemePreference = "system" | "light" | "dark";

const sections = [
  ["general", LuSettings, "常规"],
  ["appearance", LuPalette, "外观"],
  ["models", LuBoxes, "模型"],
  ["connections", LuCable, "连接"],
  ["approvals", LuShieldCheck, "审批规则"],
  ["learning", LuSparkles, "学习"],
  ["skills", LuBookOpen, "Skills"],
  ["about", LuInfo, "关于"],
] as const;

type SettingsViewProps = {
  section: SettingsSection;
  onSection: (section: SettingsSection) => void;
  workspace: string;
  model: string;
  models: Model[];
  providers: ProviderProfile[];
  connected: boolean;
  openAIReasoningEffort: string;
  openAIReasoningSummary: "none" | "auto" | "concise" | "detailed";
  connecting: boolean;
  connectionError: string;
  modelError: string;
  theme: ThemePreference;
  onTheme: (theme: ThemePreference) => void;
  onModel: (model: string) => void;
  onConnect: () => void;
  onRefreshModels: () => void;
  onSaveOpenAIReasoning: (settings: {
    reasoningEffort: string;
    reasoningSummary: "none" | "auto" | "concise" | "detailed";
  }) => Promise<void>;
  onWorkspace: () => void;
  onSaveProvider: (input: {
    id?: string;
    name: string;
    baseUrl: string;
    apiKey?: string;
    reasoningEffort?: string;
    reasoningSummary?: "none" | "auto" | "concise" | "detailed";
    models: Array<{ id: string; displayName?: string; vision?: boolean }>;
  }) => Promise<void>;
  onDeleteProvider: (id: string) => Promise<void>;
  onDiscoverProviderModels: (
    baseUrl: string,
    apiKey: string,
  ) => Promise<{ models: Array<{ id: string; displayName?: string }> }>;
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
    {section === "models" && <ModelSettings {...props} />}
    {section === "connections" && <ConnectionSettings {...props} />}
    {section === "approvals" && <ApprovalSettings {...props} />}
    {section === "learning" && <LearningView sessionId={props.sessionId} />}
    {section === "skills" && <SkillsView />}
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
        <select value={props.model} onChange={(event) => props.onModel(event.target.value)}>
          {props.models.length === 0 && <option value="" disabled>无可用模型</option>}
          {props.models.map((model) => <option key={model.id} value={model.id}>{model.displayName}</option>)}
        </select>
      </div>
    </SettingSection>
    <McpSettingsView />
  </div>;
}

function AppearanceSettings(props: SettingsViewProps) {
  const choices: Array<[ThemePreference, string]> = [
    ["system", "跟随系统"],
    ["light", "浅色"],
    ["dark", "深色"],
  ];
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
  </div>;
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
      title="模型"
      description="管理当前运行时已接入的模型，并选择默认模型。"
    >
      <div className="mc-settings__toolbar">
        <strong>已配置 {props.models.length} 个模型</strong>
        <button className="mc-settings__button" onClick={() => setEditing(null)}>
          添加 Responses Provider
        </button>
      </div>
      {props.providers.map((provider) => (
        <section className="mc-settings__provider" key={provider.id}>
          <div className="mc-settings__provider-head">
            <div>
              <h3>{provider.name}</h3>
              <span>{provider.baseUrl}</span>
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
      title="模型故障切换"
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
  const [apiKey, setApiKey] = useState("");
  const [reasoningEffort, setReasoningEffort] = useState(profile?.reasoningEffort ?? "");
  const [reasoningSummary, setReasoningSummary] = useState(
    profile?.reasoningSummary ?? "none",
  );
  const [modelIds, setModelIds] = useState(profile?.models.map((model) => model.id).join("\n") ?? "");
  const [visionModelIds, setVisionModelIds] = useState(
    profile?.models.filter((model) => model.vision).map((model) => model.id).join("\n") ?? "",
  );
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  async function discover() {
    setBusy(true);
    setError("");
    try {
      const result = await onDiscover(baseUrl, apiKey);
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
        ...(apiKey ? { apiKey } : {}),
        ...(reasoningEffort ? { reasoningEffort } : {}),
        reasoningSummary,
        models: models.map((id) => ({
          ...existingModels.get(id),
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
    <header><h3>{profile ? "编辑 Provider" : "添加 Responses Provider"}</h3></header>
    <label>名称<input value={name} onChange={(event) => setName(event.target.value)} placeholder="例如：本地模型服务" /></label>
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
      <select
        value={reasoningSummary}
        onChange={(event) => setReasoningSummary(
          event.target.value as "none" | "auto" | "concise" | "detailed",
        )}
      >
        <option value="none">关闭（默认）</option>
        <option value="auto">自动</option>
        <option value="concise">简洁</option>
        <option value="detailed">详细</option>
      </select>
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

function ConnectionSettings(props: SettingsViewProps) {
  const openAIModels = props.models.filter((model) => model.provider === "openai");
  const [reasoningEffort, setReasoningEffort] = useState(props.openAIReasoningEffort);
  const [reasoningSummary, setReasoningSummary] = useState(props.openAIReasoningSummary);
  const [savingReasoning, setSavingReasoning] = useState(false);
  const [reasoningError, setReasoningError] = useState("");

  useEffect(() => {
    setReasoningEffort(props.openAIReasoningEffort);
    setReasoningSummary(props.openAIReasoningSummary);
  }, [props.openAIReasoningEffort, props.openAIReasoningSummary]);

  async function saveReasoning() {
    setSavingReasoning(true);
    setReasoningError("");
    try {
      await props.onSaveOpenAIReasoning({ reasoningEffort, reasoningSummary });
    } catch (error) {
      setReasoningError(error instanceof Error ? error.message : String(error));
    } finally {
      setSavingReasoning(false);
    }
  }

  return <div className="mc-settings__inner">
    <SettingSection title="连接" description="配置 VibeHarness 可以访问的模型账户。">
      <div className="mc-settings__row">
        <div>
          <strong>OpenAI Codex 订阅</strong>
          <span>{props.connected ? "已连接，可在模型列表中选择 Codex 模型。" : "使用 ChatGPT 账户授权，不需要单独的 API Key。"}</span>
        </div>
        <button className="mc-settings__button" disabled={props.connecting} onClick={props.onConnect}>
          {props.connecting ? "正在连接…" : props.connected ? "重新连接" : "连接账户"}
        </button>
      </div>
      {props.connectionError && <p className="checkpoint-error">OpenAI 连接失败：{props.connectionError}</p>}
      <div className="mc-settings__row">
        <div>
          <strong>OpenAI 可选模型</strong>
          <span>{props.connected
            ? `当前账户返回 ${openAIModels.length} 个可选模型。`
            : "连接账户后从 OpenAI 获取当前账户可用模型。"}</span>
        </div>
        <div className="mc-settings__actions">
          <button
            className="mc-settings__button"
            disabled={!props.connected || props.connecting}
            onClick={props.onRefreshModels}
          >
            刷新模型
          </button>
          <button className="mc-settings__button" onClick={() => props.onSection("models")}>
            管理模型
          </button>
        </div>
      </div>
      {props.modelError && <p className="checkpoint-error">读取 OpenAI 模型失败：{props.modelError}</p>}
      {props.connected && <div className="mc-settings__row">
        <div>
          <strong>Codex 推理流</strong>
          <span>推理摘要会以流式事件送入对话；摘要可能增加输出 token。</span>
        </div>
        <div className="mc-settings__actions">
          <select
            aria-label="Codex 推理强度"
            value={reasoningEffort}
            disabled={savingReasoning}
            onChange={(event) => setReasoningEffort(event.target.value)}
          >
            <option value="">服务商默认</option>
            <option value="low">低</option>
            <option value="medium">中</option>
            <option value="high">高</option>
            <option value="xhigh">极高</option>
          </select>
          <select
            aria-label="Codex 推理摘要"
            value={reasoningSummary}
            disabled={savingReasoning}
            onChange={(event) => setReasoningSummary(
              event.target.value as "none" | "auto" | "concise" | "detailed",
            )}
          >
            <option value="none">关闭摘要</option>
            <option value="auto">自动摘要</option>
            <option value="concise">简洁摘要</option>
            <option value="detailed">详细摘要</option>
          </select>
          <button
            className="mc-settings__button"
            disabled={savingReasoning}
            onClick={() => void saveReasoning()}
          >{savingReasoning ? "保存中…" : "保存"}</button>
        </div>
      </div>}
      {reasoningError && <p className="checkpoint-error">保存 Codex 推理设置失败：{reasoningError}</p>}
      <div className="mc-settings__row">
        <div>
          <strong>DeepSeek</strong>
          <span>通过宿主环境中的 DEEPSEEK_API_KEY 接入。</span>
        </div>
        <span className="mc-settings__status">
          {props.models.some((item) => item.provider === "deepseek")
            ? "已配置"
            : "未配置"}
        </span>
      </div>
    </SettingSection>
  </div>;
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
