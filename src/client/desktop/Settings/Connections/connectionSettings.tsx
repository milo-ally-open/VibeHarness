import { useEffect, useState, type ReactNode } from "react";
import { LuChevronDown, LuCircleCheck, LuCircleHelp, LuPlus } from "react-icons/lu";
import "./connections.css";

type Model = {
  id: string;
  provider: string;
  displayName: string;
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
  connected: boolean;
  openAIReasoningEffort: string;
  openAIReasoningSummary: "none" | "auto" | "concise" | "detailed";
  connecting: boolean;
  connectionError: string;
  modelError: string;
  onSection: (section: "models") => void;
  onConnect: () => void;
  onRefreshModels: () => void;
  onSaveOpenAIReasoning: (settings: {
    reasoningEffort: string;
    reasoningSummary: "none" | "auto" | "concise" | "detailed";
  }) => Promise<void>;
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

export function ConnectionSettings(props: ConnectionSettingsProps) {
  const openAIModels = props.models.filter((model) => model.provider === "openai");
  const deepSeekModels = props.models.filter((model) => model.provider === "deepseek");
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
    <section className="mc-settings__section">
      <header>
        <h2>连接</h2>
        <p>按模型供应商管理账户、模型和连接选项。</p>
      </header>
      <div className="mc-connection-list">
        <ProviderAccordion
          id="openai"
          name="OpenAI"
          summary="Codex 订阅、账户模型与推理选项"
          status={props.connected ? "已连接" : "未连接"}
          defaultOpen
        >
          <div className="mc-settings__row">
            <div>
              <strong>Codex 订阅</strong>
              <span>{props.connected
                ? "已通过 ChatGPT 账户授权，可使用当前账户开放的模型。"
                : "使用 ChatGPT 账户授权，不需要单独的 API Key。"}</span>
            </div>
            <button
              className="mc-settings__button"
              disabled={props.connecting}
              onClick={props.onConnect}
            >
              {props.connecting ? "正在连接…" : props.connected ? "重新连接" : "连接账户"}
            </button>
          </div>
          {props.connectionError && (
            <p className="checkpoint-error mc-connection-error">
              OpenAI 连接失败：{props.connectionError}
            </p>
          )}
          <div className="mc-settings__row">
            <div>
              <strong>可用模型</strong>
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
              <button
                className="mc-settings__button"
                onClick={() => props.onSection("models")}
              >
                管理模型
              </button>
            </div>
          </div>
          {props.modelError && (
            <p className="checkpoint-error mc-connection-error">
              读取 OpenAI 模型失败：{props.modelError}
            </p>
          )}
          {props.connected && <div className="mc-settings__row">
            <div>
              <strong>推理选项</strong>
              <span>Codex 推理摘要会以流式事件送入对话，可能增加输出 token。</span>
            </div>
            <div className="mc-settings__actions mc-connection-reasoning">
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
                  event.target.value as ConnectionSettingsProps["openAIReasoningSummary"],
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
              >
                {savingReasoning ? "保存中…" : "保存"}
              </button>
            </div>
          </div>}
          {reasoningError && (
            <p className="checkpoint-error mc-connection-error">
              保存 Codex 推理设置失败：{reasoningError}
            </p>
          )}
        </ProviderAccordion>

        <ProviderAccordion
          id="deepseek"
          name="DeepSeek"
          summary="通过宿主环境中的 DEEPSEEK_API_KEY 接入"
          status={deepSeekModels.length > 0 ? "已配置" : "未配置"}
        >
          <div className="mc-connection-provider__notice">
            {deepSeekModels.length > 0
              ? <LuCircleCheck size={16} aria-hidden="true" />
              : <LuCircleHelp size={16} aria-hidden="true" />}
            <span>
              {deepSeekModels.length > 0
                ? `已发现 ${deepSeekModels.length} 个 DeepSeek 模型，可在模型选择器中切换。`
                : "在宿主环境配置 DEEPSEEK_API_KEY 后，刷新模型即可接入。"}
            </span>
          </div>
          {deepSeekModels.length > 0 && <div className="mc-connection-models">
            {deepSeekModels.map((model) => (
              <div className="mc-connection-model" key={model.id}>
                <span>{model.displayName || model.id}</span>
                <code>{model.id}</code>
              </div>
            ))}
          </div>}
          {props.modelError && (
            <p className="checkpoint-error mc-connection-error">
              读取 DeepSeek 模型失败：{props.modelError}
            </p>
          )}
        </ProviderAccordion>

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
