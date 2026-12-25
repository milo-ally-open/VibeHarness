/**
 * 浏览器控制桥（主进程）：agent 的 browser_* 工具通过本地 HTTP 调这里。
 *
 * agent 用一个「静默浏览器」：懒建的隐藏 BrowserWindow + 固定视口（AGENT_VIEWPORT），
 * 不挂在右侧面板里 —— 面板大小、面板开不开都不影响 agent 的页面布局和截图尺寸。
 * 链路：agent server(子进程) --HTTP(token)--> 本桥 --> 隐藏窗口的 webContents
 *                                             (loadURL / executeJavaScript / sendInputEvent / capturePage)
 *
 * 9 个操作：navigate / preview / snapshot / click / type / screenshot / back / reload / shrink_image
 * （shrink_image 不碰窗口：超限图片在主进程里用 nativeImage 缩图）。
 * 只监听 127.0.0.1 随机端口 + token 头校验。
 *
 * preview 服务「页面样式」：模型直接把 HTML 源码交给这个桥，它落在系统临时目录
 * （SCRATCH_ROOT，启动与退出各清空一次，不碰用户仓库），页面只活在隐藏窗口里，界面上不弹浏览器。
 * 传工作区里的 HTML 路径也行，这时同一路径段下的相对资源（css / js / 图片）一并加载。
 */
const http = require("node:http");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { spawn } = require("node:child_process");
const { randomBytes } = require("node:crypto");
const electron = require("electron");
const { buildAgentCursorScript } = require("./agentCursor.cjs");

const fsp = fs.promises;

/** agent 专属浏览器的固定视口：不跟右侧面板走，截图尺寸稳定 */
const AGENT_VIEWPORT = { width: 1280, height: 900 };

/** 快照脚本：只收可见的可交互元素（最多 200 个，文本截 120 字），ref 存 DOM 属性上（导航自动失效） */
const SNAPSHOT_SCRIPT = String.raw`(() => {
  const selector = 'a[href], button, input, textarea, select, summary, [role="button"], [role="link"], [role="checkbox"], [role="radio"], [role="textbox"], [role="combobox"], [role="menuitem"], [onclick], [tabindex]:not([tabindex="-1"]), canvas, video';
  const elements = Array.from(document.querySelectorAll(selector)).filter((el) => {
    const style = window.getComputedStyle(el);
    if (style.display === 'none' || style.visibility === 'hidden' || style.opacity === '0') return false;
    const rect = el.getBoundingClientRect();
    return rect.width > 0 && rect.height > 0;
  }).slice(0, 200);
  document.querySelectorAll('[data-vibeharness-ref]').forEach((el) => el.removeAttribute('data-vibeharness-ref'));
  const nodes = elements.map((el, index) => {
    const ref = 'e' + index;
    el.setAttribute('data-vibeharness-ref', ref);
    const rect = el.getBoundingClientRect();
    const text = (el.innerText || el.getAttribute('aria-label') || el.getAttribute('placeholder') || el.getAttribute('title') || el.getAttribute('name') || '').trim().replace(/\s+/g, ' ').slice(0, 120);
    return {
      ref,
      tag: el.tagName.toLowerCase(),
      role: el.getAttribute('role') || undefined,
      type: el.getAttribute('type') || undefined,
      name: text || undefined,
      value: typeof el.value === 'string' ? el.value.slice(0, 80) : undefined,
      href: el.tagName === 'A' ? el.href : undefined,
      box: {
        x: Math.round(rect.left),
        y: Math.round(rect.top),
        width: Math.round(rect.width),
        height: Math.round(rect.height),
      },
    };
  });
  return {
    url: location.href,
    title: document.title,
    nodes,
    viewportWidth: Math.round(window.innerWidth || 0),
    viewportHeight: Math.round(window.innerHeight || 0),
  };
})()`;

const NAV_TIMEOUT_MS = 20_000;
const OP_TIMEOUT_MS = 30_000;
const SCREENSHOT_MAX_WIDTH = 1280;
/** base64 上限 ~2.5MB，防止超大截图打爆 HTTP/IPC */
const SCREENSHOT_MAX_BASE64 = 2_500_000;

const ALLOWED_REMOTE = new Set(["127.0.0.1", "::1", "::ffff:127.0.0.1"]);

/** 预览页面的 MIME：只按扩展名给，认不出的按二进制流 */
const PREVIEW_MIME = {
  ".html": "text/html; charset=utf-8",
  ".htm": "text/html; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".mjs": "text/javascript; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".gif": "image/gif",
  ".webp": "image/webp",
  ".avif": "image/avif",
  ".ico": "image/x-icon",
  ".woff": "font/woff",
  ".woff2": "font/woff2",
  ".ttf": "font/ttf",
  ".otf": "font/otf",
  ".txt": "text/plain; charset=utf-8",
};

function isAllowedTarget(url) {
  return /^https?:\/\//i.test(url) || url === "about:blank";
}

/** 临时预览目录：页面样式的 HTML 写这里，用完（启动 / 退出）自动清空，不写进用户仓库 */
const SCRATCH_ROOT = path.join(os.tmpdir(), "vibeharness-previews");
let scratchSeq = 0;

/** 清空临时预览目录；目录不存在时什么都不做 */
function cleanScratch(root = SCRATCH_ROOT) {
  try {
    for (const name of fs.readdirSync(root)) {
      fs.rmSync(path.join(root, name), { recursive: true, force: true });
    }
  } catch {
    // 目录还不存在
  }
}

/** 把 HTML 写进临时预览目录并返回文件名（name 只用来给文件起个好认的名字） */
function writeScratchHtml(html, name, root = SCRATCH_ROOT) {
  fs.mkdirSync(root, { recursive: true });
  const slug =
    String(name || "page")
      .toLowerCase()
      .replace(/[^a-z0-9_-]+/g, "-")
      .replace(/^-+|-+$/g, "")
      .slice(0, 40) || "page";
  scratchSeq += 1;
  const file = `${slug}-${scratchSeq}.html`;
  fs.writeFileSync(path.join(root, file), html, "utf8");
  return file;
}

