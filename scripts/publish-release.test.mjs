import assert from "node:assert/strict";
import { mkdtemp, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { collectAssets, downloadNotes, publishRelease } from "./publish-release.mjs";

const version = "0.17.1";
const tag = "v" + version;
const sha = "a".repeat(40);
const ref = "refs/tags/" + tag;

async function setup(t) {
  const root = await mkdtemp(join(tmpdir(), "cross-release-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const files = {
    macos: ["macos-arm64-CrossRecorder.dmg", "stable-macos-arm64-CrossRecorder.app.tar.zst",
      "stable-macos-arm64-checksum.json", "stable-macos-arm64-update.json", `CrossRecorder-${version}-macos-arm64.tar.gz`],
    windows: ["win-x64-CrossRecorder-Setup.zip", "stable-win-x64-CrossRecorder.tar.zst",
      "stable-win-x64-checksum.json", "stable-win-x64-update.json", `CrossRecorder-${version}-windows-x64.zip`,
      "stable-win-x64-example.patch"],
  };
  for (const [platform, names] of Object.entries(files)) {
    const dir = join(root, `cross-recorder-${platform}`);
    await mkdir(dir);
    for (const name of names) await writeFile(join(dir, name), name);
  }
  const expected = await collectAssets(root, version);
  const remote = [...expected.values()].map(({ name, size, digest }) => ({ name, size, digest, state: "uploaded" }));
  const state = { releases: [], assets: [], changes: [], uploaded: [], tagResponse: `${sha}\t${ref}\n` };
  const draft = { id: 42, draft: true, prerelease: false, tag_name: tag, html_url: "https://example.com/release" };
  const run = (program, args) => {
    if (program === "git") return state.tagResponse;
    assert.equal(program, "gh");
    if (args[0] === "api" && args.includes("--paginate")) {
      return JSON.stringify([args.at(-1).includes("/assets?") ? state.assets : state.listReleases?.() ?? state.releases]);
    }
    if (args[0] === "api" && args.includes("POST")) {
      assert.equal(state.tagResponse, "");
      assert.ok(args.includes("repos/example/cross-recorder/git/refs"));
      assert.ok(args.includes(`ref=${ref}`) && args.includes(`sha=${sha}`));
      state.tagResponse = `${sha}\t${ref}\n`;
      state.changes.push("tag");
      return JSON.stringify({ ref, object: { sha } });
    }
    if (args[0] === "release" && args[1] === "create") {
      assert.ok(args.includes("--draft") && args.includes("--verify-tag"));
      assert.equal(args[args.indexOf("--notes") + 1], downloadNotes("example/cross-recorder", tag));
      state.changes.push("draft");
      state.releases.push({ ...draft });
      return "";
    }
    if (args[0] === "release" && args[1] === "upload") {
      assert.ok(!args.includes("--clobber"));
      const paths = args.slice(5);
      state.uploaded.push(...paths);
      state.changes.push("upload");
      state.assets.push(...remote.filter(({ name }) => paths.includes(expected.get(name).path)));
      if (state.afterUpload) state.afterUpload();
      return "";
    }
    if (args.includes("PATCH")) {
      assert.equal(state.assets.length, expected.size);
      assert.ok(args.includes("draft=false"));
      state.changes.push("publish");
      const release = state.releases.find(({ id }) => id === draft.id);
      release.draft = false;
      return JSON.stringify(release);
    }
    throw new Error(`Unexpected command: ${args.join(" ")}`);
  };
  return { root, draft, state, remote, go: () => publishRelease({
    repo: "example/cross-recorder", sha, version, root, run, wait: async (ms) => state.wait?.(ms),
  }) };
}

test("publishes only after uploading both platforms, manifests and optional delta", async (t) => {
  const { go, state, remote } = await setup(t);
  state.tagResponse = `${"b".repeat(40)}\t${ref}\n${sha}\t${ref}^{}\n`;
  assert.equal(await go(), "https://example.com/release");
  assert.deepEqual(state.changes, ["draft", "upload", "publish"]);
  assert.equal(state.uploaded.length, remote.length);
  assert.ok(state.uploaded.some((p) => p.endsWith(".patch")));
});

test("resumes an existing draft, then leaves an identical public release untouched", async (t) => {
  const { go, state, draft, remote } = await setup(t);
  state.releases.push(draft);
  state.assets.push(remote[0]);
  await go();
  assert.equal(state.uploaded.length, remote.length - 1);
  assert.equal(await go(), "already published");
  assert.deepEqual(state.changes, ["upload", "publish"]);
});

test("rejects missing expected files before touching GitHub", async (t) => {
  const { go, root, state } = await setup(t);
  await rm(join(root, "cross-recorder-windows", "stable-win-x64-update.json"));
  await assert.rejects(go(), /Missing windows asset/);
  assert.deepEqual(state.changes, []);
});

test("rejects name collisions between platform bundles", async (t) => {
  const { go, root, state } = await setup(t);
  await writeFile(join(root, "cross-recorder-macos", "stable-win-x64-example.patch"), "collision");
  await assert.rejects(go(), /duplicate asset/);
  assert.deepEqual(state.changes, []);
});

test("leaves the draft unpublished when digest readback differs", async (t) => {
  const { go, state } = await setup(t);
  state.afterUpload = () => { state.assets[0].digest = "wrong"; };
  await assert.rejects(go(), /Remote asset differs/);
  assert.deepEqual(state.changes, ["draft", "upload"]);
});

test("leaves an already-public release untouched on mismatch", async (t) => {
  const { go, state, draft, remote } = await setup(t);
  state.releases.push({ ...draft, draft: false });
  state.assets = remote.slice(1);
  await assert.rejects(go(), /Some release assets/);
  assert.deepEqual(state.changes, []);
});

test("refuses a moved tag even after uploading", async (t) => {
  const { go, state } = await setup(t);
  state.afterUpload = () => { state.tagResponse = `${"f".repeat(40)}\t${ref}\n`; };
  await assert.rejects(go(), /does not point/);
  assert.deepEqual(state.changes, ["draft", "upload"]);
});

test("refuses to make an older build latest if a newer version appeared while staging", async (t) => {
  const { go, state } = await setup(t);
  state.afterUpload = () => { state.releases.push({ tag_name: "v0.100.0", draft: false }); };
  await assert.rejects(go(), /latest version changed/);
  assert.deepEqual(state.changes, ["draft", "upload"]);
});

test("a new version creates its tag only after both platform bundles are present", async (t) => {
  const { go, root, state } = await setup(t);
  state.tagResponse = "";
  const asset = join(root, "cross-recorder-macos", "macos-arm64-CrossRecorder.dmg");
  await rm(asset);
  await assert.rejects(go(), /Missing macos asset/);
  assert.deepEqual(state.changes, []);
  assert.equal(state.tagResponse, "");
  await writeFile(asset, "macos-arm64-CrossRecorder.dmg");
  await go();
  assert.deepEqual(state.changes, ["tag", "draft", "upload", "publish"]);
  assert.equal(await go(), "already published");
  assert.equal(state.changes.filter((change) => change === "tag").length, 1);
});

test("waits for the accepted draft to appear without recreating it", async (t) => {
  const { go, state } = await setup(t);
  const waits = [];
  state.wait = (ms) => { waits.push(ms); };
  state.listReleases = () => waits.length < 2 ? [] : state.releases;
  assert.equal(await go(), "https://example.com/release");
  assert.deepEqual(waits, [1000, 2000]);
  assert.deepEqual(state.changes, ["draft", "upload", "publish"]);
});

test("stops without upload or publication if the accepted draft stays invisible", async (t) => {
  const { go, state } = await setup(t);
  const waits = [];
  state.wait = (ms) => { waits.push(ms); };
  state.listReleases = () => [];
  await assert.rejects(go(), /Could not confirm the draft release/);
  assert.deepEqual(waits, [1000, 2000, 4000, 8000]);
  assert.deepEqual(state.changes, ["draft"]);
});

test("stops waiting as soon as a newer public version appears", async (t) => {
  const { go, state } = await setup(t);
  const waits = [];
  state.wait = (ms) => { waits.push(ms); };
  state.listReleases = () => waits.length ? [{ tag_name: "v0.100.0", draft: false }] : [];
  await assert.rejects(go(), /Could not confirm the draft release/);
  assert.deepEqual(waits, [1000]);
  assert.deepEqual(state.changes, ["draft"]);
});

test("does not retry a release-list API error or recreate the draft", async (t) => {
  const { go, state } = await setup(t);
  const waits = [];
  state.wait = (ms) => { waits.push(ms); };
  state.listReleases = () => {
    if (state.changes.includes("draft")) throw new Error("Release API unavailable");
    return [];
  };
  await assert.rejects(go(), /Release API unavailable/);
  assert.deepEqual(waits, []);
  assert.deepEqual(state.changes, ["draft"]);
});

test("does not upload to a draft if its tag moved while waiting", async (t) => {
  const { go, state } = await setup(t);
  let waiting = false;
  state.listReleases = () => waiting ? state.releases : [];
  state.wait = () => {
    waiting = true;
    state.tagResponse = `${"f".repeat(40)}\t${ref}\n`;
  };
  await assert.rejects(go(), /does not point/);
  assert.deepEqual(state.changes, ["draft"]);
});

test("refuses to overwrite an existing version tag at a different commit", async (t) => {
  const { go, state } = await setup(t);
  state.tagResponse = `${"f".repeat(40)}\t${ref}\n`;
  await assert.rejects(go(), /does not point/);
  assert.deepEqual(state.changes, []);
});

test("the main push detects a version without publishing it before both builds", async () => {
  const workflow = await readFile(new URL("../.github/workflows/release.yml", import.meta.url), "utf8");
  const changesets = workflow.split("\n  changesets:\n")[1].split("\n  build:\n")[0];
  assert.match(changesets, /publish-script: pnpm changeset git-tag$/m);
  assert.match(changesets, /create-github-releases: 'false'/);
  assert.match(changesets, /push-git-tags: 'false'/);
  const publisher = workflow.split("\n  create-release:\n")[1];
  assert.match(publisher, /needs: \[changesets, build, build-macos\]/);
  assert.match(publisher, /if: github.event_name == 'push' && github.ref == 'refs\/heads\/main'/);
  assert.match(publisher, /run: node scripts\/publish-release\.mjs artifacts "\$VERSION"/);
});

test("release notes lead with links to the installers that are uploaded", async (t) => {
  const { root } = await setup(t);
  const uploaded = (await collectAssets(root, version));
  const linked = [...downloadNotes("example/cross-recorder", tag).matchAll(/\/releases\/download\/v[\d.]+\/([\w.-]+)\)/g)]
    .map((match) => match[1]);
  assert.deepEqual(linked, ["macos-arm64-CrossRecorder.dmg", "win-x64-CrossRecorder-Setup.zip"]);
  for (const name of linked) assert.ok(uploaded.has(name), name);
});
