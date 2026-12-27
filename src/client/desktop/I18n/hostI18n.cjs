const HOST_LOCALES = ["zh-CN", "ja", "en", "ko"];

function normalizeHostLocale(value) {
  if (typeof value !== "string") return "zh-CN";
  if (HOST_LOCALES.includes(value)) return value;
  const lower = value.toLowerCase();
  if (lower.startsWith("ja")) return "ja";
  if (lower.startsWith("ko")) return "ko";
  if (lower.startsWith("en")) return "en";
  if (lower.startsWith("zh")) return "zh-CN";
  return "zh-CN";
}

function detectSystemHostLocale(env = process.env) {
  if (env.VIBEHARNESS_LOCALE) return normalizeHostLocale(env.VIBEHARNESS_LOCALE);
  try {
    const resolved = Intl.DateTimeFormat().resolvedOptions().locale;
    return normalizeHostLocale(resolved);
  } catch {
    return "zh-CN";
  }
}

const hostMessages = {
  "zh-CN": {
    "workspace.notDirectory": "所选工作区必须是一个目录。",
    "workspace.selectTitle": "打开或新建工作区",
    "workspace.addTitle": "添加工作区",
    "terminal.workspaceOnly": "终端只能在已添加的工作区目录中启动。",
    "terminal.ptyUnavailable": "终端不可用：node-pty 加载失败（{error}）",
    "terminal.closed": "终端会话已经关闭。",
    "terminal.inputMustBeString": "终端输入必须是文本。",
    "notify.completed": "Agent 已完成本轮回复。",
    "notify.failed": "Agent 运行失败。",
    "notify.aborted": "本轮已停止。",
    "mcp.reconnectWarning": "凭据已加密保存，但部分 Agent 服务未能即时重连；请重新加载 MCP 或重启应用。",
    "dialog.addFolder": "添加文件夹",
    "dialog.uploadAttachment": "上传附件",
    "dialog.selectWallpaperImage": "选择背景图片",
    "dialog.selectWallpaperVideo": "选择背景视频",
    "dialog.imageFilter": "图片",
    "dialog.videoFilter": "视频",
    "dialog.selectNotificationSound": "选择弹窗提示音",
    "dialog.audioFilter": "音频文件",
    "dialog.selectPluginDir": "选择插件目录",
    "dialog.selectPluginFile": "选择插件入口文件",
    "dialog.pluginFilter": "插件源码",
    "dialog.selectSkillDir": "选择 Skill 目录",
    "dialog.selectSkillFile": "选择 SKILL.md",
    "dialog.skillFilter": "Skill 说明文件",
    "dialog.exportChat": "导出对话",
    "computer.overlayActive": "Agent 正在操作桌面 · 按 Esc 退出",
    "computer.overlayControlling": "Agent 正在操控桌面 · 按 Esc 退出",
    "computer.overlayStop": "停止",
    "computer.overlayExited": "已按 Esc 退出桌面控制",
    "computer.badgeDrag": "Agent · 拖拽",
    "computer.badgeHold": "Agent · 按住",
    "computer.badgeRightClick": "Agent · 右键",
    "computer.badgeTripleClick": "Agent · 三击",
    "computer.badgeDoubleClick": "Agent · 双击",
    "computer.badgeScroll": "Agent · 滚动",
    "computer.badgeBlocked": "Agent · 受阻",
    "computer.badgeClick": "Agent · 点击",
  },
  ja: {
    "workspace.notDirectory": "選択したワークスペースはフォルダーである必要があります。",
    "workspace.selectTitle": "ワークスペースを開く・作成",
    "workspace.addTitle": "ワークスペースを追加",
    "terminal.workspaceOnly": "ターミナルは登録済みのワークスペースフォルダー内でのみ起動できます。",
    "terminal.ptyUnavailable": "ターミナルを利用できません：node-pty の読み込みに失敗しました（{error}）",
    "terminal.closed": "ターミナルセッションは終了しています。",
    "terminal.inputMustBeString": "ターミナル入力はテキストである必要があります。",
    "notify.completed": "Agent が今回の応答を完了しました。",
    "notify.failed": "Agent の実行に失敗しました。",
    "notify.aborted": "このターンは停止されました。",
    "mcp.reconnectWarning": "認証情報は暗号化して保存されましたが、一部の Agent サービスにすぐ再接続できませんでした。MCP を再読み込みするかアプリを再起動してください。",
    "dialog.addFolder": "フォルダーを追加",
    "dialog.uploadAttachment": "添付ファイルをアップロード",
    "dialog.selectWallpaperImage": "背景画像を選択",
    "dialog.selectWallpaperVideo": "背景動画を選択",
    "dialog.imageFilter": "画像",
    "dialog.videoFilter": "動画",
    "dialog.selectNotificationSound": "通知サウンドを選択",
    "dialog.audioFilter": "音声ファイル",
    "dialog.selectPluginDir": "プラグインフォルダーを選択",
    "dialog.selectPluginFile": "プラグインエントリーファイルを選択",
    "dialog.pluginFilter": "プラグインソース",
    "dialog.selectSkillDir": "Skill フォルダーを選択",
    "dialog.selectSkillFile": "SKILL.md を選択",
    "dialog.skillFilter": "Skill ガイド",
    "dialog.exportChat": "会話をエクスポート",
    "computer.overlayActive": "Agent がデスクトップを操作中 · Esc で終了",
    "computer.overlayControlling": "Agent がデスクトップを操作中 · Esc で終了",
    "computer.overlayStop": "停止",
    "computer.overlayExited": "Esc でデスクトップ制御を終了しました",
    "computer.badgeDrag": "Agent · ドラッグ",
    "computer.badgeHold": "Agent · 長押し",
    "computer.badgeRightClick": "Agent · 右クリック",
    "computer.badgeTripleClick": "Agent · トリプルクリック",
    "computer.badgeDoubleClick": "Agent · ダブルクリック",
    "computer.badgeScroll": "Agent · スクロール",
    "computer.badgeBlocked": "Agent · ブロック",
    "computer.badgeClick": "Agent · クリック",
  },
  en: {
    "workspace.notDirectory": "The selected workspace must be a directory.",
    "workspace.selectTitle": "Open or create workspace",
    "workspace.addTitle": "Add workspace",
    "terminal.workspaceOnly": "Terminals can only start inside a registered workspace directory.",
    "terminal.ptyUnavailable": "Terminal unavailable: failed to load node-pty ({error})",
    "terminal.closed": "Terminal session is closed.",
    "terminal.inputMustBeString": "Terminal input must be text.",
    "notify.completed": "Agent completed this turn.",
    "notify.failed": "Agent run failed.",
    "notify.aborted": "This turn was stopped.",
    "mcp.reconnectWarning": "Credentials were encrypted and saved, but some Agent services did not reconnect immediately. Reload MCP or restart the app.",
    "dialog.addFolder": "Add folder",
    "dialog.uploadAttachment": "Upload attachment",
    "dialog.selectWallpaperImage": "Choose background image",
    "dialog.selectWallpaperVideo": "Choose background video",
    "dialog.imageFilter": "Images",
    "dialog.videoFilter": "Videos",
    "dialog.selectNotificationSound": "Choose notification sound",
    "dialog.audioFilter": "Audio files",
    "dialog.selectPluginDir": "Choose plugin directory",
    "dialog.selectPluginFile": "Choose plugin entry file",
    "dialog.pluginFilter": "Plugin source",
    "dialog.selectSkillDir": "Choose Skill directory",
    "dialog.selectSkillFile": "Choose SKILL.md",
    "dialog.skillFilter": "Skill instructions",
    "dialog.exportChat": "Export chat",
    "computer.overlayActive": "Agent is controlling desktop · Press Esc to exit",
    "computer.overlayControlling": "Agent is controlling desktop · Press Esc to exit",
    "computer.overlayStop": "Stop",
    "computer.overlayExited": "Exited desktop control via Esc",
    "computer.badgeDrag": "Agent · Drag",
    "computer.badgeHold": "Agent · Hold",
    "computer.badgeRightClick": "Agent · Right click",
    "computer.badgeTripleClick": "Agent · Triple click",
    "computer.badgeDoubleClick": "Agent · Double click",
    "computer.badgeScroll": "Agent · Scroll",
    "computer.badgeBlocked": "Agent · Blocked",
    "computer.badgeClick": "Agent · Click",
  },
  ko: {
    "workspace.notDirectory": "선택한 작업 공간은 폴더여야 합니다.",
    "workspace.selectTitle": "작업 공간 열기 또는 만들기",
    "workspace.addTitle": "작업 공간 추가",
    "terminal.workspaceOnly": "터미널은 등록된 작업 공간 폴더에서만 시작할 수 있습니다.",
    "terminal.ptyUnavailable": "터미널을 사용할 수 없습니다: node-pty 로드 실패 ({error})",
    "terminal.closed": "터미널 세션이 이미 닫혔습니다.",
    "terminal.inputMustBeString": "터미널 입력은 텍스트여야 합니다.",
    "notify.completed": "Agent가 이번 응답을 완료했습니다.",
    "notify.failed": "Agent 실행에 실패했습니다.",
    "notify.aborted": "이번 턴이 중지되었습니다.",
    "mcp.reconnectWarning": "자격 증명이 암호화되어 저장되었지만 일부 Agent 서비스에 즉시 다시 연결하지 못했습니다. MCP를 다시 로드하거나 앱을 재시작하세요.",
    "dialog.addFolder": "폴더 추가",
    "dialog.uploadAttachment": "첨부 파일 업로드",
    "dialog.selectWallpaperImage": "배경 이미지 선택",
    "dialog.selectWallpaperVideo": "배경 동영상 선택",
    "dialog.imageFilter": "이미지",
    "dialog.videoFilter": "동영상",
    "dialog.selectNotificationSound": "알림음 선택",
    "dialog.audioFilter": "오디오 파일",
    "dialog.selectPluginDir": "플러그인 폴더 선택",
    "dialog.selectPluginFile": "플러그인 진입 파일 선택",
    "dialog.pluginFilter": "플러그인 소스",
    "dialog.selectSkillDir": "Skill 폴더 선택",
    "dialog.selectSkillFile": "SKILL.md 선택",
    "dialog.skillFilter": "Skill 지침",
    "dialog.exportChat": "대화 내보내기",
    "computer.overlayActive": "Agent가 데스크톱을 제어 중 · Esc를 눌러 종료",
    "computer.overlayControlling": "Agent가 데스크톱을 제어 중 · Esc를 눌러 종료",
    "computer.overlayStop": "중지",
    "computer.overlayExited": "Esc로 데스크톱 제어를 종료했습니다",
    "computer.badgeDrag": "Agent · 드래그",
    "computer.badgeHold": "Agent · 길게 누르기",
    "computer.badgeRightClick": "Agent · 오른쪽 클릭",
    "computer.badgeTripleClick": "Agent · 세 번 클릭",
    "computer.badgeDoubleClick": "Agent · 두 번 클릭",
    "computer.badgeScroll": "Agent · 스크롤",
    "computer.badgeBlocked": "Agent · 차단됨",
    "computer.badgeClick": "Agent · 클릭",
  },
};

function translateHost(locale, key, values) {
  const normalized = normalizeHostLocale(locale);
  let text = hostMessages[normalized]?.[key] ?? hostMessages["zh-CN"]?.[key] ?? key;
  if (values) {
    for (const [name, replacement] of Object.entries(values)) {
      text = text.replaceAll(`{${name}}`, String(replacement));
    }
  }
  return text;
}

module.exports = {
  HOST_LOCALES,
  detectSystemHostLocale,
  hostMessages,
  normalizeHostLocale,
  translateHost,
};
