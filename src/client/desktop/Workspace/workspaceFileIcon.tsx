import type { CSSProperties } from "react";
import {
  SiAstro,
  SiC,
  SiCmake,
  SiCplusplus,
  SiCss,
  SiDart,
  SiDocker,
  SiGit,
  SiGnubash,
  SiGo,
  SiGradle,
  SiGraphql,
  SiHtml5,
  SiJavascript,
  SiKotlin,
  SiLua,
  SiMarkdown,
  SiNpm,
  SiPhp,
  SiProtodotio,
  SiPython,
  SiReact,
  SiRuby,
  SiRust,
  SiSass,
  SiSharp,
  SiSvelte,
  SiSvg,
  SiSwift,
  SiToml,
  SiTypescript,
  SiVuedotjs,
  SiWebassembly,
  SiYaml,
} from "react-icons/si";
import {
  LuBinary,
  LuBraces,
  LuCodeXml,
  LuCoffee,
  LuDatabase,
  LuFile,
  LuFileArchive,
  LuFileSpreadsheet,
  LuFileText,
  LuFilm,
  LuHammer,
  LuHash,
  LuImage,
  LuKeyRound,
  LuMusic,
  LuNotebook,
  LuPresentation,
  LuSquareTerminal,
  LuTerminal,
  LuType,
} from "react-icons/lu";
import type { IconType } from "react-icons";
import { extensionOf, fileTypeOf, type FileTypeKey } from "./workspaceFileTypes.js";

const GLYPHS: Record<FileTypeKey, IconType> = {
  react: SiReact,
  typescript: SiTypescript,
  javascript: SiJavascript,
  css: SiCss,
  scss: SiSass,
  less: LuHash,
  html: SiHtml5,
  vue: SiVuedotjs,
  svelte: SiSvelte,
  astro: SiAstro,
  json: LuBraces,
  markdown: SiMarkdown,
  yaml: SiYaml,
  toml: SiToml,
  xml: LuCodeXml,
  python: SiPython,
  rust: SiRust,
  go: SiGo,
  java: LuCoffee,
  kotlin: SiKotlin,
  c: SiC,
  cpp: SiCplusplus,
  csharp: SiSharp,
  php: SiPhp,
  ruby: SiRuby,
  swift: SiSwift,
  lua: SiLua,
  dart: SiDart,
  shell: SiGnubash,
  powershell: LuTerminal,
  batch: LuSquareTerminal,
  sql: LuDatabase,
  notebook: LuNotebook,
  graphql: SiGraphql,
  protobuf: SiProtodotio,
  wasm: SiWebassembly,
  docker: SiDocker,
  make: LuHammer,
  cmake: SiCmake,
  gradle: SiGradle,
  git: SiGit,
  npm: SiNpm,
  env: LuKeyRound,
  image: LuImage,
  svg: SiSvg,
  video: LuFilm,
  audio: LuMusic,
  font: LuType,
  pdf: LuFileText,
  document: LuFileText,
  spreadsheet: LuFileSpreadsheet,
  presentation: LuPresentation,
  archive: LuFileArchive,
  text: LuFileText,
  binary: LuBinary,
  file: LuFile,
};

export function WorkspaceFileIcon({
  path,
}: {
  readonly path: string;
}) {
  const type = fileTypeOf(path);
  const extension = extensionOf(path);
  const officeLetter = ["xlsx", "xls", "xlsm", "xlsb", "ods"].includes(extension) ? "X"
    : ["docx", "doc", "odt"].includes(extension) ? "W"
    : ["pptx", "ppt", "odp"].includes(extension) ? "P" : undefined;
  if (officeLetter) return <svg
    className="workspace-file-icon"
    width={15} height={15} viewBox="0 0 20 20"
    style={{ "--file-tint": type.tint } as CSSProperties}
    aria-hidden="true"
  >
    <path d="M7 2h7l4 4v11H7z" fill="currentColor" opacity=".32" />
    <path d="M14 2v4h4M9 9h6M9 12h6M9 15h6" fill="none" stroke="currentColor" strokeWidth="1.3" />
    <rect x="1" y="6" width="11" height="12" rx="2" fill="currentColor" />
    <text x="6.5" y="15" textAnchor="middle" fontFamily="Arial, sans-serif" fontSize="10" fontWeight="700" fill="var(--bg-panel)">{officeLetter}</text>
  </svg>;
  const Glyph = GLYPHS[type.key];
  return <Glyph
    className="workspace-file-icon"
    size={15}
    style={{ "--file-tint": type.tint } as CSSProperties}
    aria-hidden="true"
  />;
}
