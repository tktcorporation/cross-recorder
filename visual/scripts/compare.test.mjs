import assert from "node:assert/strict";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { PNG } from "pngjs";
import { compare } from "./compare.mjs";

const main = "a".repeat(40);
const parent = "b".repeat(40);
const child = "c".repeat(40);

async function fixture(directory, commit, images) {
  await mkdir(directory);
  await writeFile(join(directory, "manifest.json"), JSON.stringify({
    commit, seconds: 0.1, stories: Object.keys(images),
  }));
  for (const [id, [shade, width = 4]] of Object.entries(images)) {
    const png = new PNG({ width, height: 4 });
    for (let pixel = 0; pixel < png.data.length; pixel += 4) {
      png.data.set([shade, shade, shade, 255], pixel);
    }
    await writeFile(join(directory, id + ".png"), PNG.sync.write(png));
  }
}

test("reports absent, main and parent baselines without accepting a newer or unrelated SHA", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "visual-compare-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const mainDir = join(root, "main");
  const parentDir = join(root, "parent");
  const childDir = join(root, "child");
  await fixture(mainDir, main, { same: [40], change: [40], size: [40], old: [40] });
  await fixture(parentDir, parent, { same: [40], change: [235], size: [40, 5], new: [40] });
  await fixture(childDir, child, { same: [40], change: [235], size: [40, 5], new: [40] });

  const absent = await compare(null, parentDir, join(root, "unavailable"), main);
  assert.equal(absent.counts.unpaired, 4);
  assert.match(absent.summary, /unavailable, screenshots are uncompared/);

  const report = join(root, "main-report");
  const againstMain = await compare(mainDir, parentDir, report, main);
  assert.deepEqual(againstMain.counts, { changed: 1, resized: 1, added: 1, removed: 1, unpaired: 0, unchanged: 1 });
  const html = await readFile(join(report, "index.html"), "utf8");
  for (const folder of ["before", "after", "diff"]) {
    assert.ok(html.includes(`href="${folder}/change.png"`));
    const image = PNG.sync.read(await readFile(join(report, folder, "change.png")));
    assert.equal(image.width, 4);
  }

  const againstParent = await compare(parentDir, childDir, join(root, "parent-report"), parent);
  assert.equal(againstParent.counts.unchanged, 4);
  await assert.rejects(compare(mainDir, childDir, join(root, "wrong-report"), parent), /Expected baseline/);
});
