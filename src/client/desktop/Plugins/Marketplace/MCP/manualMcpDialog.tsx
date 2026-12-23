import { useEffect, useRef, useState, type FormEvent } from "react";
import { LuBraces, LuGlobe, LuTerminal, LuX } from "react-icons/lu";
import "./manualMcpDialog.css";
import { parseManualMcpJson, type ManualMcpServer } from "./manualMcpConfig.js";
import { translate } from "../../../I18n/i18n.js";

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
        ? translate("manualMcp.partialFailure", { saved: savedNames.join(", "), error: message })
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
          <h2 id="mc-manual-mcp-title">{translate("manualMcp.title")}</h2>
          <p>{translate("manualMcp.description")}</p>
        </div>
        <button type="button" className="btn-quiet" aria-label={translate("manualMcp.close")} onClick={props.onClose} disabled={saving}>
          <LuX size={16} />
        </button>
      </header>

      <div className="mc-manual-mcp-dialog__fields">
        <label>{mode === "json" ? translate("manualMcp.configNameOptional") : translate("manualMcp.name")}
          <input required={mode !== "json"} pattern="[A-Za-z0-9][A-Za-z0-9_-]{0,39}" value={name}
            onChange={(event) => setName(event.target.value)} placeholder="my-tools" />
        </label>
        <div className="mc-manual-mcp-dialog__row">
          <label>{translate("manualMcp.scope")}
            <select value={scope} onChange={(event) => setScope(event.target.value as McpScope)}>
              <option value="workspace">{translate("manualMcp.workspace")}</option>
              <option value="user">{translate("manualMcp.user")}</option>
            </select>
          </label>
        </div>
        <div className="mc-manual-mcp-dialog__modes" role="tablist" aria-label={translate("manualMcp.configMode")}>
          <button type="button" role="tab" aria-selected={mode === "stdio"}
            className={mode === "stdio" ? "is-active" : ""} onClick={() => setMode("stdio")}>
            <LuTerminal size={13} />{translate("manualMcp.localCommand")}
          </button>
          <button type="button" role="tab" aria-selected={mode === "http"}
            className={mode === "http" ? "is-active" : ""} onClick={() => setMode("http")}>
            <LuGlobe size={13} />{translate("manualMcp.remoteHttp")}
          </button>
          <button type="button" role="tab" aria-selected={mode === "json"}
            className={mode === "json" ? "is-active" : ""} onClick={() => setMode("json")}>
            <LuBraces size={13} />JSON
          </button>
        </div>
        {mode === "stdio" ? <>
          <label>{translate("manualMcp.command")}
            <input required value={command} onChange={(event) => setCommand(event.target.value)} placeholder="bunx" />
          </label>
          <label>{translate("manualMcp.arguments")}
            <textarea rows={3} value={args} onChange={(event) => setArgs(event.target.value)}
              placeholder={'-y\nexample-mcp'} />
          </label>
          <label>{translate("manualMcp.environment")}
            <textarea rows={3} value={env} onChange={(event) => setEnv(event.target.value)}
              placeholder={'API_KEY=${API_KEY}'} />
          </label>
        </> : mode === "http" ? <>
          <label>{translate("manualMcp.url")}
            <input required type="url" value={url} onChange={(event) => setUrl(event.target.value)}
              placeholder="https://example.com/mcp" />
          </label>
          <label>{translate("manualMcp.headers")}
            <textarea rows={3} value={headers} onChange={(event) => setHeaders(event.target.value)}
              placeholder={'Authorization=Bearer ${MCP_TOKEN}'} />
          </label>
          <label>{translate("manualMcp.environment")}
            <textarea rows={3} value={env} onChange={(event) => setEnv(event.target.value)}
              placeholder={'API_KEY=${API_KEY}'} />
          </label>
        </> : <label>{translate("manualMcp.json")}
          <textarea rows={12} value={jsonText} onChange={(event) => setJsonText(event.target.value)}
            spellCheck={false} />
          <span>{translate("manualMcp.jsonHelp")}</span>
        </label>}
      </div>

      {error && <p className="mc-manual-mcp-dialog__error" role="alert">{error}</p>}
      <footer className="mc-manual-mcp-dialog__footer">
        <span>{translate("manualMcp.credentialsNote")}</span>
        <div>
          <button type="button" className="btn-quiet" onClick={props.onClose} disabled={saving}>{translate("confirm.cancel")}</button>
          <button type="submit" className="btn-quiet" disabled={saving}>
            {saving ? translate("market.connecting") : translate("manualMcp.saveConnect")}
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
    if (separator < 1) throw new Error(translate("manualMcp.invalidPair", { label }));
    const key = line.slice(0, separator).trim();
    if (!/^[A-Za-z_][A-Za-z0-9_-]*$/.test(key)) {
      throw new Error(translate("manualMcp.invalidName", { label, key }));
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
      ...parseKeyValues(input.env, translate("manualMcp.envLabel")),
    }
    : {
      transport: "http",
      url: input.url.trim(),
      ...parseKeyValues(input.headers, translate("manualMcp.headersLabel"), "headers"),
      ...parseKeyValues(input.env, translate("manualMcp.envLabel")),
    };
  return { name: input.name, server };
}
