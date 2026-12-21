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

test("floating window independently hydrates through its ready RPC", async ({ page }) => {
  await page.goto("/floating.html");
  await expect(page.getByRole("group", { name: "Floating recorder" })).toBeVisible();
  await expect(page.getByRole("timer")).toHaveText("00:42");
  await expect(page.getByRole("navigation", { name: "Workspace" })).toHaveCount(0);
});
