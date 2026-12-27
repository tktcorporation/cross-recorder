import { ApplicationMenu, BrowserWindow, GlobalShortcut } from "electrobun/main";
import {
  canPromoteMeeting, desktopControls, disposeDictation, disposeNativeTracks, fileTranscription, loadDictationSettings,
  onPasteLastShortcut, onRecordingShortcut, openFileTranscription, requestQuit, rpc, setFloatingPublisher,
} from "./rpc.js";
import { FloatingWindow } from "./services/FloatingWindow.js";
import { fileMenu, installResidentWindow } from "./services/ResidentWindow.js";
import * as UpdateService from "./services/UpdateService.js";

ApplicationMenu.setApplicationMenu([
  {
    label: "Cross Recorder",
    submenu: [
      { label: "Open Cross Recorder", action: "open-recorder" },
      { label: "Close Window", action: "close-recorder", accelerator: "CommandOrControl+W" },
      { type: "separator" },
      {
        label: "Quit Cross Recorder",
        action: "quit-recorder",
        accelerator: "CommandOrControl+Q",
      },
    ],
  },
  ...fileMenu(),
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

const floating = new FloatingWindow(mainWindow, () => rpc.send.showRecorder({}));
setFloatingPublisher(floating);
loadDictationSettings();
desktopControls.attach(floating, GlobalShortcut, () => {
  floating.watchShortcut();
  onRecordingShortcut();
}, () => {
  if (canPromoteMeeting()) rpc.send.promoteMeeting({});
}, process.platform === "darwin" ? onPasteLastShortcut : undefined);
function disposeControls() {
  fileTranscription.dispose();
  disposeDictation();
  disposeNativeTracks();
  desktopControls.dispose();
}
installResidentWindow(mainWindow, floating, disposeControls, {
  openFileTranscription, fileBusy: () => fileTranscription.isBusy(), requestQuit,
});

UpdateService.init((payload) => {
  rpc.send.updateStatus(payload);
});
