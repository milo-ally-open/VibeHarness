import { spawn, type ChildProcess } from "node:child_process";
import { createServer } from "node:net";
import { mkdir, mkdtemp, rm } from "node:fs/promises";
import { createRequire } from "node:module";
import { join, resolve } from "node:path";
import { readFile, writeFile } from "node:fs/promises";
import { startApprovalSmokeProvider } from "./approvalSmokeProvider.js";
import { smokeMarketplace } from "./marketplaceSmoke.js";
import { smokeComposer } from "./composerSmoke.js";
import { startOAuthSmokeFixture } from "./oauthSmokeFixture.js";

const root = resolve(import.meta.dir, "../..");
const electron = createRequire(import.meta.url)("electron") as string;
await mkdir(join(root, ".vibeharness-cache"), { recursive: true });
const profile = await mkdtemp(join(root, ".vibeharness-cache", "desktop-smoke-"));
for (const name of ["workspace", "tmp", "data", "home"]) await mkdir(join(profile, name));
if (process.argv.includes("--sidebar")) {
  await mkdir(join(profile, "other-workspace"));
  await mkdir(join(profile, "data", "desktop"), { recursive: true });
  await writeFile(join(profile, "data", "desktop", "workspaces.json"), JSON.stringify([
    join(profile, "workspace"), join(profile, "other-workspace"),
  ]));
}

const port = await new Promise<number>((resolvePort, reject) => {
  const server = createServer();
  server.once("error", reject);
  server.listen(0, "127.0.0.1", () => {
    const address = server.address();
    if (!address || typeof address === "string") return reject(new Error("No debug port."));
    server.close(() => resolvePort(address.port));
  });
});
const env: NodeJS.ProcessEnv = {
  ...process.env,
  VIBEHARNESS_SMOKE_ROOT: profile,
  VIBEHARNESS_HOME: join(profile, "data"),
  VIBEHARNESS_SMOKE_PORT: String(port),
  VIBEHARNESS_PROJECT_ROOT: root,
  VIBEHARNESS_WORKSPACE_ROOT: join(profile, "workspace"),
  VIBEHARNESS_BUN_EXECUTABLE: process.execPath,
  VIBEHARNESS_DEV_MODE: "0",
  VIBEHARNESS_GOOGLE_CLIENT_ID: "smoke-google-client",
  VIBEHARNESS_GOOGLE_CLIENT_SECRET: "smoke-google-secret",
  XDG_DATA_HOME: join(profile, "data", "data"),
  USERPROFILE: join(profile, "home"),
  HOME: join(profile, "home"),
  VIBEHARNESS_CONFIG_DIR: join(profile, "data", "data"),
  LOCALAPPDATA: join(profile, "data", "data"),
  TEMP: join(profile, "tmp"),
  TMP: join(profile, "tmp"),
  TMPDIR: join(profile, "tmp"),
};
for (const key of ["ELECTRON_RUN_AS_NODE", "OPENAI_API_KEY", "GEMINI_API_KEY", "GOOGLE_API_KEY",
  "ANTHROPIC_API_KEY", "DEEPSEEK_API_KEY", "VIBEHARNESS_CREDENTIALS_KEY", "VIBEHARNESS_HOST_TOKEN"]) delete env[key];

type Desktop = {
  child: ChildProcess;
  socket: WebSocket;
  output: () => string;
  evaluate: <T>(expression: string) => Promise<T>;
  close: () => Promise<void>;
};

async function startDesktop(): Promise<Desktop> {
  const child = spawn(electron, ["--no-sandbox", join(root, "test/desktop/smokeMain.cjs")], {
    cwd: root, env, stdio: ["ignore", "pipe", "pipe"],
  });
  let output = "";
  for (const stream of [child.stdout, child.stderr]) stream?.on("data", (chunk) => {
    output = (output + String(chunk)).slice(-12000);
  });
  try {
    let target: { webSocketDebuggerUrl: string; url: string } | undefined;
    for (let attempt = 0; attempt < 120; attempt++) {
      if (child.exitCode !== null) throw new Error(`Electron exited with ${child.exitCode}.`);
      try {
        const targets = await fetch(`http://127.0.0.1:${port}/json/list`).then((response) => response.json()) as NonNullable<typeof target>[];
        target = targets.find((item) => item.url.startsWith("http://127.0.0.1:"));
        if (target?.webSocketDebuggerUrl) break;
      } catch { /* Electron is starting. */ }
      await Bun.sleep(500);
    }
    if (!target) throw new Error("Electron renderer did not become available.");
    const socket = new WebSocket(target.webSocketDebuggerUrl);
    await new Promise<void>((resolveOpen, reject) => {
      socket.addEventListener("open", () => resolveOpen(), { once: true });
      socket.addEventListener("error", reject, { once: true });
    });
    let sequence = 0;
    const pending = new Map<number, {
      resolve: (value: unknown) => void;
      reject: (error: Error) => void;
      timer: ReturnType<typeof setTimeout>;
    }>();
    socket.addEventListener("message", (event) => {
      const message = JSON.parse(String(event.data)) as { id?: number; result?: unknown; error?: { message: string } };
      if (message.id === undefined) return;
      const request = pending.get(message.id);
      if (!request) return;
      pending.delete(message.id);
      clearTimeout(request.timer);
      if (message.error) request.reject(new Error(message.error.message));
      else request.resolve(message.result);
    });
    socket.addEventListener("close", () => {
      for (const request of pending.values()) {
        clearTimeout(request.timer);
        request.reject(new Error("Electron debugger closed."));
      }
      pending.clear();
    });
    const evaluate = async <T>(expression: string): Promise<T> => {
      if (socket.readyState !== WebSocket.OPEN) throw new Error("Electron debugger is not open.");
      const id = ++sequence;
      const result = await new Promise<{ result: { value: T }; exceptionDetails?: unknown }>((resolveResult, reject) => {
        const timer = setTimeout(() => {
          pending.delete(id);
          reject(new Error(`Electron debugger evaluation timed out after 30 seconds: ${expression.slice(0, 240)}`));
        }, 30_000);
        pending.set(id, { resolve: (value) => resolveResult(value as { result: { value: T } }), reject, timer });
        try {
          socket.send(JSON.stringify({ id, method: "Runtime.evaluate", params: { expression, returnByValue: true, awaitPromise: true } }));
        } catch (error) {
          clearTimeout(timer);
          pending.delete(id);
          reject(error instanceof Error ? error : new Error(String(error)));
        }
      });
      if (result.exceptionDetails) throw new Error(JSON.stringify(result.exceptionDetails));
      return result.result.value;
    };
    return {
      child, socket, evaluate, output: () => output,
      async close() {
        await Promise.race([
          evaluate(`window.vibeHarness.controlWindow("close")`).catch(() => undefined),
          Bun.sleep(2_000),
        ]);
        for (let i = 0; i < 40 && child.exitCode === null; i++) await Bun.sleep(250);
        socket.close();
        if (child.exitCode === null) child.kill();
      },
    };
  } catch (error) {
    child.kill();
    throw new Error(`${String(error)}\n${output}`);
  }
}

