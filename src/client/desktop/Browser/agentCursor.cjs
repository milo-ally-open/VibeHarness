/**
 * Agent 专用浏览器鼠标覆盖层脚本生成器（主进程 -> guest.executeJavaScript）。
 *
 * 使用 Shadow DOM + pointer-events: none 注入到受控页面中，
 * 与用户系统鼠标明显区分（靛蓝渐变指针 + 发光光环 + Agent 徽章 + 点击波纹），
 * 不会影响页面布局、用户点击或 SNAPSHOT_SCRIPT 元素抓取。
 */

const AGENT_CURSOR_ATTR = "data-vibeharness-agent-cursor";

/**
 * @param {{
 *   action?: "show" | "hide" | "navigate" | "snapshot" | "click" | "type";
 *   x?: number;
 *   y?: number;
 *   label?: string;
 *   idleMs?: number;
 * }} [options]
 * @returns {string}
 */
function buildAgentCursorScript(options = {}) {
  const payload = {
    action: options.action || "show",
    x: typeof options.x === "number" && Number.isFinite(options.x) ? Math.round(options.x) : null,
    y: typeof options.y === "number" && Number.isFinite(options.y) ? Math.round(options.y) : null,
    label: typeof options.label === "string" && options.label.trim() ? options.label.trim() : "Agent",
    idleMs: typeof options.idleMs === "number" && options.idleMs > 0 ? options.idleMs : 10_000,
  };

  return `(() => {
    const cfg = ${JSON.stringify(payload)};
    const rootTarget = document.documentElement || document.body;
    if (!rootTarget) return false;

    const ATTR = ${JSON.stringify(AGENT_CURSOR_ATTR)};
    let host = document.querySelector('[' + ATTR + '="1"]');

    if (!host) {
      if (cfg.action === "hide") return true;
      host = document.createElement("div");
      host.setAttribute(ATTR, "1");
      host.style.cssText = "position:fixed;inset:0;width:100vw;height:100vh;pointer-events:none;z-index:2147483647;overflow:hidden;margin:0;padding:0;border:0;background:transparent;";
      const shadow = host.attachShadow ? host.attachShadow({ mode: "open" }) : host;
      const style = document.createElement("style");
      style.textContent = \`
        @keyframes vh-pulse {
          0%, 100% { transform: scale(1); opacity: 0.9; }
          50% { transform: scale(1.35); opacity: 0.45; }
        }
        @keyframes vh-ripple {
          0% { transform: translate(-50%, -50%) scale(0.25); opacity: 0.85; }
          100% { transform: translate(-50%, -50%) scale(2.6); opacity: 0; }
        }
        .vh-stage {
          position: fixed;
          inset: 0;
          pointer-events: none;
        }
        .vh-cursor {
          position: fixed;
          top: 0;
          left: 0;
          display: inline-flex;
          align-items: flex-start;
          gap: 6px;
          pointer-events: none;
          will-change: transform, opacity;
          transition: transform 320ms cubic-bezier(0.22, 1, 0.36, 1), opacity 220ms ease;
          opacity: 0;
        }
        .vh-pointer-wrap {
          position: relative;
          width: 24px;
          height: 24px;
          filter: drop-shadow(0 3px 10px rgba(99, 102, 241, 0.55));
          transition: transform 140ms cubic-bezier(0.22, 1, 0.36, 1);
          transform-origin: 3px 3px;
        }
        .vh-cursor.is-clicking .vh-pointer-wrap {
          transform: scale(0.84);
        }
        .vh-halo {
          position: absolute;
          top: -3px;
          left: -3px;
          width: 14px;
          height: 14px;
          border-radius: 9999px;
          background: radial-gradient(circle, rgba(56, 189, 248, 0.55) 0%, rgba(99, 102, 241, 0) 70%);
          animation: vh-pulse 1.6s ease-in-out infinite;
        }
        .vh-badge {
          margin-top: 14px;
          margin-left: -4px;
          display: inline-flex;
          align-items: center;
          gap: 5px;
          padding: 2px 8px 2px 6px;
          border-radius: 9999px;
          background: rgba(15, 23, 42, 0.88);
          border: 1px solid rgba(129, 140, 248, 0.55);
          box-shadow: 0 4px 14px rgba(15, 23, 42, 0.35), 0 0 0 1px rgba(56, 189, 248, 0.14);
          backdrop-filter: blur(8px);
          color: #f8fafc;
          font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif;
          font-size: 11px;
          font-weight: 600;
          line-height: 16px;
          letter-spacing: 0.01em;
          white-space: nowrap;
        }
        .vh-dot {
          width: 6px;
          height: 6px;
          border-radius: 9999px;
          background: #38bdf8;
          box-shadow: 0 0 8px #38bdf8;
          animation: vh-pulse 1.2s ease-in-out infinite;
        }
        .vh-cursor.is-typing .vh-dot {
          background: #34d399;
          box-shadow: 0 0 8px #34d399;
        }
        .vh-ripple {
          position: fixed;
          width: 28px;
          height: 28px;
          border-radius: 9999px;
          border: 2px solid rgba(56, 189, 248, 0.9);
          background: rgba(99, 102, 241, 0.22);
          pointer-events: none;
          animation: vh-ripple 520ms cubic-bezier(0.16, 1, 0.3, 1) forwards;
        }
      \`;
      const stage = document.createElement("div");
      stage.className = "vh-stage";
      const cursor = document.createElement("div");
      cursor.className = "vh-cursor";
      cursor.innerHTML = \`
        <div class="vh-pointer-wrap">
          <div class="vh-halo"></div>
          <svg width="24" height="24" viewBox="0 0 24 24" fill="none" aria-hidden="true">
            <defs>
              <linearGradient id="vh-agent-grad" x1="3" y1="2" x2="20" y2="21" gradientUnits="userSpaceOnUse">
                <stop offset="0%" stop-color="#38bdf8" />
                <stop offset="55%" stop-color="#6366f1" />
                <stop offset="100%" stop-color="#8b5cf6" />
              </linearGradient>
            </defs>
            <path d="M4.2 2.6L19.4 10.7C20.2 11.1 20.1 12.3 19.2 12.6L13.1 14.5L10.3 20.3C9.9 21.1 8.7 21.0 8.5 20.1L3.1 3.7C2.9 2.9 3.5 2.2 4.2 2.6Z" fill="url(#vh-agent-grad)" stroke="#ffffff" stroke-width="1.6" stroke-linejoin="round" />
          </svg>
        </div>
        <div class="vh-badge">
          <span class="vh-dot"></span>
          <span class="vh-label">Agent</span>
        </div>
      \`;
      stage.appendChild(cursor);
      shadow.appendChild(style);
      shadow.appendChild(stage);
      rootTarget.appendChild(host);
    }

    const root = host.shadowRoot || host;
    const stage = root.querySelector(".vh-stage");
    const cursor = root.querySelector(".vh-cursor");
    const labelEl = root.querySelector(".vh-label");
    if (!stage || !cursor) return false;

    if (window.__vhAgentCursorIdleTimer) {
      clearTimeout(window.__vhAgentCursorIdleTimer);
      window.__vhAgentCursorIdleTimer = null;
    }

    if (cfg.action === "hide") {
      cursor.style.opacity = "0";
      return true;
    }

    const fallbackX = Math.max(48, Math.round((window.innerWidth || 800) * 0.5));
    const fallbackY = Math.max(48, Math.round((window.innerHeight || 600) * 0.24));
    const prevX = typeof window.__vhAgentCursorX === "number" ? window.__vhAgentCursorX : fallbackX;
    const prevY = typeof window.__vhAgentCursorY === "number" ? window.__vhAgentCursorY : fallbackY;
    const nextX = cfg.x !== null ? cfg.x : prevX;
    const nextY = cfg.y !== null ? cfg.y : prevY;

    window.__vhAgentCursorX = nextX;
    window.__vhAgentCursorY = nextY;

    if (labelEl) {
      labelEl.textContent = cfg.label;
    }

    cursor.classList.toggle("is-typing", cfg.action === "type");
    cursor.style.transform = "translate3d(" + nextX + "px, " + nextY + "px, 0)";
    cursor.style.opacity = "1";

    if (cfg.action === "click") {
      cursor.classList.add("is-clicking");
      setTimeout(() => cursor.classList.remove("is-clicking"), 180);
      const ripple = document.createElement("div");
      ripple.className = "vh-ripple";
      ripple.style.left = nextX + "px";
      ripple.style.top = nextY + "px";
      stage.appendChild(ripple);
      setTimeout(() => ripple.remove(), 560);
    }

    window.__vhAgentCursorIdleTimer = setTimeout(() => {
      cursor.style.opacity = "0";
      if (labelEl) labelEl.textContent = "Agent";
      cursor.classList.remove("is-typing");
    }, cfg.idleMs);

    return true;
  })()`;
}

module.exports = { buildAgentCursorScript, AGENT_CURSOR_ATTR };
