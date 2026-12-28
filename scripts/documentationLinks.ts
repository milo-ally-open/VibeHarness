import { execFileSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { dirname, isAbsolute, relative, resolve, sep } from "node:path";

/** Project-owned documentation, excluding bundled marketplace reference material. */
export function isProjectDocumentation(file: string): boolean {
  return file === "README.md" || file === "CONTRIBUTING.md"
    || (file.startsWith("docs/") && file.endsWith(".md"))
    || (file.startsWith("src/") && file.endsWith("/README.md"));
}

/** Extract local inline Markdown links and HTML image/link attributes. */
export function localDocumentationLinks(content: string): string[] {
  const prose = content
    .replace(/```[\s\S]*?```|~~~[\s\S]*?~~~/g, "")
    .replace(/`[^`\n]*`/g, "");
  const links: string[] = [];
  const patterns = [
    /\]\((<[^>]+>|[^\s)]+)(?:\s+[^)]*)?\)/g,
    /\b(?:src|href)=["']([^"']+)["']/g,
  ];
  for (const pattern of patterns) {
    for (const match of prose.matchAll(pattern)) {
      const link = match[1]!.replace(/^<|>$/g, "");
      if (!/^(#|[a-z][a-z\d+.-]*:|\/\/)/i.test(link)) links.push(link);
    }
  }
  return links;
}

export function brokenDocumentationLinks(root: string, files: readonly string[]): string[] {
  const errors: string[] = [];
  for (const file of files.filter(isProjectDocumentation)) {
    for (const link of localDocumentationLinks(readFileSync(resolve(root, file), "utf8"))) {
      const raw = link.split(/[?#]/)[0]!;
      if (!raw) continue;
      try {
        const target = decodeURIComponent(raw);
        const path = target.startsWith("/")
          ? resolve(root, "." + target)
          : resolve(root, dirname(file), target);
        const fromRoot = relative(root, path);
        if (isAbsolute(fromRoot) || fromRoot === ".." || fromRoot.startsWith(".." + sep)
          || !existsSync(path)) errors.push(`${file}: ${link}`);
      } catch {
        errors.push(`${file}: ${link}`);
      }
    }
  }
  return errors;
}

export function projectDocumentationFiles(root: string): string[] {
  // Include new, non-ignored documents during local development as well as tracked files.
  return execFileSync("git", ["ls-files", "-z", "--cached", "--others", "--exclude-standard", "--", "*.md"], {
    cwd: root, encoding: "utf8", maxBuffer: 16 * 1024 * 1024,
  }).split("\0").filter((file) => isProjectDocumentation(file) && existsSync(resolve(root, file)));
}

if (import.meta.main) {
  const root = process.cwd();
  const files = projectDocumentationFiles(root);
  const errors = brokenDocumentationLinks(root, files);
  if (errors.length) {
    console.error(errors.join("\n"));
    process.exitCode = 1;
  } else {
    console.log(`Verified local links in ${files.length} project documentation files.`);
  }
}
