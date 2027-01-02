import type { ElectrobunConfig } from "electrobun";
import pkg from "./package.json" with { type: "json" };

const signedMacRelease = process.platform === "darwin" && process.env.CROSS_SIGN_MAC_RELEASE === "1";

export default {
  scripts: { postBuild: "scripts/macos-bundle-plist.ts" },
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
    // Generated from the SVGs in assets/icons by scripts/generate-icons.sh.
    win: {
      icon: "assets/icons/app.ico",
    },
    linux: {
      icon: "assets/icons/app.png",
    },
    mac: {
      icons: "assets/icons/AppIcon.iconset",
      // Hutch signs and staples the runnable app before generating update archives.
      bundleMode: "expanded",
      codesign: signedMacRelease,
      notarize: signedMacRelease,
      entitlements: {
        "com.apple.security.device.audio-input": true,
        // WKWebView and the bundled native code do not need third-party libraries.
        "com.apple.security.cs.disable-library-validation": false,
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
