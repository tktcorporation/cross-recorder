export const DEFAULT_HOLD = "Fn";
export const DEFAULT_HANDS_FREE = "Fn+Space";
export const DEFAULT_RECORDING = "CommandOrControl+Shift+R";
export const DEFAULT_MEETING = "CommandOrControl+Alt+Shift+M";
export const DEFAULT_PASTE_LAST = "CommandOrControl+Alt+Shift+P";

export type ShortcutTarget = "recording" | "meeting" | "pasteLast";

// Any global binding for Cmd+V would intercept the paste helper's keystroke.
export function isReservedPasteShortcut(normalized: string, mac: boolean): boolean {
  return mac && normalized === "CommandOrControl+V";
}

// The macOS helper waits for modifier release before sending Cmd+V.
// A bare function key can keep repeating while the helper pastes.
export function isPasteLastShortcutAllowed(normalized: string): boolean {
  return normalized.includes("+") && !isReservedPasteShortcut(normalized, true);
}

// Electrobun's accelerator_parser.h defines the modifier names. The macOS
// global_shortcuts.h table supports F1–F20, Windows and X11 support F1–F24.
const modifiers = ["CommandOrControl", "Control", "Alt", "Shift"] as const;
type Modifier = (typeof modifiers)[number];
const aliases = new Map<string, Modifier>([
  ["commandorcontrol", "CommandOrControl"], ["cmdorctrl", "CommandOrControl"],
  ["command", "CommandOrControl"], ["cmd", "CommandOrControl"],
  ["control", "Control"], ["ctrl", "Control"],
  ["alt", "Alt"], ["option", "Alt"], ["shift", "Shift"],
]);

/** Only a function key can be bound without a non-Shift modifier. */
export function normalizeShortcut(input: string, mac = true): string | null {
  const parts = input.split("+").map((part) => part.trim().toLowerCase());
  const key = parts.pop();
  if (!key) return null;
  const functionKey = /^f([1-9]|1[0-9]|20)$/.test(key);
  if (!functionKey && !/^([a-z0-9]|space)$/.test(key)) return null;

  const pressed = new Set<Modifier>();
  for (const part of parts) {
    const name = aliases.get(part);
    if (!name) return null;
    // Windows and Linux map both CommandOrControl and Control to Ctrl.
    const modifier = !mac && name === "Control" ? "CommandOrControl" : name;
    if (pressed.has(modifier)) return null;
    pressed.add(modifier);
  }
  if (!functionKey && !modifiers.some((m) => m !== "Shift" && pressed.has(m))) return null;
  const ordered = modifiers.filter((m) => pressed.has(m));
  return [...ordered, key === "space" ? "Space" : key.toUpperCase()].join("+");
}

// Fn is a physical macOS key, not an Electrobun modifier.
export function normalizeDictationShortcut(input: string, target: "hold" | "handsFree"): string | null {
  if (typeof input !== "string") return null;
  const value = input.trim();
  if (target === "hold" && /^fn$/i.test(value)) return "Fn";
  if (/^fn\s*\+\s*space$/i.test(value)) return "Fn+Space";
  const normalized = normalizeShortcut(value);
  return normalized && !isReservedPasteShortcut(normalized, true) ? normalized : null;
}

type ShortcutEvent = Pick<KeyboardEvent, "code" | "ctrlKey" | "altKey" | "shiftKey" | "metaKey">;

export function shortcutFromEvent(event: ShortcutEvent, mac: boolean): string | null {
  // Never silently drop an unsupported modifier and register a broader chord.
  if (event.metaKey && !mac) return null;
  const { code } = event;
  const key = /^Key[A-Z]$/.test(code) ? code.slice(3)
    : /^Digit[0-9]$/.test(code) ? code.slice(5)
    : /^(Space|F[0-9]+)$/.test(code) ? code : null;
  if (!key) return null;
  const chord: string[] = [];
  if (event.metaKey) chord.push("CommandOrControl");
  if (event.ctrlKey) chord.push("Control");
  if (event.altKey) chord.push("Alt");
  if (event.shiftKey) chord.push("Shift");
  return normalizeShortcut([...chord, key].join("+"), mac);
}

export function formatShortcut(input: string, mac: boolean): string {
  const chord = normalizeShortcut(input, mac);
  if (!chord) return input;
  return chord.split("+").map((part) => {
    if (part === "CommandOrControl") return mac ? "Cmd" : "Ctrl";
    if (part === "Control") return "Ctrl";
    if (part === "Alt" && mac) return "Option";
    return part;
  }).join("+");
}
