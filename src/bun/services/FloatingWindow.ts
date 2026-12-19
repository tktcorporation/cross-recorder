import { BrowserView, BrowserWindow, Screen } from "electrobun/main";
import { Effect } from "effect";
import type { FloatingAction, FloatingRPC, FloatingState } from "../../shared/floating.js";

type Owner = Pick<BrowserWindow, "hide" | "show" | "showInactive" | "minimize" | "isMinimized" | "unminimize"> & {
  readonly webview?: { executeJavascript: (js: string) => void };
};
type Panel = {
  window: BrowserWindow;
  ready: boolean;
  visible: boolean;
  timeout: ReturnType<typeof setTimeout>;
  send: (state: FloatingState) => void;
};

function initialFrame() {
  const width = 312;
  const height = 68;
  const area = Screen.getPrimaryDisplay().workArea;
  if (area.width < width || area.height < height) return { width, height };
  return {
    width, height,
    x: Math.round(area.x + (area.width - width) / 2),
    y: Math.round(area.y + Math.max(0, area.height - height - 36)),
  };
}

// Only the original webview owns capture. This panel can disappear or reload
// without losing either the audio streams or the current meeting.
export class FloatingWindow {
  private panel?: Panel;
  private mode: "auto" | "pinned" | "suppressed" | "disposed" = "auto";
  private ownerHidden = false;
  private shortcutTimer?: ReturnType<typeof setTimeout>;
  private state: FloatingState = {
    revision: 0, phase: "idle", mode: "recorder", elapsedMs: 0, level: 0,
    canStart: false, noteCount: 0, mic: false, system: false,
  };

  constructor(
    private readonly owner: Owner,
    private readonly dispatch: (action: FloatingAction, revision?: number) => void,
  ) {
    this.run(() => this.create());
  }

  get pinned() {
    return this.mode === "pinned";
  }

  private create() {
    const rpc = BrowserView.defineRPC<FloatingRPC>({
      handlers: {
        requests: {
          ready: () => {
            if (this.panel === panel) {
              clearTimeout(panel.timeout);
              panel.ready = true;
              this.run(() => this.syncVisibility());
            }
            return this.state;
          },
        },
        messages: {
          action: ({ action, revision }) => {
            if (this.panel !== panel || !panel.visible) return;
            // Validate before restoring the main window: a delayed click must
            // never steal focus from a new dictation target.
            if (revision !== this.state.revision && !(action === "expand" && revision === undefined)) return;
            this.run(() => {
              if (action === "expand" || action === "minutes") this.expand();
              this.dispatch(action, revision);
            });
          },
        },
      },
    });
    const window = new BrowserWindow({
      title: "Cross Recorder", url: "views://mainview/floating.html",
      frame: initialFrame(), titleBarStyle: "hidden", transparent: true,
      styleMask: { Resizable: false, Miniaturizable: false, NonactivatingPanel: true },
      hidden: true, activate: false, rpc,
    });
    const panel: Panel = {
      window, ready: false, visible: false,
      timeout: setTimeout(() => {
        if (this.panel === panel) this.recover("Floating controls did not load.");
      }, 5000),
      send: (state) => {
        void Promise.resolve(rpc.send.state(state)).catch((error) => {
          if (this.panel === panel) this.recover(error);
        });
      },
    };
    this.panel = panel;
    window.on("close", () => {
      if (this.panel !== panel) return;
      this.panel = undefined;
      clearTimeout(panel.timeout);
      if (panel.visible || this.pinned) this.recover();
    });
    // Set the level once at creation. Reapplying it during dictation can
    // activate the window on GTK and Windows, stealing the insertion target.
    window.setAlwaysOnTop(true);
    if (process.platform === "linux") window.hide();
    if (process.platform === "darwin") window.setVisibleOnAllWorkspaces(true);
  }

  watchShortcut() {
    if (this.mode === "disposed") return;
    // Electrobun normally delivers RPC over a socket. A native evaluation wakes
    // a suspended WKWebView without activating it or sending a second toggle.
    // The macOS helper can open the microphone while the owner stays hidden.
    if (process.platform === "darwin") {
      const wake = Effect.runSyncExit(Effect.sync(() => this.owner.webview?.executeJavascript("void 0")));
      if (wake._tag === "Failure") console.error("[FloatingWindow] WebView wake failed", wake.cause);
      return;
    }
    // A browser microphone prompt may need a visible owner on other platforms.
    if (!this.ownerHidden || this.pinned || this.shortcutTimer) return;
    // These phases ignore toggle requests, so no renderer response is due.
    if (this.state.phase === "transcribing" || this.state.phase === "saving") return;
    this.shortcutTimer = setTimeout(() => {
      this.shortcutTimer = undefined;
      if (this.ownerHidden && !this.pinned && this.mode !== "disposed") {
        this.run(() => this.revealInactive());
      }
    }, 5000);
  }

