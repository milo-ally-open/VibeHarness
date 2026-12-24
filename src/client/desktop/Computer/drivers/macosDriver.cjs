const { execFile } = require("node:child_process");

const TIMEOUT_MS = 12_000;

function runOsascript(script) {
  return new Promise((resolve, reject) => {
    execFile("osascript", ["-l", "JavaScript", "-e", script], { timeout: TIMEOUT_MS }, (error, stdout, stderr) => {
      if (error) {
        reject(new Error(stderr?.trim() || error.message));
        return;
      }
      resolve(stdout);
    });
  });
}

function createMacosDriver() {
  return {
    usesPhysicalCoords: false,
    async execute(payload) {
      const script = `
        ObjC.import('Cocoa');
        ObjC.import('CoreGraphics');
        const cmd = ${JSON.stringify(payload)};
        function postMouse(type, x, y, btn) {
          const pt = $.CGPointMake(x, y);
          const ev = $.CGEventCreateMouseEvent(null, type, pt, btn);
          $.CGEventPost($.kCGHIDEventTap, ev);
        }
        if (cmd.op === 'mouse') {
          const x = Number(cmd.x) || 0;
          const y = Number(cmd.y) || 0;
          if (cmd.action === 'move') {
            postMouse($.kCGEventMouseMoved, x, y, $.kCGMouseButtonLeft);
          } else if (cmd.action === 'left_click') {
            postMouse($.kCGEventMouseMoved, x, y, $.kCGMouseButtonLeft);
            postMouse($.kCGEventLeftMouseDown, x, y, $.kCGMouseButtonLeft);
            postMouse($.kCGEventLeftMouseUp, x, y, $.kCGMouseButtonLeft);
          } else if (cmd.action === 'double_click') {
            postMouse($.kCGEventMouseMoved, x, y, $.kCGMouseButtonLeft);
            postMouse($.kCGEventLeftMouseDown, x, y, $.kCGMouseButtonLeft);
            postMouse($.kCGEventLeftMouseUp, x, y, $.kCGMouseButtonLeft);
            delay(0.05);
            postMouse($.kCGEventLeftMouseDown, x, y, $.kCGMouseButtonLeft);
            postMouse($.kCGEventLeftMouseUp, x, y, $.kCGMouseButtonLeft);
          } else if (cmd.action === 'right_click') {
            postMouse($.kCGEventMouseMoved, x, y, $.kCGMouseButtonRight);
            postMouse($.kCGEventRightMouseDown, x, y, $.kCGMouseButtonRight);
            postMouse($.kCGEventRightMouseUp, x, y, $.kCGMouseButtonRight);
          } else if (cmd.action === 'drag') {
            const tx = Number(cmd.toX) || x;
            const ty = Number(cmd.toY) || y;
            postMouse($.kCGEventLeftMouseDown, x, y, $.kCGMouseButtonLeft);
            delay(0.05);
            postMouse($.kCGEventLeftMouseDragged, tx, ty, $.kCGMouseButtonLeft);
            postMouse($.kCGEventLeftMouseUp, tx, ty, $.kCGMouseButtonLeft);
          } else if (cmd.action === 'scroll') {
            const dy = Math.round((Number(cmd.deltaY) || 0) / 12);
            const dx = Math.round((Number(cmd.deltaX) || 0) / 12);
            const ev = $.CGEventCreateScrollWheelEvent(null, $.kCGScrollEventUnitLine, 2, dy, dx);
            $.CGEventPost($.kCGHIDEventTap, ev);
          }
          JSON.stringify({ ok: true });
        } else if (cmd.op === 'keyboard') {
          const se = Application('System Events');
          if (cmd.action === 'type') {
            se.keystroke(String(cmd.text || ''));
          } else {
            const keys = (cmd.keys || []).map((k) => String(k).toLowerCase());
            const mods = [];
            let mainKey = '';
            for (const k of keys) {
              if (k === 'cmd' || k === 'meta' || k === 'super') mods.push('command down');
              else if (k === 'ctrl' || k === 'control') mods.push('control down');
              else if (k === 'alt' || k === 'option') mods.push('option down');
              else if (k === 'shift') mods.push('shift down');
              else mainKey = k;
            }
            const keyCodes = { enter: 36, return: 36, tab: 48, space: 49, backspace: 51, delete: 117, esc: 53, escape: 53, left: 123, right: 124, down: 125, up: 126 };
            if (keyCodes[mainKey] !== undefined) se.keyCode(keyCodes[mainKey], mods.length ? { using: mods } : {});
            else if (mainKey) se.keystroke(mainKey, mods.length ? { using: mods } : {});
          }
          JSON.stringify({ ok: true });
        } else if (cmd.op === 'windows') {
          const se = Application('System Events');
          const procs = se.processes.whose({ visible: true })();
          const wins = [];
          for (const p of procs) {
            try {
              const pName = p.name();
              for (const w of p.windows()) {
                const pos = w.position();
                const sz = w.size();
                wins.push({ title: String(w.name() || pName), process: pName, x: pos[0], y: pos[1], width: sz[0], height: sz[1] });
              }
            } catch {}
          }
          if (cmd.action === 'focus') {
            const needle = String(cmd.title || '').toLowerCase();
            const found = wins.find((w) => w.title.toLowerCase().includes(needle));
            if (!found) JSON.stringify({ ok: false, error: 'Window not found: ' + cmd.title });
            else {
              Application(found.process).activate();
              JSON.stringify({ ok: true, focused: found });
            }
          } else {
            JSON.stringify({ ok: true, windows: wins });
          }
        } else {
          JSON.stringify({ ok: false, error: 'Unsupported macOS op' });
        }
      `;
      const stdout = await runOsascript(script);
      return JSON.parse(stdout.trim() || '{"ok":false}');
    },
    dispose() {},
  };
}

module.exports = { createMacosDriver };
