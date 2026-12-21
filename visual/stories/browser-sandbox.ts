// Even an interactive preview must stay away from real devices and the system clipboard.
const deny = async () => { throw new Error("Unavailable in the visual preview"); };

Object.defineProperty(navigator, "mediaDevices", {
  value: Object.assign(new EventTarget(), {
    enumerateDevices: async () => [],
    getUserMedia: deny,
    getDisplayMedia: deny,
  }),
});
// Testing Library temporarily installs its own in-memory clipboard for userEvent.
Object.defineProperty(navigator, "clipboard", {
  configurable: true,
  value: { read: deny, readText: deny, write: deny, writeText: deny },
});

const preferences = new Map<string, string>();
Object.defineProperty(window, "localStorage", {
  configurable: true,
  value: {
    getItem: (key: string) => preferences.get(key) ?? null,
    setItem: (key: string, value: string) => { preferences.set(key, value); },
    removeItem: (key: string) => { preferences.delete(key); },
  },
});