  private clearShortcutTimer() {
    clearTimeout(this.shortcutTimer);
    this.shortcutTimer = undefined;
  }

  private revealInactive() {
    this.owner.showInactive();
    this.ownerHidden = false;
  }

  publish(state: FloatingState) {
    if (this.mode === "disposed") return;
    // Starting again can replace a saved/error notice before its idle timeout.
    const newCapture = (state.phase === "starting" || state.phase === "recording") &&
      this.state.phase !== "starting" && this.state.phase !== "recording";
    const changed = state.revision !== this.state.revision || state.phase !== this.state.phase;
    if (this.mode === "suppressed" && (state.phase === "idle" || (state.phase === "error" && changed) || newCapture)) {
      this.mode = "auto";
    }
    if (state.phase !== "starting" && state.phase !== "idle" && (state.phase === "recording" || changed)) {
      this.clearShortcutTimer();
    }
    this.state = state;
    if (!this.pinned && (this.mode === "suppressed" || state.phase === "idle") && !this.panel?.visible) return;
    this.run(() => {
      if (!this.panel) this.create();
      if (this.panel?.ready) this.panel.send(state);
      this.syncVisibility();
    });
  }

  setPinned(enabled: boolean) {
    if (this.mode === "disposed" || this.pinned === enabled) return;
    this.run(() => {
      if (!enabled) return this.expand();
      // A user can restore a minimized owner via the taskbar without
      // triggering an application reopen event. Pinning from its controls
      // must still wait for a visible panel and then hide the owner.
      this.clearShortcutTimer();
      this.ownerHidden = false;
      this.mode = "pinned";
      if (!this.panel) this.create();
      if (this.panel?.ready) this.panel.send(this.state);
      this.syncVisibility();
    });
  }

  // Closing the main window also re-enables the bar if it was suppressed by
  // expanding this same capture. Keep visibility changes non-activating.
  background(hide: boolean) {
    if (this.mode === "disposed" || this.pinned) return;
    this.run(() => {
      this.mode = "auto";
      if (!this.panel && this.state.phase !== "idle") this.create();
      this.syncVisibility();
      if (hide) this.owner.hide();
      else this.owner.minimize();
      this.ownerHidden = true;
      if (this.state.phase === "starting") this.watchShortcut();
    });
  }

  reopen() {
    if (this.mode === "disposed") return;
    this.run(() => {
      this.expand();
      this.dispatch("expand");
    });
  }

  private syncVisibility() {
    const panel = this.panel;
    if (!panel?.ready) return;
    const show = this.pinned || (this.mode === "auto" && this.state.phase !== "idle");
    if (show && !panel.visible) panel.window.showInactive();
    if (!show && panel.visible) panel.window.hide();
    panel.visible = show;
    // Never leave the user without controls during startup or failed navigation.
    if (this.pinned && !this.ownerHidden) {
      if (!panel.window.isVisible()) {
        this.recover("The operating system did not show the floating controls.");
        return;
      }
      this.owner.hide();
      this.ownerHidden = true;
    }
  }

  private expand() {
    this.clearShortcutTimer();
    this.mode = this.state.phase === "idle" ? "auto" : "suppressed";
    if (this.owner.isMinimized()) this.owner.unminimize();
    this.owner.show();
    this.ownerHidden = false;
    this.syncVisibility();
  }

  private run(operation: () => void) {
    const result = Effect.runSyncExit(Effect.sync(operation));
    if (result._tag === "Failure") this.recover(result.cause);
  }

  private recover(cause?: unknown) {
    if (cause) console.error("[FloatingWindow] Controls unavailable", cause);
    const resident = this.ownerHidden && !this.pinned;
    const restore = this.ownerHidden || this.pinned || !cause;
    this.detach();
    if (this.mode === "disposed") return;
    this.mode = "suppressed";
    if (!restore) return;
    const result = Effect.runSyncExit(Effect.sync(() => {
      if (resident) return this.revealInactive();
      this.expand();
      this.dispatch("expand");
    }));
    if (result._tag === "Failure") console.error("[FloatingWindow] Restore failed", result.cause);
  }

  private detach() {
    const panel = this.panel;
    this.panel = undefined;
    if (!panel) return;
    clearTimeout(panel.timeout);
    const closed = Effect.runSyncExit(Effect.sync(() => panel.window.close()));
    if (closed._tag === "Failure") console.error("[FloatingWindow] Close failed", closed.cause);
  }

  dispose() {
    this.clearShortcutTimer();
    this.mode = "disposed";
    this.detach();
  }
}
