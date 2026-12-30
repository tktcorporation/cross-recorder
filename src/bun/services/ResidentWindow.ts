import Electrobun, {
  ApplicationMenu, Tray, type ApplicationMenuItemConfig, type BrowserWindow, type MenuItemConfig,
} from "electrobun/main";
import { Effect } from "effect";
import pkg from "../../../package.json" with { type: "json" };
import { dictationLatency } from "./DictationLatency.js";
import type { FloatingWindow } from "./FloatingWindow.js";
import { installMacStatusItem, type StatusCommand, type StatusSelection, type StatusSnapshot } from "./MacStatusItem.js";
import { createAppRestart } from "./RunningApp.js";

const transcribeFile = "transcribe-audio-file";
const open = { label: "Open Cross Recorder", action: "open-recorder" };
const quit = { label: "Quit Cross Recorder", action: "quit-recorder" };
const quitCompletely = { ...quit, label: "Quit Cross Recorder Completely" };

export function recorderMenu() {
  const submenu: ApplicationMenuItemConfig[] = [
    open,
    { label: "Close Window", action: "close-recorder", accelerator: "CommandOrControl+W" },
    { type: "separator" },
  ];
  const accelerator = "CommandOrControl+Q";
  if (process.platform === "darwin") {
    submenu.push({ label: "Keep Running in Background", action: "close-recorder", accelerator }, quitCompletely);
  } else {
    submenu.push({ ...quit, accelerator });
  }
  return { label: "Cross Recorder", submenu };
}

export function fileMenu() {
  if (process.platform !== "darwin") return [];
  return [{ label: "File", submenu: [{ label: "Transcribe Audio File…", action: transcribeFile }] }];
}

// A Linux indicator may be registered even on a desktop with no status area
// (notably GNOME without an extension). Retain a taskbar entry in that case.
function canHide(tray: Tray | undefined): boolean {
  if (process.platform === "darwin") return true; // Dock reopen
  if (!tray?.visible) return false;
  if (process.platform !== "linux") return true;
  const host = Effect.runSyncExit(Effect.sync(() => Bun.spawnSync([
    "/usr/bin/dbus-send", "--session", "--print-reply", "--reply-timeout=250",
    "--dest=org.kde.StatusNotifierWatcher", "/StatusNotifierWatcher",
    "org.freedesktop.DBus.Properties.Get", "string:org.kde.StatusNotifierWatcher",
    "string:IsStatusNotifierHostRegistered",
  ], { timeout: 400 })));
  return host._tag === "Success" && host.value.success &&
    /boolean\s+true/.test(host.value.stdout.toString());
}

