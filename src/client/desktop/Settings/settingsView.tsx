import type { CSSProperties, ReactNode } from "react";
import { useEffect, useState } from "react";
import {
  LuBoxes,
  LuCheck,
  LuDatabase,
  LuFolder,
  LuGlobe,
  LuInfo,
  LuPalette,
  LuRotateCcw,
  LuShieldCheck,
  LuSettings,
  LuSparkles,
  LuVolume2,
  LuX,
} from "react-icons/lu";
import type { ApprovalRule } from "@vibeharness/agent";
import type { WallpaperKind, WallpaperSettings } from "../Background/wallpaper.js";
import type { NotificationSoundSettings } from "../Notifications/module.js";
import "../Background/wallpaperSettings.css";
import { LearningView } from "../Learning/module.js";
import { localeLabels, locales, setLocale, translate, useLocale } from "../I18n/i18n.js";
import { CustomSelect } from "./customSelect.js";
import {
  ConnectionSettings,
  type BuiltInProviderController,
} from "./Connections/module.js";
import { BrowserSettingsView } from "./Browser/browserSettings.js";
import { MemorySettingsView } from "./Memory/memorySettingsView.js";

type Model = { id: string; provider: string; displayName: string; reasoningEfforts?: Array<{ value: string; label?: string }>; recommendedReasoningEffort?: string };
export type SettingsSection = "general" | "appearance" | "models" | "browser" | "approvals" | "memory" | "learning" | "about";
export type ThemePreference = "system" | "light" | "dark";

const sections = [
  ["general", LuSettings, "settings.general"],
  ["appearance", LuPalette, "settings.appearance"],
  ["models", LuBoxes, "settings.models"],
  ["browser", LuGlobe, "settings.browser"],
  ["approvals", LuShieldCheck, "settings.approvals"],
  ["memory", LuDatabase, "settings.memory"],
  ["learning", LuSparkles, "settings.learning"],
  ["about", LuInfo, "settings.about"],
] as const;

type SettingsViewProps = {
  section: SettingsSection;
  onSection: (section: SettingsSection) => void;
  workspace: string;
  workspaces?: readonly string[];
  workspaceNames?: Readonly<Record<string, string>>;
  model: string;
  models: Model[];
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
  notificationSound: NotificationSoundSettings;
  onNotificationSoundChange: (patch: Partial<NotificationSoundSettings>) => void;
  onImportNotificationSound: () => void;
  onResetNotificationSound: () => void;
  onPreviewNotificationSound: () => void;
  onModel: (model: string) => void;
  onRefreshModels: () => void;
  onWorkspace: () => void;
  approvalRules: readonly ApprovalRule[];
  approvalRulesLoading: boolean;
  approvalRulesError: string;
  onRemoveApprovalRule: (id: string) => Promise<void>;
  onClearApprovalRules: () => Promise<void>;
  onOpenBrowser?: (url?: string) => void;
  onOpenLearningSkillFile?: (workspace: string, path: string) => void | Promise<void>;
  onStartFreshSession?: () => void | Promise<void>;
};

export function SettingsNavigation({
  section,
  onSection,
}: Pick<SettingsViewProps, "section" | "onSection">) {
  return <nav className="mc-panel mc-panel--conversations mc-settings__nav" aria-label={translate("settings.sections")}>
    <h1 className="mc-settings__heading">{translate("nav.settings")}</h1>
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
          {label.includes(".") ? translate(label as never) : label}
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
      <ConnectionSettings {...props} />
    </>}
    {section === "browser" && <BrowserSettingsView onOpenBrowser={props.onOpenBrowser} />}
    {section === "approvals" && <ApprovalSettings {...props} />}
    {section === "memory" && <MemorySettingsView onStartFreshSession={props.onStartFreshSession} />}
    {section === "learning" && <LearningView
      workspace={props.workspace}
      workspaces={props.workspaces}
      workspaceNames={props.workspaceNames}
      onOpenSkillFile={props.onOpenLearningSkillFile}
    />}
    {section === "about" && <AboutSettings />}
  </div>;
}

