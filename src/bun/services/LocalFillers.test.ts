import { EventEmitter } from "node:events";
import { resolve } from "node:path";
import { Readable } from "node:stream";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { fillerModelStatus, prepareOllamaFillers, selectFillers } from "./LocalFillers.js";
import { withPlatform } from "./testHelpers/platformMock.js";

const request = vi.hoisted(() => vi.fn());
vi.mock("node:http", () => ({ request }));
const spawn = vi.fn();
const sent: string[] = [];
const signal = new AbortController().signal;
const candidates = [
  { id: 1, word: "えー", before: "", after: "、pnpm を" },
  { id: 2, word: "uh", before: "call ", after: " again" },
] as const;
const extra = candidates.map((item) => ({ ...item, transcript: "private" }));

beforeEach(() => {
  if (typeof Bun === "undefined") vi.stubGlobal("Bun", { spawn });
  else vi.spyOn(Bun, "spawn").mockImplementation(spawn);
});

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  spawn.mockReset();
  request.mockReset();
  sent.length = 0;
});

it("中止後や不正な入力では候補を送らない", async () => {
  for (const model of ["apple", "ollama"] as const) {
    expect(await fillerModelStatus(model, AbortSignal.abort())).toBe("unavailable");
    expect(await selectFillers(model, candidates, AbortSignal.abort())).toEqual([]);
    for (const input of [[], Array.from({ length: 9 }, (_, i) => ({ ...candidates[0], id: i + 1 })),
      [candidates[1]], [{ ...candidates[0], before: "声".repeat(3000) }]]) {
      expect(await withPlatform("darwin", () => selectFillers(model, input, signal))).toEqual([]);
    }
  }
  expect(request).not.toHaveBeenCalled();
  expect(spawn).not.toHaveBeenCalled();
});

describe("Apple", () => {
  const select = (cancel = signal) => withPlatform("darwin", () => selectFillers("apple", extra, cancel));
  function reply(output: string, code = 0) {
    spawn.mockReturnValueOnce({ stdout: new Response(output).body, exited: Promise.resolve(code) });
  }

  it("同梱ヘルパーの標準入力だけに候補を渡し、利用可否の確認には渡さない", async () => {
    reply('{"available":true,"japanese":true}');
    reply('{"remove":[2]}');
    expect(await withPlatform("darwin", () => fillerModelStatus("apple"))).toBe("ready");
    expect(await select()).toEqual([2]);
    const binary = resolve(import.meta.dirname, "../../../build/native/dictation-fillers");
    expect(spawn).toHaveBeenNthCalledWith(1, [binary, "--status"],
      expect.objectContaining({ stdin: "ignore", stderr: "ignore" }));
    expect(spawn).toHaveBeenNthCalledWith(2, [binary, "--select-stdin"],
      expect.objectContaining({ stderr: "ignore", killSignal: "SIGKILL" }));
    expect(JSON.parse(spawn.mock.calls[1]?.[1].stdin.toString())).toEqual({ candidates });
    expect(request).not.toHaveBeenCalled();
  });

  it("英語のみ使える場合に日本語対応と表示しない", async () => {
    reply('{"available":true,"japanese":false}');
    expect(await withPlatform("darwin", () => fillerModelStatus("apple"))).toBe("english-only");
    reply('{"available":true,"japanese":"true"}');
    expect(await withPlatform("darwin", () => fillerModelStatus("apple"))).toBe("unavailable");
  });

  it("他の OS やヘルパーの失敗時に Ollama へ切り替えない", async () => {
    expect(await withPlatform("linux", () => fillerModelStatus("apple"))).toBe("unavailable");
    expect(await withPlatform("win32", () => selectFillers("apple", candidates, signal))).toEqual([]);
    expect(spawn).not.toHaveBeenCalled();
    spawn.mockImplementationOnce(() => { throw new Error("missing"); });
    expect(await select()).toEqual([]);
    reply('{"remove":[1]}', 1);
    expect(await select()).toEqual([]);
    expect(request).not.toHaveBeenCalled();
  });

  it("上限の 8 件では 8 番目まで選択できる", async () => {
    const eight = Array.from({ length: 8 }, (_, i) => ({ ...candidates[0], id: i + 1 }));
    reply('{"remove":[1,8]}');
    expect(await withPlatform("darwin", () => selectFillers("apple", eight, signal))).toEqual([1, 8]);
  });

  it.each([
    "invalid", '{"remove":[0]}', '{"remove":[2,3]}', '{"remove":[2,2]}',
    '{"remove":[1,1.5]}', '{"remove":["1"]}', '{"remove":[1],"text":"replacement"}',
    '{"remove":[1]}' + " ".repeat(1024),
  ])("不正な応答では候補をすべて残す (%#)", async (output) => {
    reply(output);
    expect(await select()).toEqual([]);
  });

  it("中止時にプロセスの終了を待ち、すでに出た結果も破棄する", async () => {
    const controller = new AbortController();
    let finish!: (code: number) => void;
    const exited = new Promise<number>((resolve) => { finish = resolve; });
    spawn.mockReturnValueOnce({ stdout: new Response('{"remove":[1]}').body, exited });
    const pending = select(controller.signal);
    controller.abort();
    expect(spawn.mock.calls[0]?.[1].signal.aborted).toBe(true);
    const onComplete = vi.fn();
    void pending.then(onComplete);
    await new Promise((resolve) => setImmediate(resolve));
    expect(onComplete).not.toHaveBeenCalled();
    finish(0);
    expect(await pending).toEqual([]);
  });
});

