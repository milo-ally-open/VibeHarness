import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { renderToStaticMarkup } from "react-dom/server";
import {
  ArchitectureNavigation,
  WORKFLOW_PROFILES_CHANGED_EVENT,
} from "./architectureView.js";

test("ArchitectureNavigation renders primary agent list and create trigger", () => {
  const markup = renderToStaticMarkup(<ArchitectureNavigation
    profile="standard"
    onSelectProfile={() => undefined}
  />);

  expect(markup).toContain("mc-arch__groupadd");
  expect(markup).toContain("标准 Agent");
  expect(markup).toContain("极简 Agent");
  expect(markup).toContain("复杂 Agent");
});

test("ArchitectureNavigation decouples profile browsing from /api/workflow/selection and emits global profile updates", () => {
  const source = readFileSync(join(import.meta.dir, "architectureView.tsx"), "utf8");
  const mainSource = readFileSync(join(import.meta.dir, "..", "main.tsx"), "utf8");

  expect(source).not.toContain("/api/workflow/selection");
  expect(source).toContain("WORKFLOW_PROFILES_CHANGED_EVENT");
  expect(source).toContain("onProfilesChangeRef.current?.(result.profiles)");
  expect(mainSource).toContain("WORKFLOW_PROFILES_CHANGED_EVENT");
  expect(mainSource).toContain("setArchitectureProfile");
});
