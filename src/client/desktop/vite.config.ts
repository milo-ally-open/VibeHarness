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
  server: process.env.VIBEHARNESS_BACKEND_URL
    ? {
        proxy: {
          "/api": process.env.VIBEHARNESS_BACKEND_URL,
          "/healthz": process.env.VIBEHARNESS_BACKEND_URL,
        },
      }
    : undefined,
  build: {
    outDir: resolve(directory, "../../../../build/gui"),
    emptyOutDir: true,
  },
});
