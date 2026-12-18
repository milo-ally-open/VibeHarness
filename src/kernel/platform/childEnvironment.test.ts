import { expect, test } from "bun:test";
import { childProcessEnvironment } from "./childEnvironment.js";

test("external child environments exclude VibeHarness host credentials", () => {
  const environment = childProcessEnvironment({
    PATH: "system-path",
    VIBEHARNESS_CREDENTIALS_KEY: "host-key",
    VIBEHARNESS_HOST_TOKEN: "host-token",
    VIBEHARNESS_MCP_CREDENTIALS: "resolved-mcp-secrets",
    VIBEHARNESS_BROWSER_HOST_TOKEN: "browser-token",
    OPENAI_API_KEY: "openai-secret",
    DEEPSEEK_API_KEY: "deepseek-secret",
    ANTHROPIC_API_KEY: "anthropic-secret",
    GEMINI_API_KEY: "gemini-secret",
    GOOGLE_API_KEY: "google-secret",
    PROJECT_VALUE: "inherited",
  }, {
    PROJECT_VALUE: "overridden",
    VIBEHARNESS_CREDENTIALS_KEY: "attempted-override",
  });

  expect(environment).toEqual({
    PATH: "system-path",
    PROJECT_VALUE: "overridden",
  });
});
