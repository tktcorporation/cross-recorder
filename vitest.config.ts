import { resolve } from "node:path";
import { defineConfig } from "vitest/config";
import { electrobunViteAliases } from "./.hutch/devkit/api/config/electrobun-vite.ts";

const root = import.meta.dirname;

export default defineConfig({
  resolve: {
    alias: [
      { find: "@shared", replacement: resolve(root, "src/shared") },
      { find: "@audio", replacement: resolve(root, "src/mainview/audio") },
      { find: "@", replacement: resolve(root, "src/mainview") },
      ...electrobunViteAliases(resolve(root, ".hutch/devkit")),
    ],
  },
  test: {
    include: ["src/**/*.test.ts"],
  },
});
