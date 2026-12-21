import { BrowserView, BrowserWindow, Screen } from "electrobun/main";
import { Effect } from "effect";
import { shouldShowFloatingBar, type FloatingRPC, type FloatingState } from "../../shared/floating.js";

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
  // Leave room for the pill's shadow without moving its visible bottom edge.
  const inset = 10;
  const width = 156 + 2 * inset;
  const height = 34 + 2 * inset;
  const bottomGap = 41 - inset;
  const area = Screen.getPrimaryDisplay().workArea;
  if (area.width < width || area.height < height) return { width, height };
  return {
    width, height,
    x: Math.round(area.x + (area.width - width) / 2),
    y: Math.round(area.y + Math.max(0, area.height - height - bottomGap)),
  };
}

// Only the original webview owns capture. This panel can disappear or reload
// without losing either the audio streams or the current meeting.
export class FloatingWindow {
  private panel?: Panel;
  private mode: "auto" | "suppressed" | "disposed" = "auto";
  private ownerHidden = false;
  private shortcutTimer?: ReturnType<typeof setTimeout>;
  private state: FloatingState = {
    revision: 0, phase: "idle", mode: "recorder", elapsedMs: 0, level: 0,
    mic: false, system: false,
  };

  constructor(
    private readonly owner: Owner,
    private readonly showRecorder: () => void,
  ) {
    this.run(() => this.create());
  }

  private shouldShow(): boolean {
    return this.mode === "auto" && shouldShowFloatingBar(this.state);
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
        messages: {},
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
        if (this.panel === panel) this.recover("Floating bar did not load.");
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
      if (panel.visible) this.recover();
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
    if (!this.ownerHidden || this.shortcutTimer) return;
    // These phases ignore toggle requests, so no renderer response is due.
    if (this.state.phase === "transcribing" || this.state.phase === "saving") return;
    this.shortcutTimer = setTimeout(() => {
      this.shortcutTimer = undefined;
      if (this.ownerHidden && this.mode !== "disposed") {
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
    this.run(() => this.updatePanel());
  }

  private updatePanel() {
    if (!this.shouldShow() && !this.panel?.visible) return;
    if (!this.panel) this.create();
    if (this.panel?.ready) this.panel.send(this.state);
    this.syncVisibility();
  }

  // Closing the owner re-enables the bar for the current capture.
  background(hide: boolean) {
    if (this.mode === "disposed") return;
    this.run(() => {
      this.mode = "auto";
      this.updatePanel();
      if (hide) this.owner.hide();
      else this.owner.minimize();
      this.ownerHidden = true;
      if (this.state.phase === "starting") this.watchShortcut();
    });
  }

  reopen() {
    if (this.mode === "disposed") return;
    this.run(() => {
      this.clearShortcutTimer();
      this.mode = this.state.phase === "idle" ? "auto" : "suppressed";
      if (this.owner.isMinimized()) this.owner.unminimize();
      this.owner.show();
      this.ownerHidden = false;
      this.showRecorder();
      this.syncVisibility();
    });
  }

  private syncVisibility() {
    const panel = this.panel;
    if (!panel?.ready) return;
    const show = this.shouldShow();
    if (show && !panel.visible) panel.window.showInactive();
    if (!show && panel.visible) panel.window.hide();
    panel.visible = show;
  }

  private run(operation: () => void) {
    const result = Effect.runSyncExit(Effect.sync(operation));
    if (result._tag === "Failure") this.recover(result.cause);
  }

  private recover(cause?: unknown) {
    if (cause) console.error("[FloatingWindow] Bar unavailable", cause);
    this.detach();
    if (this.mode === "disposed") return;
    this.mode = "suppressed";
    if (!this.ownerHidden) return;
    const result = Effect.runSyncExit(Effect.sync(() => this.revealInactive()));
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
