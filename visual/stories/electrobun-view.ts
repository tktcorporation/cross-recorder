import "./browser-sandbox";
import type { FloatingRPC } from "@shared/floating.js";
import type { CrossRecorderRPC } from "@shared/rpc-schema.js";
import type { DesktopControls, RecordingMetadata } from "@shared/types.js";
import { desktop, overlay } from "./fixtures";

type Requests = CrossRecorderRPC["bun"]["requests"] & FloatingRPC["bun"]["requests"];
type RequestFixtures = {
  [K in keyof Requests]?: (params: Requests[K]["params"]) => Promise<Requests[K]["response"]>;
};
type Messages = CrossRecorderRPC["bun"]["messages"] & FloatingRPC["bun"]["messages"];
type MessageFixtures = { [K in keyof Messages]?: (params: Messages[K]) => void };

let controls: DesktopControls = { ...desktop };
let recordings: RecordingMetadata[] = [];
export const unexpectedRpc: string[] = [];

export function resetRpc(history: RecordingMetadata[] = []) {
  controls = { ...desktop };
  recordings = structuredClone(history);
  unexpectedRpc.length = 0;
}

const requests: RequestFixtures = {
  async getPlatform() {
    return { platform: "browser-preview", nativeSystemAudioAvailable: false };
  },
  async getDesktopControls() {
    return controls;
  },
  async setCompactMode({ enabled }) {
    controls = { ...controls, compact: enabled };
    return controls;
  },
  async getRecordings() {
    return structuredClone(recordings);
  },
  async getAppVersion() {
    return { version: "0.0.0-fixture", channel: "dev" };
  },
  async copyDictationText() {
    return { success: false };
  },
  async ready() {
    return { ...overlay };
  },
};

const messages: MessageFixtures = {
  floatingState: () => {},
  action: () => {},
};

function unsupported(kind: string, method: PropertyKey) {
  const label = `${kind}.${String(method)}`;
  unexpectedRpc.push(label);
  return new Error(`No visual fixture for ${label}`);
}

// expose for renderer end-to-end checks, including calls caught by the application
Object.defineProperty(window, "__crossRecorderUnexpectedRpc", { value: unexpectedRpc });

type Schema = {
  bun: { requests: Record<string, { params: unknown; response: unknown }>; messages: object };
  webview: { messages: object };
};
type Methods<Protocol extends Schema> = {
  request: {
    [K in keyof Protocol["bun"]["requests"]]: (
      params: Protocol["bun"]["requests"][K]["params"],
    ) => Promise<Protocol["bun"]["requests"][K]["response"]>;
  };
  send: { [K in keyof Protocol["bun"]["messages"]]: (params: Protocol["bun"]["messages"][K]) => void };
};
type Options<Protocol extends Schema> = {
  handlers: {
    requests: Record<string, never>;
    messages: { [K in keyof Protocol["webview"]["messages"]]: (params: Protocol["webview"]["messages"][K]) => void };
  };
  maxRequestTime?: number;
};

export class Electroview {
  constructor(_options: { rpc: object }) {}

  static defineRPC<Protocol extends Schema>(_options: Options<Protocol>): Methods<Protocol> {
    return {
      request: new Proxy(requests, {
        get(target, name) {
          return Object.hasOwn(target, name) ? Reflect.get(target, name)
            : async () => { throw unsupported("request", name); };
        },
      }),
      send: new Proxy(messages, {
        get(target, name) {
          return Object.hasOwn(target, name) ? Reflect.get(target, name)
            : () => { throw unsupported("send", name); };
        },
      }),
    } as unknown as Methods<Protocol>;
  }
}

export default { Electroview };
