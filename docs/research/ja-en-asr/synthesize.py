"""Recreate the synthetic 16 kHz mono WAVs from cases.jsonl or initials.jsonl offline."""
import argparse
import json
import re
import subprocess
from pathlib import Path

import numpy as np
import pyopenjtalk
import soundfile as sf

RATE = 16000
COUNTS = {"seen": 24, "other": 12, "kanji": 12, "control": 8, "english": 8, "mixed": 8}
INITIALS = ("start1", "start2", "middle1", "middle2", "npm1", "npm2", "manager", "identifier")
SPEEDS = {"normal": 1.0, "fast": 1.25}


def read_cases(initials=False):
    if initials:
        expected = {f"{key}_{suffix}" for key in INITIALS for suffix in SPEEDS}
    else:
        expected = {f"{key}{i:02d}" for key, n in COUNTS.items() for i in range(1, n + 1)}
    cases = {}
    source = Path(__file__).with_name("initials.jsonl" if initials else "cases.jsonl")
    with source.open(encoding="utf-8") as f:
        for number, line in enumerate(f, 1):
            row = json.loads(line)
            if not isinstance(row, dict):
                raise ValueError(f"Expected a case object on line {number}")
            key, spoken = row.get("id"), row.get("spoken")
            if not isinstance(key, str) or key not in expected or key in cases:
                raise ValueError(f"Invalid or duplicate case id {key!r}")
            if not isinstance(spoken, str) or not spoken.strip():
                raise ValueError(f"Missing speech for {key}")
            speed = row.get("speed") if initials else 1.0
            if initials and (isinstance(speed, bool) or speed != SPEEDS[key.split("_")[-1]]):
                raise ValueError(f"Invalid speed for {key}")
            cases[key] = (spoken, speed)
    if missing := expected - cases.keys():
        raise ValueError(f"Missing cases {sorted(missing)}")
    return cases


def english(directory):
    import sherpa_onnx
    from piper.phonemize_espeak import EspeakPhonemizer

    # Disable stochastic duration and voice variation for repeatable comparisons.
    vits = sherpa_onnx.OfflineTtsVitsModelConfig(
        model=str(directory / "en_US-ljspeech-medium.onnx"),
        tokens=str(directory / "tokens.txt"), noise_scale=0, noise_scale_w=0,
    )
    model = sherpa_onnx.OfflineTtsModelConfig(vits=vits, num_threads=1)
    return sherpa_onnx.OfflineTts(sherpa_onnx.OfflineTtsConfig(model=model)), EspeakPhonemizer()


def clause(text, engine, speed):
    if engine:
        import sherpa_onnx

        voice, frontend = engine
        config = sherpa_onnx.GenerationConfig()
        config.sid, config.speed = 0, 1.0
        phones = frontend.phonemize("en-us", text)
        config.phoneme_codepoints = [list(map(ord, sentence)) for sentence in phones]
        audio = voice.generate(text, config)
        samples, rate = audio.samples, audio.sample_rate
    else:
        samples, rate = pyopenjtalk.tts(text, speed=speed)
    # Float PCM avoids clipping Open JTalk's unscaled samples before normalization.
    raw = subprocess.run(
        ["ffmpeg", "-nostdin", "-loglevel", "error", "-f", "f32le", "-ar", str(rate),
         "-ac", "1", "-i", "pipe:0", "-f", "f32le", "-ar", str(RATE), "pipe:1"],
        input=np.asarray(samples, dtype="<f4").tobytes(), stdout=subprocess.PIPE, check=True,
    ).stdout
    x = np.frombuffer(raw, dtype="<f4")
    if not x.size or not np.isfinite(x).all() or not np.any(x):
        raise ValueError(f"No usable audio for {text!r}")
    # Trim only outer silence below -60 dB relative to peak, retaining 20 ms guards.
    active = np.flatnonzero(np.abs(x) >= np.max(np.abs(x)) * 0.001)
    x = x[max(0, active[0] - 320):active[-1] + 321]
    return x / np.sqrt(np.mean(x * x))


def generate(spoken, engine, speed):
    parts = re.split(r"\[en\](.*?)\[/en\]", spoken)
    if any("[en]" in part or "[/en]" in part for part in parts):
        raise ValueError("Unmatched or nested language markers")
    blocks = []
    for i, part in enumerate(parts):
        if not part.strip():
            continue
        if blocks:
            blocks.append(np.zeros(1600))  # 100 ms between synthesized clauses.
        blocks.append(clause(part.strip(), engine if i % 2 else None, speed))
    x = np.concatenate(blocks)
    # Clauses have equal RMS. Keep one common peak gain and 160 ms outer padding.
    return np.pad(x * (0.9 / np.max(np.abs(x))), 2560)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--initials", action="store_true", help="Generate just the Japanese acronym pairs")
    parser.add_argument("model", nargs="?", type=Path, help="Extracted English model directory, omitted for --initials")
    parser.add_argument("output", type=Path, help="New directory for WAV files")
    args = parser.parse_args()
    try:
        cases = read_cases(args.initials)
        if not args.initials:
            for name in ("en_US-ljspeech-medium.onnx", "tokens.txt"):
                if not args.model or not (args.model / name).is_file():
                    parser.error(f"Provide a model directory containing {name}")
        args.output.mkdir()
    except (ValueError, OSError) as error:
        parser.error(str(error))

    engine = None if args.initials else english(args.model)
    for key, (spoken, speed) in cases.items():
        samples = generate(spoken, engine, speed)
        with (args.output / f"{key}.wav").open("xb") as file:
            sf.write(file, samples, RATE, format="WAV", subtype="PCM_16")


if __name__ == "__main__":
    main()
