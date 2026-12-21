import { resolve } from "node:path";
import react from "@vitejs/plugin-react";
import { defineConfig, mergeConfig } from "vite";
import { rendererConfig, repoRoot } from "../renderer-config.ts";

export default defineConfig(mergeConfig(rendererConfig, {
  root: resolve(repoRoot, "src/mainview"),
  plugins: [react()],
  server: { host: "127.0.0.1", port: 6173, strictPort: true },
}));
