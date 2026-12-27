import { requestConfirmation } from "../../Dialogs/confirmation.js";
import { useEffect, useState } from "react";
import { LuPlus, LuRefreshCw, LuTrash2 } from "react-icons/lu";
import { translate } from "../../I18n/i18n.js";

type McpConfigScope = "user" | "workspace";
type ConfiguredServer = {
  readonly name: string;
  readonly scope: McpConfigScope;
  readonly transport: "stdio" | "http";
  readonly enabled: boolean;
  readonly active: boolean;
  readonly command?: string;
  readonly endpoint?: string;
  readonly timeoutMs?: number;
  readonly envNames: readonly string[];
  readonly envKeys: readonly string[];
  readonly headerKeys: readonly string[];
};
type McpSnapshot = {
  readonly servers: Record<string, {
    readonly transport: "stdio" | "http";
    readonly enabled: boolean;
    readonly status: string;
    readonly toolCount: number;
    readonly error?: string;
    readonly missingEnv?: readonly string[];
    readonly oauthAuthorized?: boolean;
  }>;
  readonly configuredServers: readonly ConfiguredServer[];
  readonly externalServers?: readonly { readonly name: string; readonly transport: "stdio" | "http"; readonly enabled: boolean }[];
  readonly errors: readonly string[];
  readonly configFiles: readonly string[];
};
type Editor = {
  name: string;
  scope: McpConfigScope;
  transport: "stdio" | "http";
  command: string;
  args: string;
  endpoint: string;
  env: string;
  headers: string;
  timeoutMs: string;
  clearArgs: boolean;
};
type CredentialEditor = {
  readonly name: string;
  readonly scope: McpConfigScope;
  readonly envNames: readonly string[];
};

const blankEditor = (): Editor => ({
  name: "",
  scope: "user",
  transport: "stdio",
  command: "",
  args: "",
  endpoint: "",
  env: "",
  headers: "",
  timeoutMs: "",
  clearArgs: false,
});

