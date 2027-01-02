import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { createReadStream, readFileSync } from "node:fs";
import { readdir, stat } from "node:fs/promises";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { setTimeout as delay } from "node:timers/promises";

// Release pages list updater files and bare app archives too, so lead with the two installers.
export function downloadNotes(repo, tag) {
  const { macosMinimumVersion } = JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8"));
  const base = `https://github.com/${repo}/releases/download/${tag}`;
  return [
    "## Download",
    `- macOS ${macosMinimumVersion.replace(/\.0$/, "")} or later (Apple Silicon): [macos-arm64-CrossRecorder.dmg](${base}/macos-arm64-CrossRecorder.dmg)`,
    `- Windows 11 (x64): [win-x64-CrossRecorder-Setup.zip](${base}/win-x64-CrossRecorder-Setup.zip)`,
    "",
  ].join("\n");
}

const versionPattern = /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/;

function isNewer(tag, version) {
  const other = versionPattern.exec(tag.slice(1));
  if (!tag.startsWith("v") || !other) return false;
  const current = version.split(".").map(BigInt);
  return other.slice(1).map(BigInt).some((value, i, all) =>
    value > current[i] && all.slice(0, i).every((part, j) => part === current[j]));
}

export async function collectAssets(root, version) {
  const expected = {
    macos: ["macos-arm64-CrossRecorder.dmg", "stable-macos-arm64-CrossRecorder.app.tar.zst",
      "stable-macos-arm64-checksum.json", "stable-macos-arm64-update.json",
      `CrossRecorder-${version}-macos-arm64.tar.gz`],
    windows: ["win-x64-CrossRecorder-Setup.zip", "stable-win-x64-CrossRecorder.tar.zst",
      "stable-win-x64-checksum.json", "stable-win-x64-update.json",
      `CrossRecorder-${version}-windows-x64.zip`],
  };
  const assets = new Map();
  for (const [platform, required] of Object.entries(expected)) {
    const dir = resolve(root, `cross-recorder-${platform}`);
    const files = await readdir(dir, { withFileTypes: true });
    for (const name of required) {
      if (!files.some((entry) => entry.name === name)) throw new Error(`Missing ${platform} asset: ${name}`);
    }
    for (const entry of files) {
      const { name } = entry;
      if (!entry.isFile() || !/^[A-Za-z0-9][A-Za-z0-9._-]*$/.test(name) || assets.has(name)) {
        throw new Error(`Unexpected or duplicate asset: ${name}`);
      }
      const path = join(dir, name);
      const { size } = await stat(path);
      if (!size) throw new Error(`Empty asset: ${name}`);
      const hash = createHash("sha256");
      for await (const chunk of createReadStream(path)) hash.update(chunk);
      assets.set(name, { name, path, size, digest: `sha256:${hash.digest("hex")}` });
    }
  }
  return assets;
}

function requireCurrentTag(remote, tag, sha) {
  const refs = new Map(remote.split("\n").filter(Boolean).map((line) => line.split("\t").reverse()));
  const ref = `refs/tags/${tag}`;
  if ((refs.get(`${ref}^{}`) ?? refs.get(ref)) !== sha) {
    throw new Error(`${tag} does not point to the build commit ${sha}`);
  }
}

function checkAssets(actual, expected, complete) {
  const seen = new Set();
  for (const asset of actual) {
    const local = expected.get(asset.name);
    if (!local || seen.has(asset.name) || asset.state !== "uploaded" ||
      asset.size !== local.size || asset.digest !== local.digest) {
      throw new Error(`Remote asset differs: ${asset.name}; no files were overwritten`);
    }
    seen.add(asset.name);
  }
  if (complete && seen.size !== expected.size) throw new Error("Some release assets are not uploaded");
  return seen;
}

export async function publishRelease({ repo, sha, version, root, run, wait = delay }) {
  if (!versionPattern.test(version) || !/^[0-9a-f]{40}$/.test(sha) ||
    !/^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/.test(repo)) {
    throw new Error("Expected a stable version, a commit SHA, and owner/repo");
  }
  const tag = `v${version}`;
  const ref = `refs/tags/${tag}`;
  const endpoint = `repos/${repo}/releases`;
  const repository = `github.com/${repo}`;
  const gh = (...args) => run("gh", args);
  const api = (...args) => JSON.parse(gh("api", "--hostname", "github.com", ...args));
  const list = (path) => api("--paginate", "--slurp", `${path}?per_page=100`).flat();
  const readTag = () => run("git", ["ls-remote", "origin", ref, `${ref}^{}`]);
  const verifyTag = () => requireCurrentTag(readTag(), tag, sha);
  const findRelease = () => {
    const releases = list(endpoint);
    const matches = releases.filter((release) => release.tag_name === tag);
    if (matches.length > 1 || matches[0]?.prerelease) throw new Error(`Ambiguous release: ${tag}`);
    const newer = releases.find((release) => !release.draft && !release.prerelease && isNewer(release.tag_name, version));
    return { release: matches[0], newer };
  };

  const assets = await collectAssets(root, version);
  let { release, newer } = findRelease();
  const listAssets = (id) => list(`${endpoint}/${id}/assets`);
  const remoteTag = readTag();
  if (release || remoteTag.trim()) requireCurrentTag(remoteTag, tag, sha);
  if (release && !release.draft) {
    checkAssets(listAssets(release.id), assets, true);
    return "already published";
  }
  if (newer) throw new Error(`A newer release already exists: ${newer.tag_name}`);
  if (!release) {
    if (!remoteTag.trim()) {
      api("--method", "POST", `repos/${repo}/git/refs`, "-f", `ref=${ref}`, "-f", `sha=${sha}`);
      verifyTag();
    }
    gh("release", "create", tag, "--repo", repository, "--draft", "--verify-tag", "--generate-notes",
      "--notes", downloadNotes(repo, tag), "--title", `Cross Recorder ${tag}`);
    ({ release, newer } = findRelease());
    // An accepted draft create can take time to appear in the release list.
    // Retry only the read, and stop immediately if a conflicting release appears.
    for (const ms of [1000, 2000, 4000, 8000]) {
      if (release || newer) break;
      await wait(ms);
      ({ release, newer } = findRelease());
    }
    if (!release?.draft || newer) throw new Error(`Could not confirm the draft release for ${tag}`);
    verifyTag();
  }

  const previous = checkAssets(listAssets(release.id), assets, false);
  const missing = [...assets.values()].filter(({ name }) => !previous.has(name));
  if (missing.length) gh("release", "upload", tag, "--repo", repository, ...missing.map(({ path }) => path));
  checkAssets(listAssets(release.id), assets, true);
  verifyTag();
  const beforePublish = findRelease();
  if (!beforePublish.release?.draft || beforePublish.release.id !== release.id || beforePublish.newer) {
    throw new Error(`Draft release or latest version changed while preparing ${tag}`);
  }
  const published = api("--method", "PATCH", `${endpoint}/${release.id}`,
    "-F", "draft=false", "-f", "make_latest=true");
  if (published.draft !== false || published.id !== release.id || published.tag_name !== tag) {
    throw new Error(`Could not confirm publication of ${tag}`);
  }
  return published.html_url;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const [, , root, version] = process.argv;
  publishRelease({
    root, version: version ?? "", repo: process.env.GITHUB_REPOSITORY ?? "", sha: process.env.GITHUB_SHA ?? "",
    run: (command, args) => execFileSync(command, args, { encoding: "utf8", maxBuffer: 32 * 1024 * 1024 }),
  }).then(console.log, (error) => {
    console.error(error.message);
    process.exitCode = 1;
  });
}
