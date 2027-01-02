#!/usr/bin/env bash
set -euo pipefail

app='Cross Recorder.app'
prefix='stable-macos-arm64'
dmg='artifacts/macos-arm64-CrossRecorder.dmg'
update="artifacts/$prefix-CrossRecorder.app.tar.zst"
bundle="build/$prefix/$app"
mode="${1:-}"
[[ "$mode" == --layout-only || "$mode" == --signed ]] || exit 2

# macOS ships bash 3.2, where set -e ignores a failed [[ ]], so each check returns.
verify_layout() {
  local path="$1" timer="$1/Contents/Helpers/Paste Timer.app" helper key
  [[ "$(/usr/bin/plutil -extract CFBundleIdentifier raw -o - "$path/Contents/Info.plist")" == dev.crossrecorder.app ]] || return 1
  for key in NSMicrophoneUsageDescription NSScreenCaptureUsageDescription NSSpeechRecognitionUsageDescription; do
    [[ -n "$(/usr/bin/plutil -extract "$key" raw -expect string -o - "$path/Contents/Info.plist")" ]] || return 1
  done
  for helper in Contents/MacOS/{launcher,bun} \
    Contents/Resources/app/native/{dictation-target,dictation-fillers,capture-system-audio,transcribe-audio,status-item}; do
    test -f "$path/$helper" && test -x "$path/$helper" || return 1
  done
  [[ "$(/usr/bin/plutil -extract CFBundleIdentifier raw -o - "$timer/Contents/Info.plist")" == dev.crossrecorder.app.paste-timer ]] || return 1
  [[ "$(/usr/bin/plutil -extract CFBundleExecutable raw -o - "$timer/Contents/Info.plist")" == PasteTimer ]] || return 1
  [[ "$(/usr/bin/plutil -extract CFBundlePackageType raw -o - "$timer/Contents/Info.plist")" == APPL ]] || return 1
  [[ -f "$timer/Contents/MacOS/PasteTimer" && -x "$timer/Contents/MacOS/PasteTimer" ]] || return 1
  [[ ! -e "$path/Contents/Resources/app/native/PasteTimer" ]] || return 1
  /usr/bin/codesign --verify --strict "$timer" || return 1
  test -s "$path/Contents/Resources/AppIcon.icns" || return 1
  [[ "$(/usr/bin/plutil -extract LSMinimumSystemVersion raw -o - "$path/Contents/Info.plist")" == "$(node -p "require('./package.json').macosMinimumVersion")" ]] || return 1
  node scripts/check-macos-min-version.mjs "$path"
}
verify_layout "$bundle"
node scripts/macos-update-integrity.mjs
[[ "$mode" == --signed ]] || exit 0

[[ "${APPLE_TEAM_ID:-}" =~ ^[A-Z0-9]{10}$ ]] || exit 2
# Apple's Developer ID Application certificate + expected organizational unit.
requirement="anchor apple generic and certificate leaf[field.1.2.840.113635.100.6.1.13] exists and certificate leaf[subject.OU] = \"$APPLE_TEAM_ID\""
verify_code() {
  local output
  /usr/bin/codesign --verify --strict "-R=$requirement" "$1"
  output="$(/usr/bin/codesign -dv --verbose=4 "$1" 2>&1)"
  [[ "$output" == *"(runtime)"* && "$output" == *"Timestamp="* ]] || return 1
  if [[ -n "${2:-}" ]]; then
    grep -Fxq "Identifier=$2" <<< "$output" || { echo "Unexpected signing identifier: $1" >&2; return 1; }
  fi
}
verify_app() {
  local path="$1" native="$1/Contents/Resources/app/native"
  verify_layout "$path"
  /usr/bin/codesign --verify --deep --strict --verbose=4 "$path"
  verify_code "$path" dev.crossrecorder.app
  verify_code "$path/Contents/MacOS/bun"
  verify_code "$native/dictation-target" dev.crossrecorder.app.dictation-target
  verify_code "$native/dictation-fillers" dev.crossrecorder.app.dictation-fillers
  verify_code "$native/capture-system-audio" dev.crossrecorder.app.capture
  verify_code "$native/transcribe-audio" dev.crossrecorder.app.transcribe
  verify_code "$native/status-item" dev.crossrecorder.app.status-item
  verify_code "$path/Contents/Helpers/Paste Timer.app" dev.crossrecorder.app.paste-timer
  /usr/sbin/spctl --assess --type execute --verbose=4 "$path"
  xcrun stapler validate "$path"
}

tmp="$(mktemp -d "${RUNNER_TEMP:-${TMPDIR:-/tmp}}/cross-mac-verify.XXXXXXXX")"
mounted=false
cleanup() {
  status=$?
  trap - EXIT
  if "$mounted"; then
    hdiutil detach "$tmp/mount" >/dev/null || exit 1
  fi
  rm -rf -- "$tmp"
  exit "$status"
}
trap cleanup EXIT
trap 'exit 130' INT
trap 'exit 143' TERM HUP

verify_app "$bundle"
# Exercise the signed runtime, not just its certificate, without launching UI.
"$bundle/Contents/MacOS/bun" --version
/usr/bin/codesign --verify --strict "-R=$requirement" "$dmg"
xcrun stapler validate "$dmg"
mkdir "$tmp/mount" "$tmp/update" "$tmp/legacy"
hdiutil attach -readonly -nobrowse -mountpoint "$tmp/mount" "$dmg" >/dev/null
mounted=true
verify_app "$tmp/mount/$app"
zstd -dc -- "$update" > "$tmp/update.tar"
node scripts/macos-update-integrity.mjs "$tmp/update.tar"
/usr/bin/tar -xf "$tmp/update.tar" -C "$tmp/update"
verify_app "$tmp/update/$app"
version="$(node -p "require('./package.json').version")"
/usr/bin/tar -xzf "artifacts/CrossRecorder-$version-macos-arm64.tar.gz" -C "$tmp/legacy"
verify_app "$tmp/legacy/$app"
