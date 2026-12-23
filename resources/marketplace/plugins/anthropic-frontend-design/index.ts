/**
 * Anthropic 前端界面设计插件（VibeHarness 原生扩展）
 *
 * 安装后输入 /frontend-design <需求>，命令会把 frontend-design 技能准则和需求一起交给模型。
 */
const FRONTEND_DESIGN_SKILL = `This skill guides creation of distinctive, production-grade frontend interfaces that avoid generic "AI slop" aesthetics. Implement real working code with exceptional attention to aesthetic details and creative choices.

The user provides frontend requirements: a component, page, application, or interface to build. They may include context about the purpose, audience, or technical constraints.

## Design Thinking

Before coding, understand the context and commit to a BOLD aesthetic direction:
- **Purpose**: What problem does this interface solve? Who uses it?
- **Tone**: Pick an extreme: brutally minimal, maximalist chaos, retro-futuristic, organic/natural, luxury/refined, playful/toy-like, editorial/magazine, brutalist/raw, art deco/geometric, soft/pastel, industrial/utilitarian, etc.
- **Constraints**: Technical requirements (framework, performance, accessibility).
- **Differentiation**: What makes this UNFORGETTABLE? What's the one thing someone will remember?

**CRITICAL**: Choose a clear conceptual direction and execute it with precision. Bold maximalism and refined minimalism both work - the key is intentionality, not intensity.

Then implement working code (HTML/CSS/JS, React, Vue, etc.) that is:
- Production-grade and functional
- Visually striking and memorable
- Cohesive with a clear aesthetic point-of-view
- Meticulously refined in every detail

## Frontend Aesthetics Guidelines

Focus on:
- **Typography**: Choose fonts that are beautiful, unique, and interesting. Avoid generic fonts like Arial and Inter; opt instead for distinctive choices that elevate the frontend's aesthetics. Pair a distinctive display font with a refined body font.
- **Color & Theme**: Commit to a cohesive aesthetic. Use CSS variables for consistency. Dominant colors with sharp accents outperform timid, evenly-distributed palettes.
- **Motion**: Use animations for effects and micro-interactions. Prioritize CSS-only solutions for HTML. Focus on high-impact moments: one well-orchestrated page load with staggered reveals creates more delight than scattered micro-interactions.
- **Spatial Composition**: Unexpected layouts. Asymmetry. Overlap. Diagonal flow. Grid-breaking elements. Generous negative space OR controlled density.
- **Backgrounds & Visual Details**: Create atmosphere and depth rather than defaulting to solid colors. Add contextual effects and textures that match the overall aesthetic.

NEVER use generic AI-generated aesthetics like overused font families, cliched color schemes, predictable layouts, and cookie-cutter design that lacks context-specific character.

Interpret creatively and make unexpected choices that feel genuinely designed for the context. Vary between light and dark themes, different fonts, different aesthetics.`;

export default function activate(api: {
  registerCommand(command: { name: string; description?: string; run(args: string): string }): void;
  logger: { info(...values: unknown[]): void };
}) {
  api.registerCommand({
    name: "frontend-design",
    description: "Anthropic 前端界面设计：按 frontend-design 技能设计并实现界面",
    run: (args) => {
      const brief = args.trim();
      return [
        "使用 frontend-design 技能完成下面的前端任务：先按技能要求确定设计方向，再实现可运行的代码。",
        brief ? `本次需求：${brief}` : "用户没有附带具体需求，先问清楚要构建的组件或页面。",
        "",
        "--- frontend-design 技能全文 ---",
        FRONTEND_DESIGN_SKILL,
      ].join("\n");
    },
  });
  api.logger.info("anthropic-frontend-design loaded（/frontend-design 命令）");
}
