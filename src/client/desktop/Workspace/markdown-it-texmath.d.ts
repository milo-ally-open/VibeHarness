declare module "markdown-it-texmath" {
  import type MarkdownIt from "markdown-it";
  type TexMathOptions = {
    engine?: unknown;
    delimiters?: string[];
    katexOptions?: Record<string, unknown>;
  };
  const texmath: (md: MarkdownIt, options?: TexMathOptions) => void;
  export default texmath;
}
