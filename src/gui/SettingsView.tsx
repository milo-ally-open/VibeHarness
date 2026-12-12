import type { ReactNode } from "react";
import {
  LuBoxes,
  LuCable,
  LuCheck,
  LuFolder,
  LuInfo,
  LuPalette,
  LuSettings,
} from "react-icons/lu";

type Model = { id: string; provider: string; displayName: string };

export type SettingsSection = "general" | "appearance" | "models" | "connections" | "about";
export type ThemePreference = "system" | "light" | "dark";

const sections = [
  ["general", LuSettings, "常规"],
  ["appearance", LuPalette, "外观"],
  ["models", LuBoxes, "模型"],
  ["connections", LuCable, "连接"],
  ["about", LuInfo, "关于"],
] as const;

type SettingsViewProps = {
  section: SettingsSection;
  onSection: (section: SettingsSection) => void;
  workspace: string;
  model: string;
  models: Model[];
  connected: boolean;
  theme: ThemePreference;
  onTheme: (theme: ThemePreference) => void;
  onModel: (model: string) => void;
  onConnect: () => void;
  onWorkspace: () => void;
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
    {section === "about" && <AboutSettings />}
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
        <button className="mc-settings__button" onClick={props.onConnect}>
          {props.connected ? "OpenAI 已连接" : "连接 OpenAI"}
        </button>
      </div>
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
  </div>;
}

function ConnectionSettings(props: SettingsViewProps) {
  return <div className="mc-settings__inner">
    <SettingSection title="连接" description="配置 VibeHarness 可以访问的模型账户。">
      <div className="mc-settings__row">
        <div>
          <strong>OpenAI Codex 订阅</strong>
          <span>{props.connected ? "已连接，可在模型列表中选择 Codex 模型。" : "使用 ChatGPT 账户授权，不需要单独的 API Key。"}</span>
        </div>
        <button className="mc-settings__button" onClick={props.onConnect}>
          {props.connected ? "已连接" : "连接账户"}
        </button>
      </div>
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
