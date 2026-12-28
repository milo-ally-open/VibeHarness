import { afterEach, expect, test } from "bun:test";
import { createRequire } from "node:module";
import { renderToStaticMarkup } from "react-dom/server";
import { ApprovalDialog } from "../Chat/approvalDialog.js";
import { FullAccessConfirmDialog } from "../Chat/fullAccessConfirmDialog.js";
import { ToolActivityGroup } from "../Chat/toolActivityGroup.js";
import { parseAskAnswers } from "../Chat/toolOutput.js";
import { GitDiffView } from "../Git/diffView.js";
import { BrowserPanel } from "../Inspector/browserPanel.js";
import { InspectorHome } from "../Inspector/inspectorHome.js";
import { InspectorTools } from "../Inspector/inspectorTools.js";
import { ModelSelector } from "../Models/modelSelector.js";
import { BrowserSettingsView } from "../Settings/Browser/browserSettings.js";
import { McpSettingsView } from "../Settings/Mcp/mcpSettingsView.js";
import { formatElevationPrompt } from "../winLaunchElevation.js";
import {
  locales,
  normalizeLocale,
  setLocale,
  translate,
  translateCategoryLabel,
  translateReasoningEffort,
  translateWorkflowNodeDescription,
  translateWorkflowNodeName,
  translateWorkflowProfileName,
  translateWorkflowRoleName,
  type Locale,
} from "./i18n.js";
import { en } from "./locales/en.js";
import { ja } from "./locales/ja.js";
import { ko } from "./locales/ko.js";
import { reasoningLabels } from "./locales/reasoning.js";
import {
  builtinWorkflowDescriptionsByChinese,
  builtinWorkflowNodeNamesByChinese,
  builtinWorkflowProfileNames,
  builtinWorkflowRoleNames,
} from "./locales/workflowBuiltins.js";
import { zhCN } from "./locales/zhCN.js";

const require = createRequire(import.meta.url);
const hostI18n = require("./hostI18n.cjs") as {
  HOST_LOCALES: readonly string[];
  hostMessages: Record<string, Record<string, string>>;
  normalizeHostLocale: (value?: string) => string;
  translateHost: (locale: string, key: string, values?: Record<string, string | number>) => string;
};
const { createTerminalSessions } = require("../Inspector/terminalSessions.cjs") as {
  createTerminalSessions: (options: {
    emit: (event: string, payload: unknown) => void;
    getLocale?: () => string;
  }) => {
    write: (id: string, data: string) => void;
  };
};

function placeholdersOf(text: string): string[] {
  return [...text.matchAll(/\{([a-zA-Z0-9_]+)\}/g)].map((match) => match[1]!).sort();
}

afterEach(() => {
  setLocale("zh-CN");
});

test("all 4 desktop locales maintain complete key and placeholder parity", () => {
  const baseKeys = Object.keys(zhCN).sort();
  expect(locales).toEqual(["zh-CN", "ja", "en", "ko"]);

  for (const dict of [ja, en, ko] as const) {
    expect(Object.keys(dict).sort()).toEqual(baseKeys);
    for (const key of baseKeys) {
      const typedKey = key as keyof typeof zhCN;
      expect(dict[typedKey].trim().length).toBeGreaterThan(0);
      expect(placeholdersOf(dict[typedKey])).toEqual(placeholdersOf(zhCN[typedKey]));
    }
  }
});

test("reasoning and workflow builtin tables cover all 4 locales", () => {
  const effortKeys = Object.keys(reasoningLabels["zh-CN"]).sort();
  for (const locale of locales) {
    expect(Object.keys(reasoningLabels[locale]).sort()).toEqual(effortKeys);
  }

  for (const table of [
    builtinWorkflowProfileNames,
    builtinWorkflowNodeNamesByChinese,
    builtinWorkflowRoleNames,
    builtinWorkflowDescriptionsByChinese,
  ]) {
    for (const entry of Object.values(table)) {
      for (const locale of locales) {
        expect(entry[locale].trim().length).toBeGreaterThan(0);
      }
    }
  }
});

test("normalizeLocale resolves language tags cleanly across all supported locales", () => {
  expect(normalizeLocale("zh-CN")).toBe("zh-CN");
  expect(normalizeLocale("zh-TW")).toBe("zh-CN");
  expect(normalizeLocale("ja")).toBe("ja");
  expect(normalizeLocale("ja-JP")).toBe("ja");
  expect(normalizeLocale("en")).toBe("en");
  expect(normalizeLocale("en-US")).toBe("en");
  expect(normalizeLocale("ko")).toBe("ko");
  expect(normalizeLocale("ko-KR")).toBe("ko");
  expect(normalizeLocale(undefined)).toBe("zh-CN");
});

