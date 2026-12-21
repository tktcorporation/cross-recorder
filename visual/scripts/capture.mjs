import { once } from "node:events";
import { copyFile, mkdir, readFile, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import { extname, join, resolve, sep } from "node:path";
import { chromium } from "playwright";

const [sitePath, outputPath, commit = "local", proofFlag] = process.argv.slice(2);
if (!sitePath || !outputPath) {
  throw new Error("Usage: pnpm capture <storybook-static> <new output directory> [commit] [--verify-comparator]");
}

if (proofFlag && proofFlag !== "--verify-comparator") throw new Error(`Unknown capture option: ${proofFlag}`);
const proofStory = "recorder-floating-bar--recording";
const root = resolve(sitePath);
const output = resolve(outputPath);
const indexPath = join(root, "index.json");
const { entries } = JSON.parse(await readFile(indexPath, "utf8"));
const stories = Object.values(entries).filter(({ type, tags }) => type === "story" && tags.includes("visual"));
if (!stories.length) throw new Error(`No stories tagged visual in ${indexPath}`);

const mime = {
  ".css": "text/css",
  ".html": "text/html",
  ".js": "text/javascript",
  ".json": "application/json",
  ".svg": "image/svg+xml",
  ".woff2": "font/woff2",
};
const server = createServer(async (request, response) => {
  try {
    const { pathname } = new URL(request.url, "http://localhost");
    const file = resolve(root, "." + decodeURIComponent(pathname));
    if (!file.startsWith(root + sep)) {
      response.writeHead(404).end();
      return;
    }
    const contents = await readFile(file);
    response.writeHead(200, { "Content-Type": mime[extname(file)] ?? "application/octet-stream" });
    response.end(contents);
  } catch {
    response.writeHead(404).end();
  }
});
const listening = once(server, "listening");
server.listen(0, "127.0.0.1");
await listening;
const origin = `http://127.0.0.1:${server.address().port}`;
const started = performance.now();
let browser;

try {
  await mkdir(output);
  if (proofFlag && !stories.some(({ id }) => id === proofStory)) {
    throw new Error(`Comparison proof needs ${proofStory}`);
  }
  browser = await chromium.launch({ executablePath: process.env.VISUAL_CHROMIUM });
  for (const { id, tags } of stories) {
    if (!/^[a-z0-9][a-z0-9-]*$/.test(id)) throw new Error(`Unsupported story ID: ${id}`);
    const floating = tags.includes("floating");
    const viewport = floating ? { width: 168, height: 44 }
      : tags.includes("feedback") ? { width: 680, height: 240 }
      : { width: 960, height: 760 };
    const context = await browser.newContext({
      viewport,
      deviceScaleFactor: 1,
      locale: "en-US",
      timezoneId: "UTC",
      colorScheme: "dark",
      // The native bar hides the waveform under reduced motion. Capture its standard layout.
      reducedMotion: floating ? "no-preference" : "reduce",
      serviceWorkers: "block",
    });
    try {
      const errors = [];
      await context.route("**/*", (route) => {
        const url = route.request().url();
        if (new URL(url).origin === origin) return route.continue();
        errors.push(`Unexpected external request: ${url}`);
        return route.abort();
      });
      const page = await context.newPage();
      page.on("pageerror", (error) => errors.push(error.message));
      const url = new URL("/iframe.html", origin);
      url.search = new URLSearchParams({ id, viewMode: "story" });
      const loaded = await page.goto(url.href);
      if (!loaded?.ok()) throw new Error(`${id}: missing Storybook iframe`);
      await page.waitForFunction(
        (storyId) => document.documentElement.dataset.visualReady === storyId,
        id,
        { timeout: 10_000 },
      ).catch((error) => {
        throw new Error(`${id} did not finish rendering: ${errors.join(", ") || error.message}`, { cause: error });
      });
      await page.evaluate(async () => {
        await document.fonts.ready;
        const active = document.activeElement;
        if (active instanceof HTMLElement && active.dataset.visualKeepFocus !== "true") active.blur();
      });
      const options = { animations: "disabled", caret: "hide" };
      const screenshot = join(output, id + ".png");
      await page.screenshot({ ...options, path: screenshot });
      if (proofFlag && id === proofStory) {
        // Reuse the real screenshot and change only a temporary border for the first PR's proof.
        const before = join(output, "proof", "before");
        const after = join(output, "proof", "after");
        for (const directory of [before, after]) {
          await mkdir(directory, { recursive: true });
          await writeFile(join(directory, "manifest.json"), JSON.stringify({ commit, seconds: 0, stories: [id] }));
        }
        await copyFile(screenshot, join(before, id + ".png"));
        await page.screenshot({
          ...options,
          path: join(after, id + ".png"),
          style: ".fb-pill[data-phase=recording] { border-color: #ff684f !important; }",
        });
      }
      if (errors.length) throw new Error(`${id}: ${errors.join(", ")}`);
      console.log(id);
    } finally {
      await context.close();
    }
  }
  const seconds = Math.round((performance.now() - started) / 100) / 10;
  await writeFile(join(output, "manifest.json"), JSON.stringify({
    commit, seconds, stories: stories.map(({ id }) => id),
  }, null, 2) + "\n");
  console.log(`Captured ${stories.length} stories in ${seconds}s`);
} finally {
  await browser?.close();
  server.close();
}
