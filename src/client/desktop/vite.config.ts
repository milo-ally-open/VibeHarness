import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";

const directory = fileURLToPath(new URL(".", import.meta.url));

export default defineConfig({
  root: directory,
  plugins: [react()],
  build: {
    outDir: resolve(directory, "../../../../build/gui"),
    emptyOutDir: true,
  },
});
