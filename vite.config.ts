import { resolve } from "node:path";
import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";
import { electrobunViteAliases } from "./.hutch/devkit/api/config/electrobun-vite.ts";

const root = import.meta.dirname;

export default defineConfig(({ command }) => ({
  plugins: [react()],
  root: "src/mainview",
  base: "./",
  resolve: {
    alias: [
      { find: "@shared", replacement: resolve(root, "src/shared") },
      { find: "@audio", replacement: resolve(root, "src/mainview/audio") },
      { find: "@", replacement: resolve(root, "src/mainview") },
      // Vite は先に一致したエイリアスを使う。ブラウザー確認時だけ view を差し替える。
      ...(command === "serve"
        ? [{
            find: /^electrobun\/view$/,
            replacement: resolve(root, "src/mainview/__mocks__/electrobun-view.ts"),
          }]
        : []),
      ...electrobunViteAliases(resolve(root, ".hutch/devkit")),
    ],
  },
  build: {
    outDir: "../../dist",
    emptyOutDir: true,
    rolldownOptions: {
      input: {
        main: resolve(root, "src/mainview/index.html"),
        floating: resolve(root, "src/mainview/floating.html"),
      },
    },
  },
  server: {
    port: 5173,
    host: "0.0.0.0",
  },
}));
