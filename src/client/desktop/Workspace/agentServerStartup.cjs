function isCachedBundleParseFailure(error) {
  const pending = [error];
  const seen = new Set();
  while (pending.length > 0) {
    const current = pending.pop();
    if (!current || seen.has(current)) continue;
    seen.add(current);
    const message = current instanceof Error
      ? `${current.message}\n${current.stack ?? ""}`
      : typeof current === "object" && typeof current.message === "string"
        ? current.message
        : String(current);
    const cachePath = /(?:\\|\/)\.vibeharness-cache(?:\\|\/)/i.test(message);
    const truncatedScript = /Unexpected end of (?:script|input)|Unexpected EOF/i.test(message);
    if (cachePath && truncatedScript) return true;
    if (typeof current === "object") {
      if (current.cause) pending.push(current.cause);
      if (Array.isArray(current.errors)) pending.push(...current.errors);
    }
  }
  return false;
}

async function startWithCachedBundleRecovery(start, workspace, options = {}) {
  try {
    return await start(workspace);
  } catch (error) {
    if (!isCachedBundleParseFailure(error)) throw error;
    const pause = options.pause ?? ((milliseconds) =>
      new Promise((resolve) => setTimeout(resolve, milliseconds)));
    await pause(options.delayMs ?? 100);
    return start(workspace);
  }
}

module.exports = { isCachedBundleParseFailure, startWithCachedBundleRecovery };
