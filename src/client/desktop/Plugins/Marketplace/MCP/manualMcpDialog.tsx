import { useEffect, useRef, useState, type FormEvent } from "react";
import { LuBraces, LuGlobe, LuTerminal, LuX } from "react-icons/lu";
import "./manualMcpDialog.css";
import { parseManualMcpJson, type ManualMcpServer } from "./manualMcpConfig.js";

type McpScope = "user" | "workspace";
type McpMode = "stdio" | "http" | "json";

const DEFAULT_MCP_JSON = `{
  "mcpServers": {
    "example": {
      "command": "npx",
      "args": ["-y", "example-mcp"]
    }
  }
}`;

export function ManualMcpDialog(props: {
  readonly open: boolean;
  readonly onClose: () => void;
  readonly onSaved: () => void;
  readonly onPartialSaved?: () => void;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const [name, setName] = useState("");
  const [scope, setScope] = useState<McpScope>("workspace");
  const [mode, setMode] = useState<McpMode>("stdio");
  const [command, setCommand] = useState("");
  const [args, setArgs] = useState("");
  const [url, setUrl] = useState("");
  const [env, setEnv] = useState("");
  const [headers, setHeaders] = useState("");
  const [jsonText, setJsonText] = useState(DEFAULT_MCP_JSON);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");

  useEffect(() => {
    if (props.open && !dialog.current?.open) dialog.current?.showModal();
    else if (!props.open && dialog.current?.open) dialog.current.close();
  }, [props.open]);

  useEffect(() => {
    if (!props.open) return;
    setName("");
    setScope("workspace");
    setMode("stdio");
    setCommand("");
    setArgs("");
    setUrl("");
    setEnv("");
    setHeaders("");
    setJsonText(DEFAULT_MCP_JSON);
    setError("");
    setSaving(false);
  }, [props.open]);

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setSaving(true);
    setError("");
    const savedNames: string[] = [];
    try {
      const servers = mode === "json"
        ? parseManualMcpJson(jsonText, name.trim())
        : [buildFormServer({ mode, name: name.trim(), command, args, url, env, headers })];
      for (const entry of servers) {
        const response = await fetch("/api/mcp/servers/manual", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ scope, name: entry.name, server: entry.server }),
        });
        const result = await response.json() as { error?: string };
        if (!response.ok) {
          throw new Error(`${entry.name}: ${result.error ?? `HTTP ${response.status}`}`);
        }
        savedNames.push(entry.name);
      }
      props.onSaved();
    } catch (cause) {
      const message = cause instanceof Error ? cause.message : String(cause);
      setError(savedNames.length
        ? `已保存 ${savedNames.join("、")}。其余配置失败：${message}`
        : message);
      if (savedNames.length) props.onPartialSaved?.();
      setSaving(false);
    }
  }

  return <dialog
    ref={dialog}
    className="mc-manual-mcp-dialog"
    aria-labelledby="mc-manual-mcp-title"
    onCancel={(event) => {
      event.preventDefault();
      if (!saving) props.onClose();
    }}
    onClose={props.onClose}
  >
    <form onSubmit={(event) => void submit(event)}>
      <header className="mc-manual-mcp-dialog__header">
        <div>
          <h2 id="mc-manual-mcp-title">添加 MCP 服务器</h2>
          <p>新增配置会立即连接，并登记到 MCP → 我的。</p>
        </div>
        <button type="button" className="btn-quiet" aria-label="关闭" onClick={props.onClose} disabled={saving}>
          <LuX size={16} />
        </button>
      </header>

      <div className="mc-manual-mcp-dialog__fields">
        <label>{mode === "json" ? "单个配置名称（使用 mcpServers 时可留空）" : "名称"}
          <input required={mode !== "json"} pattern="[A-Za-z0-9][A-Za-z0-9_-]{0,39}" value={name}
            onChange={(event) => setName(event.target.value)} placeholder="my-tools" />
        </label>
        <div className="mc-manual-mcp-dialog__row">
          <label>配置范围
            <select value={scope} onChange={(event) => setScope(event.target.value as McpScope)}>
              <option value="workspace">当前工作区</option>
              <option value="user">当前用户</option>
            </select>
          </label>
        </div>
        <div className="mc-manual-mcp-dialog__modes" role="tablist" aria-label="MCP 配置方式">
          <button type="button" role="tab" aria-selected={mode === "stdio"}
            className={mode === "stdio" ? "is-active" : ""} onClick={() => setMode("stdio")}>
            <LuTerminal size={13} />本地命令
          </button>
          <button type="button" role="tab" aria-selected={mode === "http"}
            className={mode === "http" ? "is-active" : ""} onClick={() => setMode("http")}>
            <LuGlobe size={13} />远程 HTTP
          </button>
          <button type="button" role="tab" aria-selected={mode === "json"}
            className={mode === "json" ? "is-active" : ""} onClick={() => setMode("json")}>
            <LuBraces size={13} />JSON
          </button>
        </div>
        {mode === "stdio" ? <>
          <label>启动命令
            <input required value={command} onChange={(event) => setCommand(event.target.value)} placeholder="bunx" />
          </label>
          <label>参数（每行一个）
            <textarea rows={3} value={args} onChange={(event) => setArgs(event.target.value)}
              placeholder={'-y\nexample-mcp'} />
          </label>
          <label>环境变量（每行 KEY=VALUE）
            <textarea rows={3} value={env} onChange={(event) => setEnv(event.target.value)}
              placeholder={'API_KEY=${API_KEY}'} />
          </label>
        </> : mode === "http" ? <>
          <label>服务器 URL
            <input required type="url" value={url} onChange={(event) => setUrl(event.target.value)}
              placeholder="https://example.com/mcp" />
          </label>
          <label>HTTP 请求头（每行 KEY=VALUE）
            <textarea rows={3} value={headers} onChange={(event) => setHeaders(event.target.value)}
              placeholder={'Authorization=Bearer ${MCP_TOKEN}'} />
          </label>
          <label>环境变量（每行 KEY=VALUE）
            <textarea rows={3} value={env} onChange={(event) => setEnv(event.target.value)}
              placeholder={'API_KEY=${API_KEY}'} />
          </label>
        </> : <label>JSON 配置
          <textarea rows={12} value={jsonText} onChange={(event) => setJsonText(event.target.value)}
            spellCheck={false} />
          <span>可粘贴 mcpServers 对象批量导入，或粘贴单个 server 配置。</span>
        </label>}
      </div>

      {error && <p className="mc-manual-mcp-dialog__error" role="alert">{error}</p>}
      <footer className="mc-manual-mcp-dialog__footer">
        <span>凭据按配置保存，不会显示在“我的”列表中。</span>
        <div>
          <button type="button" className="btn-quiet" onClick={props.onClose} disabled={saving}>取消</button>
          <button type="submit" className="btn-quiet" disabled={saving}>
            {saving ? "连接中…" : "保存并连接"}
          </button>
        </div>
      </footer>
    </form>
  </dialog>;
}

