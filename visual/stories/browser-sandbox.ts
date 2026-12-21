// Even an interactive preview must stay away from real devices and the system clipboard.
const deny = async () => { throw new Error("Unavailable in the visual preview"); };

Object.defineProperty(navigator, "mediaDevices", {
  value: Object.assign(new EventTarget(), {
    enumerateDevices: async () => [],
    getUserMedia: deny,
    getDisplayMedia: deny,
  }),
});
Object.defineProperty(navigator, "clipboard", {
  value: { read: deny, readText: deny, write: deny, writeText: deny },
});
