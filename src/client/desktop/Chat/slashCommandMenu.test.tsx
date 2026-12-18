import { expect, test } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";
import { SlashCommandMenu } from "./slashCommandMenu.js";

test("renders command and skill choices with a unique active-option target", () => {
  const markup = renderToStaticMarkup(<SlashCommandMenu
    commands={[
      { name: "status", description: "Show status", source: "workspace" },
      { name: "review", description: "Review code", source: "plugin:reviewer", pluginName: "Reviewer" },
    ]}
    skills={[{
      id: "plan",
      name: "Plan",
      description: "Write a plan",
      source: "official",
      installed: true,
    }]}
    icons={{}}
    activeIndex={2}
    onActiveIndexChange={() => undefined}
    onSelectCommand={() => undefined}
    onSelectSkill={() => undefined}
    ariaLabel="Child slash commands"
    idPrefix="child-test"
  />);

  expect(markup).toContain('aria-label="Child slash commands"');
  expect(markup).toContain('id="slash-command-child-test-0"');
  expect(markup).toContain('id="slash-skill-child-test-0"');
  expect(markup).toContain('aria-selected="true"');
  expect(markup).toContain("技能");
});