function parseKeyValues(
  text: string,
  label: string,
  field: "env" | "headers" = "env",
): Record<string, Record<string, string>> {
  const entries: Record<string, string> = {};
  for (const line of text.split("\n").map((value) => value.trim()).filter(Boolean)) {
    const separator = line.indexOf("=");
    if (separator < 1) throw new Error(`${label}格式应为 KEY=VALUE。`);
    const key = line.slice(0, separator).trim();
    if (!/^[A-Za-z_][A-Za-z0-9_-]*$/.test(key)) {
      throw new Error(`${label}名称无效：${key}`);
    }
    entries[key] = line.slice(separator + 1);
  }
  return Object.keys(entries).length ? { [field]: entries } : {};
}

function buildFormServer(input: {
  readonly mode: Exclude<McpMode, "json">;
  readonly name: string;
  readonly command: string;
  readonly args: string;
  readonly url: string;
  readonly env: string;
  readonly headers: string;
}): ManualMcpServer {
  const server = input.mode === "stdio"
    ? {
      transport: "stdio",
      command: input.command.trim(),
      ...(input.args.trim()
        ? { args: input.args.split("\n").map((item) => item.trim()).filter(Boolean) }
        : {}),
      ...parseKeyValues(input.env, "环境变量"),
    }
    : {
      transport: "http",
      url: input.url.trim(),
      ...parseKeyValues(input.headers, "HTTP 请求头", "headers"),
      ...parseKeyValues(input.env, "环境变量"),
    };
  return { name: input.name, server };
}
