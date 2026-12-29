import { createHash } from "node:crypto";
import { Effect, Schema } from "effect";
import { languages } from "../../shared/speechLanguages.js";
import type { ResidentInputs } from "../../shared/rpc-schema.js";
import type { TranscriptionConfig } from "../../shared/types.js";
import type { StatusSelection, StatusSnapshot } from "./MacStatusItem.js";
import { loadConfig } from "./TranscriptionService.js";

const label = Schema.String.check(
  Schema.isNonEmpty(), Schema.isTrimmed(),
  Schema.makeFilter(text => Buffer.byteLength(text) <= 96 && text === text.normalize() &&
    !/[\p{Cc}\p{Cf}\p{Cs}\p{Zl}\p{Zp}]/u.test(text)),
);
const editableInputs = Schema.Struct({
  revision: Schema.String.check(Schema.isUUID(4)),
  profile: Schema.Literals(["voice", "meeting"]),
  microphones: Schema.Array(label).check(Schema.isMaxLength(32), Schema.isUnique()),
  selected: Schema.Int,
  editable: Schema.Literal(true),
}).check(Schema.makeFilter(({ microphones, selected }) =>
  (!microphones.length || microphones[0] === "System Default") && selected >= -1 && selected < microphones.length,
));
const decode = Schema.decodeUnknownOption(editableInputs, { onExcessProperty: "error" });

const isConfig = Schema.is(Schema.Struct({
  apiKey: Schema.String, apiBaseUrl: Schema.String, model: Schema.String, language: Schema.String,
  useNative: Schema.Boolean, windowTerms: Schema.optionalKey(Schema.Boolean),
  speechTranscriber: Schema.optionalKey(Schema.Boolean),
}));
const apiLanguages = [...languages, ["", "Detect automatically"]] as const;

function speechOptions() {
  const loaded = Effect.runSyncExit(loadConfig());
  if (loaded._tag === "Failure" || !isConfig(loaded.value)) return;
  const config = loaded.value;
  // An inspection can stay unanswered indefinitely. Keep no API credentials
  // in the pending menu, but reject changes to any field before writing.
  const stamp = createHash("sha256").update(JSON.stringify(config)).digest("hex");
  return { config, stamp, choices: config.useNative ? languages : apiLanguages };
}

type Choice =
  | { microphone: { revision: string; profile: ResidentInputs["profile"]; index: number } }
  | { settings: TranscriptionConfig };

export class ResidentInputMenu {
  private current?: typeof editableInputs.Type;
  private offered?: { id: number; revision: string; count: number; stamp?: string };

  update(message: ResidentInputs) {
    const parsed = decode(message);
    const next = parsed._tag === "Some" ? parsed.value : undefined;
    // Device scans can finish with the menu still open. They invalidate
    // microphone indices, but have no bearing on the language list.
    if (!next || next.profile !== this.current?.profile) this.offered = undefined;
    this.current = next;
  }

  inspect(id: number): StatusSnapshot["inputs"] {
    if (!this.current) return;
    const { profile, microphones, selected } = this.current;
    const speech = speechOptions();
    const labels: string[] = speech?.choices.map(([, name]) => name) ?? [];
    let checked = speech?.choices.findIndex(([code]) => code === speech.config.language) ?? -1;
    if (checked < 0 && speech?.config.language) {
      checked = labels.length;
      labels.push("Custom language");
    }
    this.offered = { id, revision: this.current.revision, count: microphones.length, stamp: speech?.stamp };
    return {
      profile,
      microphones: { labels: microphones, selected },
      languages: { labels, selected: checked },
    };
  }

  choose({ id, action, index }: StatusSelection): Choice | undefined {
    if (!this.current || this.offered?.id !== id || !Number.isInteger(index) || index < 0) return;
    const { stamp, revision, count } = this.offered;
    this.offered = undefined;
    if (action === "select-microphone") {
      // The click belongs to the list still on screen. Forward its original
      // revision so the owner can report a stale choice instead of losing it.
      if (index >= count) return;
      return { microphone: { revision, profile: this.current.profile, index } };
    }
    const speech = speechOptions();
    if (speech?.stamp !== stamp) return;
    const language = speech?.choices[index]?.[0];
    if (!speech || language === undefined || language === speech.config.language) return;
    return { settings: { ...speech.config, language } };
  }
}
