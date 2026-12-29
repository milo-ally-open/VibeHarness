import { expect, test } from "bun:test";
import { execFileSync } from "node:child_process";
import { copyFile, mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { testEnvironment } from "../../scripts/test/runTests.js";

test("shell scripts check out with LF even when Git enables autocrlf", async () => {
  const root = await mkdtemp(join(tmpdir(), "vibeharness-gitattributes-"));
  try {
    const repository = join(root, "repo");
    const checkout = join(root, "checkout");
    await mkdir(repository);
    await mkdir(checkout);
    await writeFile(join(root, "gitconfig"), "");
    const env = testEnvironment(root, process.env, join(root, "cache"));
    const git = (...args: string[]) => execFileSync("git", ["-C", repository,
      "-c", "core.autocrlf=true", "-c", "core.safecrlf=false", ...args], { env, windowsHide: true });
    git("init", "-q");
    await copyFile(new URL("../../.gitattributes", import.meta.url), join(repository, ".gitattributes"));
    for (const extension of ["sh", "bash", "zsh"]) {
      await writeFile(join(repository, `script.${extension}`), "#!/bin/sh\r\necho ready\r\n");
    }
    git("add", "--", ".");
    git("checkout-index", `--prefix=${checkout.replaceAll("\\", "/")}/`, "--all");
    for (const extension of ["sh", "bash", "zsh"]) {
      expect(await readFile(join(checkout, `script.${extension}`), "utf8"))
        .toBe("#!/bin/sh\necho ready\n");
    }
  } finally {
    await rm(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
  }
});
