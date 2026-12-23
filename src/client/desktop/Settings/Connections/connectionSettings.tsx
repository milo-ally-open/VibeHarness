import { useEffect, useState, type ReactNode } from "react";
import { LuChevronDown, LuExternalLink, LuKeyRound, LuLogIn, LuLogOut, LuRefreshCw, LuSave, LuTrash2 } from "react-icons/lu";
import { CustomSelect } from "../customSelect";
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

type ConnectionSettingsProps = {
  models: Model[];
  model: string;
  onModel: (model: string) => void;
  openAIController: BuiltInProviderController;
  googleController: BuiltInProviderController;
  anthropicController: BuiltInProviderController;
  deepSeekController: BuiltInProviderController;
  onRefreshModels: () => void;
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
  apiKeyHelpUrl,
  apiKeyHelpLabel,
  envVarName,
  controller,
  models,
  selectedModel,
  onModel,
  effortOptions,
  supportsReasoningSummary = false,
  defaultOpen = false,
  onRefreshModels,
}: {
  id: string;
  name: string;
  summary: string;
  oauthTitle?: string;
  oauthConnectedDesc?: string;
  oauthDisconnectedDesc?: string;
  apiKeyPlaceholder: string;
  apiKeyHelpUrl?: string;
  apiKeyHelpLabel?: string;
  envVarName: string;
  controller: BuiltInProviderController;
  models: Model[];
  selectedModel: string;
  onModel: (model: string) => void;
  effortOptions: ReadonlyArray<readonly [string, string]>;
  supportsReasoningSummary?: boolean;
  defaultOpen?: boolean;
  onRefreshModels: () => void;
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
          {connecting ? "正在连接…" : <><LuLogIn size={14} />{profile.authMode === "oauth" ? "重新登录" : "OAuth 登录"}</>}
        </button>
        {profile.authMode === "oauth" && controller.onSignOut && <button
          className="mc-settings__button"
          disabled={connecting || busy}
          onClick={() => void runAction(controller.onSignOut!)}
        >
          <><LuLogOut size={14} />断开</>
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
          <><LuKeyRound size={14} />保存 Key</>
        </button>
        {apiKeyHelpUrl && <a
          className="mc-settings__button mc-connection-apikey__link"
          href={apiKeyHelpUrl}
          target="_blank"
          rel="noreferrer"
        >
          <LuExternalLink size={13} />{apiKeyHelpLabel ?? "获取 API Key"}
        </a>}
        {profile.authMode === "api_key" && <button
          className="mc-settings__button"
          disabled={busy}
          onClick={() => void runAction(controller.onClearApiKey)}
        >
          <><LuTrash2 size={14} />清除</>
        </button>}
      </div>
    </div>

    <div className="mc-settings__row mc-connection-models-row">
      <details className="mc-connection-models">
        <summary>
          <span>
            <strong>模型列表</strong>
            <small>{models.length > 0
              ? `${models.length} 个 ${name} 模型`
              : profile.connected
                ? "尚未发现模型，尝试刷新列表"
                : "连接后加载该供应商的模型"}</small>
          </span>
          <LuChevronDown size={16} aria-hidden="true" />
        </summary>
        {models.length > 0 ? <div className="mc-connection-models__list">
          {models.map((model) => <button
            key={model.id}
            type="button"
            className="mc-connection-models__item"
            data-active={selectedModel === model.id}
            aria-pressed={selectedModel === model.id}
            onClick={() => onModel(model.id)}
          >
            <span>{model.displayName}</span>
            {selectedModel === model.id && <span className="mc-connection-models__active">当前</span>}
          </button>)}
        </div> : <p className="mc-connection-models__empty">{profile.connected
          ? "暂时没有可显示的模型。"
          : "请先完成供应商连接，再刷新模型列表。"}</p>}
        <div className="mc-connection-models__footer">
          <span>按供应商分别展示，点击模型即可设为当前模型。</span>
          <button
            type="button"
            className="mc-settings__button"
            disabled={!profile.connected || connecting || busy}
            onClick={onRefreshModels}
          ><><LuRefreshCw size={14} />刷新</></button>
        </div>
      </details>
    </div>

    {profile.connected && <div className="mc-settings__row">
      <div>
        <strong>推理选项</strong>
        <span>未单独覆盖模型档位时，作为 {name} 系列的默认推理设置。</span>
      </div>
      <div className="mc-settings__actions mc-connection-reasoning">
        <CustomSelect
          ariaLabel={`${name} 默认推理强度`}
          value={reasoningDraft}
          disabled={busy}
          options={[
            { value: "", label: "跟随模型推荐" },
            ...effortOptions.map(([value, label]) => ({ value, label })),
          ]}
          onChange={setReasoningDraft}
        />
        {supportsReasoningSummary && <CustomSelect
          ariaLabel={`${name} 推理摘要`}
          value={summaryDraft}
          disabled={busy}
          options={[
            { value: "none", label: "关闭摘要" },
            { value: "auto", label: "自动摘要" },
            { value: "concise", label: "简洁摘要" },
            { value: "detailed", label: "详细摘要" },
          ]}
          onChange={(value) => setSummaryDraft(
            value as "none" | "auto" | "concise" | "detailed",
          )}
        />}
        <button
          className="mc-settings__button"
          disabled={busy}
          onClick={() => void runAction(() => controller.onSaveReasoning({
            reasoningEffort: reasoningDraft,
            ...(supportsReasoningSummary ? { reasoningSummary: summaryDraft } : {}),
          }))}
        >
          {busy ? "保存中…" : <><LuSave size={14} />保存</>}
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

  const modelProps = { selectedModel: props.model, onModel: props.onModel };

  return <div className="mc-settings__inner">
    <section className="mc-settings__section">
      <header>
        <h2>模型服务连接</h2>
        <p>管理各模型供应商的账户授权、API Key 和连接状态。</p>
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
          apiKeyHelpUrl="https://platform.openai.com/api-keys"
          apiKeyHelpLabel="获取 Key"
          envVarName="OPENAI_API_KEY"
          controller={props.openAIController}
          models={openAIModels}
          {...modelProps}
          effortOptions={[["none", "关闭"], ["minimal", "最小"], ["low", "低"], ["medium", "中"], ["high", "高"], ["xhigh", "极高"], ["max", "最大"]]}
          supportsReasoningSummary
          defaultOpen
          onRefreshModels={props.onRefreshModels}
        />

        <BuiltInProviderAccordion
          id="google"
          name="Google (Gemini)"
          summary="Gemini 系列 · 支持 Google OAuth 登录与 Gemini API Key"
          oauthTitle="Google 账户授权"
          oauthConnectedDesc="已通过 Google 账户 OAuth 授权访问 Gemini 模型"
          oauthDisconnectedDesc="个人 Google 账号建议点击下方「获取 API Key」直接使用；企业或 Code Assist 订阅账号可使用 OAuth 登录。"
          apiKeyPlaceholder="输入 AIza... API Key"
          apiKeyHelpUrl="https://aistudio.google.com/apikey"
          apiKeyHelpLabel="获取 API Key"
          envVarName="GEMINI_API_KEY"
          controller={props.googleController}
          models={googleModels}
          {...modelProps}
          effortOptions={[["minimal", "最小"], ["low", "低"], ["medium", "中"], ["high", "高"], ["xhigh", "极高"]]}
          onRefreshModels={props.onRefreshModels}
        />

        <BuiltInProviderAccordion
          id="anthropic"
          name="Anthropic (Claude)"
          summary="Claude 系列 · 支持 Claude OAuth 登录与 Anthropic API Key"
          oauthTitle="Claude 账户授权"
          oauthConnectedDesc="已通过 Claude 账户 OAuth 授权访问 Claude 模型"
          oauthDisconnectedDesc="通过 Claude 账户 OAuth 授权，或下方直接配置 Anthropic API Key"
          apiKeyPlaceholder="输入 sk-ant-... API Key"
          apiKeyHelpUrl="https://console.anthropic.com/settings/keys"
          apiKeyHelpLabel="获取 Key"
          envVarName="ANTHROPIC_API_KEY"
          controller={props.anthropicController}
          models={anthropicModels}
          {...modelProps}
          effortOptions={[["low", "低"], ["medium", "中"], ["high", "高"], ["xhigh", "极高"], ["max", "最大"]]}
          onRefreshModels={props.onRefreshModels}
        />

        <BuiltInProviderAccordion
          id="deepseek"
          name="DeepSeek"
          summary="DeepSeek 系列 · 使用官方 API Key 接入（不支持 OAuth）"
          apiKeyPlaceholder="输入 sk-... API Key"
          apiKeyHelpUrl="https://platform.deepseek.com/api_keys"
          apiKeyHelpLabel="获取 Key"
          envVarName="DEEPSEEK_API_KEY"
          controller={props.deepSeekController}
          models={deepSeekModels}
          {...modelProps}
          effortOptions={[["low", "低"], ["high", "高"], ["max", "最大"]]}
          onRefreshModels={props.onRefreshModels}
        />
      </div>
    </section>
  </div>;
}
