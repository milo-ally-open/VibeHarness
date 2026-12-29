import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";

const directory = fileURLToPath(new URL(".", import.meta.url));

export default defineConfig({
  root: directory,
  plugins: [react()],
  resolve: {
    alias: [
      {
        find: /^monaco-editor\/esm\/vs\//,
        replacement: `${resolve(directory, "../../../node_modules/monaco-editor/esm/vs")}/`,
      },
    ],
  },
  // Monaco language workers must pass through Vite's `?worker` transform.
  // Dependency optimization bundles these entries as ordinary modules in dev
  // and drops the worker constructor's default export, so keep Monaco out of
  // the prebundle cache.
  optimizeDeps: {
    exclude: ["monaco-editor"],
    // The code and Markdown editors are loaded on demand. Pre-bundle their
    // wrapper dependencies before the first file is opened to avoid a late
    // optimizer reload that breaks dynamic module imports.
    include: ["@milkdown/crepe", "@monaco-editor/react"],
  },
  server: process.env.VIBEHARNESS_BACKEND_URL
    ? {
        proxy: {
          "/api": process.env.VIBEHARNESS_BACKEND_URL,
          "/healthz": process.env.VIBEHARNESS_BACKEND_URL,
        },
      }
    : undefined,
  build: {
    outDir: resolve(directory, "../../../build/gui"),
    emptyOutDir: true,
    reportCompressedSize: false,
  },
});