export function McpSettingsView() {
  const [snapshot, setSnapshot] = useState<McpSnapshot | null>(null);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [editor, setEditor] = useState<Editor | null>(null);
  const [credentialEditor, setCredentialEditor] = useState<CredentialEditor | null>(null);
  const [credentialValues, setCredentialValues] = useState<Record<string, string>>({});

  async function load(reload = false) {
    setBusy(true);
    setError("");
    try {
      const response = await fetch(reload ? "/api/mcp/reload" : "/api/mcp", {
        ...(reload ? { method: "POST" } : {}),
      });
      const body = await response.json() as McpSnapshot & { error?: string };
      if (!response.ok) throw new Error(body.error ?? translate("mcpSettings.requestFailed", { status: response.status }));
      if (reload) {
        const latest = await fetch("/api/mcp");
        if (!latest.ok) throw new Error(translate("mcpSettings.loadFailed"));
        setSnapshot(await latest.json() as McpSnapshot);
      } else {
        setSnapshot(body);
      }
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause));
    } finally {
      setBusy(false);
    }
  }

  async function mutate(url: string, init: RequestInit) {
    setBusy(true);
    setError("");
    try {
      const response = await fetch(url, init);
      const body = await response.json() as { error?: string };
      if (!response.ok) throw new Error(body.error ?? translate("mcpSettings.requestFailed", { status: response.status }));
      setEditor(null);
      await load();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause));
    } finally {
      setBusy(false);
    }
  }

  function beginEdit(server: ConfiguredServer) {
    setEditor({
      ...blankEditor(),
      name: server.name,
      scope: server.scope,
      transport: server.transport,
      command: server.command ?? "",
      timeoutMs: server.timeoutMs?.toString() ?? "",
    });
  }

  async function save(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!editor) return;
    try {
      const env = parseKeyValues(editor.env);
      const headers = parseKeyValues(editor.headers);
      const timeoutMs = editor.timeoutMs.trim() ? Number(editor.timeoutMs) : undefined;
      if (timeoutMs !== undefined && !Number.isInteger(timeoutMs)) {
        throw new Error(translate("mcpSettings.invalidTimeout"));
      }
      const server = editor.transport === "stdio"
        ? {
          transport: "stdio",
          ...(editor.command.trim() ? { command: editor.command.trim() } : {}),
          ...(editor.args.trim()
            ? { args: editor.args.split("\n").map((value) => value.trim()).filter(Boolean) }
            : {}),
          ...(editor.clearArgs ? { clearArgs: true } : {}),
          ...(env.values.size ? { env: Object.fromEntries(env.values) } : {}),
          ...(env.removals.length ? { removeEnv: env.removals } : {}),
          ...(timeoutMs === undefined ? {} : { timeoutMs }),
        }
        : {
          transport: "http",
          ...(editor.endpoint.trim() ? { url: editor.endpoint.trim() } : {}),
          ...(headers.values.size ? { headers: Object.fromEntries(headers.values) } : {}),
          ...(headers.removals.length ? { removeHeaders: headers.removals } : {}),
          ...(timeoutMs === undefined ? {} : { timeoutMs }),
        };
      await mutate("/api/mcp/servers", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ scope: editor.scope, name: editor.name.trim(), server }),
      });
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause));
    }
  }

  async function saveCredential(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!credentialEditor) return;
    const credentials = Object.fromEntries(credentialEditor.envNames.map((name) =>
      [name, credentialValues[name]?.trim() ?? ""],
    ));
    if (Object.values(credentials).some((value) => !value)) return;
    setBusy(true);
    setError("");
    try {
      const result = await window.vibeHarness?.setMcpCredentials(credentials);
      if (!result?.ok) throw new Error(translate("mcpSettings.credentialUnavailable"));
      setCredentialEditor(null);
      setCredentialValues({});
      await load();
      if (result.warning) setError(result.warning);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause));
    } finally {
      setBusy(false);
    }
  }

  useEffect(() => { void load(); }, []);
  useEffect(() => {
    const refresh = () => { void load(); };
    window.addEventListener("vibe-harness:mcp-changed", refresh);
    return () => window.removeEventListener("vibe-harness:mcp-changed", refresh);
  }, []);

  const editingExisting = Boolean(snapshot?.configuredServers.some((item) =>
    item.name === editor?.name && item.scope === editor.scope,
  ));

  return <section className="mc-settings__section">
    <header>
      <h2>{translate("mcpSettings.title")}</h2>
      <p>{translate("mcpSettings.description")}</p>
    </header>
    <div className="mc-settings__card">
      <div className="mc-settings__row">
        <div><strong>{translate("mcpSettings.connectionStatus")}</strong><span>{translate("mcpSettings.connectionDesc")}</span></div>
        <div className="mc-settings__actions">
          <button className="mc-settings__button" disabled={busy} onClick={() => void load(true)}>
            <LuRefreshCw size={14} />{translate(busy ? "mcpSettings.refreshing" : "mcpSettings.reload")}
          </button>
          <button className="mc-settings__button mc-settings__button--primary" disabled={busy}
            onClick={() => setEditor(blankEditor())}>
            <LuPlus size={14} />{translate("mcpSettings.addServer")}
          </button>
        </div>
      </div>
      {error && <p className="git-error">{error}</p>}
      {snapshot?.errors.map((item) => <p className="git-error" key={item}>{item}</p>)}
      {!snapshot ? <p className="muted-note">{translate("mcpSettings.loading")}</p>
        : snapshot.configuredServers.length === 0 && !snapshot.externalServers?.length
          ? <p className="muted-note">{translate("mcpSettings.empty")}</p>
          : snapshot.configuredServers.map((server) => {
            const status = snapshot.servers[server.name];
            return <div className="mc-settings__row" key={`${server.scope}:${server.name}`}>
              <div>
                <strong>{server.name} · {translate(server.transport === "stdio" ? "mcpSettings.stdio" : "mcpSettings.httpOption")}</strong>
                <span>{translate(server.scope === "workspace" ? "mcpSettings.workspaceScope" : "mcpSettings.globalScope")}{translate(server.active ? "mcpSettings.active" : "mcpSettings.overridden")}
                  {server.command ? ` · ${server.command}` : ""}{server.endpoint ? ` · ${server.endpoint}` : ""}</span>
                <span>{status?.error ?? (status?.missingEnv?.length
                  ? translate("mcpSettings.missingEnv", { items: status.missingEnv.join(", ") })
                  : translate("mcpSettings.toolCountStatus", { count: status?.toolCount ?? 0, status: statusLabel(status?.status ?? "not_loaded") }))}</span>
                {status?.missingEnv?.length ? <span>
                  {translate(window.vibeHarness ? "mcpSettings.saveMissingEnvDesktop" : "mcpSettings.saveMissingEnvWeb")}
                </span> : null}
                {server.enabled && status?.status !== "ready" && <span className="git-error">
                  {translate("mcpSettings.toolsNotRegistered")}
                </span>}
                {(server.envKeys.length > 0 || server.headerKeys.length > 0)
                  && <span>{translate("mcpSettings.configuredFields", { items: [...server.envKeys, ...server.headerKeys].join(", ") })}</span>}
              </div>
              <div className="mc-settings__actions">
                <span className="mc-settings__status">
                  {status?.status === "ready" ? translate("market.connectedTools", { count: status.toolCount })
                    : !server.enabled ? translate("mcpSettings.statusDisabled")
                      : status?.status === "unconfigured" ? translate("market.credentialsNeeded")
                        : status?.status === "needs_auth" ? translate("mcpSettings.statusNeedsAuth")
                          : status?.status === "failed" ? translate("mcpSettings.statusFailed")
                            : statusLabel(status?.status ?? "not_loaded")}
                </span>
                <button className="mc-settings__button" disabled={busy}
                  onClick={() => void mutate(`/api/mcp/servers/${encodeURIComponent(server.name)}/enabled`, {
                    method: "PATCH",
                    headers: { "content-type": "application/json" },
                    body: JSON.stringify({ scope: server.scope, enabled: !server.enabled }),
                  })}>{translate(server.enabled ? "market.disable" : "market.enable")}</button>
                <button className="mc-settings__button" disabled={busy} onClick={() => beginEdit(server)}>{translate("mcpSettings.edit")}</button>
                {server.envNames.length > 0 && window.vibeHarness &&
                  <button className="mc-settings__button" disabled={busy} onClick={() => {
                    setCredentialEditor({ name: server.name, scope: server.scope, envNames: server.envNames });
                    setCredentialValues(Object.fromEntries(server.envNames.map((name) => [name, ""])));
                    setError("");
                  }}>{translate(status?.missingEnv?.length ? "mcpSettings.configureCredentials" : "mcpSettings.updateCredentials")}</button>}
                {server.transport === "http" && status?.status === "needs_auth" && <button
                  className="mc-settings__button" disabled={busy}
                  onClick={() => void mutate(`/api/mcp/servers/${encodeURIComponent(server.name)}/authorize`, {
                    method: "POST",
                    headers: { "content-type": "application/json" },
                    body: JSON.stringify({ force: status.oauthAuthorized === true }),
                  })}>{translate(status.oauthAuthorized ? "market.authorizeAgain" : "market.authorize")}</button>}
                {server.transport === "http" && status?.oauthAuthorized && <button
                  className="mc-settings__button" disabled={busy}
                  onClick={() => void mutate(`/api/mcp/servers/${encodeURIComponent(server.name)}/revoke`, {
                    method: "POST",
                  })}>{translate("market.revoke")}</button>}
                <button className="mc-settings__button mc-settings__button--danger" disabled={busy}
                  onClick={async () => {
                    if (await requestConfirmation({ message: translate("mcpSettings.deleteConfirm", { name: server.name }), danger: true })) {
                      void mutate(`/api/mcp/servers/${encodeURIComponent(server.name)}?scope=${server.scope}`, {
                        method: "DELETE",
                      });
                    }
                  }}><LuTrash2 size={13} />{translate("mcpSettings.delete")}</button>
              </div>
              {credentialEditor?.name === server.name && credentialEditor.scope === server.scope && <form className="mc-mcp-editor mc-mcp-credential-editor"
                onSubmit={(event) => void saveCredential(event)}>
                <h3>{translate("mcpSettings.credTitle")}</h3>
                <p className="muted-note">{translate("mcpSettings.credMeta", {
                  name: credentialEditor.name,
                  scope: translate(credentialEditor.scope === "user" ? "manualMcp.user" : "manualMcp.workspace"),
                })}</p>
                {credentialEditor.envNames.map((name) => <label key={name}>{translate("mcpSettings.envField", { name })}
                  <input type="password" value={credentialValues[name] ?? ""} autoComplete="off" spellCheck={false}
                    required onChange={(event) => setCredentialValues((current) => ({
                      ...current,
                      [name]: event.target.value,
                    }))} />
                </label>)}
                <p className="muted-note">{translate("mcpSettings.credHelp")}</p>
                <div className="mc-settings__actions">
                  <button type="button" className="mc-settings__button" disabled={busy}
                    onClick={() => { setCredentialEditor(null); setCredentialValues({}); }}>{translate("confirm.cancel")}</button>
                  <button type="submit" className="mc-settings__button mc-settings__button--primary"
                    disabled={busy || credentialEditor.envNames.some((name) => !credentialValues[name]?.trim())}>
                    {translate(busy ? "mcpSettings.savingAndConnecting" : "mcpSettings.encryptSaveConnect")}</button>
                </div>
              </form>}
            </div>;
          })}
      {snapshot?.externalServers?.map((server) => <div className="mc-settings__row" key={server.name}>
        <div>
          <strong>{server.name} · {translate(server.transport === "stdio" ? "mcpSettings.stdio" : "mcpSettings.httpOption")}</strong>
          <span>{translate("mcpSettings.externalConfig")}</span>
          <span>{snapshot.servers[server.name]?.error ?? translate("mcpSettings.toolCountStatus", {
            count: snapshot.servers[server.name]?.toolCount ?? 0,
            status: statusLabel(snapshot.servers[server.name]?.status ?? "not_loaded"),
          })}</span>
        </div>
      </div>)}
      {editor && <form className="mc-mcp-editor" onSubmit={(event) => void save(event)}>
        <h3>{translate(snapshot?.configuredServers.some((item) => item.name === editor.name && item.scope === editor.scope)
          ? "mcpSettings.editServer" : "mcpSettings.addServerTitle")}</h3>
        <label>{translate("manualMcp.name")}<input required pattern="[A-Za-z0-9][A-Za-z0-9_-]{0,39}" value={editor.name}
          disabled={snapshot?.configuredServers.some((item) =>
            item.name === editor.name && item.scope === editor.scope)}
          onChange={(event) => setEditor({ ...editor, name: event.target.value })} /></label>
        <label>{translate("manualMcp.scope")}<select value={editor.scope} disabled={editingExisting} onChange={(event) => setEditor({
          ...editor, scope: event.target.value as McpConfigScope,
        })}><option value="user">{translate("mcpSettings.userGlobal")}</option><option value="workspace">{translate("manualMcp.workspace")}</option></select></label>
        <label>{translate("mcpSettings.transport")}<select value={editor.transport} onChange={(event) => setEditor({
          ...editor, transport: event.target.value as Editor["transport"],
        })}><option value="stdio">{translate("mcpSettings.stdioOption")}</option><option value="http">{translate("mcpSettings.httpOption")}</option></select></label>
        {editor.transport === "stdio" ? <>
          <label>{translate("manualMcp.command")}<input value={editor.command} placeholder="bunx" onChange={(event) => setEditor({
            ...editor, command: event.target.value,
          })} /></label>
          <label>{translate("manualMcp.arguments")}<textarea value={editor.args} placeholder={translate("mcpSettings.keepArgsPlaceholder")} onChange={(event) => setEditor({
            ...editor, args: event.target.value,
          })} /></label>
          <label className="mc-mcp-checkbox"><input type="checkbox" checked={editor.clearArgs}
            onChange={(event) => setEditor({ ...editor, clearArgs: event.target.checked })} />{translate("mcpSettings.clearArgs")}</label>
          <KeyValueField title={translate("manualMcp.envLabel")} value={editor.env} onChange={(env) => setEditor({ ...editor, env })} />
        </> : <>
          <label>{translate("manualMcp.url")}<input type="url" required={!editingExisting} value={editor.endpoint}
            placeholder={editingExisting ? translate("mcpSettings.keepUrlPlaceholder") : "https://example.com/mcp"}
            onChange={(event) => setEditor({ ...editor, endpoint: event.target.value })} /></label>
          <KeyValueField title={translate("manualMcp.headersLabel")} value={editor.headers}
            onChange={(headers) => setEditor({ ...editor, headers })} />
        </>}
        <label>{translate("mcpSettings.timeoutMs")}<input type="number" min={1000} max={300000} step={1000}
          value={editor.timeoutMs}
          onChange={(event) => setEditor({ ...editor, timeoutMs: event.target.value })} /></label>
        <p className="muted-note">{translate("mcpSettings.kvHelp")}</p>
        <div className="mc-settings__actions">
          <button type="button" className="mc-settings__button" onClick={() => setEditor(null)}>{translate("confirm.cancel")}</button>
          <button type="submit" className="mc-settings__button mc-settings__button--primary" disabled={busy}>
            {translate(busy ? "models.saving" : "manualMcp.saveConnect")}
          </button>
        </div>
      </form>}
      {snapshot?.configFiles.map((path) => <div className="mc-settings__row" key={path}>
        <div><strong>{translate("mcpSettings.configFile")}</strong><code>{path}</code></div>
      </div>)}
      <pre className="mc-mcp-example">{`{
  "mcpServers": {
    "my-tools": {
      "command": "bunx",
      "args": ["my-mcp-server"],
      "env": { "API_KEY": "\${MY_API_KEY}" }
    }
  }
}`}</pre>
      <p className="muted-note">{translate("mcpSettings.footerNote")}</p>
    </div>
  </section>;
}

