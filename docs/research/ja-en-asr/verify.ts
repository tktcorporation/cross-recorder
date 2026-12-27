// Run with Bun. Only the saved transcripts and the app's current dictionary logic are used.
import assert from "node:assert/strict";
import { formatDictation } from "../../../src/shared/formatDictation.ts";

type Trial = { id: string; spoken: string; reference: string; target: string; outputs: Record<string, string> };
type Initial = Omit<Trial, "reference"> & { speed: number };
type Term = { from: string; to: string };

const read = (name: string) => Bun.file(new URL(name, import.meta.url)).text();
function transcript({ id, outputs }: Pick<Trial, "id" | "outputs">, model: string) {
  const text = outputs[model];
  assert(typeof text === "string", `Missing transcript: ${id} / ${model}`);
  return text;
}

async function load<T extends Trial | Initial>(name: string, models: string[]): Promise<T[]> {
  const rows: T[] = (await read(name)).trimEnd().split(/\r?\n/).map(line => JSON.parse(line));
  const expected = [...models].sort();
  for (const { id, spoken, outputs } of rows) {
    assert(typeof spoken === "string" && spoken.trim(), id);
    assert(outputs && typeof outputs === "object" && !Array.isArray(outputs), id);
    assert.deepEqual(Object.keys(outputs).sort(), expected, `Inconsistent model keys: ${id}`);
  }
  return rows;
}

const nfkc = (s: string) => s.normalize("NFKC");
const compact = (s: string) => nfkc(s).toLowerCase().replace(/[\s\p{P}]/gu, "");
const escape = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
function termHit(text: string, target: string, loose = false) {
  const body = loose
    ? [...nfkc(target).toLowerCase().replace(/\s/g, "")].map(escape).join("\\s*")
    : escape(nfkc(target));
  return new RegExp(`(?<!\\w)${body}(?!\\w)`).test(loose ? nfkc(text).toLowerCase() : nfkc(text));
}
const words = (s: string) => nfkc(s).toLowerCase().match(/[a-z]+|\p{Nd}+|[\p{L}\p{N}]/gu) ?? [];
function phraseHit(text: string, target: string) {
  const actual = words(text);
  const expected = words(target);
  return actual.some((_, i) => expected.every((word, j) => actual[i + j] === word));
}

async function transcripts() {
  const terms: Term[] = JSON.parse(await read("terms.json"));
  const groups = { seen: 24, other: 12, kanji: 12, control: 8, english: 8, mixed: 8 };
  const pending = new Set(Object.entries(groups).flatMap(([group, n]) =>
    Array.from({ length: n }, (_, i) => group + String(i + 1).padStart(2, "0"))));

  assert(Array.isArray(terms) && terms.length === 16, "Expected 16 terms");
  for (const key of ["from", "to"] as const) {
    assert(terms.every(t => typeof t[key] === "string" && t[key].trim().length > 0), "Invalid term");
    assert.equal(new Set(terms.map(t => t[key].trim())).size, 16, "Duplicate term");
  }
  const models = [
    "zip", "sense", "para", "haas", "haas-beam", "haas-kana",
    "base-auto", "small-auto", "turbo-auto", "base", "small", "turbo",
    "cohere-auto", "cohere-ja", "qwen", "qwen-hints", "qwen-ja", "qwen-hints-ja",
  ].sort();
  assert.equal(new Set(models).size, 18, "Expected 18 distinct model configurations");
  const rows = await load<Trial>("cases.jsonl", models);
  for (const { id, reference, target } of rows) {
    assert(pending.delete(id), `Unexpected or duplicate id: ${id}`);
    assert(typeof reference === "string" && reference.trim(), id);
    assert(typeof target === "string" && (id.startsWith("control") || (target.trim() && reference.includes(target))), id);
  }
  assert(!pending.size, `Missing ids: ${[...pending].join(", ")}`);

  const falsePositive = (text: string) => terms.some(t => termHit(text, t.to, true));
  const replace = (text: string) => formatDictation(text, { cleanup: false, replacements: terms });
  function score(model: string) {
    function hits(group: keyof typeof groups, check: (text: string, target: string, ref: string) => boolean) {
      return rows.filter(r => r.id.startsWith(group) && check(transcript(r, model), r.target, r.reference)).length;
    }
    const full = (text: string, _: string, ref: string) => compact(text) === compact(ref);
    const correct = (text: string, target: string, ref: string) => termHit(text, target) && full(text, target, ref);
    return {
      model,
      seen_exact: hits("seen", (t, a) => termHit(t, a)),
      seen_full: hits("seen", full),
      seen_correct: hits("seen", correct),
      post_seen_exact: hits("seen", (t, a) => termHit(replace(t), a)),
      post_seen_correct: hits("seen", (t, a, ref) => correct(replace(t), a, ref)),
      post_control_fp: hits("control", t => falsePositive(replace(t))),
      other_exact: hits("other", (t, a) => termHit(t, a)),
      kanji: hits("kanji", (t, a) => nfkc(t).includes(nfkc(a))),
      english_phrase: hits("english", phraseHit),
      mixed_phrase: hits("mixed", phraseHit),
      mixed_full: hits("mixed", full),
      raw_control_fp: hits("control", falsePositive),
    };
  }
  return models.map(score);
}

