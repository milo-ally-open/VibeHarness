import { useEffect, useState, type ReactNode } from "react";
import { LuChevronDown, LuPlus } from "react-icons/lu";
import "./connections.css";

type Model = {
  id: string;
  provider: string;
  displayName: string;
};

export type BuiltInAccountProfile = {
  connected: boolean;
  authMode: "oauth" | "api_key" | "env" | "none";
  hasApiKey: boolean;
  supportsOAuth?: boolean;
  email?: string;
  reasoningEffort?: string;
  reasoningSummary?: "none" | "auto" | "concise" | "detailed";
};

export type BuiltInProviderController = {
  profile: BuiltInAccountProfile;
  connecting: boolean;
  error: string;
  onSignIn?: () => Promise<void>;
  onSignOut?: () => Promise<void>;
  onSaveApiKey: (apiKey: string) => Promise<void>;
  onClearApiKey: () => Promise<void>;
  onSaveReasoning: (settings: {
    reasoningEffort: string;
    reasoningSummary?: "none" | "auto" | "concise" | "detailed";
  }) => Promise<void>;
};

type ProviderProfile = {
  id: string;
  name: string;
  baseUrl: string;
  apiFormat: "openai-responses" | "anthropic-messages";
  models: Array<{ id: string; displayName?: string; vision?: boolean; reasoningEfforts?: Array<{ value: string; label?: string }>; recommendedReasoningEffort?: string }>;
  hasApiKey: boolean;
};

type ConnectionSettingsProps = {
  models: Model[];
  providers: ProviderProfile[];
  modelError: string;
  openAIController: BuiltInProviderController;
  googleController: BuiltInProviderController;
  anthropicController: BuiltInProviderController;
  deepSeekController: BuiltInProviderController;
  onSection: (section: "models") => void;
  onRefreshModels: () => void;
  onSaveProvider: (input: {
    id?: string;
    name: string;
    baseUrl: string;
    apiFormat: "openai-responses" | "anthropic-messages";
    apiKey?: string;
    models: Array<{ id: string; displayName?: string; vision?: boolean }>;
  }) => Promise<void>;
  onDeleteProvider: (id: string) => Promise<void>;
};

function ProviderAccordion({
  id,
  name,
  summary,
  status,
  defaultOpen = false,
  children,
}: {
  id: string;
  name: string;
  summary: string;
  status: string;
  defaultOpen?: boolean;
  children: ReactNode;
}) {
  const [open, setOpen] = useState(defaultOpen);

  return <section className="mc-connection-provider" data-open={open}>
    <button
      className="mc-connection-provider__trigger"
      type="button"
      aria-expanded={open}
      aria-controls={`${id}-content`}
      onClick={() => setOpen((current) => !current)}
    >
      <span className="mc-connection-provider__heading">
        <strong>{name}</strong>
        <span>{summary}</span>
      </span>
      <span className="mc-connection-provider__status">{status}</span>
      <LuChevronDown
        className="mc-connection-provider__chevron"
        size={17}
        aria-hidden="true"
      />
    </button>
    <div
      className="mc-connection-provider__body"
      id={`${id}-content`}
      aria-hidden={!open}
      inert={!open}
    >
      <div className="mc-connection-provider__body-inner">{children}</div>
    </div>
  </section>;
}

