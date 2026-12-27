import type { Locale } from "../types.js";

export const builtinWorkflowProfileNames = {
  standard: {
    "zh-CN": "标准 Agent",
    ja: "標準 Agent",
    en: "Standard Agent",
    ko: "표준 Agent",
  },
  minimal: {
    "zh-CN": "极简 Agent",
    ja: "シンプル Agent",
    en: "Minimal Agent",
    ko: "간소 Agent",
  },
  complex: {
    "zh-CN": "复杂 Agent",
    ja: "複雑な Agent",
    en: "Complex Agent",
    ko: "복합 Agent",
  },
} as const satisfies Record<string, Record<Locale, string>>;

export const builtinWorkflowNodeNamesByChinese: Record<string, Record<Locale, string>> = {
  "标准 Agent": builtinWorkflowProfileNames.standard,
  "极简 Agent": builtinWorkflowProfileNames.minimal,
  "复杂 Agent": builtinWorkflowProfileNames.complex,
  "琐碎任务": { "zh-CN": "琐碎任务", ja: "単純タスク", en: "Trivial task", ko: "단순 작업" },
  "单车道": { "zh-CN": "单车道", ja: "シングルレーン", en: "Single lane", ko: "단일 레인" },
  "并行车道": { "zh-CN": "并行车道", ja: "並列レーン", en: "Parallel lanes", ko: "병렬 레인" },
  "基线": { "zh-CN": "基线", ja: "ベースライン", en: "Baseline", ko: "기준선" },
  "规划": { "zh-CN": "规划", ja: "計画", en: "Planning", ko: "계획" },
  "范围": { "zh-CN": "范围", ja: "スコープ", en: "Scope", ko: "범위" },
  "深挖": { "zh-CN": "深挖", ja: "深掘り調査", en: "Deep probe", ko: "심층 탐색" },
  "实现": { "zh-CN": "实现", ja: "実装", en: "Implementation", ko: "구현" },
  "独立评审": { "zh-CN": "独立评审", ja: "独立レビュー", en: "Independent review", ko: "독립 검토" },
  "独立复验": { "zh-CN": "独立复验", ja: "独立検証", en: "Fresh verification", ko: "독립 검증" },
  "验证": { "zh-CN": "验证", ja: "検証", en: "Verification", ko: "검증" },
  "终审": { "zh-CN": "终审", ja: "最終審査", en: "Final judgment", ko: "최종 심사" },
  "收敛清扫": { "zh-CN": "收敛清扫", ja: "収束チェック", en: "Convergence sweep", ko: "수렴 점검" },
  "目标核对": { "zh-CN": "目标核对", ja: "目標確認", en: "Goal check", ko: "목표 확인" },
};

export const builtinWorkflowRoleNames: Record<string, Record<Locale, string>> = {
  general: { "zh-CN": "通用执行者", ja: "汎用実行エージェント", en: "General executor", ko: "일반 실행자" },
  researcher: { "zh-CN": "研究员", ja: "リサーチャー", en: "Researcher", ko: "리서처" },
  explore: { "zh-CN": "探索者", ja: "エクスプローラー", en: "Explorer", ko: "탐색자" },
  planner: { "zh-CN": "规划者", ja: "プランナー", en: "Planner", ko: "플래너" },
  scoper: { "zh-CN": "范围审查员", ja: "スコープレビュアー", en: "Scoper", ko: "범위 검토자" },
  "depth-prober": { "zh-CN": "深度探查员", ja: "深掘り調査担当", en: "Depth prober", ko: "심층 탐색자" },
  implementer: { "zh-CN": "实现者", ja: "実装担当", en: "Implementer", ko: "구현자" },
  reviewer: { "zh-CN": "独立评审员", ja: "独立レビュアー", en: "Independent reviewer", ko: "독립 검토자" },
  verifier: { "zh-CN": "验证员", ja: "検証担当", en: "Verifier", ko: "검증자" },
  "fresh-verifier": { "zh-CN": "独立复验员", ja: "独立再検証担当", en: "Fresh verifier", ko: "독립 재검증자" },
  juror: { "zh-CN": "终审员", ja: "最終審査担当", en: "Juror", ko: "최종 심사자" },
  sweeper: { "zh-CN": "收敛检查员", ja: "収束チェッカー", en: "Convergence sweeper", ko: "수렴 점검자" },
  "goal-checker": { "zh-CN": "目标核对员", ja: "目標確認担当", en: "Goal checker", ko: "목표 확인자" },
};