test("helper translators localize reasoning effort, workflows, categories, and unanswered forms", () => {
  const expectedHigh: Record<Locale, string> = {
    "zh-CN": "高",
    ja: "高",
    en: "High",
    ko: "높음",
  };
  const expectedStandard: Record<Locale, string> = {
    "zh-CN": "标准 Agent",
    ja: "標準 Agent",
    en: "Standard Agent",
    ko: "표준 Agent",
  };
  const expectedExplore: Record<Locale, string> = {
    "zh-CN": "探索者",
    ja: "エクスプローラー",
    en: "Explorer",
    ko: "탐색자",
  };

  for (const locale of locales) {
    setLocale(locale);
    expect(translateReasoningEffort("high", "高")).toBe(expectedHigh[locale]);
    expect(translateReasoningEffort("custom_level", "Custom")).toBe("Custom");
    expect(translateWorkflowProfileName("standard", "标准 Agent")).toBe(expectedStandard[locale]);
    expect(translateWorkflowNodeName("规划")).toBe(
      locale === "zh-CN" ? "规划" : locale === "ja" ? "計画" : locale === "en" ? "Planning" : "계획",
    );
    expect(translateWorkflowRoleName("explore", "探索者")).toBe(expectedExplore[locale]);
    expect(translateWorkflowNodeDescription("只读检索、分析并提供证据。")).not.toBe("");
    if (locale !== "zh-CN") {
      expect(translateWorkflowNodeDescription("只读检索、分析并提供证据。")).not.toBe("只读检索、分析并提供证据。");
    }
    expect(translateCategoryLabel("我的")).toBe(translate("plugins.mine"));
    expect(translateCategoryLabel("第三方")).toBe(translate("market.thirdParty"));
    expect(translate("chat.untitledConversation").length).toBeGreaterThan(0);

    const parsed = parseAskAnswers(`1. Question\n  → ${translate("chat.unanswered")}`);
    expect(parsed).toEqual([""]);
  }
});

test("hostI18n, notification copy, terminal session errors, and elevation prompt support all 4 locales", () => {
  const baseHostKeys = Object.keys(hostI18n.hostMessages["zh-CN"]!).sort();
  expect(hostI18n.HOST_LOCALES).toEqual(["zh-CN", "ja", "en", "ko"]);

  for (const locale of hostI18n.HOST_LOCALES) {
    const dict = hostI18n.hostMessages[locale]!;
    expect(Object.keys(dict).sort()).toEqual(baseHostKeys);
    for (const key of baseHostKeys) {
      expect(dict[key]!.trim().length).toBeGreaterThan(0);
      expect(placeholdersOf(dict[key]!)).toEqual(placeholdersOf(hostI18n.hostMessages["zh-CN"]![key]!));
    }

    expect(hostI18n.translateHost(locale, "notify.completed").length).toBeGreaterThan(0);
    expect(hostI18n.translateHost(locale, "notify.failed").length).toBeGreaterThan(0);
    expect(hostI18n.translateHost(locale, "notify.aborted").length).toBeGreaterThan(0);

    const terminal = createTerminalSessions({
      emit: () => undefined,
      getLocale: () => locale,
    });
    expect(() => terminal.write("missing", "ls")).toThrow(
      hostI18n.translateHost(locale, "terminal.closed"),
    );

    const elevation = formatElevationPrompt(0x2000, locale);
    expect(elevation.title.length).toBeGreaterThan(0);
    expect(elevation.text).toContain("Medium (0x2000)");
  }
});

