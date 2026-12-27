import Electrobun, { ApplicationMenu, Tray, type BrowserWindow } from "electrobun/main";
import { Effect } from "effect";
import type { FloatingWindow } from "./FloatingWindow.js";

const transcribeFile = "transcribe-audio-file";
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
  commands: { openFileTranscription: () => void; fileBusy: () => boolean; requestQuit: () => void },
) {
  let disposed = false;
  let tray: Tray | undefined;

  function background() {
    if (!disposed) floating.background(canHide(tray));
  }

  function reopen() {
    if (!disposed) floating.reopen();
  }

  function handleCommand(event: unknown) {
    if (disposed) return;
    const { action } = (event as { data: { action: string } }).data;
    if (action === "open-recorder") reopen();
    if (action === transcribeFile && process.platform === "darwin") {
      floating.reopen("current");
      commands.openFileTranscription();
    }
    if (action === "close-recorder") background();
    if (action === "quit-recorder") commands.requestQuit();
  }

  function dispose() {
    if (disposed) return;
    disposed = true;
    const cleanup = Effect.runSyncExit(Effect.sync(disposeControls).pipe(
      Effect.ensuring(Effect.sync(() => tray?.remove())),
    ));
    if (cleanup._tag === "Failure") console.error("Resident cleanup failed", cleanup.cause);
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
    if (commands.fileBusy()) {
      (event as { response: { allow: boolean } }).response = { allow: false };
      floating.reopen("current");
      return;
    }
    dispose();
  });
  Electrobun.events.on("reopen", reopen);
  ApplicationMenu.on("application-menu-clicked", handleCommand);

  const setup = Effect.runSyncExit(Effect.sync(() => {
    tray = new Tray({
      image: process.platform === "win32" ? "views://tray.ico" : "views://tray.png",
      template: false, width: 18, height: 18,
    });
    if (!tray.visible) return;
    tray.setMenu([
      { type: "normal", label: "Open Cross Recorder", action: "open-recorder" },
      { type: "separator" },
      { type: "normal", label: "Quit Cross Recorder", action: "quit-recorder" },
    ]);
    tray.on("tray-clicked", handleCommand);
  }));
  if (setup._tag === "Failure") {
    console.error("Tray unavailable", setup.cause);
    tray?.remove();
    tray = undefined;
  }
}