export const builtinWorkflowDescriptionsByChinese: Record<string, Record<Locale, string>> = {
  "负责处理完整委派任务并向主 Agent 汇报。": {
    "zh-CN": "负责处理完整委派任务并向主 Agent 汇报。",
    ja: "委任されたタスク全体を処理し、メイン Agent に報告します。",
    en: "Handles full delegated tasks and reports back to the main Agent.",
    ko: "위임된 전체 작업을 처리하고 메인 Agent에 보고합니다.",
  },
  "只读检索、分析并提供证据。": {
    "zh-CN": "只读检索、分析并提供证据。",
    ja: "読み取り専用で検索・分析し、根拠を提示します。",
    en: "Searches, analyzes, and provides evidence in read-only mode.",
    ko: "읽기 전용으로 검색 및 분석하고 근거를 제공합니다.",
  },
  "整理有序计划、风险和验证方式。": {
    "zh-CN": "整理有序计划、风险和验证方式。",
    ja: "順序立てた計画、リスク、検証方法を整理します。",
    en: "Organizes ordered plans, risks, and verification steps.",
    ko: "체계적인 계획, 위험 요소 및 검증 방법을 정리합니다.",
  },
  "明确允许修改的范围和排除项。": {
    "zh-CN": "明确允许修改的范围和排除项。",
    ja: "変更を許可する範囲と除外項目を明確にします。",
    en: "Defines allowed modification scope and explicit exclusions.",
    ko: "수정 허용 범위와 제외 항목을 명확히 정의합니다.",
  },
  "验证计划依赖的关键假设。": {
    "zh-CN": "验证计划依赖的关键假设。",
    ja: "計画が依存する重要な前提を検証します。",
    en: "Verifies key assumptions that the plan relies on.",
    ko: "계획이 의존하는 핵심 가정을 검증합니다.",
  },
  "按所属工作范围实现任务。": {
    "zh-CN": "按所属工作范围实现任务。",
    ja: "割り当てられた範囲に従ってタスクを実装します。",
    en: "Implements tasks within the assigned scope.",
    ko: "할당된 작업 범위 내에서 작업을 구현합니다.",
  },
  "独立检查正确性、安全性和一致性。": {
    "zh-CN": "独立检查正确性、安全性和一致性。",
    ja: "正確性・安全性・一貫性を独立して確認します。",
    en: "Independently reviews correctness, safety, and consistency.",
    ko: "정확성, 안전성 및 일관성을 독립적으로 검토합니다.",
  },
  "执行验证命令并报告退出码。": {
    "zh-CN": "执行验证命令并报告退出码。",
    ja: "検証コマンドを実行し、終了コードを報告します。",
    en: "Runs verification commands and reports exit codes.",
    ko: "검증 명령을 실행하고 종료 코드를 보고합니다.",
  },
  "由独立执行者复跑验证。": {
    "zh-CN": "由独立执行者复跑验证。",
    ja: "独立した実行者が検証を再実行します。",
    en: "Re-runs verification using an independent executor.",
    ko: "독립 실행자가 검증을 다시 실행합니다.",
  },
  "根据证据检查目标是否达成。": {
    "zh-CN": "根据证据检查目标是否达成。",
    ja: "根拠に基づいて目標が達成されたかを確認します。",
    en: "Checks whether the goal is met based on evidence.",
    ko: "근거를 바탕으로 목표 달성 여부를 확인합니다.",
  },
  "检查调用方、同类模块和遗留项。": {
    "zh-CN": "检查调用方、同类模块和遗留项。",
    ja: "呼び出し元・同種モジュール・残存項目を確認します。",
    en: "Checks callers, peer modules, and leftover references.",
    ko: "호출자, 유사 모듈 및 잔여 항목을 확인합니다.",
  },
  "逐条核对用户目标及证据。": {
    "zh-CN": "逐条核对用户目标及证据。",
    ja: "ユーザーの目標と根拠を項目ごとに照合します。",
    en: "Checks each user goal against verified evidence.",
    ko: "사용자 목표와 근거를 항목별로 대조합니다.",
  },
};
