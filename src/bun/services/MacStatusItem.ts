import { spawn } from "node:child_process";
import { basename, resolve } from "node:path";
import { Effect, Schema } from "effect";
import type { DictationTiming } from "./DictationLatency.js";

type Choices = { labels: readonly string[]; selected: number };
export type StatusSnapshot = {
  id: number;
  status: "ready" | "starting" | "recording" | "saving" | "transcribing" | "exporting" | "busy";
  mode: "dictation" | "meeting" | "recorder";
  canPaste: boolean;
  canQuit: boolean;
  canRestart: boolean;
  version: string;
  inputs?: { profile: "voice" | "meeting"; microphones: Choices; languages: Choices };
  timing?: DictationTiming;
};

const positiveInt32 = Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 2 ** 31 - 1 }));
const inspection = Schema.Union([
  Schema.Struct({ action: Schema.Literal("inspect"), id: positiveInt32 }),
  Schema.Struct({ action: Schema.Literal("info"), id: positiveInt32, option: Schema.optionalKey(Schema.Literal(true)) }),
]);
const selection = Schema.Struct({
  action: Schema.Literals(["select-microphone", "select-language"]),
  id: positiveInt32,
  index: Schema.Int.check(Schema.isBetween({ minimum: 0, maximum: 31 })),
});
export type StatusSelection = typeof selection.Type;

const command = Schema.Union([
  selection,
  Schema.Struct({ action: Schema.Literal("reset-timings"), id: positiveInt32 }),
  Schema.Struct({ action: Schema.Literals(["open-recorder", "open-history", "quit-recorder", "restart-recorder"]) }),
  Schema.Struct({ action: Schema.Literal("paste-last"), pid: positiveInt32 }),
]);
export type StatusCommand = typeof command.Type;

const decode = Schema.decodeUnknownOption(Schema.fromJsonString(Schema.Union([
  Schema.Struct({ action: Schema.Literal("ready") }),
  inspection,
  command,
])), { onExcessProperty: "error" });

const dir = import.meta.dir ?? import.meta.dirname;
const helper = resolve(dir, basename(dir) === "services" ? "../../../build/native" : "../native", "status-item");

export function installMacStatusItem(menu: {
  inspect: (request: typeof inspection.Type) => StatusSnapshot;
  command: (message: StatusCommand) => void;
  unavailable: () => void;
}): () => void {
  const launch = Effect.runSyncExit(Effect.sync(() =>
    spawn(helper, ["--status-menu"], { stdio: ["pipe", "pipe", "ignore"] }),
  ));
  if (launch._tag === "Failure") {
    menu.unavailable();
    return () => {};
  }
  const child = launch.value;
  let state: "starting" | "ready" | "closed" = "starting";
  let lastId = 0;
  let pending: { offered: StatusSnapshot; option: boolean } | undefined;
  const timeout = setTimeout(fail, 4000);

  function stop() {
    if (state === "closed") return;
    state = "closed";
    clearTimeout(timeout);
    child.kill();
  }

  function fail() {
    if (state === "closed") return;
    stop();
    menu.unavailable();
  }

  function receive(line: string) {
    const parsed = decode(line);
    if (parsed._tag === "None") return;
    const message = parsed.value;
    // The wire format contains only flat, colon-free scalars. JSON.parse
    // alone silently picks the last value for duplicate keys.
    if (line.split(":").length !== Object.keys(message).length + 1) return;
    if (message.action === "ready") {
      clearTimeout(timeout);
      state = "ready";
      return;
    }
    if (state !== "ready") return;
    if (message.action === "inspect" || message.action === "info") {
      if (message.id <= lastId) return;
      lastId = message.id;
      const offered = menu.inspect(message);
      pending = { offered, option: message.action === "info" && message.option === true };
      if (!child.stdin.write(JSON.stringify(offered) + "\n")) fail();
      return;
    }
    // Each click can select at most one action. The host also checks
    // availability again when the user makes their selection.
    if (!pending) return;
    const { offered, option } = pending;
    if (message.action === "reset-timings" &&
      (!option || message.id !== offered.id || offered.status !== "ready" || !offered.timing)) return;
    if (message.action === "select-microphone" || message.action === "select-language") {
      const list = message.action === "select-microphone" ? offered.inputs?.microphones : offered.inputs?.languages;
      if (message.id !== offered.id || offered.status !== "ready" || !list || message.index >= list.labels.length) return;
    }
    pending = undefined;
    if (message.action === "paste-last" && !offered.canPaste) return;
    if (message.action === "restart-recorder" && !offered.canRestart) return;
    if (message.action === "quit-recorder" && !offered.canQuit) return;
    menu.command(message);
  }

  child.on("error", fail);
  child.once("exit", fail);
  child.stdin.on("error", fail);
  child.stdout.on("error", fail);
  child.stdout.once("end", fail);
  let partial = "";
  child.stdout.setEncoding("utf8");
  child.stdout.on("data", (chunk: string) => {
    const lines = (partial + chunk).split("\n");
    partial = lines.pop() ?? "";
    if (Buffer.byteLength(partial) > 512) return fail();
    for (const line of lines) {
      if (state === "closed") return;
      if (Buffer.byteLength(line) > 512) return fail();
      const result = Effect.runSyncExit(Effect.sync(() => receive(line)));
      if (result._tag === "Failure") return fail();
    }
  });
  return stop;
}