function ApprovalSettings(props: SettingsViewProps) {
  return <div className="mc-settings__inner">
    <SettingSection
      title={translate("settings.approvals")}
      description={translate("settings.approvalDescription")}
    >
      {props.approvalRulesError && <p className="git-error">{props.approvalRulesError}</p>}
      {props.approvalRulesLoading ? <p className="muted-note">{translate("settings.loadingApprovals")}</p>
        : props.approvalRules.length === 0
          ? <div className="mc-approval-empty">
              <LuShieldCheck size={19} aria-hidden="true" />
              <div>
                <strong>{translate("settings.approvalEmptyTitle")}</strong>
                <span>{translate("settings.approvalEmptyDescription")}</span>
              </div>
            </div>
          : <ul className="mc-approval-rules">
              {props.approvalRules.map((rule) => <li key={rule.id}>
                <div>
                  <strong>{rule.tool}</strong>
                  <span>{rule.match.kind === "command-prefix" ? translate("settings.commandPrefix") : translate("settings.exactCommand")}：{rule.match.value}</span>
                </div>
                <button
                  type="button"
                  className="btn-quiet"
                  onClick={() => void props.onRemoveApprovalRule(rule.id)}
                >{translate("settings.revoke")}</button>
              </li>)}
            </ul>}
      {props.approvalRules.length > 0 && <button
        type="button"
        className="btn-quiet"
        onClick={() => void props.onClearApprovalRules()}
      >{translate("settings.clearApprovals")}</button>}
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
  const locale = useLocale();
  return <div className="mc-settings__inner">
    <SettingSection title={translate("settings.general")} description={translate("settings.generalDescription")}>
      <div className="mc-settings__row">
        <div><strong>{translate("settings.workspace")}</strong><span>{props.workspace || translate("settings.noWorkspace")}</span></div>
        <button className="mc-settings__button" onClick={props.onWorkspace}>
          <LuFolder size={14} />{translate("settings.chooseWorkspace")}
        </button>
      </div>
      <div className="mc-settings__row">
        <div><strong>{translate("settings.defaultModel")}</strong><span>{translate("settings.defaultModelDescription")}</span></div>
        <CustomSelect
          ariaLabel={translate("settings.defaultModel")}
          value={props.model}
          placeholder={translate("settings.noModels")}
          disabled={props.models.length === 0}
          options={props.models.map((model) => ({ value: model.id, label: model.displayName }))}
          onChange={props.onModel}
        />
      </div>
      <div className="mc-settings__row">
        <div><strong>{translate("settings.language")}</strong><span>{translate("settings.languageDescription")}</span></div>
        <CustomSelect
          ariaLabel={translate("settings.language")}
          value={locale}
          options={locales.map((value) => ({ value, label: localeLabels[value] }))}
          onChange={(value) => setLocale(value as typeof locale)}
        />
      </div>
    </SettingSection>
    <SettingSection
      title={translate("settings.notificationSound")}
      description={translate("settings.notificationSoundDescription")}
    >
      <div className="mc-settings__row">
        <div>
          <strong>{translate("settings.notificationSoundEnabled")}</strong>
          <span>{translate("settings.notificationSoundEnabledDescription")}</span>
        </div>
        <label className="mc-wallpaper__toggle">
          <input
            type="checkbox"
            aria-label={translate("settings.notificationSoundEnabled")}
            checked={props.notificationSound.enabled}
            onChange={(event) => props.onNotificationSoundChange({ enabled: event.target.checked })}
          />
        </label>
      </div>
      <div className="mc-settings__row">
        <div>
          <strong>{translate("settings.notificationSoundSource")}</strong>
          <span>
            {props.notificationSound.mode === "custom" && props.notificationSound.customDisplayName
              ? props.notificationSound.customDisplayName
              : translate("settings.notificationSoundDefault")}
          </span>
        </div>
        <div className="mc-settings__actions">
          <button
            type="button"
            className="mc-settings__button"
            onClick={props.onPreviewNotificationSound}
            disabled={!props.notificationSound.enabled}
          >
            <LuVolume2 size={14} />{translate("settings.notificationSoundPreview")}
          </button>
          <button
            type="button"
            className="mc-settings__button"
            onClick={props.onImportNotificationSound}
          >
            <LuFolder size={14} />{translate("settings.notificationSoundChoose")}
          </button>
          {props.notificationSound.mode === "custom" && (
            <button
              type="button"
              className="mc-settings__button"
              onClick={props.onResetNotificationSound}
            >
              <LuRotateCcw size={14} />{translate("settings.notificationSoundReset")}
            </button>
          )}
        </div>
      </div>
      <div className="mc-wallpaper__controls">
        <label>
          <span>
            {translate("settings.notificationSoundVolume")} · {Math.round(props.notificationSound.volume * 100)}%
          </span>
          <input
            type="range"
            min="0"
            max="1"
            step="0.05"
            value={props.notificationSound.volume}
            style={rangeStyle(props.notificationSound.volume, 0, 1)}
            disabled={!props.notificationSound.enabled}
            onChange={(event) => props.onNotificationSoundChange({ volume: Number(event.target.value) })}
          />
        </label>
      </div>
    </SettingSection>
  </div>;
}