function createBrowserHostController(options = {}) {
  const BrowserWindow = options.BrowserWindow || electron.BrowserWindow;
  const nativeImage = options.nativeImage || electron.nativeImage;
  const shell = options.shell || electron.shell;
  const scratchRoot = typeof options.scratchRoot === "string"
    ? options.scratchRoot
    : SCRATCH_ROOT;
  const getOAuthBrowserLaunchConfig = options.getOAuthBrowserLaunchConfig;
  const openExternal = options.openExternal || ((url) => {
    const launchConfig = typeof getOAuthBrowserLaunchConfig === "function"
      ? getOAuthBrowserLaunchConfig()
      : undefined;
    if (process.platform !== "win32" || !launchConfig?.profileDirectory) {
      return shell.openExternal(url);
    }
    const edgeExecutable = path.join(
      process.env["ProgramFiles(x86)"] || "C:\\Program Files (x86)",
      "Microsoft",
      "Edge",
      "Application",
      "msedge.exe",
    );
    if (!fs.existsSync(edgeExecutable)) return shell.openExternal(url);
    fs.mkdirSync(launchConfig.profileDirectory, { recursive: true });
    if (launchConfig.temporaryDirectory) fs.mkdirSync(launchConfig.temporaryDirectory, { recursive: true });
    return new Promise((resolve, reject) => {
      const child = spawn(edgeExecutable, [
        `--user-data-dir=${launchConfig.profileDirectory}`,
        "--disable-features=RendererAppContainer",
        "--new-window",
        url,
      ], {
        detached: true,
        env: {
          ...process.env,
          ...(launchConfig.temporaryDirectory
            ? { TEMP: launchConfig.temporaryDirectory, TMP: launchConfig.temporaryDirectory }
            : {}),
        },
        stdio: "ignore",
        windowsHide: false,
      });
      child.once("error", reject);
      child.once("spawn", () => {
        child.unref();
        resolve();
      });
    });
  });
  /** 预览根目录（桌面端传当前工作区）：relative 路径都从这里解析 */
  const getWorkspaceRoot = options.getWorkspaceRoot;
  /** 预览路径里的随机段：不知道它就取不到工作区文件 */
  const previewToken = randomBytes(16).toString("hex");
  const token = options.token || randomBytes(24).toString("hex");
  let server = null;
  let baseUrl = "";
  /** agent 的静默浏览器：隐藏窗口 + 固定视口（AGENT_VIEWPORT），界面上看不到也碰不到 */
  let agentWindow = null;

  /** 隐藏窗口没建 / 被关掉时返回 null；若桌面端提供了内置浏览器视图则优先复用 */
  function guestOf() {
    if (typeof options.getAgentGuest === "function") {
      const external = options.getAgentGuest();
      if (external && typeof external.isDestroyed === "function" && !external.isDestroyed()) {
        return external;
      }
    }
    if (!agentWindow || agentWindow.isDestroyed()) return null;
    const guest = agentWindow.webContents;
    return guest && !guest.isDestroyed() ? guest : null;
  }

  function notifyAgentBrowserActivity() {
    if (typeof options.onAgentBrowserActivity === "function") {
      try {
        options.onAgentBrowserActivity();
      } catch {
        // 通知桌面端展开浏览器标签页失败时不影响自动化本身
      }
    }
  }

  async function updateAgentCursor(guest, cursorOptions) {
    if (!guest || typeof guest.executeJavaScript !== "function") return;
    try {
      await guest.executeJavaScript(buildAgentCursorScript(cursorOptions), true);
    } catch {
      // 页面未就绪或非 HTML 文档时忽略，不影响主流程
    }
  }

  /** 懒建隐藏窗口：第一次用到浏览器工具时才起，避免应用启动就多一个 Chromium 窗口 */
  function ensureAgentWindow() {
    const alive = guestOf();
    if (alive) return alive;
    agentWindow = new BrowserWindow({
      show: false,
      useContentSize: true,
      width: AGENT_VIEWPORT.width,
      height: AGENT_VIEWPORT.height,
      skipTaskbar: true,
      webPreferences: {
        // 隐藏窗口默认会被降频：定时器/动画停住，截图就是过期的画面
        backgroundThrottling: false,
        partition: "persist:vibeharness-browser-agent",
        contextIsolation: true,
        nodeIntegration: false,
        sandbox: true,
      },
    });
    // 窗口边框会让 width/height 略偏：按内容区再钉一次，视口才是稳定的 1280x900
    agentWindow.setContentSize(AGENT_VIEWPORT.width, AGENT_VIEWPORT.height);
    agentWindow.on("closed", () => {
      agentWindow = null;
    });
    return agentWindow.webContents;
  }

  function requireGuest() {
    const guest = guestOf();
    if (!guest) {
      throw new Error("浏览器尚未打开，请先用 browser_navigate 打开页面");
    }
    return guest;
  }

  function pageMeta(guest) {
    let url = "";
    let title = "";
    try {
      url = guest.getURL();
    } catch {
      // guest 已销毁
    }
    try {
      title = guest.getTitle();
    } catch {
      // guest 已销毁
    }
    return { url, title };
  }

  /** 工作区根目录：每次现取，桌面端切换工作区后预览也跟着走 */
  function workspaceRoot() {
    const root = typeof getWorkspaceRoot === "function" ? getWorkspaceRoot() : "";
    return typeof root === "string" ? root.trim() : "";
  }

  /** 相对路径 → root 内的绝对路径；越界返回 null */
  function resolveUnder(root, relative) {
    if (!root || !relative) return null;
    const base = path.resolve(root);
    const target = path.resolve(base, relative);
    if (target !== base && !target.startsWith(`${base}${path.sep}`)) return null;
    return target;
  }

  /** 工作区里的绝对路径 */
  function resolveInWorkspace(relative) {
    return resolveUnder(workspaceRoot(), relative);
  }

  /** 临时预览目录里的绝对路径 */
  function resolveScratch(relative) {
    return resolveUnder(scratchRoot, relative);
  }

  /** 相对路径 → 静态预览地址（越界或根缺失时返回 null） */
  function staticUrl(prefix, relative, resolve) {
    if (!baseUrl || !resolve(relative)) return null;
    const encoded = relative
      .split(/[\\/]+/)
      .filter(Boolean)
      .map((segment) => encodeURIComponent(segment))
      .join("/");
    return `${baseUrl}${prefix}/${previewToken}/${encoded}`;
  }

  /** 工作区文件的预览地址：同前缀下的相对资源（css/js/图片）也能加载 */
  function previewUrl(relative) {
    return staticUrl("/preview", relative, resolveInWorkspace);
  }

  /** 临时预览文件的地址 */
  function scratchUrl(file) {
    return staticUrl("/scratch", file, resolveScratch);
  }

  /** 静态预览：只读指定根内的文件，路径穿越与目录一律拒绝 */
  async function serveStatic(root, req, res, prefix) {
    const rawPath = String(req.url || "").split("?")[0];
    const sendText = (status, text) => {
      res.writeHead(status, {
        "content-type": "text/plain; charset=utf-8",
        "cache-control": "no-store",
      });
      res.end(text);
    };
    if (!rawPath.startsWith(prefix)) {
      sendText(404, "not found");
      return;
    }
    let relative;
    try {
      relative = decodeURIComponent(rawPath.slice(prefix.length));
    } catch {
      sendText(400, "bad path");
      return;
    }
    const lexicalTarget = resolveUnder(root, relative);
    if (!lexicalTarget) {
      sendText(403, "forbidden");
      return;
    }
    try {
      const canonicalRoot = await fsp.realpath(root);
      const target = await fsp.realpath(lexicalTarget);
      const relativeTarget = path.relative(canonicalRoot, target);
      if (
        relativeTarget === ""
        || relativeTarget === ".."
        || relativeTarget.startsWith(`..${path.sep}`)
        || path.isAbsolute(relativeTarget)
      ) {
        sendText(403, "forbidden");
        return;
      }
      const info = await fsp.stat(target);
      if (!info.isFile()) {
        sendText(404, "not a file");
        return;
      }
      const body = await fsp.readFile(target);
      res.writeHead(200, {
        "content-type": PREVIEW_MIME[path.extname(target).toLowerCase()] || "application/octet-stream",
        "content-length": body.byteLength,
        "cache-control": "no-store",
      });
      res.end(body);
    } catch {
      sendText(404, "not found");
    }
  }

  function loadAndWait(guest, url) {
    return new Promise((resolve, reject) => {
      const cleanup = () => {
        clearTimeout(timer);
        guest.removeListener("did-finish-load", finish);
        guest.removeListener("did-fail-load", fail);
      };
      const timer = setTimeout(() => {
        cleanup();
        reject(new Error("页面加载超时"));
      }, NAV_TIMEOUT_MS);
      const finish = () => {
        cleanup();
        resolve();
      };
      const fail = (_event, code, desc, _validated, isMainFrame) => {
        if (isMainFrame === false) return; // 子框架失败不算
        cleanup();
        if (code === -3) {
          // ERR_ABORTED：被后续导航/重定向取代，按成功处理
          resolve();
          return;
        }
        reject(new Error(`${desc || "页面加载失败"} (${code})`));
      };
      guest.once("did-finish-load", finish);
      guest.on("did-fail-load", fail);
      guest.loadURL(url).catch((error) => {
        cleanup();
        reject(error);
      });
    });
  }

  async function navigateGuest(guest, url) {
    let current = "";
    try {
      current = guest.getURL();
    } catch {
      // guest 已销毁
    }
    const loading = typeof guest.isLoading === "function" && guest.isLoading();
    if (current === url) {
      // 新建页签的初始 src 已经在加载同地址：等它完成即可，避免二次加载
      if (loading) await waitForLoadBare(guest, NAV_TIMEOUT_MS);
      return;
    }
    await loadAndWait(guest, url);
  }

  /** 等当前加载完成（不再触发 loadURL），超时容忍 */
  function waitForLoadBare(guest, timeoutMs) {
    return new Promise((resolve) => {
      if (typeof guest.isLoading === "function" && !guest.isLoading()) {
        resolve();
        return;
      }
      const timer = setTimeout(() => {
        cleanup();
        resolve();
      }, timeoutMs);
      const cleanup = () => {
        clearTimeout(timer);
        guest.removeListener("did-finish-load", finish);
        guest.removeListener("did-fail-load", finish);
      };
      const finish = () => {
        cleanup();
        resolve();
      };
      guest.once("did-finish-load", finish);
      guest.once("did-fail-load", finish);
    });
  }

  /** 在内置浏览器（或回退隐藏窗口）里打开页面并等加载完；返回页面元信息 */
  async function ensureAgentTab(url) {
    const guest = ensureAgentWindow();
    notifyAgentBrowserActivity();
    await navigateGuest(guest, url);
    await updateAgentCursor(guest, { action: "navigate", label: "Agent" });
    return { ok: true, ...pageMeta(guest) };
  }

  function sendInputEventSafely(guest, events) {
    try {
      if (typeof guest.sendInputEvent !== "function") return false;
      for (const event of events) guest.sendInputEvent(event);
      return true;
    } catch {
      return false;
    }
  }

  function ensureCdpDebugger(guest) {
    const dbg = guest?.debugger;
    if (!dbg || typeof dbg.attach !== "function" || typeof dbg.sendCommand !== "function") {
      return null;
    }
    try {
      if (typeof dbg.isAttached === "function" ? !dbg.isAttached() : true) {
        dbg.attach("1.3");
        if (typeof guest.once === "function") {
          guest.once("destroyed", () => {
            try {
              if (typeof dbg.isAttached === "function" ? dbg.isAttached() : true) {
                dbg.detach();
              }
            } catch {}
          });
        }
      }
      return dbg;
    } catch {
      return typeof dbg.isAttached === "function" && dbg.isAttached() ? dbg : null;
    }
  }

  function cdpModifiersMask(modifiers) {
    let mask = 0;
    for (const m of modifiers || []) {
      if (m === "alt") mask |= 1;
      else if (m === "control") mask |= 2;
      else if (m === "meta") mask |= 4;
      else if (m === "shift") mask |= 8;
    }
    return mask;
  }

  async function readActiveElement(guest) {
    try {
      if (typeof guest.executeJavaScript !== "function") return null;
      return await guest.executeJavaScript(
        `(() => {
          const el = document.activeElement;
          if (!el) return null;
          return {
            tag: el.tagName.toLowerCase(),
            ...(el.id ? { id: el.id } : {}),
            ...(el.getAttribute("name") ? { name: el.getAttribute("name") } : {}),
            ...(el.getAttribute("type") ? { type: el.getAttribute("type") } : {}),
            ...(typeof el.value === "string" ? { value: el.value.slice(0, 120) } : {}),
          };
        })()`,
        true,
      );
    } catch {
      return null;
    }
  }

  function buildSnapshotText(data) {
    const lines = [];
    lines.push(`url: ${data.url}`);
    lines.push(`title: ${data.title}`);
    lines.push(`viewport: ${data.viewportWidth}x${data.viewportHeight}`);
    if (!data.nodes?.length) {
      lines.push("(no visible interactive elements found)");
      return lines.join("\n");
    }
    for (const node of data.nodes) {
      const parts = [`[${node.ref}]`, `<${node.tag}${node.type ? ` type=${node.type}` : ""}>`];
      if (node.role) parts.push(`role=${node.role}`);
      if (node.name) parts.push(JSON.stringify(node.name));
      if (node.href) parts.push(`href=${node.href}`);
      if (typeof node.value === "string" && node.value) parts.push(`value=${JSON.stringify(node.value)}`);
      parts.push(`@${node.box.x},${node.box.y} ${node.box.width}x${node.box.height}`);
      lines.push(parts.join(" "));
    }
    return lines.join("\n");
  }

  async function snapshot() {
    const guest = requireGuest();
    const data = await guest.executeJavaScript(SNAPSHOT_SCRIPT, true);
    void updateAgentCursor(guest, { action: "snapshot", label: "Scanning" });
    return {
      ok: true,
      url: data.url,
      title: data.title,
      snapshot: buildSnapshotText(data),
      viewportWidth: data.viewportWidth,
      viewportHeight: data.viewportHeight,
    };
  }

  async function resolveTargetPoint(guest, ref, x, y) {
    if (typeof ref === "string" && ref) {
      if (!/^e\d+$/.test(ref)) {
        return { ok: false, error: "ref 无效：应传快照返回的 eN 形式的编号" };
      }
      const selector = `[data-vibeharness-ref="${ref}"]`;
      const box = await guest.executeJavaScript(
        `(() => {
          const el = document.querySelector(${JSON.stringify(selector)});
          if (!el) return null;
          el.scrollIntoView({ block: "center", inline: "center" });
          const rect = el.getBoundingClientRect();
          return { x: Math.round(rect.left + rect.width / 2), y: Math.round(rect.top + rect.height / 2) };
        })()`,
        true,
      );
      if (!box) {
        return { ok: false, error: `找不到元素 ${ref}（页面可能已变化），请重新 browser_snapshot` };
      }
      return { ok: true, x: box.x, y: box.y, selector, target: ref };
    }
    if (typeof x === "number" && Number.isFinite(x) && typeof y === "number" && Number.isFinite(y)) {
      return { ok: true, x: Math.round(x), y: Math.round(y), target: `${Math.round(x)},${Math.round(y)}` };
    }
    return { ok: false, error: "请提供有效的 ref 或 x/y 坐标" };
  }

  function normalizeModifiers(modifiers) {
    if (!Array.isArray(modifiers)) return [];
    const map = { ctrl: "control", control: "control", shift: "shift", alt: "alt", meta: "meta", cmd: "meta", win: "meta" };
    return modifiers
      .map((m) => map[String(m).toLowerCase()])
      .filter(Boolean);
  }

  async function click(command) {
    const opts = typeof command === "string" ? { ref: command } : (command || {});
    const guest = requireGuest();
    notifyAgentBrowserActivity();
    const point = await resolveTargetPoint(guest, opts.ref, opts.x, opts.y);
    if (!point.ok) return point;

    const button = opts.button === "right" || opts.button === "middle" ? opts.button : "left";
    const clickCount = opts.clickCount === 2 || opts.clickCount === 3 ? opts.clickCount : 1;
    const modifiers = normalizeModifiers(opts.modifiers);
    const label = clickCount === 2 ? "Double-clicking" : button === "right" ? "Right-clicking" : "Clicking";
    await updateAgentCursor(guest, { action: "click", x: point.x, y: point.y, label });

    const dbg = ensureCdpDebugger(guest);
    let transport = "none";
    let sent = false;
    if (dbg) {
      try {
        const modMask = cdpModifiersMask(modifiers);
        await dbg.sendCommand("Input.dispatchMouseEvent", {
          type: "mouseMoved",
          x: point.x,
          y: point.y,
          modifiers: modMask,
        });
        await new Promise((resolve) => setTimeout(resolve, 15));
        for (let i = 1; i <= clickCount; i += 1) {
          if (i > 1) await new Promise((resolve) => setTimeout(resolve, 55));
          await dbg.sendCommand("Input.dispatchMouseEvent", {
            type: "mousePressed",
            x: point.x,
            y: point.y,
            button,
            clickCount: i,
            modifiers: modMask,
          });
          await new Promise((resolve) => setTimeout(resolve, 18));
          await dbg.sendCommand("Input.dispatchMouseEvent", {
            type: "mouseReleased",
            x: point.x,
            y: point.y,
            button,
            clickCount: i,
            modifiers: modMask,
          });
        }
        sent = true;
        transport = "cdp";
      } catch {
        sent = false;
      }
    }
    if (!sent) {
      if (typeof guest.focus === "function") guest.focus();
      sent = sendInputEventSafely(guest, [{ type: "mouseMove", x: point.x, y: point.y, modifiers }]);
      if (sent) {
        await new Promise((resolve) => setTimeout(resolve, 15));
        for (let i = 1; i <= clickCount; i += 1) {
          if (i > 1) await new Promise((resolve) => setTimeout(resolve, 55));
          sent = sendInputEventSafely(guest, [{ type: "mouseDown", x: point.x, y: point.y, button, clickCount: i, modifiers }]) && sent;
          await new Promise((resolve) => setTimeout(resolve, 18));
          sent = sendInputEventSafely(guest, [{ type: "mouseUp", x: point.x, y: point.y, button, clickCount: i, modifiers }]) && sent;
        }
        if (sent) transport = "sendInputEvent";
      }
    }
    if (!sent && point.selector && button === "left") {
      await guest.executeJavaScript(
        `(() => {
          const el = document.querySelector(${JSON.stringify(point.selector)});
          if (!el) return false;
          for (let i = 1; i <= ${clickCount}; i += 1) el.click();
          if (${clickCount} === 2) {
            el.dispatchEvent(new MouseEvent('dblclick', { bubbles: true, cancelable: true, detail: 2 }));
          }
          return true;
        })()`,
        true,
      );
      transport = "dom";
    }
    await new Promise((resolve) => setTimeout(resolve, 250));
    const activeElement = await readActiveElement(guest);
    return {
      ok: true,
      ...pageMeta(guest),
      clicked: point.target,
      button,
      clickCount,
      trusted: sent,
      transport,
      ...(activeElement ? { activeElement } : {}),
    };
  }

  async function hover(command) {
    const guest = requireGuest();
    notifyAgentBrowserActivity();
    const point = await resolveTargetPoint(guest, command.ref, command.x, command.y);
    if (!point.ok) return point;
    await updateAgentCursor(guest, { action: "move", x: point.x, y: point.y, label: "Hovering" });
    const dbg = ensureCdpDebugger(guest);
    let transport = "sendInputEvent";
    if (dbg) {
      try {
        await dbg.sendCommand("Input.dispatchMouseEvent", { type: "mouseMoved", x: point.x, y: point.y });
        transport = "cdp";
      } catch {
        sendInputEventSafely(guest, [{ type: "mouseMove", x: point.x, y: point.y }]);
      }
    } else {
      sendInputEventSafely(guest, [{ type: "mouseMove", x: point.x, y: point.y }]);
    }
    return { ok: true, ...pageMeta(guest), hovered: point.target, x: point.x, y: point.y, transport };
  }

  async function scroll(command) {
    const guest = requireGuest();
    notifyAgentBrowserActivity();
    const deltaX = Number.isFinite(command.deltaX) ? Math.round(command.deltaX) : 0;
    const deltaY = Number.isFinite(command.deltaY) ? Math.round(command.deltaY) : -320;
    let x = 640;
    let y = 450;
    if (command.ref || (typeof command.x === "number" && typeof command.y === "number")) {
      const point = await resolveTargetPoint(guest, command.ref, command.x, command.y);
      if (!point.ok) return point;
      x = point.x;
      y = point.y;
    }
    await updateAgentCursor(guest, { action: "move", x, y, label: "Scrolling" });
    const dbg = ensureCdpDebugger(guest);
    let sent = false;
    let transport = "dom";
    if (dbg) {
      try {
        await dbg.sendCommand("Input.dispatchMouseEvent", {
          type: "mouseWheel",
          x,
          y,
          deltaX,
          deltaY: -deltaY,
        });
        sent = true;
        transport = "cdp";
      } catch {
        sent = false;
      }
    }
    if (!sent) {
      sent = sendInputEventSafely(guest, [{
        type: "mouseWheel",
        x,
        y,
        deltaX,
        deltaY,
        canScroll: true,
      }]);
      if (sent) transport = "sendInputEvent";
    }
    if (!sent) {
      await guest.executeJavaScript(`window.scrollBy(${deltaX}, ${-deltaY})`, true);
    }
    await new Promise((resolve) => setTimeout(resolve, 150));
    return { ok: true, ...pageMeta(guest), deltaX, deltaY, transport };
  }

  async function drag(command) {
    const guest = requireGuest();
    notifyAgentBrowserActivity();
    const from = await resolveTargetPoint(guest, command.fromRef, command.fromX, command.fromY);
    if (!from.ok) return from;
    const to = await resolveTargetPoint(guest, command.toRef, command.toX, command.toY);
    if (!to.ok) return to;
    await updateAgentCursor(guest, { action: "click", x: from.x, y: from.y, label: "Dragging" });
    const dbg = ensureCdpDebugger(guest);
    let transport = "sendInputEvent";
    let usedCdp = false;
    if (dbg) {
      try {
        await dbg.sendCommand("Input.dispatchMouseEvent", { type: "mouseMoved", x: from.x, y: from.y });
        await dbg.sendCommand("Input.dispatchMouseEvent", { type: "mousePressed", x: from.x, y: from.y, button: "left", clickCount: 1 });
        await new Promise((resolve) => setTimeout(resolve, 60));
        await updateAgentCursor(guest, { action: "move", x: to.x, y: to.y, label: "Dropping" });
        await dbg.sendCommand("Input.dispatchMouseEvent", { type: "mouseMoved", x: to.x, y: to.y, button: "left" });
        await dbg.sendCommand("Input.dispatchMouseEvent", { type: "mouseReleased", x: to.x, y: to.y, button: "left", clickCount: 1 });
        usedCdp = true;
        transport = "cdp";
      } catch {
        usedCdp = false;
      }
    }
    if (!usedCdp) {
      sendInputEventSafely(guest, [
        { type: "mouseMove", x: from.x, y: from.y },
        { type: "mouseDown", x: from.x, y: from.y, button: "left", clickCount: 1 },
      ]);
      await new Promise((resolve) => setTimeout(resolve, 60));
      await updateAgentCursor(guest, { action: "move", x: to.x, y: to.y, label: "Dropping" });
      sendInputEventSafely(guest, [
        { type: "mouseMove", x: to.x, y: to.y },
        { type: "mouseUp", x: to.x, y: to.y, button: "left", clickCount: 1 },
      ]);
    }
    await new Promise((resolve) => setTimeout(resolve, 200));
    return { ok: true, ...pageMeta(guest), from: from.target, to: to.target, transport };
  }

  async function pressKeys(command) {
    const guest = requireGuest();
    notifyAgentBrowserActivity();
    const rawKeys = Array.isArray(command.keys) ? command.keys : [command.key];
    const keys = rawKeys.map((k) => String(k || "").trim()).filter(Boolean);
    if (keys.length === 0) return { ok: false, error: "请提供至少一个按键名称" };
    const modifierNames = new Set(["ctrl", "control", "shift", "alt", "meta", "cmd", "win"]);
    const modifiers = normalizeModifiers(keys.filter((k) => modifierNames.has(k.toLowerCase())));
    const mainKeys = keys.filter((k) => !modifierNames.has(k.toLowerCase()));
    const targets = mainKeys.length > 0 ? mainKeys : keys;
    const keyMap = { enter: "Enter", return: "Enter", esc: "Escape", escape: "Escape", tab: "Tab", space: " ", backspace: "Backspace", delete: "Delete", del: "Delete", up: "ArrowUp", down: "ArrowDown", left: "ArrowLeft", right: "ArrowRight", home: "Home", end: "End", pageup: "PageUp", pagedown: "PageDown" };
    const vkMap = { Enter: 13, Escape: 27, Tab: 9, " ": 32, Backspace: 8, Delete: 46, ArrowUp: 38, ArrowDown: 40, ArrowLeft: 37, ArrowRight: 39, Home: 36, End: 35, PageUp: 33, PageDown: 34 };
    const dbg = ensureCdpDebugger(guest);
    let transport = "sendInputEvent";
    let usedCdp = false;
    if (dbg) {
      try {
        const modMask = cdpModifiersMask(modifiers);
        for (const key of targets) {
          const cdpKey = keyMap[key.toLowerCase()] || (key.length === 1 ? key : key);
          const vk = vkMap[cdpKey] ?? (cdpKey.length === 1 ? cdpKey.toUpperCase().charCodeAt(0) : 0);
          await dbg.sendCommand("Input.dispatchKeyEvent", {
            type: "keyDown",
            key: cdpKey,
            windowsVirtualKeyCode: vk,
            nativeVirtualKeyCode: vk,
            modifiers: modMask,
          });
          if (cdpKey.length === 1 && modMask === 0) {
            await dbg.sendCommand("Input.dispatchKeyEvent", {
              type: "char",
              text: cdpKey,
            });
          }
          await dbg.sendCommand("Input.dispatchKeyEvent", {
            type: "keyUp",
            key: cdpKey,
            windowsVirtualKeyCode: vk,
            nativeVirtualKeyCode: vk,
            modifiers: modMask,
          });
        }
        usedCdp = true;
        transport = "cdp";
      } catch {
        usedCdp = false;
      }
    }
    if (!usedCdp) {
      const electronKeyMap = { enter: "Enter", return: "Enter", esc: "Escape", escape: "Escape", tab: "Tab", space: "Space", backspace: "Backspace", delete: "Delete", del: "Delete", up: "Up", down: "Down", left: "Left", right: "Right", home: "Home", end: "End", pageup: "PageUp", pagedown: "PageDown" };
      for (const key of targets) {
        const keyCode = electronKeyMap[key.toLowerCase()] || (key.length === 1 ? key : key);
        sendInputEventSafely(guest, [
          { type: "keyDown", keyCode, modifiers },
          ...(keyCode.length === 1 && modifiers.length === 0 ? [{ type: "char", keyCode, modifiers }] : []),
          { type: "keyUp", keyCode, modifiers },
        ]);
      }
    }
    await new Promise((resolve) => setTimeout(resolve, 200));
    const activeElement = await readActiveElement(guest);
    return { ok: true, ...pageMeta(guest), keys, transport, ...(activeElement ? { activeElement } : {}) };
  }

  async function selectOption(command) {
    const guest = requireGuest();
    notifyAgentBrowserActivity();
    const ref = String(command.ref || "");
    if (!/^e\d+$/.test(ref)) return { ok: false, error: "ref 无效：应传快照返回的 eN 形式的编号" };
    const selector = `[data-vibeharness-ref="${ref}"]`;
    const value = typeof command.value === "string" ? command.value : undefined;
    const label = typeof command.label === "string" ? command.label : undefined;
    if (value === undefined && label === undefined) return { ok: false, error: "请提供 value 或 label" };
    const result = await guest.executeJavaScript(
      `(() => {
        const el = document.querySelector(${JSON.stringify(selector)});
        if (!el || el.tagName !== "SELECT") return { ok: false, error: "目标不是 <select> 下拉框" };
        const options = Array.from(el.options);
        const match = ${value !== undefined
          ? `options.find((o) => o.value === ${JSON.stringify(value)})`
          : `options.find((o) => o.text.trim() === ${JSON.stringify(label)})`};
        if (!match) return { ok: false, error: "未找到匹配的选项" };
        el.value = match.value;
        el.dispatchEvent(new Event("input", { bubbles: true }));
        el.dispatchEvent(new Event("change", { bubbles: true }));
        return { ok: true, value: match.value, label: match.text };
      })()`,
      true,
    );
    return result?.ok ? { ...result, ...pageMeta(guest), activeElement: await readActiveElement(guest) } : result;
  }

  async function waitCondition(command) {
    const guest = requireGuest();
    const timeoutMs = Math.min(Math.max(Number(command.timeoutMs) || 10_000, 100), 25_000);
    if (typeof command.ms === "number" && Number.isFinite(command.ms)) {
      const ms = Math.min(Math.max(Math.round(command.ms), 50), 15_000);
      await new Promise((resolve) => setTimeout(resolve, ms));
      return { ok: true, ...pageMeta(guest), waitedMs: ms };
    }
    const selector = typeof command.selector === "string" ? command.selector.trim() : "";
    const text = typeof command.text === "string" ? command.text : "";
    if (!selector && !text) return { ok: false, error: "请提供 ms、selector 或 text" };
    const deadline = Date.now() + timeoutMs;
    while (Date.now() < deadline) {
      const matched = await guest.executeJavaScript(
        `(() => {
          if (${JSON.stringify(Boolean(selector))} && document.querySelector(${JSON.stringify(selector)})) return true;
          if (${JSON.stringify(Boolean(text))} && document.body && document.body.innerText.includes(${JSON.stringify(text)})) return true;
          return false;
        })()`,
        true,
      ).catch(() => false);
      if (matched) return { ok: true, ...pageMeta(guest), matched: true };
      await new Promise((resolve) => setTimeout(resolve, 250));
    }
    return { ok: false, error: `等待超时 (${timeoutMs}ms)` };
  }

  async function typeText(command) {
    const guest = requireGuest();
    notifyAgentBrowserActivity();
    const ref = typeof command.ref === "string" && command.ref ? command.ref : "";
    if (ref && !/^e\d+$/.test(ref)) {
      return { ok: false, error: "ref 无效：应传快照返回的 eN 形式的编号" };
    }
    const text = String(command.text ?? "");
    const selector = ref ? `[data-vibeharness-ref="${ref}"]` : null;
    const result = await guest.executeJavaScript(
      `(() => {
        const el = ${selector ? `document.querySelector(${JSON.stringify(selector)})` : "document.activeElement"};
        if (!el) {
          return { ok: false, error: ${selector ? "'找不到 ref 对应的元素，请重新 browser_snapshot'" : "'页面上没有聚焦的元素，请提供 ref'"} };
        }
        el.focus();
        if ("value" in el) {
          el.value = ${command.clearFirst ? JSON.stringify(text) : `(el.value || "") + ${JSON.stringify(text)}`};
          el.dispatchEvent(new Event("input", { bubbles: true }));
          el.dispatchEvent(new Event("change", { bubbles: true }));
        } else if (el.isContentEditable) {
          el.textContent = ${command.clearFirst ? JSON.stringify(text) : `(el.textContent || "") + ${JSON.stringify(text)}`};
          el.dispatchEvent(new Event("input", { bubbles: true }));
        } else {
          return { ok: false, error: "目标元素不可输入" };
        }
        const r = el.getBoundingClientRect();
        return {
          ok: true,
          box: { x: Math.round(r.left + r.width / 2), y: Math.round(r.top + r.height / 2) },
        };
      })()`,
      true,
    );
    if (!result?.ok) {
      return { ok: false, error: result?.error || "输入失败" };
    }
    if (result.box) {
      await updateAgentCursor(guest, {
        action: "type",
        x: result.box.x,
        y: result.box.y,
        label: "Typing",
      });
    } else {
      await updateAgentCursor(guest, { action: "type", label: "Typing" });
    }
    let transport = "dom";
    if (command.submit) {
      const dbg = ensureCdpDebugger(guest);
      let usedCdp = false;
      if (dbg) {
        try {
          await dbg.sendCommand("Input.dispatchKeyEvent", {
            type: "keyDown",
            key: "Enter",
            windowsVirtualKeyCode: 13,
            nativeVirtualKeyCode: 13,
          });
          await dbg.sendCommand("Input.dispatchKeyEvent", {
            type: "char",
            text: "\r",
          });
          await dbg.sendCommand("Input.dispatchKeyEvent", {
            type: "keyUp",
            key: "Enter",
            windowsVirtualKeyCode: 13,
            nativeVirtualKeyCode: 13,
          });
          usedCdp = true;
          transport = "cdp";
        } catch {
          usedCdp = false;
        }
      }
      if (!usedCdp) {
        sendInputEventSafely(guest, [
          { type: "keyDown", keyCode: "Enter" },
          { type: "char", keyCode: "Enter" },
          { type: "keyUp", keyCode: "Enter" },
        ]);
        transport = "sendInputEvent";
      }
      await new Promise((resolve) => setTimeout(resolve, 300));
    }
    const activeElement = await readActiveElement(guest);
    return {
      ok: true,
      ...pageMeta(guest),
      typed: text,
      transport,
      ...(activeElement ? { activeElement } : {}),
      ...(command.submit ? { submitted: true } : {}),
    };
  }

  async function screenshot() {
    const guest = requireGuest();
    await updateAgentCursor(guest, { action: "hide" });
    let image = null;
    try {
      for (let attempt = 0; attempt < 3; attempt += 1) {
        try {
          image = await guest.capturePage();
          break;
        } catch (error) {
          // 隐藏窗口第一次合成常常还没出帧（UnknownVizError）：等一帧再重试
          if (attempt === 2) throw error;
          await new Promise((resolve) => setTimeout(resolve, 350));
        }
      }
    } finally {
      void updateAgentCursor(guest, { action: "show", label: "Agent" });
    }
    const size = image.getSize();
    const final = size.width > SCREENSHOT_MAX_WIDTH ? image.resize({ width: SCREENSHOT_MAX_WIDTH }) : image;
    const base64 = final.toPNG().toString("base64");
    if (base64.length > SCREENSHOT_MAX_BASE64) {
      return { ok: false, error: "截图过大，请缩小页面内容或窗口后重试" };
    }
    // 报缩放后的尺寸：模型拿到的是这张图，不是原始 device-pixel 大小
    const finalSize = final.getSize();
    return {
      ok: true,
      screenshotBase64: base64,
      mimeType: "image/png",
      ...pageMeta(guest),
      viewportWidth: finalSize.width,
      viewportHeight: finalSize.height,
    };
  }

  /** 图片缩放默认目标：边长 1568（视觉 token 计费在 ~1.5K 边长后收益骤减） */
  const IMAGE_SHRINK_MAX_EDGE = 1568;
  const IMAGE_SHRINK_MAX_BYTES = 4 * 1024 * 1024;

  /**
   * 超限图片自动缩图：桌面主进程用 nativeImage 解码（支持 PNG/JPEG/WebP 等），
   * 按 maxEdge 缩边长，体积仍超限就继续降边长/降质量，最多 4 轮。
   * PNG（截图类）保持 PNG 保文字锐度，缩不动（照片类）才转 JPEG。
   */
  async function shrinkImage(command) {
    const filePath = String(command.path || "").trim();
    if (!filePath) return { ok: false, error: "shrink_image requires a path" };
    const maxBytes = Number(command.maxBytes) > 0 ? Number(command.maxBytes) : IMAGE_SHRINK_MAX_BYTES;
    const maxEdge = Number(command.maxEdge) > 0 ? Number(command.maxEdge) : IMAGE_SHRINK_MAX_EDGE;
    let image;
    try {
      image = nativeImage.createFromPath(filePath);
    } catch (error) {
      return { ok: false, error: error instanceof Error ? error.message : String(error) };
    }
    if (!image || image.isEmpty()) {
      return { ok: false, error: "unsupported or unreadable image" };
    }
    const original = image.getSize();
    const preferPng = /\.png$/i.test(filePath);
    let scale = Math.min(1, maxEdge / Math.max(original.width, original.height));
    const resized = (ratio) =>
      ratio < 1
        ? image.resize({
            width: Math.max(1, Math.round(original.width * ratio)),
            height: Math.max(1, Math.round(original.height * ratio)),
            quality: "good",
          })
        : image;

    let current = resized(scale);
    let asPng = preferPng;
    let quality = 88;
    let encoded = asPng ? current.toPNG() : current.toJPEG(quality);
    let attempts = 0;
    while (encoded.length > maxBytes && attempts < 4) {
      attempts += 1;
      scale *= 0.7;
      current = resized(scale);
      if (!asPng) quality = Math.max(50, quality - 12);
      encoded = asPng ? current.toPNG() : current.toJPEG(quality);
      // PNG 连缩两轮仍超限：多半是照片类内容，转 JPEG 更省
      if (asPng && attempts >= 2 && encoded.length > maxBytes) {
        asPng = false;
        encoded = current.toJPEG(quality);
      }
    }
    if (encoded.length > maxBytes) {
      return { ok: false, error: `still too large after downscale (${encoded.length} bytes)` };
    }
    const final = current.getSize();
    return {
      ok: true,
      data: encoded.toString("base64"),
      mimeType: asPng ? "image/png" : "image/jpeg",
      width: final.width,
      height: final.height,
      bytes: encoded.length,
      originalWidth: original.width,
      originalHeight: original.height,
    };
  }

  async function simpleNav(op) {
    const guest = requireGuest();
    notifyAgentBrowserActivity();
    if (op === "back") {
      let canGoBack = true;
      try {
        canGoBack =
          typeof guest.navigationHistory?.canGoBack === "function"
            ? guest.navigationHistory.canGoBack()
            : typeof guest.canGoBack === "function"
              ? guest.canGoBack()
              : true;
      } catch {
        // 保守放行
      }
      if (!canGoBack) {
        return { ok: false, error: "浏览器没有可回退的历史" };
      }
      guest.goBack();
    } else if (op === "forward") {
      let canGoForward = true;
      try {
        canGoForward =
          typeof guest.navigationHistory?.canGoForward === "function"
            ? guest.navigationHistory.canGoForward()
            : typeof guest.canGoForward === "function"
              ? guest.canGoForward()
              : true;
      } catch {}
      if (!canGoForward) return { ok: false, error: "浏览器没有可前进的历史" };
      guest.goForward();
    } else {
      guest.reload();
    }
    // 导航异步，给一点时间并容忍无 did-finish-load 的情况
    await waitForLoadBare(guest, op === "back" ? 8000 : 8000);
    await updateAgentCursor(guest, { action: "navigate", label: "Agent" });
    return { ok: true, ...pageMeta(guest) };
  }

  async function handleCommand(command) {
    if (!command || typeof command !== "object" || typeof command.op !== "string") {
      return { ok: false, error: "Invalid browser command" };
    }
    switch (command.op) {
      case "navigate": {
        const url = String(command.url || "").trim();
        if (!isAllowedTarget(url)) {
          return { ok: false, error: "只支持 http(s) 地址或 about:blank" };
        }
        return await ensureAgentTab(url);
      }
      case "preview": {
        const html = typeof command.html === "string" ? command.html : "";
        if (html.trim()) {
          try {
            const file = writeScratchHtml(html, command.name, scratchRoot);
            const url = scratchUrl(file);
            if (!url) return { ok: false, error: "预览地址生成失败" };
            return { ...(await ensureAgentTab(url)), preview: file };
          } catch (error) {
            const message = error instanceof Error ? error.message : String(error);
            return { ok: false, error: `写入临时预览文件失败：${message}` };
          }
        }
        const relative = String(command.path || "").trim();
        if (!relative) return { ok: false, error: "缺少预览文件路径" };
        const target = resolveInWorkspace(relative);
        if (!target) return { ok: false, error: "路径不在工作区内" };
        try {
          const canonicalRoot = await fsp.realpath(workspaceRoot());
          const canonicalTarget = await fsp.realpath(target);
          const relativeTarget = path.relative(canonicalRoot, canonicalTarget);
          if (
            relativeTarget === ""
            || relativeTarget === ".."
            || relativeTarget.startsWith(`..${path.sep}`)
            || path.isAbsolute(relativeTarget)
          ) {
            return { ok: false, error: "预览路径不在工作区内" };
          }
          const info = await fsp.stat(canonicalTarget);
          if (!info.isFile()) return { ok: false, error: "预览目标是目录，不是文件" };
        } catch {
          return { ok: false, error: `预览文件不存在：${relative}` };
        }
        const url = previewUrl(relative);
        if (!url) return { ok: false, error: "预览地址生成失败" };
        return { ...(await ensureAgentTab(url)), preview: relative };
      }
      case "snapshot":
        return await snapshot();
      case "click":
        return await click(command);
      case "hover":
        return await hover(command);
      case "scroll":
        return await scroll(command);
      case "drag":
        return await drag(command);
      case "type":
        return await typeText(command);
      case "press":
        return await pressKeys(command);
      case "select":
        return await selectOption(command);
      case "wait":
        return await waitCondition(command);
      case "screenshot":
        return await screenshot();
      case "back":
      case "forward":
      case "reload":
        return await simpleNav(command.op);
      case "shrink_image":
        return await shrinkImage(command);
      default:
        return { ok: false, error: `Unsupported browser op: ${command.op}` };
    }
  }

  async function start() {
    if (server) return { baseUrl, token };
    cleanScratch(scratchRoot);
    return await new Promise((resolve, reject) => {
      server = http.createServer((req, res) => {
        const respond = (status, body) => {
          const text = JSON.stringify(body);
          res.writeHead(status, {
            "content-type": "application/json; charset=utf-8",
            "content-length": Buffer.byteLength(text),
          });
          res.end(text);
        };
        const remote = req.socket.remoteAddress || "";
        if (!ALLOWED_REMOTE.has(remote)) {
          respond(403, { ok: false, error: "forbidden" });
          return;
        }
        // 页面预览：只有带随机段前缀的 GET 才走静态文件，其他请求照旧走 JSON 控制面
        const rawUrl = String(req.url || "");
        if (req.method === "GET" && rawUrl.startsWith(`/preview/${previewToken}/`)) {
          void serveStatic(workspaceRoot(), req, res, `/preview/${previewToken}/`);
          return;
        }
        if (req.method === "GET" && rawUrl.startsWith(`/scratch/${previewToken}/`)) {
          void serveStatic(scratchRoot, req, res, `/scratch/${previewToken}/`);
          return;
        }
        if (req.method === "GET" && req.url === "/health") {
          respond(200, { ok: true });
          return;
        }
        if (req.method === "POST" && req.url === "/computer/command") {
          if (options.requireAuth && req.headers["x-vibeharness-browser-token"] !== token) {
            respond(401, {
              ok: false,
              code: "BROWSER_HOST_UNAUTHORIZED",
              error: "Unauthorized (401 on POST /computer/command): invalid or missing x-vibeharness-browser-token.",
            });
            return;
          }
          if (typeof options.onComputerCommand !== "function") {
            respond(501, { ok: false, error: "ComputerUse host is not configured." });
            return;
          }
          let raw = "";
          req.on("data", (chunk) => {
            raw += chunk;
            if (raw.length > 1_000_000) req.destroy();
          });
          req.on("end", async () => {
            let command;
            try {
              command = JSON.parse(raw || "{}");
            } catch {
              respond(400, { ok: false, error: "invalid JSON body" });
              return;
            }
            const run = Promise.resolve(options.onComputerCommand(command)).catch((error) => ({
              ok: false,
              error: error instanceof Error ? error.message : String(error),
            }));
            const timeoutMs = command.op === "wait"
              ? Math.min(40_000, Math.max(OP_TIMEOUT_MS, (Number(command.timeoutMs ?? command.ms) || 0) + 5_000))
              : OP_TIMEOUT_MS;
            let guardTimer;
            const guard = new Promise((resolveGuard) => {
              guardTimer = setTimeout(
                () => resolveGuard({ ok: false, error: "操作超时" }),
                timeoutMs,
              );
            });
            const result = await Promise.race([run, guard]);
            clearTimeout(guardTimer);
            respond(200, result);
          });
          return;
        }
        if (req.method === "POST" && req.url === "/browser/command") {
          if (options.requireAuth && req.headers["x-vibeharness-browser-token"] !== token) {
            respond(401, {
              ok: false,
              code: "BROWSER_HOST_UNAUTHORIZED",
              error: "Unauthorized (401 on POST /browser/command): invalid or missing x-vibeharness-browser-token.",
            });
            return;
          }
          let raw = "";
          req.on("data", (chunk) => {
            raw += chunk;
            if (raw.length > 1_000_000) req.destroy();
          });
          req.on("end", async () => {
            let command;
            try {
              command = JSON.parse(raw || "{}");
            } catch {
              respond(400, { ok: false, error: "invalid JSON body" });
              return;
            }
            const run = handleCommand(command).catch((error) => ({
              ok: false,
              error: error instanceof Error ? error.message : String(error),
            }));
            const timeoutMs = command.op === "wait"
              ? Math.min(40_000, Math.max(OP_TIMEOUT_MS, (Number(command.timeoutMs ?? command.ms) || 0) + 5_000))
              : OP_TIMEOUT_MS;
            let guardTimer;
            const guard = new Promise((resolveGuard) => {
              guardTimer = setTimeout(
                () => resolveGuard({ ok: false, error: "操作超时" }),
                timeoutMs,
              );
            });
            const result = await Promise.race([run, guard]);
            clearTimeout(guardTimer);
            respond(200, result);
          });
          return;
        }
        if (req.method === "POST" && req.url === "/open-external") {
          if (options.requireAuth && req.headers["x-vibeharness-browser-token"] !== token) {
            respond(401, {
              ok: false,
              code: "BROWSER_HOST_UNAUTHORIZED",
              error: "Unauthorized (401 on POST /open-external): invalid or missing x-vibeharness-browser-token.",
            });
            return;
          }
          let raw = "";
          req.on("data", (chunk) => {
            raw += chunk;
            if (raw.length > 16_384) req.destroy();
          });
          req.on("end", async () => {
            try {
              const body = JSON.parse(raw || "{}");
              const target = typeof body.url === "string" ? body.url : "";
              if (!/^https?:\/\//i.test(target)) {
                respond(400, { ok: false, error: "Only HTTP and HTTPS URLs can be opened externally." });
                return;
              }
              console.info("OAuth browser handoff received by the desktop host.");
              if (typeof options.openOAuthInEmbedded === "function"
                && await options.openOAuthInEmbedded(target)) {
                console.info("OAuth URL opened inside the embedded VibeHarness browser.");
              } else {
                await openExternal(target);
                console.info("OAuth URL handed to the Windows browser handler.");
              }
              respond(200, { ok: true });
            } catch (error) {
              console.error("OAuth browser handoff failed in the desktop host:", error);
              respond(500, {
                ok: false,
                error: error instanceof Error ? error.message : String(error),
              });
            }
          });
          return;
        }
        respond(404, { ok: false, error: "not found" });
      });
      server.on("error", (error) => {
        server = null;
        reject(error);
      });
      server.listen(0, "127.0.0.1", () => {
        baseUrl = `http://127.0.0.1:${server.address().port}`;
        resolve({ baseUrl, token });
      });
    });
  }

  function stop() {
    cleanScratch(scratchRoot);
    if (agentWindow && !agentWindow.isDestroyed()) {
      try {
        agentWindow.destroy();
      } catch {
        // 已销毁
      }
    }
    agentWindow = null;
    if (server) {
      try {
        server.close();
      } catch {
        // 已关闭
      }
      server = null;
      baseUrl = "";
    }
  }

  return {
    start,
    stop,
    handleCommand,
    /** 相对路径 → 预览地址（路径越界或工作区缺失时返回 null） */
    previewUrl,
    get baseUrl() {
      return baseUrl;
    },
    get token() {
      return token;
    },
  };
}

module.exports = { createBrowserHostController, SNAPSHOT_SCRIPT };
