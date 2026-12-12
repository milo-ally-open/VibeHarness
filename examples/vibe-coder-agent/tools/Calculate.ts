import { defineTool, defineToolPlugin } from "@vibeharness/sdk";
import type { ToolProgramCandidate } from "@vibeharness/tool";
import { z } from "zod";

interface CalculatorState {
  readonly version: string;
  readonly maxExpressionLength: number;
}

function calculate(source: string): number {
  const pattern = /\s+|(?:\d+(?:\.\d*)?|\.\d+)(?:[eE][+-]?\d+)?|\*\*|[()+\-*/%]/y;
  const tokens: string[] = [];
  while (pattern.lastIndex < source.length) {
    const offset = pattern.lastIndex;
    const match = pattern.exec(source);
    if (!match) {
      throw new Error(
        `Invalid character at position ${offset + 1}; expected a number, parenthesis, or arithmetic operator.`,
      );
    }
    if (!/^\s/.test(match[0])) tokens.push(match[0]);
  }
  if (tokens.length === 0) throw new Error("Expected an arithmetic expression.");

  let cursor = 0;
  const peek = (): string | undefined => tokens[cursor];
  const consume = (): string => {
    const token = tokens[cursor];
    if (token === undefined) throw new Error("Unexpected end of expression.");
    cursor++;
    return token;
  };
  const finite = (value: number): number => {
    if (!Number.isFinite(value)) throw new Error("The expression produced a non-finite number.");
    return value;
  };
  const primary = (): number => {
    const token = consume();
    if (token === "(") {
      const value = expression();
      if (peek() !== ")") throw new Error("Expected a closing parenthesis.");
      consume();
      return value;
    }
    if (!/^[\d.]/.test(token)) throw new Error(`Unexpected token '${token}'.`);
    return finite(Number(token));
  };
  // The exponent accepts a sign and can itself contain a right-associative power.
  const power = (): number => {
    const base = primary();
    if (peek() !== "**") return base;
    consume();
    return finite(base ** unary());
  };
  const unary = (): number => {
    const token = peek();
    if (token !== "+" && token !== "-") return power();
    consume();
    const value = unary();
    return token === "-" ? -value : value;
  };
  const product = (): number => {
    let value = unary();
    for (let operator = peek(); operator === "*" || operator === "/" || operator === "%"; operator = peek()) {
      consume();
      const right = unary();
      if (operator === "/" && right === 0) throw new Error("Division by zero is not allowed.");
      if (operator === "%" && right === 0) throw new Error("Remainder by zero is not allowed.");
      value = finite(operator === "*" ? value * right : operator === "/" ? value / right : value % right);
    }
    return value;
  };
  const expression = (): number => {
    let value = product();
    for (let operator = peek(); operator === "+" || operator === "-"; operator = peek()) {
      consume();
      const right = product();
      value = finite(operator === "+" ? value + right : value - right);
    }
    return value;
  };
  const result = expression();
  if (cursor !== tokens.length) throw new Error(`Unexpected token '${tokens[cursor]}'.`);
  return result;
}

let calculatorState: CalculatorState = { version: "1", maxExpressionLength: 400 };

const calculatorTool = defineTool({
  definition: {
    name: "calculate",
    description: [
      "Evaluate arithmetic with decimal or scientific notation, parentheses, unary signs, and",
      "+, -, *, /, % (remainder),",
      "and ** (exponentiation). Powers group right to left; -2**2 is -(2**2).",
      "Expression length limit is programmable through this tool's own structured interface.",
    ].join(" "),
    inputSchema: z.object({ expression: z.string().min(1).max(10_000) }),
    timeoutMs: 2_000,
  },
  execute: async ({ expression }) => {
    if (expression.length > calculatorState.maxExpressionLength) {
      return {
        content: `Expression exceeds the configured ${calculatorState.maxExpressionLength}-character limit.`,
        isError: true,
      };
    }
    return { content: String(calculate(expression)) };
  },
  program: {
    describe: () => ({
      toolId: "calculate",
      version: calculatorState.version,
      capabilities: ["set_max_expression_length"],
      constraints: [
        "Structured numeric setting only; source code and file paths are never exposed.",
        "Expression limit must be between 100 and 10000 characters.",
      ],
    }),
    inspect: () => ({ ...calculatorState }),
    propose: (change): ToolProgramCandidate<CalculatorState> => {
      const changeSchema = z.object({
        operation: z.literal("set_max_expression_length"),
        value: z.number().int(),
      });
      const parsed = changeSchema.parse(change);
      const candidateVersion = String(Number(calculatorState.version) + 1);
      return {
        toolId: "calculate",
        baseVersion: calculatorState.version,
        candidateVersion,
        state: {
          version: candidateVersion,
          maxExpressionLength: parsed.value,
        },
      };
    },
    validate: (candidate) => {
      const stateSchema = z.object({
        version: z.string(),
        maxExpressionLength: z.number().int().min(100).max(10_000),
      });
      const parsed = stateSchema.safeParse(candidate.state);
      return { valid: parsed.success, issues: parsed.success ? [] : [parsed.error.message] };
    },
  },
  commitCandidate: (candidate) => {
    const stateSchema = z.object({
      version: z.string(),
      maxExpressionLength: z.number().int().min(100).max(10_000),
    });
    const parsed = stateSchema.parse(candidate.state);
    // One assignment is the commit point; all candidate checks run before this line.
    calculatorState = Object.freeze(parsed);
  },
});

export const calculatePlugin = defineToolPlugin({
  name: "@vibeharness/vibe-coder-agent.calculate",
  version: "0.1.0",
  tools: [calculatorTool],
});
