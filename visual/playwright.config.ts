import { defineConfig } from "@playwright/test";

const baseURL = "http://127.0.0.1:6173";

export default defineConfig({
  testDir: "./tests",
  use: {
    baseURL,
    browserName: "chromium",
    launchOptions: { executablePath: process.env.VISUAL_CHROMIUM },
    locale: "en-US",
    timezoneId: "UTC",
    reducedMotion: "reduce",
    viewport: { width: 960, height: 760 },
  },
  webServer: {
    command: "vite --config tests/renderer.vite.ts",
    url: baseURL,
    reuseExistingServer: false,
    gracefulShutdown: { signal: "SIGTERM", timeout: 5_000 },
  },
});