function KeyValueField(props: { title: string; value: string; onChange: (value: string) => void }) {
  return <label>{props.title}<textarea value={props.value} placeholder="TOKEN=${API_TOKEN}"
    onChange={(event) => props.onChange(event.target.value)} /></label>;
}

function parseKeyValues(value: string): { values: Map<string, string>; removals: string[] } {
  const values = new Map<string, string>();
  const removals: string[] = [];
  for (const line of value.split("\n").map((item) => item.trim()).filter(Boolean)) {
    if (line.startsWith("-") && /^[A-Za-z_][A-Za-z0-9_-]*$/.test(line.slice(1))) {
      removals.push(line.slice(1));
      continue;
    }
    const separator = line.indexOf("=");
    if (separator <= 0) throw new Error(translate("mcpSettings.invalidKvLine", { line }));
    values.set(line.slice(0, separator).trim(), line.slice(separator + 1));
  }
  return { values, removals };
}

function statusLabel(status: string): string {
  const keyMap: Record<string, string> = {
    ready: "mcpSettings.statusReady",
    connecting: "mcpSettings.statusConnecting",
    failed: "mcpSettings.statusFailed",
    needs_auth: "mcpSettings.statusNeedsAuth",
    unconfigured: "mcpSettings.statusUnconfigured",
    not_loaded: "mcpSettings.statusNotLoaded",
    disabled: "mcpSettings.statusDisabled",
  };
  const key = keyMap[status];
  return key ? translate(key) : status;
}