test("key React components render localized copy cleanly when switching between all 4 locales", () => {
  expect(new Set([
    zhCN["inspector.addressPlaceholder"],
    ja["inspector.addressPlaceholder"],
    en["inspector.addressPlaceholder"],
    ko["inspector.addressPlaceholder"],
  ]).size).toBe(4);

  const expectedHigh: Record<Locale, string> = {
    "zh-CN": "高",
    ja: "高",
    en: "High",
    ko: "높음",
  };

  for (const locale of locales) {
    setLocale(locale);

    const modelHtml = renderToStaticMarkup(<ModelSelector
      models={[{
        id: "openai/gpt-6-luna",
        provider: "openai",
        displayName: "GPT-6-Luna",
        reasoningEfforts: [{ value: "medium", label: "中" }, { value: "high", label: "高" }],
        recommendedReasoningEffort: "medium",
      }]}
      selectedId="openai/gpt-6-luna"
      reasoningEffort="high"
      onSelect={() => undefined}
      onReasoningEffortChange={() => undefined}
      onManage={() => undefined}
    />);
    expect(modelHtml).toContain(expectedHigh[locale]);
    if (locale === "en" || locale === "ko") {
      expect(modelHtml).not.toContain(">高<");
    }

    const toolsHtml = renderToStaticMarkup(<InspectorTools
      onOpenWorkspace={() => undefined}
      onOpenQuickOpen={() => undefined}
      onRevealWorkspace={() => undefined}
      onOpenSearch={() => undefined}
      onOpenReview={() => undefined}
      onOpenSubagents={() => undefined}
      onOpenGoal={() => undefined}
      onOpenPlan={() => undefined}
      onOpenSideChat={() => undefined}
      onOpenTerminal={() => undefined}
      onOpenBrowser={() => undefined}
    />);
    expect(toolsHtml).toContain(translate("inspector.addressPlaceholder"));
    expect(toolsHtml).toContain(translate("tool.title"));
    if (locale !== "en") {
      expect(toolsHtml).not.toContain("Search or enter a URL");
    }

    const homeHtml = renderToStaticMarkup(<InspectorHome
      workspace="E:\\workspace\\VibeHarness"
      sessionId="sess-1"
      provider="openai"
      model="GPT-6-Luna"
      contextWindow={200000}
      toolCalls={0}
      speed={null}
      responseMs={null}
      firstTokenMs={null}
      hitRate={null}
      inputTokens={0}
      outputTokens={0}
      cacheReadTokens={null}
      cacheWriteTokens={null}
      estimated={false}
      speedSamples={[]}
      onOpenWorkspace={() => undefined}
      onOpenQuickOpen={() => undefined}
      onRevealWorkspace={() => undefined}
      onOpenSearch={() => undefined}
      onOpenReview={() => undefined}
      onOpenSubagents={() => undefined}
      onOpenGoal={() => undefined}
      onOpenPlan={() => undefined}
      onOpenSideChat={() => undefined}
      onOpenTerminal={() => undefined}
      onOpenBrowser={() => undefined}
    />);
    expect(homeHtml).toContain(translate("inspector.addressPlaceholder"));

    const browserHtml = renderToStaticMarkup(<BrowserPanel suspended={false} />);
    expect(browserHtml).toContain(translate("inspector.addressPlaceholder"));
    expect(browserHtml).toContain(translate("browser.emptyTitle"));

    const approvalHtml = renderToStaticMarkup(<ApprovalDialog
      approval={{
        approvalId: "a1",
        tool: "write",
        arguments: { path: "foo.ts" },
        risk: { level: "high", categories: [], reasons: [] },
      }}
      workspaceLabel="VibeHarness"
      queueCount={1}
      onDecide={() => undefined}
    />);
    expect(approvalHtml).toContain(translate("main.deny"));

    const activityHtml = renderToStaticMarkup(<ToolActivityGroup
      events={[
        { type: "assistant_reasoning_stream", text: "Plan" },
        { type: "tool_result", callId: "c1", tool: "read", result: "ok" },
      ]}
      renderEvent={() => <span />}
    />);
    expect(activityHtml).toContain(translate("chat.summaryCounts", { thoughts: 1, tools: 1 }));

    const diffHtml = renderToStaticMarkup(<GitDiffView
      patch={"@@ -1,1 +1,1 @@\n-a\n+b\n" + Array.from({ length: 500 }, (_, i) => `+line${i}`).join("\n")}
    />);
    if (diffHtml.includes("muted-note")) {
      expect(diffHtml).toContain("4");
    }

    const browserSettingsHtml = renderToStaticMarkup(<BrowserSettingsView />);
    expect(browserSettingsHtml).toContain(translate("browserSettings.behaviorTitle"));

    const mcpHtml = renderToStaticMarkup(<McpSettingsView />);
    expect(mcpHtml).toContain(translate("mcpSettings.title"));

    const parentFullAccessHtml = renderToStaticMarkup(<FullAccessConfirmDialog
      target={{ kind: "parent" }}
      onCancel={() => undefined}
      onConfirm={() => undefined}
    />);
    expect(parentFullAccessHtml).toContain(translate("main.fullAccessConfirmTitle"));
    expect(parentFullAccessHtml).toContain(translate("main.fullAccessConfirmBody"));
    expect(parentFullAccessHtml).toContain(translate("main.fullAccessConfirmButton"));

    const subagentFullAccessHtml = renderToStaticMarkup(<FullAccessConfirmDialog
      target={{ kind: "subagent", sessionId: "child-1" }}
      onCancel={() => undefined}
      onConfirm={() => undefined}
    />);
    expect(subagentFullAccessHtml).toContain(translate("main.subagentFullAccessConfirmTitle"));
    expect(subagentFullAccessHtml).toContain(translate("main.subagentFullAccessConfirmBody"));

    const automationFullAccessHtml = renderToStaticMarkup(<FullAccessConfirmDialog
      target={{ kind: "automation", title: "Check training logs", onConfirm: () => undefined }}
      onCancel={() => undefined}
      onConfirm={() => undefined}
    />);
    expect(automationFullAccessHtml).toContain(translate("automation.fullAccessConfirmTitle"));
    expect(automationFullAccessHtml).toContain(translate("automation.fullAccessConfirmBody"));
    expect(automationFullAccessHtml).toContain("Check training logs");
  }
});
