import { useEffect, useState, type ReactNode } from "react";
import { LuCheck, LuChevronDown, LuExternalLink, LuKeyRound, LuLogIn, LuLogOut, LuRefreshCw, LuSave, LuTrash2 } from "react-icons/lu";
import { translate, translateReasoningEffort } from "../../I18n/i18n.js";
import { ProviderIcon } from "../../Models/providerIcon.js";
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
  modelError: string;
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
      <span className="mc-connection-provider__brand">
        <ProviderIcon provider={id} size={20} />
      </span>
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
    ? translate("models.oauthConnected")
    : profile.authMode === "api_key"
      ? translate("models.apiKeySaved", { env: envVarName })
      : profile.authMode === "env"
        ? translate("models.apiKeySaved", { env: envVarName })
        : translate("models.connectHint");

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
        <strong>{oauthTitle ?? translate("models.oauthTitle")}</strong>
        <span>{profile.authMode === "oauth"
          ? `${oauthConnectedDesc ?? translate("models.oauthConnected")}${profile.email ? ` (${profile.email})` : ""}`
          : oauthDisconnectedDesc ?? translate("models.oauthDisconnected")}</span>
      </div>
      <div className="mc-settings__actions">
        <button
          className="mc-settings__button"
          disabled={connecting || busy}
          onClick={() => {
            setLocalError("");
            void controller.onSignIn!().catch((cause) => {
              setLocalError(cause instanceof Error ? cause.message : String(cause));
            });
          }}
        >
          {connecting ? translate("models.connecting") : <><LuLogIn size={14} />{profile.authMode === "oauth" ? translate("models.relogin") : translate("models.oauthLogin")}</>}
        </button>
        {profile.authMode === "oauth" && controller.onSignOut && <button
          className="mc-settings__button"
          disabled={connecting || busy}
          onClick={() => void runAction(controller.onSignOut!)}
        >
          <><LuLogOut size={14} />{translate("models.disconnect")}</>
        </button>}
      </div>
    </div>}

    <div className="mc-settings__row">
      <div>
        <strong>{translate("models.apiKey")}</strong>
        <span>{profile.hasApiKey
          ? translate("models.apiKeySaved", { env: envVarName })
          : translate("models.apiKeyHelp", { env: envVarName })}</span>
      </div>
      <div className="mc-connection-apikey">
        <input
          type="password"
          autoComplete="new-password"
          aria-label={`${name} API Key`}
          placeholder={profile.hasApiKey ? translate("models.apiKeyUpdate") : apiKeyPlaceholder}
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
          <><LuKeyRound size={14} />{translate("models.saveKey")}</>
        </button>
        {apiKeyHelpUrl && <a
          className="mc-settings__button mc-connection-apikey__link"
          href={apiKeyHelpUrl}
          target="_blank"
          rel="noreferrer"
        >
          <LuExternalLink size={13} />{apiKeyHelpLabel ?? translate("models.getApiKey")}
        </a>}
        {profile.authMode === "api_key" && <button
          className="mc-settings__button"
          disabled={busy}
          onClick={() => void runAction(controller.onClearApiKey)}
        >
          <><LuTrash2 size={14} />{translate("models.clear")}</>
        </button>}
      </div>
    </div>

    <div className="mc-settings__row mc-connection-models-row">
      <details className="mc-connection-models">
        <summary>
          <span>
            <strong>{translate("models.list")}</strong>
            <small>{models.length > 0
              ? translate("models.count", { count: models.length, name })
              : profile.connected
                ? translate("models.refreshHint")
                : translate("models.connectHint")}</small>
          </span>
          <LuChevronDown size={16} aria-hidden="true" />
        </summary>
        {models.length > 0 ? <div className="mc-connection-models__list">
          {models.map((model) => {
            const active = selectedModel === model.id;
            return <button
              key={model.id}
              type="button"
              className="mc-connection-models__item"
              data-active={active}
              aria-pressed={active}
              onClick={() => onModel(model.id)}
            >
              <span className="mc-connection-models__icon">
                <ProviderIcon provider={model.provider || id} size={18} />
              </span>
              <span className="mc-connection-models__info">
                <span className="mc-connection-models__name">{model.displayName}</span>
                {model.id !== model.displayName && <span className="mc-connection-models__id">{model.id}</span>}
              </span>
              {active && <span className="mc-connection-models__active">
                <LuCheck size={12} aria-hidden="true" />
                {translate("models.current")}
              </span>}
            </button>;
          })}
        </div> : <p className="mc-connection-models__empty">{profile.connected
          ? translate("models.noModels")
          : translate("models.connectFirst")}</p>}
        <div className="mc-connection-models__footer">
          <span>{translate("models.modelListHelp")}</span>
          <button
            type="button"
            className="mc-settings__button"
            disabled={!profile.connected || connecting || busy}
            onClick={onRefreshModels}
          ><><LuRefreshCw size={14} />{translate("models.refresh")}</></button>
        </div>
      </details>
    </div>

    {profile.connected && <div className="mc-settings__row">
      <div>
        <strong>{translate("models.reasoning")}</strong>
        <span>{translate("models.reasoningDescription", { name })}</span>
      </div>
      <div className="mc-settings__actions mc-connection-reasoning">
        <CustomSelect
          ariaLabel={`${name} ${translate("models.reasoning")}`}
          value={reasoningDraft}
          disabled={busy}
          options={[
            { value: "", label: translate("models.followRecommendation") },
            ...effortOptions.map(([value, label]) => ({
              value,
              label: translateReasoningEffort(value, label),
            })),
          ]}
          onChange={setReasoningDraft}
        />
        {supportsReasoningSummary && <CustomSelect
          ariaLabel={`${name} ${translate("models.reasoning")}`}
          value={summaryDraft}
          disabled={busy}
          options={[
            { value: "none", label: translate("models.summaryOff") },
            { value: "auto", label: translate("models.summaryAuto") },
            { value: "concise", label: translate("models.summaryConcise") },
            { value: "detailed", label: translate("models.summaryDetailed") },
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
          {busy ? translate("models.saving") : <><LuSave size={14} />{translate("models.save")}</>}
        </button>
      </div>
    </div>}

    {(error || localError) && (
      <p className="checkpoint-error mc-connection-error">
        {translate("models.connectionError", { name, error: error || localError })}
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
        <h2>{translate("models.connectionTitle")}</h2>
        <p>{translate("models.connectionDescription")}</p>
      </header>
      {props.modelError && <p className="checkpoint-error mc-connection-error">
        {translate("models.connectionError", { name: "OpenAI", error: props.modelError })}
      </p>}
      <div className="mc-connection-list">
        <BuiltInProviderAccordion
          id="openai"
          name="OpenAI"
          summary={translate("models.openaiSummary")}
          oauthTitle={translate("models.openaiOAuthTitle")}
          oauthConnectedDesc={translate("models.openaiConnected")}
          oauthDisconnectedDesc={translate("models.openaiDisconnected")}
          apiKeyPlaceholder={translate("models.openaiPlaceholder")}
          apiKeyHelpUrl="https://platform.openai.com/api-keys"
          apiKeyHelpLabel={translate("models.getApiKey")}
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
          name="Google"
          summary={translate("models.googleSummary")}
          oauthTitle={translate("models.googleOAuthTitle")}
          oauthConnectedDesc={translate("models.googleConnected")}
          oauthDisconnectedDesc={translate("models.googleDisconnected")}
          apiKeyPlaceholder={translate("models.googlePlaceholder")}
          apiKeyHelpUrl="https://aistudio.google.com/apikey"
          apiKeyHelpLabel={translate("models.getApiKey")}
          envVarName="GEMINI_API_KEY"
          controller={props.googleController}
          models={googleModels}
          {...modelProps}
          effortOptions={[["minimal", "最小"], ["low", "低"], ["medium", "中"], ["high", "高"], ["xhigh", "极高"]]}
          onRefreshModels={props.onRefreshModels}
        />

        <BuiltInProviderAccordion
          id="anthropic"
          name="Anthropic"
          summary={translate("models.anthropicSummary")}
          oauthTitle={translate("models.anthropicOAuthTitle")}
          oauthConnectedDesc={translate("models.anthropicConnected")}
          oauthDisconnectedDesc={translate("models.anthropicDisconnected")}
          apiKeyPlaceholder={translate("models.anthropicPlaceholder")}
          apiKeyHelpUrl="https://console.anthropic.com/settings/keys"
          apiKeyHelpLabel={translate("models.getApiKey")}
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
          summary={translate("models.deepseekSummary")}
          apiKeyPlaceholder={translate("models.deepseekPlaceholder")}
          apiKeyHelpUrl="https://platform.deepseek.com/api_keys"
          apiKeyHelpLabel={translate("models.getApiKey")}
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
