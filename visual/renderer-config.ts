import { resolve } from "node:path";
import type { UserConfig } from "vite";

export const repoRoot = resolve(import.meta.dirname, "..");

// Use the same renderer modules and PostCSS config in stories and the app entry points.
export const rendererConfig: UserConfig = {
  css: { postcss: repoRoot },
  resolve: {
    dedupe: ["react", "react-dom"],
    alias: [
      { find: /^electrobun\/view$/, replacement: resolve(import.meta.dirname, "stories/electrobun-view.ts") },
      { find: "@shared", replacement: resolve(repoRoot, "src/shared") },
      { find: "@audio", replacement: resolve(repoRoot, "src/mainview/audio") },
      { find: "@", replacement: resolve(repoRoot, "src/mainview") },
    ],
  },
};