export function installResidentWindow(
  owner: Pick<BrowserWindow, "on">,
  floating: Pick<FloatingWindow, "background" | "reopen">,
  disposeControls: () => void,
  commands: {
    openFileTranscription: () => void;
    showHistory: () => void;
    pasteFromMenu: (pid: number) => void;
    residentStatus: (inspectId?: number) => Pick<StatusSnapshot, "status" | "mode" | "canPaste" | "canQuit" | "inputs">;
    chooseResidentInput: (selection: StatusSelection) => Promise<void>;
    canQuitNatively: () => boolean;
    quitWhenIdle: () => boolean;
  },
) {
  let disposed = false;
  let tray: Tray | undefined;
  const restart = process.platform === "darwin" ? createAppRestart(commands.quitWhenIdle) : undefined;

  function background() {
    if (!disposed) floating.background(canHide(tray));
  }

  function reopen() {
    if (!disposed) floating.reopen();
  }

  function command(message: StatusCommand) {
    if (disposed) return;
    switch (message.action) {
      case "open-recorder": return reopen();
      case "open-history":
        floating.reopen("current");
        return commands.showHistory();
      case "select-microphone":
      case "select-language":
        void commands.chooseResidentInput(message).catch(() => console.warn("Could not change the menu selection."));
        return;
      case "paste-last":
        if (commands.residentStatus().canPaste) commands.pasteFromMenu(message.pid);
        return;
      case "reset-timings":
        if (commands.residentStatus().status === "ready" && dictationLatency.summary()) dictationLatency.clear();
        return;
      case "restart-recorder":
        if (commands.residentStatus().canQuit) restart?.restart();
        return;
      case "quit-recorder":
        if (commands.residentStatus().canQuit) commands.quitWhenIdle();
        return;
    }
  }

  function handleCommand(event: unknown) {
    if (disposed) return;
    const action = (event as { data?: { action?: unknown } } | null)?.data?.action;
    if (action === "open-recorder") reopen();
    if (action === "quit-recorder") commands.quitWhenIdle();
    if (process.platform === "darwin" && (action === "open-history" || action === "restart-recorder")) {
      command({ action });
    }
    if (action === transcribeFile && process.platform === "darwin") {
      floating.reopen("current");
      commands.openFileTranscription();
    }
    if (action === "close-recorder") background();
  }

  function removeTray() {
    tray?.remove();
    tray = undefined;
  }

  function dispose() {
    if (disposed) return;
    disposed = true;
    const cleanup = Effect.runSyncExit(Effect.sync(disposeControls).pipe(
      Effect.ensuring(Effect.sync(() => restart?.dispose())),
      Effect.ensuring(Effect.sync(() => stopStatusItem?.())),
      Effect.ensuring(Effect.sync(removeTray)),
    ));
    if (cleanup._tag === "Failure") console.error("Resident cleanup failed");
  }

  // Electrobun decides synchronously whether to destroy the native WebView.
  // The later "close" event means destruction has already happened.
  owner.on("will-close", (event) => {
    if (disposed) return;
    (event as { response: { allow: boolean } }).response = { allow: false };
    background();
  });
  owner.on("close", dispose);
  Electrobun.events.on("before-quit", (event) => {
    if (disposed) return;
    // Native quit approval also runs for update restarts, bypassing the menu.
    if (!commands.canQuitNatively()) {
      (event as { response: { allow: boolean } }).response = { allow: false };
      floating.reopen("current");
      return;
    }
    dispose();
  });
  Electrobun.events.on("reopen", reopen);
  ApplicationMenu.on("application-menu-clicked", handleCommand);

  function installTray() {
    if (disposed || tray) return;
    const setup = Effect.runSyncExit(Effect.sync(() => {
      tray = new Tray({
        image: process.platform === "win32" ? "views://tray.ico" : "views://tray.png",
        template: false, width: 18, height: 18,
      });
      if (!tray.visible) return;
      const mac = process.platform === "darwin";
      const menu: MenuItemConfig[] = [{ type: "normal", ...open }];
      if (mac) menu.push({ type: "normal", label: "Show History", action: "open-history" });
      menu.push({ type: "separator" });
      if (restart) menu.push({ type: "normal", label: "Restart", action: "restart-recorder" });
      // Electrobun can't identify the foreground app, so it can't offer Paste Last.
      menu.push({ type: "normal", ...(mac ? quitCompletely : quit) });
      tray.setMenu(menu);
      tray.on("tray-clicked", handleCommand);
    }));
    if (setup._tag === "Failure") {
      console.error("Tray unavailable", setup.cause);
      removeTray();
    }
  }

  const stopStatusItem = process.platform === "darwin" ? installMacStatusItem({
    inspect: (request) => {
      const { status, mode, canPaste, canQuit, inputs } =
        commands.residentStatus(request.action === "inspect" ? request.id : undefined);
      const timing = request.action === "info" && request.option ? dictationLatency.summary() : undefined;
      return {
        id: request.id, status, mode, canPaste, canQuit, canRestart: canQuit && Boolean(restart?.available),
        version: pkg.version, ...(inputs && { inputs }), ...(timing && { timing }),
      };
    },
    command,
    unavailable: installTray,
  }) : undefined;
  if (!stopStatusItem) installTray();
}
