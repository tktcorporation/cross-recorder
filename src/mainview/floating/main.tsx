import { createRoot } from "react-dom/client";
import { Electroview } from "electrobun/view";
import type { FloatingRPC, FloatingState } from "@shared/floating.js";
import { FloatingBar } from "./FloatingBar.js";

// This document deliberately has no access to the main recording RPC or stores.
const container = document.getElementById("root");
if (!container) throw new Error("Missing floating recorder container");
const root = createRoot(container);
let receivedUpdate = false;
const rpc = Electroview.defineRPC<FloatingRPC>({
  handlers: {
    requests: {},
    messages: {
      state: (state) => {
        receivedUpdate = true;
        render(state);
      },
    },
  },
});
new Electroview({ rpc });

function render(state: FloatingState) {
  root.render(<FloatingBar state={state} onAction={(action) => rpc.send.action({ action, revision: state.revision })} />);
}

void rpc.request.ready({}).then((state) => {
  if (!receivedUpdate) render(state);
}).catch(() => rpc.send.action({ action: "expand" }));
