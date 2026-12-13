import { describe, expect, test } from "bun:test";
import {
  buildOutcomeRecord,
  computeImplicitScore,
  createTurnTrace,
  deriveRecoveryPairs,
  detectSignals,
  extractErrorSignature,
  hashSessionTurn,
  isControlGroupHoldout,
  isUserCorrection,
  looksLikeLearnedSkillPath,
  recordToolCall,
  repeatedFailures,
  skillNameFromPath,
} from "./signals.js";

describe("learning signals", () => {
  test("recognizes explicit corrections in Chinese and English", () => {
    expect(isUserCorrection("不对，我要的是另一个文件")).toBe(true);
    expect(isUserCorrection("我是说先跑测试")).toBe(true);
    expect(isUserCorrection("That's not what I asked for")).toBe(true);
    expect(isUserCorrection("i meant the other module")).toBe(true);
    expect(isUserCorrection("帮我把这个函数重构成 async")).toBe(false);
  });

  test("keeps ordinary successful turns behind a zero-token learning gate", () => {
    const trace = createTurnTrace();
    trace.userTexts.push("给 parser 加一个空行处理");
    recordToolCall(trace, { name: "read", args: { path: "src/parser.ts" }, ok: true });
    recordToolCall(trace, {
      name: "exec",
      args: { command: "bun test" },
      ok: true,
    });
    expect(detectSignals(trace)).toEqual([]);
  });

  test("recognizes correction and explicit-save requests", () => {
    const trace = createTurnTrace();
    trace.userTexts.push("不对。记住：以后发版都走 bun run release");
    const signals = detectSignals(trace);
    expect(signals.map((signal) => signal.type)).toEqual([
      "correction",
      "explicit_save",
    ]);
  });

  test("detects repeated failed exec commands and their later recovery", () => {
    const trace = createTurnTrace();
    recordToolCall(trace, {
      name: "exec",
      args: { command: "bun run build" },
      ok: false,
      output: "error TS2345: invalid argument",
    });
    recordToolCall(trace, {
      name: "exec",
      args: { command: "bun run build" },
      ok: false,
    });
    recordToolCall(trace, {
      name: "exec",
      args: { command: "bun install" },
      ok: true,
    });

    expect(detectSignals(trace).map((signal) => signal.type)).toContain("command_failure");
    expect(detectSignals(trace).map((signal) => signal.type)).toContain("recovery");
    expect(repeatedFailures(trace.commandFingerprints)).toEqual([
      { command: "bun run build", count: 2 },
    ]);
    expect(trace.errorSignatures).toEqual(["error TS2345: invalid argument"]);
  });

  test("signals dense turns and actually recalled learned skills", () => {
    const trace = createTurnTrace();
    for (let index = 0; index < 8; index += 1) {
      recordToolCall(trace, { name: "grep", args: { pattern: "x" }, ok: true });
    }
    recordToolCall(trace, {
      name: "read",
      args: { path: "D:/project/.vibeharness/learning/skills/release/SKILL.md" },
      ok: true,
    });
    expect(detectSignals(trace).map((signal) => signal.type)).toContain("heavy_turn");
    expect(detectSignals(trace).map((signal) => signal.type)).toContain("skill_recall");
    expect(trace.skillReads).toEqual(["release"]);
  });
});

describe("recovery and outcome attribution", () => {
  test("pairs a failed command only once with a later successful command from the same tool", () => {
    expect(deriveRecoveryPairs([
      { command: "bun run build", exitCode: 1 },
      { command: "bun install", exitCode: 0 },
      { command: "bun run build", exitCode: 0 },
    ])).toEqual([
      { failed: "bun run build", recovered: "bun install" },
    ]);
    expect(deriveRecoveryPairs([
      { command: "bun run build", exitCode: 1 },
      { command: "git status", exitCode: 0 },
    ])).toEqual([]);
  });

  test("assigns implicit feedback with corrections and interruption taking precedence", () => {
    expect(computeImplicitScore({ status: "completed", toolErrors: 0, userCorrected: false })).toBe(1);
    expect(computeImplicitScore({ status: "completed", toolErrors: 2, userCorrected: false })).toBe(0.5);
    expect(computeImplicitScore({ status: "error", toolErrors: 0, userCorrected: false })).toBe(-0.5);
    expect(computeImplicitScore({ status: "aborted", toolErrors: 0, userCorrected: false })).toBe(-1);
    expect(computeImplicitScore({ status: "completed", toolErrors: 0, userCorrected: true })).toBe(-1);
  });

  test("builds a bounded turn outcome with recovery and feedback evidence", () => {
    const trace = createTurnTrace();
    trace.userTexts.push("修复构建");
    recordToolCall(trace, {
      name: "exec",
      args: { command: "bun run build" },
      ok: false,
    });
    recordToolCall(trace, {
      name: "exec",
      args: { command: "bun install" },
      ok: true,
    });

    const record = buildOutcomeRecord({
      sessionId: "session-1",
      turnIndex: 2,
      status: "completed",
      trace,
      recalledIds: ["project:skill:release"],
      userCorrected: false,
      holdout: false,
    });
    expect(record).toMatchObject({
      sessionId: "session-1",
      turnIndex: 2,
      status: "completed",
      toolCalls: 2,
      toolErrors: 1,
      implicitScore: 0.5,
      recalledIds: ["project:skill:release"],
      holdout: false,
    });
    expect(record.recoveryPairs).toEqual([
      { failed: "bun run build", recovered: "bun install" },
    ]);
  });
});

describe("learning path and holdout", () => {
  test("extracts skill names from POSIX and Windows learning paths only", () => {
    expect(skillNameFromPath("D:/project/.vibeharness/learning/skills/release/SKILL.md"))
      .toBe("release");
    expect(skillNameFromPath("D:\\project\\.vibeharness\\learning\\skills\\release\\SKILL.md"))
      .toBe("release");
    expect(skillNameFromPath("D:/project/.vibeharness/skills/handwritten/SKILL.md"))
      .toBeNull();
    expect(looksLikeLearnedSkillPath("/workspace/.vibeharness/learning/skills/release/SKILL.md"))
      .toBe(true);
    expect(looksLikeLearnedSkillPath("/workspace/.vibeharness/skills/handwritten/SKILL.md"))
      .toBe(false);
  });

  test("uses a deterministic 15 percent holdout per session and turn", () => {
    expect(hashSessionTurn("session-1", 3)).toBe(hashSessionTurn("session-1", 3));
    expect(isControlGroupHoldout("session-1", 3)).toBe(isControlGroupHoldout("session-1", 3));
    let holdout = 0;
    const total = 4_000;
    for (let turn = 0; turn < total; turn += 1) {
      if (isControlGroupHoldout("session-x", turn)) holdout += 1;
    }
    expect(holdout / total).toBeGreaterThan(0.12);
    expect(holdout / total).toBeLessThan(0.18);
  });

  test("extracts stable error signatures without retaining long output", () => {
    expect(extractErrorSignature("Error: Cannot find module 'chalk'")).toContain("Cannot find module");
    expect(extractErrorSignature("src/a.ts(3,5): error TS2345: bad arg")).toBe("TS2345");
    expect(extractErrorSignature("ENOENT: no such file or directory")).toBe("ENOENT");
    expect(extractErrorSignature("all good")).toBeNull();
  });
});
