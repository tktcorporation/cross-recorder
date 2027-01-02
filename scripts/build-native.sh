#!/usr/bin/env bash
# Build native helpers for the current platform.
# - macOS: ScreenCaptureKit, Speech, Foundation Models, Accessibility, menu bar and Paste Timer (Swift)
# - Windows: UI Automation dictation helper (.NET Framework)
# - Linux: PipeWire/PulseAudio capture and AT-SPI dictation helpers

set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "$0")" && pwd)"
PROJECT_ROOT="$(dirname "$SCRIPT_DIR")"
OUTPUT_DIR="$PROJECT_ROOT/build/native"

mkdir -p "$OUTPUT_DIR"

case "$(uname -s)" in
  Darwin)
    # Without -target, swiftc requires the build machine's macOS and the helpers
    # do not launch on anything older.
    MACOS_MIN="$(node -p "require('$PROJECT_ROOT/package.json').macosMinimumVersion")"
    SWIFT_TARGET="$(uname -m)-apple-macosx$MACOS_MIN"

    echo "Building macOS native microphone and system audio capture..."

    SWIFT_SRC="$PROJECT_ROOT/src/native/macos/capture-system-audio.swift"
    OUTPUT="$OUTPUT_DIR/capture-system-audio"

    if [[ "${CI:-}" == "true" ]]; then
      cat "$SWIFT_SRC" "$SCRIPT_DIR/check-system-audio-pcm.swift" | swift -D SYSTEM_AUDIO_TEST -
    fi

    swiftc \
      -target "$SWIFT_TARGET" \
      -O \
      -o "$OUTPUT" \
      -Xlinker -sectcreate -Xlinker __TEXT -Xlinker __info_plist \
      -Xlinker "$PROJECT_ROOT/src/native/macos/capture-info.plist" \
      -framework AVFoundation \
      -framework ScreenCaptureKit \
      -framework CoreMedia \
      -framework Foundation \
      "$SWIFT_SRC"

    chmod +x "$OUTPUT"
    echo "Built: $OUTPUT"

    echo "Building macOS native speech transcription..."

    SWIFT_SRC="$PROJECT_ROOT/src/native/macos/transcribe-audio.swift"
    OUTPUT="$OUTPUT_DIR/transcribe-audio"

    if [[ "${CI:-}" == "true" ]]; then
      cat "$SWIFT_SRC" "$SCRIPT_DIR/check-speech-results.swift" | swift -D SPEECH_TEST -
      # Compile the comparison tool against the Mac SDK on PRs only. It is never bundled.
      if [[ "${GITHUB_EVENT_NAME:-}" == "pull_request" ]]; then
        (
          probe="$(mktemp -d)"
          trap 'rm -f "$probe/apple"; rmdir "$probe"' EXIT
          swiftc -parse-as-library "$PROJECT_ROOT/docs/research/ja-en-asr/apple.swift" -o "$probe/apple"
          "$probe/apple" --self-test
        )
      fi
    fi

    swiftc \
      -target "$SWIFT_TARGET" \
      -O \
      -o "$OUTPUT" \
      -Xlinker -sectcreate -Xlinker __TEXT -Xlinker __info_plist \
      -Xlinker "$PROJECT_ROOT/src/native/macos/transcribe-info.plist" \
      -framework AVFoundation \
      -framework ApplicationServices \
      -framework Speech \
      -framework Foundation \
      "$SWIFT_SRC"

    chmod +x "$OUTPUT"
    echo "Built: $OUTPUT"

    SWIFT_SRC="$PROJECT_ROOT/src/native/macos/dictation-target.swift"
    OUTPUT="$OUTPUT_DIR/dictation-target"

    if [[ "${CI:-}" == "true" ]]; then
      cat "$SWIFT_SRC" "$SCRIPT_DIR/check-dictation-target.swift" | swift -D DICTATION_TARGET_TEST -
    fi

    swiftc -target "$SWIFT_TARGET" -O -o "$OUTPUT" -framework Foundation -framework ApplicationServices -framework AppKit \
      -Xlinker -sectcreate -Xlinker __TEXT -Xlinker __info_plist \
      -Xlinker "$PROJECT_ROOT/src/native/macos/dictation-info.plist" \
      "$SWIFT_SRC"
    chmod +x "$OUTPUT"
    echo "Built: $OUTPUT"

    SWIFT_SRC="$PROJECT_ROOT/src/native/macos/dictation-fillers.swift"
    OUTPUT="$OUTPUT_DIR/dictation-fillers"

    if [[ "${CI:-}" == "true" ]]; then
      cat "$SWIFT_SRC" "$SCRIPT_DIR/check-dictation-fillers.swift" | swift -D DICTATION_FILLERS_TEST -
    fi

    # Swift auto-links FoundationModels only when the SDK includes it. Link it
    # weakly so the helper still launches on macOS versions without it.
    FILLER_LINK=()
    if [[ -d "$(xcrun --show-sdk-path)/System/Library/Frameworks/FoundationModels.framework" ]]; then
      FILLER_LINK=(-Xlinker -weak_framework -Xlinker FoundationModels)
    fi
    swiftc -target "$SWIFT_TARGET" -O -o "$OUTPUT" -framework Foundation ${FILLER_LINK[@]+"${FILLER_LINK[@]}"} \
      -Xlinker -sectcreate -Xlinker __TEXT -Xlinker __info_plist \
      -Xlinker "$PROJECT_ROOT/src/native/macos/dictation-fillers-info.plist" \
      "$SWIFT_SRC"
    chmod +x "$OUTPUT"
    echo "Built: $OUTPUT"
    if ! LC_ALL=C grep -aFq -- '--select-stdin' "$OUTPUT" ||
       ! LC_ALL=C grep -aFq -- '--status' "$OUTPUT"; then
      echo "Missing selector in dictation-fillers" >&2
      exit 1
    fi

    SWIFT_SRC="$PROJECT_ROOT/src/native/macos/status-item.swift"
    OUTPUT="$OUTPUT_DIR/status-item"

    if [[ "${CI:-}" == "true" ]]; then
      cat "$SWIFT_SRC" "$SCRIPT_DIR/check-status-item.swift" | swift -D STATUS_ITEM_TEST -
    fi

    swiftc -target "$SWIFT_TARGET" -O -o "$OUTPUT" -framework Foundation -framework AppKit \
      -Xlinker -sectcreate -Xlinker __TEXT -Xlinker __info_plist \
      -Xlinker "$PROJECT_ROOT/src/native/macos/status-info.plist" \
      "$SWIFT_SRC"
    chmod +x "$OUTPUT"
    echo "Built: $OUTPUT"

    if ! LC_ALL=C grep -aFq -- '--status-menu' "$OUTPUT" ||
       ! LC_ALL=C grep -aFq -- '--paste-last-pid=' "$OUTPUT_DIR/dictation-target"; then
      echo "Missing menu bar selector in native helper" >&2
      exit 1
    fi

    TIMER_SRC="$PROJECT_ROOT/src/native/macos/paste-timer"
    if [[ "${CI:-}" == "true" ]]; then
      swiftc -parse-as-library "$TIMER_SRC/Timing.swift" "$SCRIPT_DIR/check-paste-timer.swift" \
        -o "$PROJECT_ROOT/build/check-paste-timer"
      "$PROJECT_ROOT/build/check-paste-timer"
    fi
    # The macOS postBuild hook moves the packaged binary into its own app bundle.
    OUTPUT="$OUTPUT_DIR/PasteTimer"
    swiftc -target "$SWIFT_TARGET" -O -parse-as-library -framework AppKit \
      "$TIMER_SRC/PasteTimer.swift" "$TIMER_SRC/Timing.swift" -o "$OUTPUT"
    chmod +x "$OUTPUT"
    echo "Built: $OUTPUT"

    # Settings checks for this selector before launching a native helper.
    for helper in capture-system-audio transcribe-audio dictation-target; do
      if ! LC_ALL=C grep -aFq -- '--permission-status' "$OUTPUT_DIR/$helper"; then
        echo "Missing permission status selector in $helper" >&2
        exit 1
      fi
    done
    if ! LC_ALL=C grep -aFq -- '--request-accessibility' "$OUTPUT_DIR/dictation-target"; then
      echo "Missing Accessibility request selector in dictation-target" >&2
      exit 1
    fi
    if ! LC_ALL=C grep -aFq -- '--request-microphone' "$OUTPUT_DIR/capture-system-audio" ||
       ! LC_ALL=C grep -aFq -- '--request-speech-access' "$OUTPUT_DIR/transcribe-audio"; then
      echo "Missing dictation permission request selector in native helper" >&2
      exit 1
    fi
    if ! LC_ALL=C grep -aFq -- '--window-terms' "$OUTPUT_DIR/dictation-target" ||
       ! LC_ALL=C grep -aFq -- '--window-terms-stdin' "$OUTPUT_DIR/transcribe-audio"; then
      echo "Missing window term selector in native helper" >&2
      exit 1
    fi
    if ! LC_ALL=C grep -aFq -- '--strict-file-locale' "$OUTPUT_DIR/transcribe-audio"; then
      echo "Missing file language selector in transcribe-audio" >&2
      exit 1
    fi
    for selector in --speech-transcriber --check-speech-transcriber --install-speech-transcriber; do
      if ! LC_ALL=C grep -aFq -- "$selector" "$OUTPUT_DIR/transcribe-audio"; then
        echo "Missing $selector in transcribe-audio" >&2
        exit 1
      fi
    done
    ;;

  MINGW*|MSYS*|CYGWIN*)
    # The Windows .NET Framework runtime ships csc and WPF/UI Automation.
    # Pass native paths explicitly to avoid MSYS rewriting compiler switches.
    WINDOWS_DIR="$(cygpath -u "${WINDIR:-C:\Windows}")"
    FRAMEWORK="$WINDOWS_DIR/Microsoft.NET/Framework64/v4.0.30319"
    if [[ ! -f "$FRAMEWORK/csc.exe" ]]; then
      FRAMEWORK="$WINDOWS_DIR/Microsoft.NET/Framework/v4.0.30319"
    fi
    OUTPUT="$OUTPUT_DIR/dictation-target.exe"
    MSYS2_ARG_CONV_EXCL='*' "$FRAMEWORK/csc.exe" \
      -nologo -optimize+ -target:exe -platform:x64 \
      "-lib:$(cygpath -w "$FRAMEWORK/WPF")" \
      -reference:UIAutomationClient.dll,UIAutomationTypes.dll,WindowsBase.dll \
      "-out:$(cygpath -w "$OUTPUT")" \
      "$(cygpath -w "$PROJECT_ROOT/src/native/windows/dictation-target.cs")"
    echo "Built: $OUTPUT"
    ;;

  Linux)
    echo "Installing Linux native system audio capture script..."

    SCRIPT_SRC="$PROJECT_ROOT/src/native/linux/capture-system-audio.sh"
    OUTPUT="$OUTPUT_DIR/capture-system-audio.sh"

    cp "$SCRIPT_SRC" "$OUTPUT"
    chmod +x "$OUTPUT"
    echo "Installed: $OUTPUT"

    OUTPUT="$OUTPUT_DIR/dictation-target.py"
    cp "$PROJECT_ROOT/src/native/linux/dictation-target.py" "$OUTPUT"
    chmod +x "$OUTPUT"
    echo "Installed: $OUTPUT"
    ;;

  *)
    echo "Skipping native build — unsupported platform: $(uname -s)"
    ;;
esac