function BuiltInProviderAccordion({
  id,
  name,
  summary,
  oauthTitle,
  oauthConnectedDesc,
  oauthDisconnectedDesc,
  apiKeyPlaceholder,
  envVarName,
  controller,
  models,
  effortOptions,
  supportsReasoningSummary = false,
  defaultOpen = false,
  onRefreshModels,
  onManageModels,
}: {
  id: string;
  name: string;
  summary: string;
  oauthTitle?: string;
  oauthConnectedDesc?: string;
  oauthDisconnectedDesc?: string;
  apiKeyPlaceholder: string;
  envVarName: string;
  controller: BuiltInProviderController;
  models: Model[];
  effortOptions: ReadonlyArray<readonly [string, string]>;
  supportsReasoningSummary?: boolean;
  defaultOpen?: boolean;
  onRefreshModels: () => void;
  onManageModels: () => void;
}) {
  const { profile, connecting, error } = controller;
  const [apiKeyDraft, setApiKeyDraft] = useState("");
  const [reasoningDraft, setReasoningDraft] = useState(profile.reasoningEffort ?? "");
  const [summaryDraft, setSummaryDraft] = useState<"none" | "auto" | "concise" | "detailed">(
    profile.reasoningSummary ?? "none",
  );
  const [busy, setBusy] = useState(false);
  const [localError, setLocalError] = useState("");

  useEffect(() => {
    setReasoningDraft(profile.reasoningEffort ?? "");
    if (profile.reasoningSummary) setSummaryDraft(profile.reasoningSummary);
  }, [profile.reasoningEffort, profile.reasoningSummary]);

  const statusLabel = profile.authMode === "oauth"
    ? "已通过 OAuth 连接"
    : profile.authMode === "api_key"
      ? "API Key 已配置"
      : profile.authMode === "env"
        ? "环境变量已配置"
        : "未连接";

  const hasOAuth = Boolean(controller.onSignIn);

  async function runAction(action: () => Promise<void>) {
    setBusy(true);
    setLocalError("");
    try {
      await action();
    } catch (cause) {
      setLocalError(cause instanceof Error ? cause.message : String(cause));
    } finally {
      setBusy(false);
    }
  }

  return <ProviderAccordion
    id={id}
    name={name}
    summary={summary}
    status={statusLabel}
    defaultOpen={defaultOpen}
  >
    {hasOAuth && <div className="mc-settings__row">
      <div>
        <strong>{oauthTitle ?? `${name} OAuth 账户`}</strong>
        <span>{profile.authMode === "oauth"
          ? `${oauthConnectedDesc ?? `已通过 ${name} OAuth 授权`}${profile.email ? `（${profile.email}）` : ""}`
          : oauthDisconnectedDesc ?? `通过 ${name} 账户 OAuth 授权，无需手动填写 API Key。`}</span>
      </div>
      <div className="mc-settings__actions">
        <button
          className="mc-settings__button"
          disabled={connecting || busy}
          onClick={() => void runAction(controller.onSignIn!)}
        >
          {connecting ? "正在连接…" : profile.authMode === "oauth" ? "重新登录" : "OAuth 登录"}
        </button>
        {profile.authMode === "oauth" && controller.onSignOut && <button
          className="mc-settings__button"
          disabled={connecting || busy}
          onClick={() => void runAction(controller.onSignOut!)}
        >
          断开
        </button>}
      </div>
    </div>}

    <div className="mc-settings__row">
      <div>
        <strong>API Key</strong>
        <span>{profile.hasApiKey
          ? `已配置 API Key（也支持环境变量 ${envVarName}）。`
          : `填写官方 API Key 加密保存，或在宿主环境配置 ${envVarName}。`}</span>
      </div>
      <div className="mc-connection-apikey">
        <input
          type="password"
          autoComplete="new-password"
          aria-label={`${name} API Key`}
          placeholder={profile.hasApiKey ? "输入新 Key 以更新" : apiKeyPlaceholder}
          value={apiKeyDraft}
          disabled={busy}
          onChange={(event) => setApiKeyDraft(event.target.value)}
        />
        <button
          className="mc-settings__button"
          disabled={busy || !apiKeyDraft.trim()}
          onClick={() => void runAction(async () => {
            await controller.onSaveApiKey(apiKeyDraft);
            setApiKeyDraft("");
          })}
        >
          保存 Key
        </button>
        {profile.authMode === "api_key" && <button
          className="mc-settings__button"
          disabled={busy}
          onClick={() => void runAction(controller.onClearApiKey)}
        >
          清除
        </button>}
      </div>
    </div>

    <div className="mc-settings__row">
      <div>
        <strong>可用模型</strong>
        <span>{profile.connected
          ? `当前已加载 ${models.length} 个 ${name} 模型。`
          : hasOAuth
            ? `完成 OAuth 登录或保存 API Key 后自动加载模型。`
            : `保存 API Key 或配置环境变量 ${envVarName} 后自动加载模型。`}</span>
      </div>
      <div className="mc-settings__actions">
        <button
          className="mc-settings__button"
          disabled={!profile.connected || connecting || busy}
          onClick={onRefreshModels}
        >
          刷新模型
        </button>
        <button
          className="mc-settings__button"
          onClick={onManageModels}
        >
          管理模型
        </button>
      </div>
    </div>

    {profile.connected && <div className="mc-settings__row">
      <div>
        <strong>推理选项</strong>
        <span>未单独覆盖模型档位时，作为 {name} 系列的默认推理设置。</span>
      </div>
      <div className="mc-settings__actions mc-connection-reasoning">
        <select
          aria-label={`${name} 默认推理强度`}
          value={reasoningDraft}
          disabled={busy}
          onChange={(event) => setReasoningDraft(event.target.value)}
        >
          <option value="">跟随模型推荐</option>
          {effortOptions.map(([value, label]) => (
            <option key={value} value={value}>{label}</option>
          ))}
        </select>
        {supportsReasoningSummary && <select
          aria-label={`${name} 推理摘要`}
          value={summaryDraft}
          disabled={busy}
          onChange={(event) => setSummaryDraft(
            event.target.value as "none" | "auto" | "concise" | "detailed",
          )}
        >
          <option value="none">关闭摘要</option>
          <option value="auto">自动摘要</option>
          <option value="concise">简洁摘要</option>
          <option value="detailed">详细摘要</option>
        </select>}
        <button
          className="mc-settings__button"
          disabled={busy}
          onClick={() => void runAction(() => controller.onSaveReasoning({
            reasoningEffort: reasoningDraft,
            ...(supportsReasoningSummary ? { reasoningSummary: summaryDraft } : {}),
          }))}
        >
          {busy ? "保存中…" : "保存"}
        </button>
      </div>
    </div>}

    {(error || localError) && (
      <p className="checkpoint-error mc-connection-error">
        {name} 连接错误：{error || localError}
      </p>
    )}
  </ProviderAccordion>;
}

