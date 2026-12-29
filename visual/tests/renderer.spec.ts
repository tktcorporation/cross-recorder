import { expect, test } from "@playwright/test";

test.afterEach(async ({ page }) => {
  expect(await page.evaluate(() => Reflect.get(window, "__crossRecorderUnexpectedRpc"))).toEqual([]);
});

test("main window moves from Library to Recorder and back through Settings", async ({ page }) => {
  await page.goto("/");
  await expect(page.getByText("No recordings yet")).toBeVisible();
  await page.getByRole("button", { name: "Recorder", exact: true }).click();
  await expect(page.getByRole("button", { name: "Recorder", exact: true })).toHaveAttribute("aria-current", "page");
  await page.getByRole("button", { name: "Settings" }).click();
  await expect(page.getByRole("heading", { name: "Settings" })).toBeVisible();
  await page.getByRole("button", { name: "Library", exact: true }).click();
  await expect(page.getByRole("button", { name: "Library", exact: true })).toHaveAttribute("aria-current", "page");
});

// A fade can finish before Playwright finds the button. Sample the first render.
function recordNextUpdateButtonOpacity() {
  const previous = document.querySelector("footer button");
  const observer = new MutationObserver(() => {
    const button = document.querySelector("footer button");
    if (!button || button === previous) return;
    Reflect.set(window, "__initialUpdateOpacity", getComputedStyle(button).opacity);
    observer.disconnect();
  });
  observer.observe(document, { childList: true, subtree: true });
}

test("reduced motion shows the version button at full opacity from its first render", async ({ page }) => {
  await page.addInitScript(recordNextUpdateButtonOpacity);
  await page.goto("/");
  await page.getByRole("button", { name: "Settings" }).click();
  await expect(page.getByTitle("Check for updates")).toBeVisible();
  expect(await page.evaluate(() => Reflect.get(window, "__initialUpdateOpacity"))).toBe("1");
});

test("updates honor reduced motion enabled while Settings is open", async ({ page }) => {
  await page.emulateMedia({ reducedMotion: "no-preference" });
  await page.goto("/");
  await page.getByRole("button", { name: "Settings" }).click();
  await expect(page.getByTitle("Check for updates")).toBeVisible();
  await page.emulateMedia({ reducedMotion: "reduce" });
  await page.evaluate(recordNextUpdateButtonOpacity);
  await page.evaluate(() => {
    window.dispatchEvent(new CustomEvent("update-status", { detail: { status: "available", message: "" } }));
  });
  await expect(page.getByRole("button", { name: "Update available" })).toBeVisible();
  expect(await page.evaluate(() => Reflect.get(window, "__initialUpdateOpacity"))).toBe("1");
});

test("floating window independently hydrates through its ready RPC", async ({ page }) => {
  await page.goto("/floating.html");
  await expect(page.getByRole("group", { name: "Floating recorder" })).toBeVisible();
  await expect(page.getByRole("timer")).toHaveText("00:42");
  await expect(page.getByRole("navigation", { name: "Workspace" })).toHaveCount(0);
});
