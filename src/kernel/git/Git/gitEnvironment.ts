const REPOSITORY_ENVIRONMENT_KEYS = new Set([
  "GIT_DIR",
  "GIT_WORK_TREE",
  "GIT_COMMON_DIR",
  "GIT_INDEX_FILE",
  "GIT_OBJECT_DIRECTORY",
  "GIT_ALTERNATE_OBJECT_DIRECTORIES",
  "GIT_NAMESPACE",
  "GIT_SHALLOW_FILE",
  "GIT_GRAFT_FILE",
  "GIT_REPLACE_REF_BASE",
  "GIT_NO_REPLACE_OBJECTS",
  "GIT_PREFIX",
  "GIT_INTERNAL_SUPER_PREFIX",
  "GIT_IMPLICIT_WORK_TREE",
  "GIT_CEILING_DIRECTORIES",
  "GIT_DISCOVERY_ACROSS_FILESYSTEM",
  "GIT_CONFIG",
  "GIT_CONFIG_PARAMETERS",
  "GIT_CONFIG_COUNT",
]);

/** Keep user identity and authentication while binding Git to the selected workspace. */
export function workspaceGitEnvironment(environment: NodeJS.ProcessEnv): NodeJS.ProcessEnv {
  const result = Object.fromEntries(Object.entries(environment).filter(([key]) => {
    const normalized = key.toUpperCase();
    return !REPOSITORY_ENVIRONMENT_KEYS.has(normalized)
      && !normalized.startsWith("GIT_CONFIG_KEY_")
      && !normalized.startsWith("GIT_CONFIG_VALUE_");
  }));
  // Some hosts pass HTTP authentication through Git's numbered config.
  // Retain transport credentials while excluding repository redirection.
  const entries = new Map(Object.entries(environment).map(([key, value]) => [key.toUpperCase(), value]));
  const countText = entries.get("GIT_CONFIG_COUNT");
  const count = countText && /^\d+$/.test(countText) ? Number(countText) : 0;
  if (Number.isSafeInteger(count) && count <= 256) {
    let retained = 0;
    for (let index = 0; index < count; index += 1) {
      const key = entries.get(`GIT_CONFIG_KEY_${index}`);
      const value = entries.get(`GIT_CONFIG_VALUE_${index}`);
      if (!key || value === undefined
        || !/^(?:credential\.|http\.|url\..*\.insteadof$)/i.test(key)) continue;
      result[`GIT_CONFIG_KEY_${retained}`] = key;
      result[`GIT_CONFIG_VALUE_${retained}`] = value;
      retained += 1;
    }
    if (retained) result.GIT_CONFIG_COUNT = String(retained);
  }
  return result;
}
