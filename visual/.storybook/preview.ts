import type { Preview } from "@storybook/react-vite";
import "@fontsource-variable/noto-sans/wght.css";
import "../../src/mainview/index.css";
import "./preview.css";
import { fixedTime } from "../stories/fixtures";
import { resetRpc, unexpectedRpc } from "../stories/electrobun-view";
import { useRecordingStore } from "../../src/mainview/stores/recordingStore";
import { useDictationStore } from "../../src/mainview/stores/dictationStore";
import { useMeetingStore } from "../../src/mainview/stores/meetingStore";
import { useUpdateStore } from "../../src/mainview/stores/updateStore";

const preview: Preview = {
  parameters: {
    layout: "fullscreen",
    throwPlayFunctionExceptions: true,
    a11y: { test: "error" },
    docs: { story: { inline: false } },
  },
  beforeEach() {
    document.documentElement.lang = "en";
    delete document.documentElement.dataset.visualReady;
    resetRpc();
    useRecordingStore.setState(useRecordingStore.getInitialState(), true);
    useDictationStore.setState({ ...useDictationStore.getInitialState(), enabled: false }, true);
    useMeetingStore.setState(useMeetingStore.getInitialState(), true);
    useUpdateStore.setState(useUpdateStore.getInitialState(), true);
    const realDate = Date;
    const timestamp = Date.parse(fixedTime);
    globalThis.Date = new Proxy(realDate, {
      apply: () => new realDate(timestamp).toString(),
      construct: (target, args, newTarget) => Reflect.construct(target, args.length ? args : [timestamp], newTarget),
      get: (target, name, receiver) => name === "now" ? () => timestamp : Reflect.get(target, name, receiver),
    });
    return () => { globalThis.Date = realDate; };
  },
  afterEach({ id, tags }) {
    if (unexpectedRpc.length > 0) throw new Error(unexpectedRpc.join(", "));
    if (tags.includes("visual")) document.documentElement.dataset.visualReady = id;
  },
};

export default preview;
