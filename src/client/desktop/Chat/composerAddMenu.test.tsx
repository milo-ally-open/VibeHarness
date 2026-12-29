import { expect, test } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";
import { ComposerAddMenu } from "./composerAddMenu.js";
import { encodeComposerReferences } from "./slashCommands.js";
import { parseUserMessage } from "./userReferences.js";

test("shows plugins, commands and skills in one scrollable composer menu", () => {
  const noop = () => {};
  const html = renderToStaticMarkup(<ComposerAddMenu mode="default" icons={{}}
    plugins={[{ id: "browser", name: "Browser", enabled: true }, { id: "disabled", name: "Disabled", enabled: false }]}
    commands={[{ name: "review", source: "plugin:reviewer" }]}
    skills={[{ id: "design", name: "Design", description: "Design pages", source: "user", installed: true }]}
    onAddFile={noop} onMode={noop} onPlugin={noop} onCommand={noop} onSkill={noop} onBrowse={noop} onClose={noop} />);
  expect(html).toContain("mc-addmenu");
  expect(html).toContain("Browser");
  expect(html).toContain("/review");
  expect(html).toContain("Design pages");
  expect(html).not.toContain("Disabled");
  expect(html).not.toContain("mc-plusmenu__flyout");
});

test("keeps exact skill paths and plugin references together in the submitted message", () => {
  const text = encodeComposerReferences(
    [{ id: "design", name: "Design", path: "E:/project/.agents/skills/design/SKILL.md" }],
    [{ id: "browser", name: "Browser" }],
    "Build the page",
  );
  expect(text).toContain('"E:/project/.agents/skills/design/SKILL.md"');
  expect(parseUserMessage(text)).toMatchObject({
    chips: [{ kind: "skill", id: "design", name: "Design" }, { kind: "plugin", id: "browser", name: "Browser" }],
    body: "Build the page",
  });
});
