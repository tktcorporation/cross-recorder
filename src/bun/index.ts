import Electrobun, { ApplicationMenu, BrowserWindow, GlobalShortcut } from "electrobun/main";
import { canPromoteMeeting, desktopControls, disposeDictation, onRecordingShortcut, rpc, setFloatingPublisher } from "./rpc.js";
import { FloatingWindow } from "./services/FloatingWindow.js";
import * as UpdateService from "./services/UpdateService.js";

ApplicationMenu.setApplicationMenu([
  {
    label: "Cross Recorder",
    submenu: [
      {
        label: "Quit Cross Recorder",
        role: "quit",
        accelerator: "CommandOrControl+Q",
      },
    ],
  },
  {
    label: "Edit",
    submenu: [
      { role: "undo", accelerator: "CommandOrControl+Z" },
      { role: "redo", accelerator: "CommandOrControl+Shift+Z" },
      { type: "separator" },
      { role: "cut", accelerator: "CommandOrControl+X" },
      { role: "copy", accelerator: "CommandOrControl+C" },
      { role: "paste", accelerator: "CommandOrControl+V" },
      { role: "selectAll", accelerator: "CommandOrControl+A" },
    ],
  },
]);

const mainWindow = new BrowserWindow({
  title: "Cross Recorder",
  url: "views://mainview/index.html",
  frame: {
    x: 0,
    y: 0,
    width: 900,
    height: 700,
  },
  rpc,
});

const floating = new FloatingWindow(mainWindow, (action, revision) => rpc.send.floatingAction({ action, revision }));
setFloatingPublisher((state) => floating.publish(state));
desktopControls.attach(floating, GlobalShortcut, onRecordingShortcut, () => {
  if (canPromoteMeeting()) rpc.send.promoteMeeting({});
});
function disposeControls() {
  disposeDictation();
  desktopControls.dispose();
}
mainWindow.on("close", disposeControls);
Electrobun.events.on("before-quit", disposeControls);

UpdateService.init((payload) => {
  rpc.send.updateStatus(payload);
});
