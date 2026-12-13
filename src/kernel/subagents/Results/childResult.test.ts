import { describe, expect, it } from "bun:test";
import {
  buildChildResult,
  CHILD_RESULT_ROLES,
  mergeHostObservations,
  normalizeChildResult,
  renderChildResult,
  validateChildResult,
  type ChildResult,
} from "./childResult.js";

function base(overrides: Partial<ChildResult> = {}): ChildResult {
  return {
    status: "completed",
    summary: "did the thing",
    findings: [],
    checked: ["src/a.ts:1"],
    filesChanged: [],
    commands: [],
    blockMissing: false,
    valid: true,
    ...overrides,
  };
}

describe("normalizeChildResult", () => {
  it("reads the last JSON block and normalizes status aliases", () => {
    const result = normalizeChildResult([
      "Example:",
      "```json",
      '{"status":"failed","summary":"example"}',
      "```",
      "Final:",
      "```json",
      '{"status":"done","summary":"implemented"}',
      "```",
    ].join("\n"));
    expect(result.status).toBe("completed");
    expect(result.summary).toBe("implemented");
    expect(result.blockMissing).toBe(false);
  });

  it("normalizes findings, checked evidence, and bounds untrusted fields", () => {
    const result = normalizeChildResult(`\`\`\`json
      {"status":"completed","summary":"s","checked":[" a.ts:1 ","a.ts:1",42],"findings":[
        {"severity":"CRITICAL","message":"issue","location":"a.ts:2"},
        {"severity":"strange","message":"x"},
        {"message":""}
      ]}
      \`\`\``);
    expect(result.checked).toEqual(["a.ts:1"]);
    expect(result.findings).toEqual([
      { severity: "critical", message: "issue", location: "a.ts:2" },
      { severity: "minor", message: "x" },
    ]);
  });

  it("fails closed when the block is absent, malformed, or not an object", () => {
    for (const report of ["plain report", "```json\n{broken\n```", "```json\n[1,2]\n```"]) {
      expect(normalizeChildResult(report).blockMissing).toBe(true);
    }
  });

  it("treats unknown status as failed and a FAIL verdict as failed", () => {
    expect(normalizeChildResult('```json\n{"status":"unknown"}\n```').status).toBe("failed");
    expect(normalizeChildResult('```json\n{"status":"completed","verdict":"FAIL"}\n```'))
      .toMatchObject({ status: "failed", verdict: "FAIL" });
  });
});

describe("host evidence and fail-closed role validation", () => {
  it("replaces model claims with deduplicated, bounded host observations", () => {
    const merged = mergeHostObservations(
      base({ filesChanged: ["claimed.ts"] }),
      {
        filesChanged: ["real.ts", "real.ts", "other.ts"],
        commands: [{ argv: "bun test ".repeat(80), exitCode: 0 }],
      },
    );
    expect(merged.filesChanged).toEqual(["real.ts", "other.ts"]);
    expect(merged.commands[0]?.argv.length).toBeLessThanOrEqual(300);
  });

  it("requires a JSON result block for every contract role", () => {
    for (const role of ["implementer", "reviewer", "juror", "verifier"] as const) {
      expect(validateChildResult(role, base({ blockMissing: true }))).toMatchObject({
        valid: false,
        invalidReason: "MISSING_RESULT_BLOCK",
      });
    }
  });

  it("requires host-observed file changes from a completed implementer", () => {
    expect(validateChildResult("implementer", base()).invalidReason)
      .toBe("IMPLEMENTER_COMPLETED_WITHOUT_FILE_CHANGES");
    expect(validateChildResult("implementer", base({ filesChanged: ["src/a.ts"] })).valid)
      .toBe(true);
  });

  it("requires observed commands from verifier roles", () => {
    for (const role of ["verifier", "fresh-verifier"] as const) {
      expect(validateChildResult(role, base()).invalidReason)
        .toBe("VERIFIER_COMPLETED_WITHOUT_COMMANDS");
      expect(validateChildResult(role, base({ commands: [{ argv: "bun test", exitCode: 0 }] })).valid)
        .toBe(true);
    }
  });

  it("requires review evidence, findings on a failed review, and a juror verdict", () => {
    expect(validateChildResult("reviewer", base({ status: "failed" })).invalidReason)
      .toBe("REVIEW_FAILED_WITHOUT_FINDINGS");
    expect(validateChildResult("reviewer", base({ checked: [] })).invalidReason)
      .toBe("COMPLETED_WITHOUT_CHECKED_EVIDENCE");
    expect(validateChildResult("juror", base()).invalidReason).toBe("JUROR_MISSING_VERDICT");
    expect(validateChildResult("juror", base({ verdict: "FAIL" })).invalidReason)
      .toBe("JUROR_FAILED_CANNOT_COMPLETE");
  });

  it("requires completed reports to contain a summary, but preserves failed and blocked results", () => {
    expect(validateChildResult("implementer", base({ summary: " ", filesChanged: ["a"] })).invalidReason)
      .toBe("EMPTY_SUMMARY");
    expect(validateChildResult("implementer", base({ status: "failed" })).valid).toBe(true);
    expect(validateChildResult("verifier", base({ status: "blocked" })).valid).toBe(true);
  });

  it("builds role-specific results and leaves free-form roles unwrapped", () => {
    const observations = {
      filesChanged: ["src/a.ts"],
      commands: [{ argv: "bun test", exitCode: 0 }],
    };
    expect(CHILD_RESULT_ROLES.has("general")).toBe(false);
    expect(buildChildResult({
      role: "general",
      report: "report",
      turnStatus: "completed",
      observations,
    })).toBeNull();

    const result = buildChildResult({
      role: "implementer",
      report: '```json\n{"status":"completed","summary":"implemented"}\n```',
      turnStatus: "completed",
      observations,
    });
    expect(result).toMatchObject({
      valid: true,
      filesChanged: ["src/a.ts"],
      commands: observations.commands,
    });
  });

  it("does not trust partial reports after cancellation or failure", () => {
    const report = '```json\n{"status":"completed","summary":"claimed complete"}\n```';
    expect(buildChildResult({
      role: "verifier",
      report,
      turnStatus: "aborted",
      observations: { filesChanged: [], commands: [] },
    })?.status).toBe("blocked");
    expect(buildChildResult({
      role: "verifier",
      report,
      turnStatus: "error",
      errorMessage: "provider failed",
      observations: { filesChanged: [], commands: [] },
    })).toMatchObject({ status: "failed", summary: "provider failed" });
  });
});

describe("renderChildResult", () => {
  it("renders the validated evidence and invalid reason for the parent Agent", () => {
    expect(renderChildResult(base({ filesChanged: ["src/a.ts"] }))).toContain("host-verified");
    expect(renderChildResult(base({ filesChanged: ["src/a.ts"] }))).toContain('"valid":true');
    expect(renderChildResult(validateChildResult("implementer", base())))
      .toContain("IMPLEMENTER_COMPLETED_WITHOUT_FILE_CHANGES");
  });
});
