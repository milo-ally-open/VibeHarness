import { toolProcessEnvironment } from "../runtimes/toolRuntime.js";

/**
 * Environment for child processes that are outside the trusted Agent host.
 * The backend needs these values to decrypt its own stores, but MCP/LSP and
 * helper processes must not inherit host-only bearer keys and credentials.
 */
const HOST_ONLY_ENVIRONMENT_KEYS = [
  "VIBEHARNESS_CREDENTIALS_KEY",
  "VIBEHARNESS_HOST_TOKEN",
  "VIBEHARNESS_MCP_CREDENTIALS",
  "VIBEHARNESS_BROWSER_HOST_TOKEN",
  "OPENAI_API_KEY",
  "DEEPSEEK_API_KEY",
  "ANTHROPIC_API_KEY",
  "GEMINI_API_KEY",
  "GOOGLE_API_KEY",
] as const;

export function childProcessEnvironment(
  base: NodeJS.ProcessEnv = process.env,
  overrides?: NodeJS.ProcessEnv,
): NodeJS.ProcessEnv {
  const environment: NodeJS.ProcessEnv = { ...base, ...overrides };
  for (const key of HOST_ONLY_ENVIRONMENT_KEYS) delete environment[key];
  return toolProcessEnvironment(environment);
}