async function initials() {
  const models = [
    "cohere-auto", "qwen-ja", "qwen-1-ja", "qwen-3-ja", "haas-beam", "haas-kana",
    "qwen-site-ja", "qwen-editor-ja", "qwen-near-ja", "qwen-other-ja",
    "zip", "qwen-auto", "qwen-1-auto", "qwen-3-auto", "turbo-auto",
  ];
  assert.equal(new Set(models).size, 15, "Expected 15 distinct model configurations");
  const trials = await load<Initial>("initials.jsonl", models);
  const readings: Record<string, string> = {
    pnpm: "ピーエヌピーエム", npm: "エヌピーエム", PM: "ピーエム", TNPM: "ティーエヌピーエム",
  };
  const targets = {
    start1: "pnpm", start2: "pnpm", middle1: "pnpm", middle2: "pnpm",
    npm1: "npm", npm2: "npm", manager: "PM", identifier: "TNPM",
  };
  const pending = new Map<string, { target: string; speed: number }>();
  for (const [name, target] of Object.entries(targets)) {
    pending.set(name + "_normal", { target, speed: 1 });
    pending.set(name + "_fast", { target, speed: 1.25 });
  }
  const rows = trials.map(({ id, target, speed, spoken, outputs }) => {
    assert.deepEqual({ target, speed }, pending.get(id), `Unexpected, duplicate or mislabeled case: ${id}`);
    pending.delete(id);
    const reading = readings[target];
    assert(reading && spoken.includes(reading), `Missing reading for ${target}: ${id}`);
    return { id, target, outputs, reference: spoken.replace(reading, target) };
  });
  assert(!pending.size, `Missing ids: ${[...pending.keys()].join(", ")}`);
  return models.map(model => {
    const hits = (position: "start" | "middle", requireFull = false) =>
      rows.filter(r => {
        if (!r.id.startsWith(position)) return false;
        const text = transcript(r, model);
        return termHit(text, "pnpm") && (!requireFull || compact(text) === compact(r.reference));
      }).length;
    const loose = (positive: boolean) =>
      rows.filter(r => (r.target === "pnpm") === positive && termHit(transcript(r, model), "pnpm", true)).length;
    const full = (positive: boolean) =>
      rows.filter(r => (r.target === "pnpm") === positive && compact(transcript(r, model)) === compact(r.reference)).length;
    return {
      model, start_exact: hits("start"), middle_exact: hits("middle"),
      pnpm_loose: loose(true), control_fp: loose(false),
      pnpm_full: full(true), control_full: full(false),
      start_correct: hits("start", true), middle_correct: hits("middle", true),
    };
  });
}

const args = Bun.argv.slice(2);
assert(!args.length || (args.length === 1 && args[0] === "--initials"), "Usage: bun verify.ts [--initials]");
const results = args.length ? await initials() : await transcripts();
const first = results[0];
assert(first, "No model results");
console.log(Object.keys(first).join("\t"));
for (const result of results) console.log(Object.values(result).join("\t"));