describe("Ollama", () => {
  const local = { details: { family: "qwen3", format: "gguf" } };
  const chat = { done: true, message: { role: "assistant", content: '{"remove":[1,2]}' } };
  const select = (cancel = signal) => selectFillers("ollama", extra, cancel);

  function reply(body: unknown, statusCode = 200) {
    const data = Buffer.from(typeof body === "string" ? body : JSON.stringify(body));
    const response = Object.assign(Readable.from([data.subarray(0, 9), data.subarray(9)]),
      { statusCode, complete: true });
    request.mockImplementationOnce((_, receive) => Object.assign(new EventEmitter(), {
      end(payload: string) { sent.push(payload); receive(response); },
    }));
    return response;
  }

  it("空のメッセージで一度だけ先読みし、選択時と次の先読み時にもローカルか確かめる", async () => {
    reply(local);
    reply({ done: true, done_reason: "load" });
    await Promise.all([prepareOllamaFillers(), prepareOllamaFillers()]);
    expect(request.mock.calls.map(([options]) => options.path)).toEqual(["/api/show", "/api/chat"]);
    expect(sent.map((payload) => JSON.parse(payload))).toEqual([
      { model: "qwen3:0.6b" },
      { model: "qwen3:0.6b", messages: [], stream: false, options: { num_ctx: 2048 } },
    ]);
    reply({ ...local, cloud: true });
    expect(await select()).toEqual([]);
    reply({ ...local, remote_model: "qwen3" });
    await prepareOllamaFillers();
    expect(request.mock.calls.slice(2).map(([options]) => options.path)).toEqual(["/api/show", "/api/show"]);
  });

  it("先読みが応答しなくても、候補の選択を待たせない", async () => {
    reply(local);
    const stalled = Object.assign(new EventEmitter(), { end: vi.fn() });
    request.mockReturnValueOnce(stalled);
    const loading = prepareOllamaFillers();
    await vi.waitFor(() => expect(stalled.end).toHaveBeenCalledOnce());
    reply(local);
    reply(chat);
    expect(await select()).toEqual([1, 2]);
    stalled.emit("error", new Error("unavailable"));
    await loading;
  });

  it("選択のたびにローカルモデルを確かめ、指定した候補だけを送る", async () => {
    reply(local);
    reply(local);
    reply(chat);
    expect(await fillerModelStatus("ollama")).toBe("ready");
    expect(await select()).toEqual([1, 2]);
    expect(spawn).not.toHaveBeenCalled();
    expect(request.mock.calls.map(([options]) => options.path)).toEqual(["/api/show", "/api/show", "/api/chat"]);
    for (const [options] of request.mock.calls) {
      expect(options).toMatchObject({ hostname: "127.0.0.1", port: 11434, method: "POST", agent: false });
      expect(Object.keys(options.headers).sort()).toEqual(["Content-Length", "Content-Type"]);
    }
    const [probe, show, body] = sent.map((data) => JSON.parse(data));
    expect(probe).toEqual({ model: "qwen3:0.6b" });
    expect(show).toEqual(probe);
    expect(body).toMatchObject({
      model: "qwen3:0.6b", stream: false, think: false,
      options: { temperature: 0, num_predict: 40, num_ctx: 2048 },
      format: {
        type: "object", required: ["remove"], additionalProperties: false,
        properties: { remove: { type: "array", maxItems: 2, items: { type: "integer", minimum: 1, maximum: 2 } } },
      },
      messages: [{ role: "system" }, { role: "user" }],
    });
    expect(JSON.parse(body.messages[1].content)).toEqual({ candidates });
    expect(sent.join("")).not.toContain("private");
  });

  it.each([
    {}, { details: { family: "other", format: "gguf" } }, { ...local, remote_model: "qwen3" },
    { ...local, remote_host: "https://example.org" }, { ...local, cloud: true },
    { ...local, model: "qwen3:0.6b-cloud" }, { ...local, model_info: { is_remote: true } },
    { details: { ...local.details, remote_model: "qwen3" } }, "invalid",
    JSON.stringify(local) + " ".repeat(128 * 1024),
  ])("ローカルと確認できないモデルに候補を送らない (%#)", async (show) => {
    reply(show);
    expect(await select()).toEqual([]);
    expect(request).toHaveBeenCalledOnce();
  });

  it.each([
    { ...chat, done: false }, { ...chat, done_reason: "length" }, { ...chat, model: "other" },
    { ...chat, message: { ...chat.message, role: "user" } },
    { ...chat, message: { content: '{"remove":[1,9]}' } },
    { ...chat, message: { content: "書き換えました" } },
    JSON.stringify(chat) + " ".repeat(8192),
  ])("不完全な応答や生成された文章を破棄する (%#)", async (result) => {
    reply(local);
    reply(result);
    expect(await select()).toEqual([]);
  });

  it("リダイレクトを拒否し、本文を読まない", async () => {
    const response = reply(local, 307);
    expect(await select()).toEqual([]);
    expect(request).toHaveBeenCalledOnce();
    expect(response.destroyed).toBe(true);
  });

  it("本文の一部が有効な JSON でも、切断された応答は使わない", async () => {
    reply(local);
    reply(chat).complete = false;
    expect(await select()).toEqual([]);
  });

  it("確認中に中止されたときはチャットを開始しない", async () => {
    const controller = new AbortController();
    reply(local);
    const pending = select(controller.signal);
    controller.abort();
    expect(await pending).toEqual([]);
    expect(request).toHaveBeenCalledOnce();
  });

  it("応答前に接続が閉じた場合、利用不可とする", async () => {
    const closed = Object.assign(new EventEmitter(), { end() { closed.emit("close"); } });
    request.mockReturnValueOnce(closed);
    expect(await fillerModelStatus("ollama")).toBe("unavailable");
  }, 500);

  it.each([2000, 4000, 10_000])("確認・選択・先読みを制限時間で打ち切る (%d ms)", async (ms) => {
    const timer = new AbortController();
    const timeout = vi.spyOn(AbortSignal, "timeout").mockReturnValueOnce(timer.signal);
    if (ms !== 2000) reply(local);
    const stalled = Object.assign(new EventEmitter(), { end() { timer.abort(); } });
    request.mockImplementationOnce(({ signal }) => {
      signal.addEventListener("abort", () => stalled.emit("error", signal.reason));
      return stalled;
    });
    if (ms === 2000) expect(await fillerModelStatus("ollama")).toBe("unavailable");
    else if (ms === 10_000) await prepareOllamaFillers();
    else expect(await select()).toEqual([]);
    expect(timeout).toHaveBeenCalledWith(ms);
    expect(timer.signal.aborted).toBe(true);
  });
});
