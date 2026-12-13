declare module "@joplin/turndown-plugin-gfm" {
  import type TurndownService = require("turndown");

  export const gfm: TurndownService.Plugin;
}