function AppearanceSettings(props: SettingsViewProps) {
  const choices: Array<[ThemePreference, string]> = [
    ["system", translate("settings.systemTheme")],
    ["light", translate("settings.lightTheme")],
    ["dark", translate("settings.darkTheme")],
  ];
  const activeWallpaper = props.wallpaper?.items.find((item) =>
    item.fileName === props.wallpaper?.active);
  const carouselPoolSize = activeWallpaper
    ? props.wallpaper?.items.filter((item) => item.kind === activeWallpaper.kind).length ?? 0
    : 0;
  return <div className="mc-settings__inner">
    <SettingSection
      title={translate("settings.theme")}
      description={translate("settings.themeDescription")}
    >
      <div className="mc-settings__choice-row" aria-label={translate("settings.themeAria")}>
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
      title={translate("settings.background")}
      description={translate("settings.backgroundDescription")}
    >
      <div className="mc-wallpaper__toolbar">
        <button className="mc-settings__button" onClick={() => props.onImportWallpaper("image")}>
          {translate("settings.importImage")}
        </button>
        <button className="mc-settings__button" onClick={() => props.onImportWallpaper("video")}>
          {translate("settings.importVideo")}
        </button>
        {props.wallpaper && <button
          className="mc-settings__button"
          aria-pressed={props.wallpaper.enabled}
          onClick={() => props.onWallpaperChange({ enabled: !props.wallpaper?.enabled })}
        >
          {props.wallpaper.enabled ? translate("settings.disableBackground") : translate("settings.enableBackground")}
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
                <span>{item.kind === "image" ? translate("settings.image") : translate("settings.video")}</span>
              </button>
              <button
                className="mc-wallpaper__remove"
                aria-label={`${translate("settings.deleteBackground")} ${item.fileName}`}
                title={translate("settings.deleteBackground")}
                onClick={() => props.onRemoveWallpaper(item.fileName)}
              >
                <LuX size={13} />
              </button>
            </div>
          ))}
        </div>
        <div className="mc-wallpaper__controls">
          <label>
            <span>{translate("settings.backgroundOpacity")}</span>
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
            <span>{translate("settings.backgroundBrightness")}</span>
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
            <span>{translate("settings.backgroundBlur")}</span>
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
            <span>{translate("settings.panelOpacity")}</span>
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
            <span>{translate("settings.autoCarousel")}</span>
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
            <span>{translate("settings.carouselInterval")}</span>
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
              <span>{translate("settings.videoSound")}</span>
              <input
                type="checkbox"
                checked={props.wallpaper.videoSound}
                onChange={(event) => props.onWallpaperChange({ videoSound: event.target.checked })}
              />
            </label>}
        </div>
      </> : <p className="mc-wallpaper__empty">{translate("settings.noBackground")}</p>}
    </SettingSection>
  </div>;
}

function rangeStyle(value: number, min: number, max: number): CSSProperties {
  const progress = max > min ? ((value - min) / (max - min)) * 100 : 0;
  return { "--range-progress": `${Math.max(0, Math.min(100, progress))}%` } as CSSProperties;
}

function AboutSettings() {
  return <div className="mc-settings__inner">
    <SettingSection title={translate("about.title")} description={translate("settings.aboutDescription")}>
      <div className="mc-settings__row">
        <div>
          <strong>{translate("settings.runtime")}</strong>
          <span>{translate("settings.runtimeDescription")}</span>
        </div>
      </div>
      <div className="mc-settings__row">
        <div>
          <strong>{translate("settings.kernel")}</strong>
          <span>{translate("settings.kernelDescription")}</span>
        </div>
      </div>
    </SettingSection>
  </div>;
}
