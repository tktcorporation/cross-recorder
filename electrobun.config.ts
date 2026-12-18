import type { ElectrobunConfig } from "electrobun";
import pkg from "./package.json" with { type: "json" };

export default {
  app: {
    name: "Cross Recorder",
    identifier: "dev.crossrecorder.app",
    version: pkg.version,
  },
  release: {
    baseUrl:
      "https://github.com/tktcorporation/cross-recorder/releases/latest/download",
  },
  runtime: {
    exitOnLastWindowClosed: true,
  },
  build: {
    mainProcess: "bun",
    mac: {
      entitlements: {
        "com.apple.security.device.audio-input": "Cross Recorder uses the microphone to record audio and take dictation.",
        "com.apple.security.personal-information.speech-recognition": "Cross Recorder transcribes recordings and dictation with Apple Speech.",
      },
    },
    bun: {
      entrypoint: "src/bun/index.ts",
    },
    copy: {
      "src/bun/services/tray.png": "views/tray.png",
      "src/bun/services/tray.ico": "views/tray.ico",
      "dist/index.html": "views/mainview/index.html",
      "dist/floating.html": "views/mainview/floating.html",
      "dist/assets": "views/mainview/assets",
      "build/native": "native",
    },
    watchIgnore: ["dist/**"],
    // CEF を削除しシステム WebView を使用:
    // macOS → WKWebView, Windows → WebView2, Linux → WebKitGTK
    // システム音声キャプチャはネイティブ実装で対応（ブラウザ API 不要）
  },
} satisfies ElectrobunConfig;
