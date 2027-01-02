import type { AudioDevice, TrackKind } from "@shared/types.js";
import { Switch } from "../ui/switch.js";
import {
  ChevronDownIcon,
  MicIcon,
  MicOffIcon,
  SpeakerIcon,
} from "../ui/icons.js";
import { useAudioDevices } from "../../hooks/useAudioDevices.js";
import { useRecordingStore } from "../../stores/recordingStore.js";

type AudioSourceControlsProps = {
  disabled: boolean;
  systemDescription?: string;
  dictating: boolean;
  micLevel: number;
  systemLevel: number;
  activeTracks: TrackKind[] | null;
};

export function AudioSourceControls({
  disabled,
  systemDescription,
  dictating,
  micLevel,
  systemLevel,
  activeTracks,
}: AudioSourceControlsProps) {
  const meeting = useRecordingStore((s) => s.audioMode === "meeting");
  const micEnabled = useRecordingStore(
    (s) => activeTracks?.includes("mic") ?? (dictating || s.micEnabled),
  );
  const systemEnabled = useRecordingStore(
    (s) =>
      activeTracks?.includes("system") ?? (!dictating && s.systemAudioEnabled),
  );
  const setMic = useRecordingStore((s) => s.setMicEnabled);
  const setSystem = useRecordingStore((s) => s.setSystemAudioEnabled);
  const { devices, selectedMicId, setSelectedMicId, refresh, needsAccess, notice } = useAudioDevices();
  const savedLabel = useRecordingStore((s) => s.selectedMicLabel);
  const inputs = devices.filter((d) => d.deviceId !== "default");
  const label = (device: AudioDevice) => {
    if (!device.label) return `Microphone ${inputs.indexOf(device) + 1}`;
    if (inputs.some((d) => d !== device && d.label === device.label)) {
      return `${device.deviceId.slice(-4)} · ${device.label}`;
    }
    return device.label;
  };
  const selected = devices.find((device) => device.deviceId === selectedMicId);
  const missing = selectedMicId && !selected;
  const current = devices.find((device) => device.isDefault);
  const defaultName = current?.deviceId.startsWith("avf:")
    ? `System default · ${label(current)}` : current?.label || "Default microphone";
  const savedId = selectedMicId?.startsWith("avf:") ? `${selectedMicId.slice(-4)} · ` : "";
  const deviceName = missing
    ? `${devices.length ? "Unavailable" : "Saved"} · ${savedId}${savedLabel || "Microphone"}`
    : selected ? label(selected) : defaultName;
  const Microphone = micEnabled ? MicIcon : MicOffIcon;

  return (
    <>
      <section aria-label="Audio sources" className="capture-sources">
        <div className="capture-source" data-active={micEnabled}>
          <Microphone className="size-[18px] shrink-0" />
          {!disabled ? (
            <label className="relative flex min-w-0 items-center gap-1 rounded-sm focus-within:ring-2 focus-within:ring-ring">
              <span className={missing && devices.length ? "truncate text-warning" : "truncate"} aria-hidden>
                {deviceName}
              </span>
              <ChevronDownIcon className="size-3.5 shrink-0" />
              <select
                aria-label="Microphone device"
                title={deviceName}
                value={selectedMicId ?? ""}
                onChange={(e) => {
                  if (e.target.value === "refresh-mics") void refresh();
                  else setSelectedMicId(e.target.value || null);
                }}
                className="absolute inset-0 w-full cursor-pointer bg-surface opacity-0"
              >
                {missing && <option disabled value={selectedMicId}>{deviceName}</option>}
                <option value="">{defaultName}</option>
                {inputs.map((device) => (
                  <option key={device.deviceId} value={device.deviceId}>
                    {label(device)}
                  </option>
                ))}
                {!needsAccess && <option value="refresh-mics">Refresh microphones</option>}
              </select>
            </label>
          ) : (
            <label className="truncate" htmlFor="mic-switch" title={deviceName}>
              {micEnabled ? deviceName : "Microphone"}
            </label>
          )}
          {activeTracks && micEnabled ? (
            <LevelMeter label="Microphone level" level={micLevel} />
          ) : (
            <Switch
              id="mic-switch"
              checked={micEnabled}
              onCheckedChange={setMic}
              disabled={disabled}
              aria-label="Microphone"
            />
          )}
        </div>
        {meeting && (
          <div className="capture-source" data-active={systemEnabled}>
            <SpeakerIcon className="size-[18px] shrink-0" />
            <label htmlFor="system-audio-switch" className="whitespace-nowrap">
              System audio
            </label>
            {activeTracks && systemEnabled ? (
              <LevelMeter label="System audio level" level={systemLevel} />
            ) : (
              <Switch
                id="system-audio-switch"
                checked={systemEnabled}
                onCheckedChange={setSystem}
                disabled={disabled}
                aria-label="System Audio"
                aria-describedby={systemDescription}
              />
            )}
          </div>
        )}
      </section>
      {!disabled && needsAccess && (
        <button type="button" onClick={() => void refresh()} className="text-xs text-playback underline decoration-playback/40 underline-offset-4 hover:decoration-playback">
          Allow access to list microphones
        </button>
      )}
      {!disabled && notice && (
        <p role="status" className="text-center text-xs text-muted-foreground">{notice}</p>
      )}
    </>
  );
}

function LevelMeter({ level, label }: { level: number; label: string }) {
  const value = Math.max(0, Math.min(1, level));
  return (
    <span
      role="meter"
      aria-label={label}
      aria-valuemin={0}
      aria-valuemax={100}
      aria-valuenow={Math.round(value * 100)}
      className="input-meter h-3 w-10 shrink-0 bg-elevated"
    >
      <span
        className="block h-full origin-left bg-playback"
        style={{ transform: `scaleX(${Math.sqrt(value)})` }}
      />
    </span>
  );
}
