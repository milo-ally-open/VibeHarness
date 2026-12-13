export type CommandRiskCategory =
  | "disk_system"
  | "recursive_delete"
  | "credential_access"
  | "remote_exec"
  | "inline_exec"
  | "destructive_git"
  | "env_dump"
  | "system_config"
  | "privilege_escalation"
  | "process_kill"
  | "publish_deploy";

export interface CommandRisk {
  readonly level: "medium" | "high";
  readonly categories: readonly CommandRiskCategory[];
  readonly reasons: readonly string[];
}

const highRisk = new Set<CommandRiskCategory>([
  "disk_system",
  "recursive_delete",
  "credential_access",
  "remote_exec",
  "inline_exec",
  "destructive_git",
]);

const dangerousTarget = new RegExp([
  String.raw`[a-z]:[\\/](?=$|[\s*?"'])`,
  String.raw`%systemdrive%`,
  String.raw`\$env:systemdrive`,
  String.raw`[a-z]:[\\/]windows\b`,
  String.raw`(?:^|[\s"'\`=])\/(?:\*?(?=$|[\s"'\`;|&])|(?:system|library|applications|users|etc|usr|bin|sbin|var|private|dev|boot|root)(?=$|[\s/"'\`;|&]))`,
].join("|"), "i");
const outsideTarget = new RegExp([
  String.raw`(?:^|[\s"'\`=])`,
  String.raw`(?:[a-z]:[\\/]|\\\\|/(?:$|[\s"'\`;|&*]|[^\s"'\`;|&]{2,}|[^\s"'\`;|&]/)|~[\\/]|~(?=\s|$)|\$home\b|%userprofile%|\$env:userprofile|\.\.(?:[\\/]|(?=\s|$)))`,
].join(""), "i");
const credentialPath = /(?:^|[\s"'`=])(?:~[\\/]|\$home[\\/]|%userprofile%[\\/]|\$env:userprofile[\\/]|[a-z]:\\users\\[^\\\s"'`]+[\\/]|\/(?:users|home)\/[^/\s"'`]+\/)(?:\.ssh\b|\.aws\b|\.azure\b|\.kube\b|\.docker\b|\.config[\\/]gcloud\b|\.gnupg\b)/i;
const credentialFile = /\b(?:id_rsa|id_dsa|id_ecdsa|id_ed25519|\.git-credentials|\.netrc|_netrc|\.pypirc|\.npmrc)\b/i;
const environmentDump = /\bprintenv\b|\b(?:get-childitem|gci|get-item|dir|ls)\s+(?:env:|environment::)|\b(?:dir|set)\s+env:(?:\s|$)|\bgetenvironmentvariables\b/i;
const remoteExecution = /\b(?:curl|wget|iwr|irm|invoke-webrequest|invoke-restmethod|start-bitstransfer|bitsadmin)\b[^\r\n]*\|\s*(?:iex|invoke-expression|sh|bash|zsh|pwsh|powershell|cmd)\b/i;
const inlineExecution = /\b(?:iex|invoke-expression)\s*(?:\(|\s)|(?:^|\s)-encodedcommand\b|\bcertutil\b[^\r\n]*-urlcache/i;
const systemCommands = new RegExp(String.raw`^\s*(?:&|\.)?\s*(?:
  setx|
  reg(?:\.exe)?\s+(?:add|delete|import|copy|restore)|
  schtasks(?:\.exe)?|
  sc(?:\.exe)?\s+(?:config|start|stop|delete|failure)|
  new-service|set-executionpolicy|icacls(?:\.exe)?|takeown(?:\.exe)?|
  netsh(?:\.exe)?|dism(?:\.exe)?|wmic(?:\.exe)?|gpupdate|mountvol|
  diskpart|bcdedit|vssadmin|
  launchctl\s+(?:unload|bootout|remove|disable)|csrutil|nvram|
  spctl\s+--master-disable|defaults\s+delete\s+-g
)\b`.replace(/\s+/g, ""), "i");
const privilegeEscalation = /^\s*(?:sudo|runas|gsudo)\b|^\s*start-process\b[^\r\n]*-verb\s+runas\b/i;
const processKill = /^\s*(?:taskkill(?:\.exe)?|stop-process|pkill|killall)\b/i;
const destructiveGit = /^\s*git\s+(?:push\b[^\r\n]*(?:--force\b|-f(?:\s|$))|reset\s+--hard\b|clean\b[^\r\n]*(?:^|\s)-[a-z]*f[a-z]*(?=\s|$)|branch\s+[^\r\n]*(?:-D(?:\s|$)|--delete\s+--force\b)|filter-branch\b|update-ref\s+-d\b)/i;
const publishDeploy = new RegExp([
  String.raw`^\s*(?:npm|pnpm|yarn|bun)\s+publish\b`,
  String.raw`^\s*cargo\s+publish\b`,
  String.raw`^\s*twine\s+upload\b`,
  String.raw`^\s*(?:pip|python\s+-m\s+pip)\s+.*\b(?:upload|twine)\b`,
  String.raw`^\s*docker\s+push\b`,
  String.raw`^\s*kubectl\s+(?:delete|apply|replace|drain|cordon)\b`,
  String.raw`^\s*terraform\s+(?:apply|destroy|import)\b`,
  String.raw`^\s*gh\s+release\b`,
  String.raw`^\s*vercel\b[^\r\n]*--prod\b`,
  String.raw`^\s*wrangler\s+deploy\b`,
  String.raw`^\s*(?:firebase|netlify)\s+deploy\b`,
].join("|"), "i");
const recursiveDelete = /^\s*(?:&|\.)?\s*(?:remove-item|rm|rd|rmdir|del|erase|unlink)(?:\.exe)?\b/i;
const recursiveFlag = /(?:^|\s)(?:-recurse\b|--recursive\b|-[a-z]*r[a-z]*(?=\s|$))|(?:^|\s)\/s(?:\s|$)/i;
const mirrorCopy = /^\s*robocopy\b[^\r\n]*\/mir\b/i;
const deletionCommand = /^(?:&|\.)?\s*(?:(?:remove-item|del|erase|rmdir|rd|rm|unlink)(?:\.exe)?\b|remove(?:\.exe)?(?=\s|$))|^\s*git\s+clean\b|^\s*robocopy\b[^\r\n]*\/mir\b|^\s*\[system\.io\.(?:file|directory)\]::delete\b/i;

function normalizeSegment(segment: string): string {
  let value = segment.trim().replace(/^&\s*/, "");
  const wrappers = /^(?:cmd(?:\.exe)?\s+\/c|powershell(?:\.exe)?\s+(?:-command|-c)|pwsh(?:\.exe)?\s+(?:-command|-c)|(?:\/(?:usr\/)?bin\/)?(?:sh|bash|zsh)\s+-[a-z]*c)\s+/i;
  while (wrappers.test(value)) {
    value = value.replace(wrappers, "").trim();
    if (value.length >= 2 && ((value[0] === '"' && value.at(-1) === '"')
      || (value[0] === "'" && value.at(-1) === "'"))) {
      value = value.slice(1, -1).trim();
    }
  }
  return value;
}

function segmentsOf(command: string): string[] {
  return command.split(/[;\r\n|]|&&/).map(normalizeSegment).filter(Boolean);
}

function unwrapDeleteTarget(segment: string): string {
  return segment.trim().replace(/^(?:sudo\s+(?:-[a-zA-Z]+\s+)*)+/i, "")
    .replace(/^['"]+/, "").replace(/^\/(?:usr\/)?(?:s?bin)\//i, "");
}

export function isFileDeletionCommand(command: string): boolean {
  return segmentsOf(command).some((segment) => deletionCommand.test(unwrapDeleteTarget(segment)));
}

export function assessCommandRisk(command: string): CommandRisk | undefined {
  const text = command.trim();
  if (!text) return undefined;
  const reasons = new Set<string>();
  const categories = new Set<CommandRiskCategory>();
  const add = (category: CommandRiskCategory, reason: string, matched: boolean) => {
    if (!matched) return;
    categories.add(category);
    reasons.add(reason);
  };
  const segments = segmentsOf(text);
  const inner = (segment: string) => unwrapDeleteTarget(segment);

  add("disk_system", "diskpart can modify disk partitions", /\bdiskpart(?:\.exe)?\b/i.test(text));
  add("disk_system", "diskutil can erase or repartition a disk", /\bdiskutil\s+(?:erasedisk|erasevolume|partitiondisk|zerodisk|secureerase|apfs\s+deletecontainer)\b/i.test(text));
  add("disk_system", "mkfs or dd can overwrite a raw device", /\bmkfs(?:\.[a-z0-9]+)?\b|\bdd\b[^\r\n]*\bof=\/dev\//i.test(text));
  add("disk_system", "format can erase a disk", /(?:^|[;&|\r\n]\s*)format(?:\.com)?\s+[a-z]:/i.test(text));
  add("disk_system", "reg delete can remove system registry keys", /\breg(?:\.exe)?\s+delete\s+(?:hklm|hkcr|hku|hkey_local_machine|hkey_classes_root|hkey_users)\b/i.test(text));
  add("disk_system", "bcdedit can modify boot configuration", /\bbcdedit(?:\.exe)?\b/i.test(text));
  add("system_config", "shutdown or restart interrupts the system session", /\b(?:shutdown(?:\.exe)?|restart-computer|stop-computer|reset-computer)\b/i.test(text) || segments.some((part) => /^\s*(?:reboot|halt|poweroff)\b/i.test(part)));
  add("disk_system", "disk initialization can destroy data", /\b(?:clear-disk|initialize-disk|format-volume)\b/i.test(text));
  add("disk_system", "deleting shadow copies affects system recovery", /\bvssadmin(?:\.exe)?\b[^\r\n]*\bdelete\b[^\r\n]*\bshadows\b/i.test(text));
  add(
    "recursive_delete",
    "recursive delete targets a disk or system root",
    segments.some((part) => recursiveDelete.test(inner(part))
      && recursiveFlag.test(inner(part))
      && dangerousTarget.test(inner(part))),
  );
  add("credential_access", "command can read local credential directories", credentialPath.test(text));
  add("credential_access", "command can read a private key or credential file", credentialFile.test(text));
  add("env_dump", "command can expose environment variables", environmentDump.test(text));
  add("remote_exec", "command downloads and executes a remote script", remoteExecution.test(text));
  add("inline_exec", "command dynamically evaluates inline code", inlineExecution.test(text));

  for (const segment of segments) {
    const normalized = inner(segment);
    add("system_config", "command changes system or security settings", systemCommands.test(normalized));
    add("privilege_escalation", "command attempts privilege escalation", privilegeEscalation.test(segment));
    add("process_kill", "command terminates other processes", processKill.test(normalized));
    add("destructive_git", "command performs a destructive git operation", destructiveGit.test(normalized));
    add("publish_deploy", "command publishes or deploys to an external service", publishDeploy.test(normalized));
    add(
      "recursive_delete",
      "recursive delete targets a path outside the workspace",
      recursiveDelete.test(normalized)
        && recursiveFlag.test(normalized)
        && outsideTarget.test(normalized),
    );
    add("recursive_delete", "robocopy /MIR can delete destination files", mirrorCopy.test(normalized));
  }

  if (categories.size === 0) return undefined;
  const level = [...categories].some((category) => highRisk.has(category)) ? "high" : "medium";
  return { level, categories: [...categories], reasons: [...reasons] };
}
