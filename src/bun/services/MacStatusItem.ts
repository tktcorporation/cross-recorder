import { spawn } from "node:child_process";
import { basename, resolve } from "node:path";
import { Effect, Schema } from "effect";

export type StatusSnapshot = {
  id: number;
  status: "ready" | "starting" | "recording" | "saving" | "transcribing" | "exporting" | "busy";
  mode: "dictation" | "meeting" | "recorder";
  canPaste: boolean;
  canQuit: boolean;
  canRestart: boolean;
  version: string;
};

const positiveInt32 = Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 2 ** 31 - 1 }));
const command = Schema.Union([
  Schema.Struct({ action: Schema.Literals(["open-recorder", "open-history", "quit-recorder", "restart-recorder"]) }),
  Schema.Struct({ action: Schema.Literal("paste-last"), pid: positiveInt32 }),
]);
export type StatusCommand = typeof command.Type;

const decode = Schema.decodeUnknownOption(Schema.fromJsonString(Schema.Union([
  Schema.Struct({ action: Schema.Literal("ready") }),
  Schema.Struct({ action: Schema.Literal("inspect"), id: positiveInt32 }),
  command,
])), { onExcessProperty: "error" });

const dir = import.meta.dir ?? import.meta.dirname;
const helper = resolve(dir, basename(dir) === "services" ? "../../../build/native" : "../native", "status-item");

export function installMacStatusItem(menu: {
  inspect: (id: number) => StatusSnapshot;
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
  let pending: StatusSnapshot | undefined;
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
    if (message.action === "inspect") {
      if (message.id <= lastId) return;
      lastId = message.id;
      pending = menu.inspect(lastId);
      if (!child.stdin.write(JSON.stringify(pending) + "\n")) fail();
      return;
    }
    // Each click can select at most one action. The host also checks
    // availability again when the user makes their selection.
    if (!pending) return;
    const offered = pending;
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
