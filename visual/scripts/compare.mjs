import { appendFile, copyFile, mkdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import pixelmatch from "pixelmatch";
import { PNG } from "pngjs";

async function manifest(directory) {
  const data = JSON.parse(await readFile(join(directory, "manifest.json"), "utf8"));
  if (!Array.isArray(data.stories) || !data.stories.length || data.stories.some(
    (id) => typeof id !== "string" || !/^[a-z0-9][a-z0-9-]*$/.test(id),
  ) || new Set(data.stories).size !== data.stories.length
    || !/^(?:local|[a-f0-9]{40})$/.test(data.commit)
    || !Number.isFinite(data.seconds) || data.seconds < 0) {
    throw new Error(`Invalid screenshot manifest in ${directory}`);
  }
  return data;
}

const escapeHtml = (value) => String(value).replace(/[&<>"']/g, (character) => ({
  "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;",
})[character]);

const labels = {
  changed: "Changed",
  resized: "Viewport changed",
  added: "New story",
  removed: "Removed story",
  unpaired: "Uncompared",
  unchanged: "Unchanged",
};

export async function compare(beforePath, afterPath, output, expectedBase = "local") {
  if (!/^(?:local|[a-f0-9]{40})$/.test(expectedBase)) throw new Error("Invalid base commit");
  const before = beforePath ? await manifest(beforePath) : null;
  const after = await manifest(afterPath);
  if (before && expectedBase !== "local" && before.commit !== expectedBase) {
    throw new Error(`Expected baseline ${expectedBase}, found ${before.commit}`);
  }
  await mkdir(output);
  const cases = [];
  const ids = new Set([...(before?.stories ?? []), ...after.stories]);

  for (const id of ids) {
    const beforeFile = before?.stories.includes(id) ? `before/${id}.png` : null;
    const afterFile = after.stories.includes(id) ? `after/${id}.png` : null;
    const item = { id, before: beforeFile, after: afterFile, diff: null, pixels: null, status: "unchanged" };
    cases.push(item);
    for (const [directory, file] of [[beforePath, beforeFile], [afterPath, afterFile]]) {
      if (!file) continue;
      await mkdir(join(output, file.split("/")[0]), { recursive: true });
      await copyFile(join(directory, id + ".png"), join(output, file));
    }
    if (!before || !beforeFile || !afterFile) {
      item.status = !before ? "unpaired" : beforeFile ? "removed" : "added";
      continue;
    }
    const left = PNG.sync.read(await readFile(join(output, beforeFile)));
    const right = PNG.sync.read(await readFile(join(output, afterFile)));
    if (left.width !== right.width || left.height !== right.height) {
      item.status = "resized";
      continue;
    }
    const diff = new PNG({ width: left.width, height: left.height });
    item.pixels = pixelmatch(left.data, right.data, diff.data, left.width, left.height, {
      threshold: 0.015, includeAA: true,
    });
    if (item.pixels > 0) {
      item.status = "changed";
      item.diff = `diff/${id}.png`;
      await mkdir(join(output, "diff"), { recursive: true });
      await writeFile(join(output, item.diff), PNG.sync.write(diff));
    }
  }

  const counts = Object.fromEntries(Object.keys(labels).map(
    (status) => [status, cases.filter((item) => item.status === status).length],
  ));
  const overview = Object.entries(counts).filter(([, count]) => count)
    .map(([status, count]) => `${labels[status]}: ${count}`).join(" · ");
  const baseline = before?.commit ?? expectedBase;
  const baselineNote = before ? "" : " (unavailable, screenshots are uncompared)";
  const summary = [
    "## Visual review",
    "",
    `- Before: \`${baseline}\`${baselineNote}`,
    `- After: \`${after.commit}\``,
    `- Chromium screenshots: ${after.stories.length} head / ${before?.stories.length ?? 0} base (${after.seconds}s head${before ? `, ${before.seconds}s base` : ""})`,
    `- ${overview}`,
    "",
    "| Story | Result |",
    "| --- | --- |",
    ...cases.map(({ id, status, pixels }) =>
      `| \`${id}\` | ${labels[status]}${pixels ? ` (${pixels} pixels)` : ""} |`),
    "",
  ].join("\n");

  await writeFile(join(output, "report.json"), JSON.stringify({ before, after, expectedBase, counts, cases }, null, 2));
  await writeFile(join(output, "summary.md"), summary);
  await writeFile(join(output, "index.html"), reportHtml({
    cases, overview, baseline: baseline + baselineNote, head: after.commit,
  }));
  return { counts, summary };
}

function reportHtml({ cases, overview, baseline, head }) {
  const image = (name, file) => file
    ? `<figure><figcaption>${name}</figcaption><a href="${escapeHtml(file)}"><img loading="lazy" alt="${name}" src="${escapeHtml(file)}"></a></figure>`
    : "";
  const sections = [...cases].sort((a, b) => Number(a.status === "unchanged") - Number(b.status === "unchanged"))
    .map(({ id, before, after, diff, status, pixels }) => `<section id="${escapeHtml(id)}">
      <h2>${escapeHtml(id)}</h2>
      <p>${labels[status]}${pixels ? ` · ${pixels} pixels` : ""}</p>
      <div class="images">${image("Before", before)}${image("After", after)}${image("Diff", diff)}</div>
    </section>`).join("\n");
  return `<!doctype html>
<html lang="en">
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>Cross Recorder visual review</title>
<style>
  body { background: #121417; color: #f5f5f5; font: 1rem/1.5 system-ui, sans-serif; margin: 24px auto; padding-inline: 16px; max-width: 1440px; }
  code { overflow-wrap: anywhere; }
  h2 { font-size: 1rem; overflow-wrap: anywhere; }
  section { border-top: 1px solid #575c65; padding-block: 12px 24px; }
  .images { display: grid; grid-template-columns: repeat(auto-fit, minmax(min(100%, 16rem), 1fr)); gap: 16px; }
  figure { margin: 0; }
  img { display: block; margin-top: 4px; max-width: 100%; border: 1px solid #575c65; }
</style>
<h1>Cross Recorder visual review</h1>
<p>${escapeHtml(overview)}</p>
<p>Before <code>${escapeHtml(baseline)}</code><br>After <code>${escapeHtml(head)}</code></p>
${sections}
</html>
`;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const [before, after, output, base] = process.argv.slice(2);
  if (!before || !after || !output) {
    throw new Error("Usage: pnpm compare <before directory or -> <after directory> <new report directory> [base commit]");
  }
  const { summary } = await compare(before === "-" ? null : before, after, output, base);
  if (process.env.GITHUB_STEP_SUMMARY) await appendFile(process.env.GITHUB_STEP_SUMMARY, summary + "\n");
  console.log(summary);
}
