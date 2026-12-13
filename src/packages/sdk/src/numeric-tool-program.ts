import type {
  ToolProgram,
  ToolProgramCandidate,
} from "@vibeharness/tool";
import { z } from "zod";

export interface NumericToolProgramOptions {
  readonly toolId: string;
  readonly operation: string;
  readonly setting: string;
  readonly initialValue: number;
  readonly minimum: number;
  readonly maximum: number;
  readonly constraints: readonly string[];
}

export interface NumericToolProgram {
  readonly program: ToolProgram;
  readonly commitCandidate: (candidate: ToolProgramCandidate) => void;
  readonly value: () => number;
}

/** Creates a ToolProgram for one bounded numeric setting owned by a tool. */
export function createNumericToolProgram(
  options: NumericToolProgramOptions,
): NumericToolProgram {
  if (
    !Number.isSafeInteger(options.initialValue)
    || !Number.isSafeInteger(options.minimum)
    || !Number.isSafeInteger(options.maximum)
    || options.minimum > options.maximum
    || options.initialValue < options.minimum
    || options.initialValue > options.maximum
  ) {
    throw new RangeError("Numeric ToolProgram bounds must contain a safe integer initial value.");
  }

  let version = 1;
  let value = options.initialValue;
  const changeSchema = z.object({
    operation: z.literal(options.operation),
    value: z.number().int().min(options.minimum).max(options.maximum),
  }).strict();

  const readState = () => Object.freeze({
    version: String(version),
    [options.setting]: value,
  });

  const validateCandidate = (
    candidate: ToolProgramCandidate,
  ): { readonly valid: boolean; readonly issues: readonly string[] } => {
    const state = candidate.state;
    if (typeof state !== "object" || state === null || Array.isArray(state)) {
      return { valid: false, issues: ["Candidate state must be an object."] };
    }
    const record = state as Record<string, unknown>;
    const keys = Object.keys(record).sort();
    const expectedKeys = ["version", options.setting].sort();
    const valid = candidate.toolId === options.toolId
      && candidate.baseVersion === String(version)
      && candidate.candidateVersion === String(version + 1)
      && keys.length === expectedKeys.length
      && keys.every((key, index) => key === expectedKeys[index])
      && record.version === candidate.candidateVersion
      && typeof record[options.setting] === "number"
      && Number.isSafeInteger(record[options.setting])
      && (record[options.setting] as number) >= options.minimum
      && (record[options.setting] as number) <= options.maximum;
    return {
      valid,
      issues: valid ? [] : ["Candidate version or setting is outside the declared bounds."],
    };
  };

  const program: ToolProgram = Object.freeze({
    describe: () => ({
      toolId: options.toolId,
      version: String(version),
      capabilities: [options.operation],
      constraints: [
        "Only this tool's declared numeric setting can be changed.",
        ...options.constraints,
      ],
    }),
    inspect: readState,
    propose: (change: unknown): ToolProgramCandidate => {
      const parsed = changeSchema.parse(change);
      const candidateVersion = String(version + 1);
      return {
        toolId: options.toolId,
        baseVersion: String(version),
        candidateVersion,
        state: Object.freeze({
          version: candidateVersion,
          [options.setting]: parsed.value,
        }),
      };
    },
    validate: validateCandidate,
  });

  return {
    program,
    value: () => value,
    commitCandidate: (candidate) => {
      const validation = validateCandidate(candidate);
      if (!validation.valid) {
        throw new Error(`Candidate rejected: ${validation.issues.join("; ")}`);
      }
      value = (candidate.state as Record<string, number>)[options.setting]!;
      version += 1;
    },
  };
}