export function ConnectionSettings(props: ConnectionSettingsProps) {
  const openAIModels = props.models.filter((model) => model.provider === "openai");
  const googleModels = props.models.filter((model) => model.provider === "google");
  const anthropicModels = props.models.filter((model) => model.provider === "anthropic");
  const deepSeekModels = props.models.filter((model) => model.provider === "deepseek");

  return <div className="mc-settings__inner">
    <section className="mc-settings__section">
      <header>
        <h2>连接</h2>
        <p>按模型供应商管理账户授权、API Key、可用模型与默认推理设置。</p>
      </header>
      <div className="mc-connection-list">
        <BuiltInProviderAccordion
          id="openai"
          name="OpenAI"
          summary="GPT / Codex 系列 · 支持 ChatGPT OAuth 订阅与 OpenAI API Key"
          oauthTitle="ChatGPT / Codex 订阅"
          oauthConnectedDesc="已通过 ChatGPT 账户 OAuth 授权访问 OpenAI 模型"
          oauthDisconnectedDesc="使用 ChatGPT 账户 OAuth 授权，或下方直接配置 OpenAI API Key"
          apiKeyPlaceholder="输入 sk-... API Key"
          envVarName="OPENAI_API_KEY"
          controller={props.openAIController}
          models={openAIModels}
          effortOptions={[["none", "关闭"], ["minimal", "最小"], ["low", "低"], ["medium", "中"], ["high", "高"], ["xhigh", "极高"], ["max", "最大"]]}
          supportsReasoningSummary
          defaultOpen
          onRefreshModels={props.onRefreshModels}
          onManageModels={() => props.onSection("models")}
        />

        <BuiltInProviderAccordion
          id="google"
          name="Google (Gemini)"
          summary="Gemini 系列 · 支持 Google OAuth 登录与 Gemini API Key"
          oauthTitle="Google 账户授权"
          oauthConnectedDesc="已通过 Google 账户 OAuth 授权访问 Gemini 模型"
          oauthDisconnectedDesc="通过 Google 账户 OAuth 授权，或下方直接配置 Gemini API Key"
          apiKeyPlaceholder="输入 AIza... API Key"
          envVarName="GEMINI_API_KEY"
          controller={props.googleController}
          models={googleModels}
          effortOptions={[["minimal", "最小"], ["low", "低"], ["medium", "中"], ["high", "高"], ["xhigh", "极高"]]}
          onRefreshModels={props.onRefreshModels}
          onManageModels={() => props.onSection("models")}
        />

        <BuiltInProviderAccordion
          id="anthropic"
          name="Anthropic (Claude)"
          summary="Claude 系列 · 支持 Claude OAuth 登录与 Anthropic API Key"
          oauthTitle="Claude 账户授权"
          oauthConnectedDesc="已通过 Claude 账户 OAuth 授权访问 Claude 模型"
          oauthDisconnectedDesc="通过 Claude 账户 OAuth 授权，或下方直接配置 Anthropic API Key"
          apiKeyPlaceholder="输入 sk-ant-... API Key"
          envVarName="ANTHROPIC_API_KEY"
          controller={props.anthropicController}
          models={anthropicModels}
          effortOptions={[["low", "低"], ["medium", "中"], ["high", "高"], ["xhigh", "极高"], ["max", "最大"]]}
          onRefreshModels={props.onRefreshModels}
          onManageModels={() => props.onSection("models")}
        />

        <BuiltInProviderAccordion
          id="deepseek"
          name="DeepSeek"
          summary="DeepSeek 系列 · 使用官方 API Key 接入（不支持 OAuth）"
          apiKeyPlaceholder="输入 sk-... API Key"
          envVarName="DEEPSEEK_API_KEY"
          controller={props.deepSeekController}
          models={deepSeekModels}
          effortOptions={[["low", "低"], ["high", "高"], ["max", "最大"]]}
          onRefreshModels={props.onRefreshModels}
          onManageModels={() => props.onSection("models")}
        />

        <ProviderAccordion
          id="custom-providers"
          name="兼容 API 供应商"
          summary="OpenAI Responses 或 Anthropic Messages API 端点"
          status={`${props.providers.length} 个配置`}
        >
          <div className="mc-connection-custom-toolbar">
            <span>连接状态和模型配置由各供应商独立管理。</span>
            <button
              className="mc-settings__button"
              onClick={() => props.onSection("models")}
            >
              <LuPlus size={14} />管理供应商
            </button>
          </div>
          {props.providers.length === 0 ? (
            <p className="mc-settings__empty">还没有添加兼容 API 供应商。</p>
          ) : props.providers.map((provider) => (
            <div className="mc-connection-model" key={provider.id}>
              <span>{provider.name}</span>
              <span>{provider.models.length} 个模型 · API Key {provider.hasApiKey ? "已保存" : "未设置"}</span>
              <code>{provider.apiFormat === "anthropic-messages" ? "Anthropic Messages" : "OpenAI Responses"} · {provider.baseUrl}</code>
            </div>
          ))}
        </ProviderAccordion>
      </div>
    </section>
  </div>;
}
