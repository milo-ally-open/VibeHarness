import { expect, test } from "bun:test";
import { applyTextEdit } from "./textEdit.js";

test("matches LF edits in CRLF files without changing untouched bytes", () => {
  const result = applyTextEdit("alpha\r\nbeta\r\ngamma\r\n", "beta\ngamma", "BETA\nGAMMA");

  expect(result).toMatchObject({ ok: true, level: "line-ending", count: 1 });
  expect(result.ok && result.content).toBe("alpha\r\nBETA\r\nGAMMA\r\n");
});

test("accepts read line-number prefixes and re-indented blocks", () => {
  const numbered = applyTextEdit("one\ntwo\nthree\n", "2: two\n3: three", "TWO\nTHREE");
  const indented = applyTextEdit(
    "  if (x) {\n    run();\n  }\n",
    "if (x) {\n  run();\n}",
    "if (y) {\n  run();\n}",
  );

  expect(numbered).toMatchObject({ ok: true, level: "line-number-prefix" });
  expect(numbered.ok && numbered.content).toBe("one\nTWO\nTHREE\n");
  expect(indented).toMatchObject({ ok: true, level: "indentation" });
  expect(indented.ok && indented.content).toBe("if (y) {\n  run();\n}\n");
});

test("reports ambiguity and supports explicit replace-all", () => {
  const ambiguous = applyTextEdit("x\nx\n", "x", "y");
  const replaced = applyTextEdit("x\nx\n", "x", "y", { replaceAll: true });

  expect(ambiguous).toMatchObject({ ok: false, reason: "not-unique" });
  expect(replaced).toMatchObject({ ok: true, count: 2 });
  expect(replaced.ok && replaced.content).toBe("y\ny\n");
});

test("does not turn whitespace differences into guessed matches", () => {
  expect(applyTextEdit("a  b\n", "a b", "x")).toMatchObject({
    ok: false,
    reason: "not-found",
  });
});

test("ignores trailing whitespace in a single-line target when needed", () => {
  const result = applyTextEdit("prefix foo  suffix\n", "foo   ", "bar");

  expect(result).toMatchObject({ ok: true, level: "trailing-whitespace" });
  expect(result.ok && result.content).toBe("prefix bar  suffix\n");
});

test("matches Unicode quote, dash, and non-breaking-space variants", () => {
  const result = applyTextEdit(
    "const message = ‘hello’ — world;\r\nkeep this line\r\n",
    "const message = 'hello' - world;",
    "const message = 'updated' - world;",
  );

  expect(result).toMatchObject({ ok: true, level: "unicode", count: 1 });
  expect(result.ok && result.content)
    .toBe("const message = 'updated' - world;\r\nkeep this line\r\n");
});

test("reports ambiguity for Unicode-tolerant matches and supports replace-all", () => {
  const content = "print(‘hello’)\nprint(’hello’)\n";
  const ambiguous = applyTextEdit(content, "print('hello')", "print('bye')");
  const replaced = applyTextEdit(content, "print('hello')", "print('bye')", {
    replaceAll: true,
  });

  expect(ambiguous).toMatchObject({ ok: false, reason: "not-unique" });
  expect(replaced).toMatchObject({ ok: true, level: "unicode", count: 2 });
  expect(replaced.ok && replaced.content).toBe("print('bye')\nprint('bye')\n");
});

test("matches Unicode ellipsis and three-dot variants", () => {
  const fromUnicode = applyTextEdit("Wait… then continue.\n", "Wait... then continue.", "Ready.");
  const toUnicode = applyTextEdit("Wait... then continue.\n", "Wait… then continue.", "Ready.");

  expect(fromUnicode).toMatchObject({ ok: true, level: "unicode" });
  expect(toUnicode).toMatchObject({ ok: true, level: "unicode" });
  expect(fromUnicode.ok && fromUnicode.content).toBe("Ready.\n");
  expect(toUnicode.ok && toUnicode.content).toBe("Ready.\n");
});