let desktop: Desktop | undefined;
let fixture: ReturnType<typeof startApprovalSmokeProvider> | undefined;
let oauthFixture: Awaited<ReturnType<typeof startOAuthSmokeFixture>> | undefined;
let passed = false;
try {
  const waitFor = async <T>(expression: string, expected: T) => {
    for (let i = 0; i < 80; i++) {
      if (await desktop!.evaluate<T>(expression) === expected) return;
      await Bun.sleep(250);
    }
    throw new Error(`Timed out waiting for ${expression} to equal ${String(expected)}.`);
  };
  const click = async (selector: string) => {
    for (let attempt = 0; attempt < 20; attempt++) {
      const clicked = await desktop!.evaluate<boolean>(`(() => { const b = document.querySelector(${JSON.stringify(selector)}); if (!b?.isConnected) return false; b.click(); return true; })()`);
      if (clicked) return;
      await Bun.sleep(100);
    }
    throw new Error(`Missing button ${selector} after waiting for transient renderer updates.`);
  };
  const rowCount = `document.querySelectorAll('.mc-convpanel__itemrow').length`;
  const newChat = 'button[aria-label*="新建对话"]';
  if (process.argv.includes("--providers")) {
    oauthFixture = await startOAuthSmokeFixture(join(profile, "data", "data"));
    await mkdir(join(profile, "data", "desktop"), { recursive: true });
    await writeFile(join(profile, "data", "desktop", "browser-settings.json"), JSON.stringify({
      openLinksInEmbeddedBrowser: true,
      useEmbeddedBrowserForOAuth: false,
      persistCookiesAndStorage: true,
      searchEngine: "google",
      homeUrl: "https://www.google.com",
      userAgentMode: "default",
      blockPopups: false,
      pageZoom: 1,
      oauthBrowserPreferenceVersion: 1,
    }));
    env.VIBEHARNESS_SMOKE_OAUTH_URL = oauthFixture.url.origin;
    env.VIBEHARNESS_CREDENTIALS_KEY = oauthFixture.key;
  }
  if (process.argv.includes("--git")) {
    const workspace = join(profile, "workspace");
    const git = (...args: string[]) => {
      const result = Bun.spawnSync(["git", "-C", workspace, ...args]);
      if (result.exitCode !== 0) throw new Error(`Git fixture failed: ${result.stderr.toString()}`);
    };
    git("init");
    await writeFile(join(workspace, "sample.txt"), "original\n");
    git("add", "sample.txt");
    git("-c", "user.name=Smoke", "-c", "user.email=smoke@example.invalid", "commit", "-m", "Initial");
    await writeFile(join(workspace, "sample.txt"), "staged\n");
    git("add", "sample.txt");
    await writeFile(join(workspace, "sample.txt"), "working\n");
    await writeFile(join(workspace, "untracked.txt"), "new\n");
  }
  if (process.argv.includes("--workspace-editor")) {
    const workspace = join(profile, "workspace");
    const monacoFile = join(workspace, "monaco-smoke.ts");
    await writeFile(monacoFile, 'export const monacoSmoke = "before";\n');
    const git = (...args: string[]) => {
      const result = Bun.spawnSync(["git", "-C", workspace, ...args]);
      if (result.exitCode !== 0) throw new Error(`Monaco fixture Git failed: ${result.stderr.toString()}`);
    };
    git("init");
    git("add", "monaco-smoke.ts");
    git("-c", "user.name=Smoke", "-c", "user.email=smoke@example.invalid", "commit", "-m", "Monaco smoke fixture");
    await writeFile(monacoFile, 'export const monacoSmoke = "after";\n');
  }
  desktop = await startDesktop();
  await waitFor(`Boolean(document.querySelector(${JSON.stringify(newChat)}))`, true);
  if (!oauthFixture && !process.argv.includes("--media") && !process.argv.includes("--marketplace")
    && !process.argv.includes("--composer") && !process.argv.includes("--workspace-editor")) {
  await waitFor(rowCount, 0);
  await click(newChat);
  await waitFor(rowCount, 1);
  await click(newChat);
  await waitFor(rowCount, 2);
  const activeIndex = `Array.from(document.querySelectorAll('.mc-convpanel__item')).findIndex(b => b.getAttribute('data-active') === 'true')`;
  const previousIndex = await desktop.evaluate<number>(activeIndex);
  await waitFor(`Boolean(document.querySelector('.mc-convpanel__itemrow .mc-convpanel__item[data-active="false"]'))`, true);
  await click('.mc-convpanel__itemrow .mc-convpanel__item[data-active="false"]');
  await waitFor(activeIndex, previousIndex === 0 ? 1 : 0);
  await desktop.close();
  desktop = await startDesktop();
  await waitFor(rowCount, 2);
  if (!await desktop.evaluate<boolean>(`Boolean(document.querySelector('.mc-convpanel__item[data-active="true"]'))`)) {
    await waitFor(`Boolean(document.querySelector('.mc-convpanel__itemrow .mc-convpanel__item'))`, true);
    await click('.mc-convpanel__itemrow .mc-convpanel__item');
    await waitFor(`Boolean(document.querySelector('.mc-convpanel__item[data-active="true"]'))`, true);
  }
  const deleteActive = '.mc-convpanel__itemrow:has(.mc-convpanel__item[data-active="true"]) button[title="删除会话"]';
  for (const remaining of [1, 0]) {
    await waitFor(`Boolean(document.querySelector(${JSON.stringify(deleteActive)}))`, true);
    await click(deleteActive);
    await waitFor(`Boolean(document.querySelector('.mc-session-delete-dialog'))`, true);
    await click('.mc-session-delete-dialog .btn-danger');
    await waitFor(rowCount, remaining);
  }
  await desktop.close();
  desktop = await startDesktop();
  await waitFor(`Boolean(document.querySelector(${JSON.stringify(newChat)}))`, true);
  await waitFor(rowCount, 0);
  console.log("Electron conversation creation, switching, deletion and restart passed.");
  }
  if (process.argv.includes("--composer")) await smokeComposer(desktop);
  if (process.argv.includes("--sidebar")) {
    await click('button[aria-label="折叠工作区 workspace"]');
    const collapsed = `Boolean(document.querySelector('.mc-convpanel__collapse[data-open="false"][inert]'))`;
    await waitFor(collapsed, true);
    await click('button[aria-label="展开工作区 workspace"]');
    await waitFor(`Boolean(document.querySelector('button[aria-label="折叠工作区 workspace"]'))`, true);
    await click('button[aria-label="在 other-workspace 新建对话"]');
    const otherGroup = '.mc-convpanel__group:has(button[aria-label="在 other-workspace 新建对话"])';
    await waitFor(`Boolean(document.querySelector('${otherGroup} .mc-convpanel__item[data-active="true"]'))`, true);
    await click('button[aria-label="在 workspace 新建对话"]');
    await waitFor(`Boolean(document.querySelector('${otherGroup} .mc-convpanel__item[data-active="false"]'))`, true);
    await click(`${otherGroup} .mc-convpanel__rowbtn--rename`);
    await desktop.evaluate(`(() => {
      const input = document.querySelector('.mc-session-rename-input');
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(input, 'Inactive renamed');
      input.dispatchEvent(new Event('input', { bubbles: true }));
    })()`);
    await click('.mc-session-delete-dialog .btn-primary');
    await waitFor(`Boolean(document.querySelector('${otherGroup} .mc-convpanel__itemtitle')?.textContent.includes('Inactive renamed'))`, true);
    await click(`${otherGroup} button[title="删除会话"]`);
    await click('.mc-session-delete-dialog .btn-danger');
    await waitFor(`document.querySelectorAll('${otherGroup} .mc-convpanel__item').length`, 0);
    console.log("Electron inactive workspace conversation rename and deletion passed.");
  }
  if (process.argv.includes("--workspace-editor")) {
    const inspectorVisible = await desktop.evaluate<boolean>(`(() => {
      const panel = document.querySelector('.mc-panel--inspector');
      return Boolean(panel && getComputedStyle(panel).display !== 'none' && panel.getBoundingClientRect().width > 0);
    })()`);
    if (!inspectorVisible) await click('button[title="切换检查器"]');
    await waitFor(`getComputedStyle(document.querySelector('.mc-panel--inspector')).display !== 'none'`, true);
    const openedFiles = await desktop.evaluate<boolean>(`(() => {
      const button = document.querySelector('.inspector-tools__card');
      if (!button) return false; button.click(); return true;
    })()`);
    if (!openedFiles) throw new Error("Workspace file tool was unavailable in Inspector.");
    await waitFor(`Boolean(document.querySelector('.workspace-panel'))`, true);
    await waitFor(`Boolean(document.querySelector('.workspace-tree__row[title="monaco-smoke.ts"]'))`, true);
    const openedTextFile = await desktop.evaluate<boolean>(`(() => {
      const rows = [...document.querySelectorAll('.workspace-tree__row[title="monaco-smoke.ts"]')];
      const row = rows.at(-1);
      if (!row) return false; row.click(); return true;
    })()`);
    if (!openedTextFile) throw new Error("Monaco smoke file was missing from the workspace tree.");
    await waitFor(`Boolean(document.querySelector('.workspace-editor__surface .monaco-editor .view-lines')?.textContent.includes('monacoSmoke'))`, true);
    const editorState = await desktop.evaluate<{ text: string; failed: boolean }>(`JSON.parse(JSON.stringify({
      text: document.querySelector('.workspace-editor__surface .monaco-editor .view-lines')?.textContent ?? '',
      failed: Boolean(document.querySelector('.workspace-editor__crash-fallback')),
    }))`);
    if (!editorState.text.includes('after') || editorState.failed) {
      throw new Error(`Workspace Monaco editor did not render the opened TypeScript file: ${JSON.stringify(editorState)}`);
    }
    console.log("Electron workspace Monaco editor and lazy module load passed.");
  }
  if (oauthFixture) {
    await waitFor(`Boolean(document.querySelector('button[aria-label="设置"]'))`, true);
    await click('button[aria-label="设置"]');
    const clickText = async (selector: string, text: string) => {
      await waitFor(`Boolean([...document.querySelectorAll(${JSON.stringify(selector)})].find(b => b.textContent.includes(${JSON.stringify(text)}) && !b.disabled))`, true);
      const clicked = await desktop!.evaluate<boolean>(`(() => {
        const button = [...document.querySelectorAll(${JSON.stringify(selector)})].find(b => b.textContent.includes(${JSON.stringify(text)}) && !b.disabled);
        if (!button || button.disabled) return false; button.click(); return true;
      })()`);
      if (!clicked) throw new Error(`Missing enabled button: ${text}`);
    };
    await clickText('.mc-settings__navitem', '模型');
    await waitFor(`Boolean(document.querySelector('#openai-content'))`, true);
    // Loading the catalog must invalidate the seeded expired grant.
    for (let attempt = 0; attempt < 12 && oauthFixture.seen.revoked === 0; attempt++) await Bun.sleep(250);
    if (!oauthFixture.seen.revoked) {
      const state = await desktop.evaluate<string>(`Promise.all([
        fetch('/api/openai/profile').then(r => r.text()),
        fetch('/api/openai/models').then(r => r.text())
      ]).then(x => JSON.stringify(x))`);
      throw new Error(`Expired OpenAI grant was not refreshed: ${state}`);
    }
    await waitFor(`Boolean([...document.querySelectorAll('#openai-content button')].find(b => b.textContent.includes('OAuth 登录') && !b.disabled))`, true);
    await clickText('#openai-content button', 'OAuth 登录');
    await waitFor(`Boolean(document.querySelector('#openai-content')?.textContent.includes('gpt-smoke'))`, true);
    if (oauthFixture.seen.handoffs !== 1 || oauthFixture.seen.exchanges !== 1 || !oauthFixture.seen.models) {
      throw new Error("OAuth browser bridge, exchange or catalog was not exercised.");
    }
    await click('#openai-content .mc-connection-models summary');
    await clickText('#openai-content button', '刷新');
    await clickText('#openai-content button', '断开');
    await waitFor(`Boolean([...document.querySelectorAll('#openai-content button')].find(b => b.textContent.includes('OAuth 登录') && !b.disabled))`, true);
    console.log("Electron OpenAI invalid_grant, browser bridge, reconnect, catalog refresh and disconnect passed with local OAuth fixture.");
    for (const vendor of ["google", "anthropic", "deepseek"] as const) {
      const section = `#${vendor}-content`;
      await click(`button[aria-controls="${vendor}-content"]`);
      if (vendor !== "deepseek") {
        await clickText(`${section} button`, "OAuth 登录");
        await waitFor(`Boolean([...document.querySelectorAll('${section} button')].find(b => b.textContent.includes('断开') && !b.disabled))`, true);
        await clickText(`${section} button`, "重新登录");
        await waitFor(`Boolean([...document.querySelectorAll('${section} button')].find(b => b.textContent.includes('断开') && !b.disabled))`, true);
        await clickText(`${section} button`, "断开");
        await waitFor(`Boolean([...document.querySelectorAll('${section} button')].find(b => b.textContent.includes('OAuth 登录') && !b.disabled))`, true);
        if (oauthFixture.providers[vendor].handoffs !== 2) throw new Error(`${vendor} OAuth bridge was not exercised twice.`);
      }
      await desktop.evaluate(`(() => {
        const input = document.querySelector('${section} input[type="password"]');
        Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(input, 'smoke-key');
        input.dispatchEvent(new Event('input', { bubbles: true }));
      })()`);
      await clickText(`${section} button`, "保存 Key");
      await waitFor(`Boolean([...document.querySelectorAll('${section} button')].find(b => b.textContent.includes('清除') && !b.disabled))`, true);
      await click(`${section} .mc-connection-models summary`);
      await clickText(`${section} button`, "刷新");
      await waitFor(`document.querySelector('${section} .mc-connection-models')?.textContent.includes('${vendor === "google" ? "gemini-4-carbon" : vendor === "anthropic" ? "claude" : "deepseek"}-smoke')`, true);
      if (!oauthFixture.providers[vendor].models) throw new Error(`${vendor} model discovery was not exercised.`);
      await clickText(`${section} button`, "清除");
      await waitFor(`!document.querySelector('${section}')?.textContent.includes('已配置 API Key')`, true);
      console.log(`Electron ${vendor} connection, catalog refresh and disconnect passed with local fixtures.`);
    }
  }
  if (process.argv.includes("--marketplace")) await smokeMarketplace(desktop);
  if (process.argv.includes("--git")) {
    await click('button[aria-label="Git"]');
    await waitFor(`document.querySelectorAll('.git-change-group').length`, 2);
    await click('.git-change-group .git-change-row__select');
    await waitFor(`Boolean(document.querySelector('.vh-git-diff__row[data-kind="add"]')?.textContent.includes('staged'))`, true);
    await desktop.evaluate(`document.querySelectorAll('.git-change-group .git-change-row__select')[1].click(); true`);
    await waitFor(`Boolean(document.querySelector('.vh-git-diff__row[data-kind="add"]')?.textContent.includes('working'))`, true);
    await click('.git-tabs button:nth-child(2)');
    await waitFor(`Boolean(document.querySelector('.git-history-entry'))`, true);
    await click('.git-history-entry');
    await waitFor(`Boolean(document.querySelector('.vh-git-diff__row[data-kind="add"]')?.textContent.includes('original'))`, true);
    const originalBranch = await desktop.evaluate<string>(`document.querySelector('.git-branch-select').textContent.trim()`);
    await click('.git-toolbar .btn-quiet');
    await waitFor(`Boolean(document.querySelector('.git-branch-dialog[open]'))`, true);
    await desktop.evaluate(`(() => {
      const input = document.querySelector('.git-branch-dialog form input[aria-label]');
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(input, 'smoke-branch');
      input.dispatchEvent(new Event('input', { bubbles: true }));
    })()`);
    await click('.git-branch-dialog form button[type="submit"]');
    await waitFor(`!document.querySelector('.git-branch-dialog')`, true);
    await waitFor(`document.querySelector('.git-branch-select')?.textContent.includes('smoke-branch')`, true);
    await click('.git-toolbar .btn-quiet');
    await waitFor(`Boolean(document.querySelector('.git-branch-dialog[open]'))`, true);
    const originalBranchOption = `[...document.querySelectorAll('.git-branch-dialog [role="option"]')].find(button => button.textContent.includes(${JSON.stringify(originalBranch)}))`;
    await waitFor(`Boolean(${originalBranchOption})`, true);
    await desktop.evaluate(`(${originalBranchOption}).click()`);
    await waitFor(`document.querySelector('.git-branch-select')?.textContent.includes(${JSON.stringify(originalBranch)})`, true);
    console.log("Electron staged, working-tree and commit diffs, branch creation and switching passed.");
  }
  if (process.argv.includes("--workflow")) {
    await click('button[aria-label="Agent 架构"]');
    await waitFor(`Boolean(document.querySelector('.mc-workflow-editor__toolbar button:not(:disabled)')) && document.querySelectorAll('.mc-workflow-node').length > 0`, true);
    await click('.mc-arch__groupadd');
    await waitFor(`Boolean(document.querySelector('.git-confirm-dialog[role="dialog"]'))`, true);
    await desktop.evaluate(`document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })); true`);
    await waitFor(`!document.querySelector('.git-confirm-dialog[role="dialog"]')`, true);
    await click('.mc-arch__groupadd');
    await desktop.evaluate(`(() => {
      const input = document.querySelector('.git-confirm-dialog[role="dialog"] input');
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(input, 'Smoke profile');
      input.dispatchEvent(new Event('input', { bubbles: true }));
    })()`);
    await click('.git-confirm-dialog[role="dialog"] button[type="submit"]');
    await waitFor(`Boolean([...document.querySelectorAll('.mc-arch__roleitem')].find(e => e.textContent.includes('Smoke profile')))`, true);
    await click('.mc-arch__roledelete');
    await waitFor(`Boolean(document.querySelector('.git-confirm-dialog[role="alertdialog"]'))`, true);
    await click('.git-confirm-dialog .btn-danger');
    await waitFor(`!document.querySelector('.mc-arch__roledelete')`, true);
    console.log("Electron workflow profile creation, cancellation and deletion passed.");
    const keyboardSelection = await desktop.evaluate<boolean>(`(() => {
      const nodes = [...document.querySelectorAll('.mc-workflow-node')];
      if (nodes.length < 2) return false;
      nodes[0].focus();
      nodes[0].dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
      return true;
    })()`);
    if (!keyboardSelection) throw new Error("Workflow keyboard selection could not be exercised.");
    await waitFor(`document.querySelectorAll('.mc-workflow-node[aria-pressed="true"]').length === 1`, true);
    await desktop.evaluate(`(() => { const node = document.querySelectorAll('.mc-workflow-node')[1];
      node.focus(); node.dispatchEvent(new KeyboardEvent('keydown', { key: ' ', shiftKey: true, bubbles: true })); return true; })()`);
    await waitFor(`document.querySelectorAll('.mc-workflow-node[aria-pressed="true"]').length === 2`, true);
    await desktop.evaluate(`document.querySelector('.mc-workflow-node').click(); true`);
    const nodes = `document.querySelectorAll('.mc-workflow-node').length`;
    const before = await desktop.evaluate<number>(nodes);
    await click('.mc-workflow-editor__toolbar button');
    await waitFor(nodes, before + 1);
    await click('button[aria-label="撤销"]');
    await waitFor(nodes, before);
    await click('button[aria-label="重做"]');
    await waitFor(nodes, before + 1);
    await desktop.evaluate(`document.querySelector('.mc-workflow-canvas').focus();
      document.querySelector('.mc-workflow-canvas').dispatchEvent(new KeyboardEvent('keydown', {key:'z', ctrlKey:true, bubbles:true})); true`);
    await waitFor(nodes, before);
    console.log("Electron workflow editing, undo, redo and keyboard shortcuts passed.");
    await desktop.evaluate(`(() => {
      const original = window.fetch.bind(window);
      window.__workflowExpected = null;
      window.__workflowHeld = false;
      window.fetch = async (...args) => {
        const response = await original(...args);
        if (String(args[0]).includes('/api/workflow?profile=minimal')) {
          window.__workflowHeld = true;
          await new Promise(resolve => { window.__releaseWorkflow = resolve; });
        }
        return response;
      };
      window.__restoreWorkflowFetch = () => { window.fetch = original; window.__releaseWorkflow?.(); };
      return original('/api/workflow?profile=complex').then(r => r.json()).then(r => {
        window.__workflowExpected = r.document.nodes.map(n => n.id).sort().join(',');
        return true;
      });
    })()`);
    const selectProfile = (id: string) => `(() => {
      const b = [...document.querySelectorAll('.mc-arch__roleitem')].find(e => e.textContent.includes('${id}'));
      if (!b) return false; b.click(); return true;
    })()`;
    if (!await desktop.evaluate<boolean>(selectProfile("minimal"))) throw new Error("Missing minimal profile.");
    await waitFor(`window.__workflowHeld === true`, true);
    if (!await desktop.evaluate<boolean>(selectProfile("complex"))) throw new Error("Missing complex profile.");
    const correctGraph = `[...document.querySelectorAll('[data-node-id]')].map(n => n.dataset.nodeId).sort().join(',') === window.__workflowExpected`;
    await waitFor(correctGraph, true);
    await desktop.evaluate(`window.__restoreWorkflowFetch(); true`);
    await Bun.sleep(500);
    await waitFor(correctGraph, true);
    console.log("Electron stale workflow responses were ignored after switching profiles.");
  }
  if (process.argv.includes("--approvals") || process.argv.includes("--media")) {
    fixture = startApprovalSmokeProvider();
    const provider = { id: "smoke", name: "Smoke", baseUrl: fixture.url.toString(), models: [{ id: "smoke-model" }] };
    const status = await desktop.evaluate<number>(`fetch('/api/providers', { method: 'POST', headers: {'Content-Type':'application/json'}, body: ${JSON.stringify(JSON.stringify(provider))} }).then(r => r.status)`);
    if (status !== 200) throw new Error(`Could not configure smoke provider: ${status}`);
    await desktop.evaluate(`location.reload(); true`).catch(() => undefined);
    await waitFor(`Boolean(document.querySelector('.mc-model-trigger'))`, true);
    await click('.mc-model-trigger');
    await waitFor(`Boolean(document.querySelector('.mc-model-popover__item'))`, true);
    const selected = await desktop.evaluate<boolean>(`(() => { const b = [...document.querySelectorAll('.mc-model-popover__item')].find(x => x.textContent.includes('smoke-model')); if (!b) return false; b.click(); return true; })()`);
    if (!selected) throw new Error("Smoke model missing from selector.");
    const sendPrompt = async (prompt: string) => {
      await desktop!.evaluate(`(() => { const t = document.querySelector('.mc-composer__input'); Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value').set.call(t, ${JSON.stringify(prompt)}); t.dispatchEvent(new Event('input', {bubbles:true})); })()`);
      await waitFor(`Boolean(document.querySelector('button[aria-label="发送"]:not(:disabled)'))`, true);
      await click('button[aria-label="发送"]');
    };
    if (process.argv.includes("--approvals")) {
    await sendPrompt("SMOKE_WRITE_PARENT");
    await waitFor(`Boolean(document.querySelector('[role="alertdialog"]'))`, true);
    await click('.mc-approval-dialog .btn-primary');
    await waitFor(`!document.querySelector('button[aria-label="停止本轮"]')`, true);
    if (await readFile(join(profile, "workspace", "parent-approval.txt"), "utf8") !== "approved") throw new Error("Parent write was not approved.");
    await waitFor(`Boolean(document.querySelector('.mc-turncheckpoint__btn--primary'))`, true);
    await click('.mc-turncheckpoint__btn--primary');
    await waitFor(`Boolean(document.querySelector('.workspace-editor__surface .monaco-diff-editor'))`, true);
    const checkpointDiff = await desktop.evaluate<{ text: string; failed: boolean }>(`JSON.parse(JSON.stringify({
      text: document.querySelector('.workspace-editor__surface .monaco-diff-editor')?.textContent ?? '',
      failed: Boolean(document.querySelector('.workspace-editor__crash-fallback')),
    }))`);
    if (!checkpointDiff.text.includes('approved') || checkpointDiff.failed) {
      throw new Error(`Workspace Monaco checkpoint diff failed to render the approved file: ${JSON.stringify(checkpointDiff)}`);
    }
    console.log("Electron checkpoint changes opened in the workspace Monaco diff editor.");
    await sendPrompt("SMOKE_DELEGATE");
    await waitFor(`Boolean(document.querySelector('[role="alertdialog"]')?.textContent.includes('task'))`, true);
    await click('.mc-approval-dialog .btn-primary');
    await waitFor(`Boolean(document.querySelector('[role="alertdialog"]')?.textContent.includes('子 Agent'))`, true);
    await click('.mc-approval-dialog .btn-primary');
    await waitFor(`!document.querySelector('button[aria-label="停止本轮"]')`, true);
    if (await readFile(join(profile, "workspace", "child-approval.txt"), "utf8") !== "approved") throw new Error("Child write was not approved.");
    await waitFor(`Boolean(document.querySelector('.subagent-session-view textarea'))`, true);
    await desktop.evaluate(`(() => { const t = document.querySelector('.subagent-session-view textarea'); Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value').set.call(t, 'SMOKE_WRITE_CHILD_FOLLOWUP'); t.dispatchEvent(new Event('input', {bubbles:true})); })()`);
    await waitFor(`Boolean(document.querySelector('button[aria-label="发送给子 Agent"]:not(:disabled)'))`, true);
    await click('button[aria-label="发送给子 Agent"]');
    await waitFor(`Boolean(document.querySelector('[role="alertdialog"]')?.textContent.includes('子 Agent'))`, true);
    await click('.mc-approval-dialog .btn-primary');
    await waitFor(`!document.querySelector('button[aria-label="停止子 Agent"]')`, true);
    if (await readFile(join(profile, "workspace", "child-followup.txt"), "utf8") !== "approved") throw new Error("Child continuation write was not approved.");
    await desktop.evaluate(`(() => { const t = document.querySelector('.subagent-session-view textarea'); Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value').set.call(t, 'SMOKE_WRITE_CHILD_DENIED'); t.dispatchEvent(new Event('input', {bubbles:true})); })()`);
    await waitFor(`Boolean(document.querySelector('button[aria-label="发送给子 Agent"]:not(:disabled)'))`, true);
    await click('button[aria-label="发送给子 Agent"]');
    await waitFor(`Boolean(document.querySelector('[role="alertdialog"]')?.textContent.includes('子 Agent'))`, true);
    await click('.mc-approval-dialog .btn-quiet');
    await waitFor(`!document.querySelector('button[aria-label="停止子 Agent"]')`, true);
    const deniedFile = Bun.file(join(profile, "workspace", "child-denied.txt"));
    if (await deniedFile.exists()) throw new Error("Denied child write was executed.");
    const setParentPermission = async (mode: string) => {
      await click('button.mc-composer__access:not(.subagent-composer *)');
      await click(`[role="menu"][aria-label="权限模式"] [data-mode="${mode}"]`);
      if (mode === "full") {
        await waitFor(`Boolean(document.querySelector('[role="alertdialog"] .btn-danger'))`, true);
        await click('[role="alertdialog"] .btn-danger');
      }
      await waitFor(`document.querySelector('button.mc-composer__access:not(.subagent-composer *)')?.getAttribute('data-mode')`, mode);
    };
    const setChildPermission = async (label: string) => {
      await click('.subagent-composer button.mc-composer__access');
      const selected = await desktop!.evaluate<boolean>(`(() => {
        const b = [...document.querySelectorAll('[role="menu"][aria-label="子 Agent 权限模式"] button')]
          .find(x => x.textContent.includes(${JSON.stringify(label)}));
        if (!b) return false; b.click(); return true;
      })()`);
      if (!selected) throw new Error(`Child permission option missing: ${label}`);
    };
    const childWrite = async (prompt: string) => {
      await desktop!.evaluate(`(() => { const t = document.querySelector('.subagent-session-view textarea'); Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value').set.call(t, ${JSON.stringify(prompt)}); t.dispatchEvent(new Event('input', {bubbles:true})); })()`);
      await waitFor(`Boolean(document.querySelector('button[aria-label="发送给子 Agent"]:not(:disabled)'))`, true);
      await click('button[aria-label="发送给子 Agent"]');
    };
    await setParentPermission("full");
    await waitFor(`document.querySelector('.subagent-composer button.mc-composer__access')?.getAttribute('data-mode')`, "full");
    await childWrite("SMOKE_CHILD_INHERIT");
    await waitFor(`Boolean(document.querySelector('button[aria-label="停止子 Agent"]'))`, true);
    await waitFor(`!document.querySelector('button[aria-label="停止子 Agent"]')`, true);
    if (await readFile(join(profile, "workspace", "child-inherit.txt"), "utf8") !== "approved") throw new Error("Inherited full permission did not execute the write.");
    await setChildPermission("每次询问");
    await waitFor(`document.querySelector('.subagent-composer button.mc-composer__access')?.getAttribute('data-mode')`, "ask");
    await childWrite("SMOKE_CHILD_OVERRIDE");
    await waitFor(`Boolean(document.querySelector('[role="alertdialog"]'))`, true);
    await click('.mc-approval-dialog .btn-primary');
    await waitFor(`!document.querySelector('button[aria-label="停止子 Agent"]')`, true);
    if (await readFile(join(profile, "workspace", "child-override.txt"), "utf8") !== "approved") throw new Error("Child override did not execute after approval.");
    await setChildPermission("继承父 Agent");
    await waitFor(`document.querySelector('.subagent-composer button.mc-composer__access')?.getAttribute('data-mode')`, "full");
    await childWrite("SMOKE_CHILD_RESET");
    await waitFor(`Boolean(document.querySelector('button[aria-label="停止子 Agent"]'))`, true);
    await waitFor(`!document.querySelector('button[aria-label="停止子 Agent"]')`, true);
    if (await readFile(join(profile, "workspace", "child-reset.txt"), "utf8") !== "approved") throw new Error("Restored inheritance did not execute the write.");
    await setParentPermission("ask");
    await waitFor(`document.querySelector('.subagent-composer button.mc-composer__access')?.getAttribute('data-mode')`, "ask");
    console.log("Electron child permission inheritance, override and reset passed.");
    }
    const toolImage = await fetch(`${fixture!.url.origin}/qr.png`).then(async (response) => {
      if (!response.ok) throw new Error(`Tool media fixture returned ${response.status}.`);
      return Buffer.from(await response.arrayBuffer());
    });
    await writeFile(join(profile, "workspace", "media-fixture.png"), toolImage);
    await sendPrompt("SMOKE_MEDIA_TOOL");
    await waitFor(`document.body.innerText.includes('Tool result received.')`, true);
    await waitFor(`!document.querySelector('button[aria-label="停止本轮"]')`, true);
    if (await desktop.evaluate<boolean>(`Boolean(document.querySelector('.mc-inline-media, .mc-toolactivity__items img'))`)) {
      throw new Error("Tool output media was rendered automatically.");
    }
    const activityOpened = await desktop.evaluate<boolean>(`(() => {
      const group = [...document.querySelectorAll('.mc-toolactivity')].at(-1);
      const button = group?.querySelector('.mc-toolactivity__head');
      if (!button || button.getAttribute('aria-expanded') !== 'false') return false;
      button.click(); return true;
    })()`);
    if (!activityOpened) throw new Error("Read tool activity was not folded by default.");
    await waitFor(`Boolean([...document.querySelectorAll('.mc-toolactivity')].at(-1)?.querySelector('.mc-toolactivity__items'))`, true);
    const toolCardOpened = await desktop.evaluate<boolean>(`(() => {
      const group = [...document.querySelectorAll('.mc-toolactivity')].at(-1);
      const button = [...(group?.querySelectorAll('.mc-toolrow__head') ?? [])].at(-1);
      if (!button || button.getAttribute('aria-expanded') !== 'false') return false;
      button.click(); return true;
    })()`);
    if (!toolCardOpened) throw new Error("Read tool result was not folded by default.");
    await waitFor(`Boolean([...document.querySelectorAll('.mc-toolactivity')].at(-1)?.querySelector('.tool-card__image-button'))`, true);
    const imageOpened = await desktop.evaluate<boolean>(`(() => {
      const group = [...document.querySelectorAll('.mc-toolactivity')].at(-1);
      const button = group?.querySelector('.tool-card__image-button');
      if (!button || !button.querySelector('img')?.alt) return false;
      button.click(); return true;
    })()`);
    if (!imageOpened) throw new Error("Read tool image preview did not include its image label.");
    await waitFor(`Boolean(document.querySelector('.tool-card__image-zoom[role="dialog"] img'))`, true);
    const zoomWidth = await desktop.evaluate<number>(`document.querySelector('.tool-card__image-zoom img')?.naturalWidth ?? 0`);
    if (zoomWidth < 1) throw new Error("Read tool image preview did not decode.");
    await desktop.evaluate(`window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))`);
    await waitFor(`!document.querySelector('.tool-card__image-zoom[role="dialog"]')`, true);
    console.log("Electron Read image stays folded until opened, then previews and closes.");
    if (process.argv.includes("--inspector")) {
      const inspectorVisible = await desktop.evaluate<boolean>(`(() => {
        const panel = document.querySelector('.mc-panel--inspector');
        return Boolean(panel && getComputedStyle(panel).display !== 'none' && panel.getBoundingClientRect().width > 0);
      })()`);
      if (!inspectorVisible) await click('button[title="切换检查器"]');
      await waitFor(`getComputedStyle(document.querySelector('.mc-panel--inspector')).display !== 'none'`, true);
      const opened = await desktop.evaluate<boolean>(`(() => {
        const tab = [...document.querySelectorAll('[role="tab"]')].find(e => e.textContent.includes('起始页'));
        if (!tab) return false; tab.click(); return true;
      })()`);
      if (!opened) throw new Error("Inspector home tab is unavailable.");
      await waitFor(`Boolean(document.querySelector('.inspector-home__chart'))`, true);
      await waitFor(`(document.querySelector('.inspector-speed')?.clientWidth ?? 0) > 0`, true);
    }
    await sendPrompt("SMOKE_MEDIA");
    if (process.argv.includes("--inspector")) {
      await waitFor(`!document.querySelector('button[aria-label="停止本轮"]')`, true);
      await Bun.sleep(500);
      const usageRoot = join(profile, "data", "data", "VibeHarness", "workspaces");
      let persistedSpeedSamples = 0;
      for await (const path of new Bun.Glob("**/*.usage.jsonl").scan({ cwd: usageRoot })) {
        const content = await Bun.file(join(usageRoot, path)).text();
        for (const line of content.split(/\r?\n/)) {
          if (!line.trim()) continue;
          try {
            const entry = JSON.parse(line) as { source?: unknown; tokensPerSecond?: unknown };
            if (entry.source === "chat" && typeof entry.tokensPerSecond === "number") persistedSpeedSamples++;
          } catch { /* Ignore incomplete trailing records in the smoke profile. */ }
        }
      }
      const inspectorState = await desktop.evaluate<string>(`JSON.stringify({
        chartVisible: Boolean(document.querySelector('.inspector-home__chart')),
        svgVisible: Boolean(document.querySelector('.inspector-speed__chart')),
        pointCount: document.querySelectorAll('.inspector-speed__chart circle').length,
        chartText: document.querySelector('.inspector-home__chart')?.innerText ?? null,
        geometry: (() => {
          const home = document.querySelector('.inspector-home');
          const card = document.querySelector('.inspector-home__chart');
          const speed = document.querySelector('.inspector-speed');
          const rect = (element) => element?.getBoundingClientRect().toJSON() ?? null;
          return {
            home: rect(home), card: rect(card), speed: rect(speed),
            speedClientWidth: speed?.clientWidth ?? null,
            homeDisplay: home ? getComputedStyle(home).display : null,
            cardDisplay: card ? getComputedStyle(card).display : null,
          };
        })(),
      })`);
      const pointCount = (JSON.parse(inspectorState) as { pointCount: number }).pointCount;
      if (persistedSpeedSamples === 0) throw new Error("Smoke provider did not persist a generation-speed sample.");
      if (pointCount === 0) {
        throw new Error(`Inspector omitted persisted generation-speed samples (${persistedSpeedSamples} available): ${inspectorState}`);
      }
      console.log("Electron generation speed chart displayed a measured model call.");
    }
    await waitFor(`document.querySelectorAll('.mc-inline-media__image img').length === 1`, true);
    await waitFor(`[...document.querySelectorAll('.mc-inline-media__image img')].every(i => i.complete && i.naturalWidth > 0)`, true);
    await click('.mc-inline-media__image');
    await waitFor(`Boolean(document.querySelector('.mc-media-preview[role="dialog"]'))`, true);
    const originalLink = await desktop.evaluate<boolean>(`(() => {
      const link = document.querySelector('.mc-media-preview a[target="_blank"]');
      if (!link) return false;
      const count = document.querySelectorAll('.mc-inline-media').length;
      let clicked;
      document.addEventListener('click', e => { clicked = e; }, { once: true, capture: true });
      link.click();
      return clicked?.defaultPrevented && document.querySelectorAll('.mc-inline-media').length === count;
    })()`);
    if (!originalLink) throw new Error("Opening the original link changed the chat media.");
    await click('.mc-media-preview button');
    await waitFor(`!document.querySelector('.mc-media-preview[role="dialog"]')`, true);
    const ordinaryLink = await desktop.evaluate<boolean>(`(() => {
      const link = [...document.querySelectorAll('.mc-markdown a')].find(a => a.textContent === '商品图片');
      if (!link || document.querySelectorAll('.mc-inline-media').length !== 1) return false;
      let prevented = true;
      const inspect = e => { prevented = e.defaultPrevented; e.preventDefault(); };
      window.addEventListener('click', inspect, { once: true });
      link.click();
      return !document.querySelector('.mc-media-preview[role="dialog"]') && document.querySelectorAll('.mc-inline-media').length === 1;
    })()`);
    if (!ordinaryLink) throw new Error("An ordinary image link was promoted into the chat.");
    const sourceLinks = await desktop.evaluate<boolean>(`(() => {
      const root = [...document.querySelectorAll('.mc-markdown')].find(e => e.textContent.includes('Original Link · preview image'));
      if (!root || root.querySelectorAll('.mc-inline-media').length !== 1) return false;
      const links = [...root.querySelectorAll('a')].filter(a => /Original Link|打开原链接/i.test(a.textContent));
      if (links.length !== 2 || root.querySelector('a img')) return false;
      for (const link of links) {
        let prevented = true;
        window.addEventListener('click', e => { prevented = e.defaultPrevented; e.preventDefault(); }, { once: true });
        link.click();
        if (document.querySelector('.mc-media-preview[role="dialog"]')) return false;
      }
      return root.querySelectorAll('.mc-inline-media').length === 1;
    })()`);
    if (!sourceLinks) throw new Error("Original links triggered a media preview.");
    console.log("Electron inline QR previews and enlargement passed.");
    if (process.argv.includes("--approvals")) {
    if (process.argv.includes("--approvals")) {
    await sendPrompt("SMOKE_WAIT");
    await waitFor(`document.body.innerText.includes('Smoke test waiting for input')`, true);
    const stopStarted = Date.now();
    await click('button[aria-label="停止本轮"]');
    await waitFor(`!document.querySelector('button[aria-label="停止本轮"], button[aria-label="正在停止本轮"]')`, true);
    if (Date.now() - stopStarted > 5_000) throw new Error("Stopping the pending tool took over five seconds.");
    await waitFor(`![...document.querySelectorAll('.mc-planconfirm__title')].some(x => x.textContent.includes('Smoke test waiting for input'))`, true);
    console.log("Electron pending tool cancellation unlocked the composer.");
    await sendPrompt("SMOKE_MEMORY");
    await waitFor(`Boolean(document.querySelector('[role="alertdialog"]')?.textContent.includes('memory_write'))`, true);
    await click('.mc-approval-dialog .btn-primary');
    await waitFor(`!document.querySelector('button[aria-label="停止本轮"]')`, true);
    const memoryRoot = join(profile, "data", ".vibeharness", "memory");
    if (!(await readFile(join(memoryRoot, "smoke-memory.md"), "utf8")).includes("Smoke memory")) {
      throw new Error("User memory was not saved to the isolated home.");
    }
    if (!(await readFile(join(memoryRoot, "MEMORY.md"), "utf8")).includes("smoke-memory")) {
      throw new Error("User memory index was not updated.");
    }
    console.log("Electron user-memory atomic write and index passed in an isolated home.");
    console.log("Electron parent and child permission dialogs and approved writes passed.");
    }
    }
  }
  passed = true;
} catch (error) {
  console.error(error);
  if (oauthFixture && desktop) {
    const openAIState = await desktop.evaluate<string>(`JSON.stringify({
      sectionPresent: Boolean(document.querySelector('#openai-content')),
      sectionText: document.querySelector('#openai-content')?.innerText ?? null,
      visibleButtons: [...(document.querySelector('#openai-content')?.querySelectorAll('button') ?? [])]
        .map(button => ({ text: button.innerText, disabled: button.disabled })),
    })`).catch(() => "unavailable");
    console.error("OAuth fixture counters:", JSON.stringify({ seen: oauthFixture.seen, providers: oauthFixture.providers }));
    console.error("OpenAI settings state:", openAIState);
    console.error("Electron process output:", desktop.output());
    console.error("Renderer URL:", await desktop.evaluate<string>("location.href").catch(() => "unavailable"));
  }
  if (process.argv.includes("--sidebar") && desktop) {
    const sidebarState = await desktop.evaluate<string>(`JSON.stringify({
      workspaceButtons: [...document.querySelectorAll('button[aria-label*="workspace"]')]
        .map(button => ({ label: button.getAttribute('aria-label'), title: button.getAttribute('title') })),
      groups: [...document.querySelectorAll('.mc-convpanel__group')].map(group => ({
        text: group.innerText,
        items: [...group.querySelectorAll('.mc-convpanel__item')].map(item => ({
          title: item.innerText,
          active: item.getAttribute('data-active'),
        })),
      })),
    })`).catch(() => "unavailable");
    console.error("Sidebar state:", sidebarState);
    console.error("Electron process output:", desktop.output());
  }
  if (process.argv.includes("--git") && desktop) {
    const gitState = await desktop.evaluate<string>(`JSON.stringify({
      gitViewPresent: Boolean(document.querySelector('.git-view')),
      gitText: document.querySelector('.git-view')?.innerText ?? null,
      changeGroups: document.querySelectorAll('.git-change-group').length,
      buttons: [...document.querySelectorAll('.git-view button')].map(button => button.innerText).slice(0, 24),
    })`).catch((cause) => String(cause));
    console.error("Git view state:", gitState);
    console.error("Electron process output:", desktop.output());
  }
  if (process.argv.includes("--workspace-editor") && desktop) {
    const workspaceState = await desktop.evaluate<string>(`JSON.stringify({
      viewport: window.innerWidth,
      panel: document.querySelector('.workspace-panel')?.innerText ?? null,
      treeRows: [...document.querySelectorAll('.workspace-tree__row')].map(row => ({ title: row.title, text: row.textContent })),
      editor: document.querySelector('.workspace-editor__surface')?.innerText ?? null,
      errors: [...document.querySelectorAll('[role="alert"]')].map(node => node.textContent),
    })`).catch(() => "unavailable");
    console.error("Workspace editor state:", workspaceState);
    console.error("Electron process output:", desktop.output());
  }
  if (desktop && (process.argv.includes("--approvals") || process.argv.includes("--marketplace") || process.argv.includes("--providers") || process.argv.includes("--workflow") || process.argv.includes("--git") || process.argv.includes("--sidebar"))) {
    console.error("Renderer state:", await desktop.evaluate<string>("document.body.innerText.slice(-6000)").catch(() => "unavailable"));
  }
  process.exitCode = 1;
} finally {
  await desktop?.close().catch(() => undefined);
  fixture?.stop(true);
  oauthFixture?.stop();
  if (passed || process.env.VIBEHARNESS_KEEP_SMOKE_PROFILE !== "1") {
    await rm(profile, { recursive: true, force: true }).catch(() => undefined);
  } else {
    console.error(`Smoke profile retained at ${profile}`);
  }
}
