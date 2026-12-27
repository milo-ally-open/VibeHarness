import { expect, test } from "bun:test";
import { linuxSandboxArtifact, runtimeArtifacts } from "./toolRuntimeArtifacts.js";
import { packageRuntimeTarget } from "./toolRuntimeProvision.js";

test("all supported platform and architecture pairs pin every runtime", () => {
  for (const platform of ["win", "linux", "mac"] as const) {
    for (const arch of ["x64", "arm64"]) {
      const target = packageRuntimeTarget(platform, arch);
      const artifacts = runtimeArtifacts(target);
      for (const artifact of [...Object.values(artifacts), ...(linuxSandboxArtifact(target) ? [linuxSandboxArtifact(target)!] : [])]) {
        expect(artifact.url).toStartWith("https://");
        expect(artifact.sha256).toMatch(/^[a-f0-9]{64}$/);
      }
      expect(Boolean(linuxSandboxArtifact(target))).toBe(platform === "linux");
    }
  }
  expect(() => packageRuntimeTarget("linux", "ia32")).toThrow();
});
