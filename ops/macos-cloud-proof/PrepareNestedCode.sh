#!/bin/bash
set -euo pipefail

# Prepare the nested code for Xcode's Developer ID export without supplying an Apple key.
# Only the disposable Archive product is modified. Normal Electrobun releases are unaffected.
app="${1:?usage: PrepareNestedCode.sh <Cross Recorder.app>}"
contents="$app/Contents"
mac="$contents/MacOS"
resources="$contents/Resources"
id='dev.crossrecorder.app'

fail() { printf 'Cloud archive: %s\n' "$*" >&2; exit 1; }
[[ "$app" == */'Cross Recorder.app' && -d "$mac" && -d "$resources/app/native" ]] ||
    fail "unexpected app layout"
[[ "$(/usr/libexec/PlistBuddy -c 'Print :CFBundleIdentifier' "$contents/Info.plist")" == "$id" ]] ||
    fail "unexpected bundle identifier"

# Resources remains backward-compatible, but the only on-disk copy of each
# executable is in Xcode's standard nested-code location.
for helper in dictation-target capture-system-audio transcribe-audio; do
    [[ -f "$resources/app/native/$helper" && ! -L "$resources/app/native/$helper" && ! -e "$mac/$helper" ]] ||
        fail "unexpected layout for $helper"
    mv "$resources/app/native/$helper" "$mac/$helper"
    ln -s "../../../MacOS/$helper" "$resources/app/native/$helper"
done
[[ -f "$resources/uninstall" && ! -L "$resources/uninstall" && ! -e "$mac/uninstall" ]] ||
    fail "unexpected layout for uninstall"
mv "$resources/uninstall" "$mac/uninstall"
ln -s "../MacOS/uninstall" "$resources/uninstall"

tmp="$(mktemp -d "${TMPDIR:-/tmp}/cross-cloud-sign.XXXXXXXX")"
trap 'rm -rf -- "$tmp"' EXIT

# Do not inherit broader exceptions from the upstream Bun signature.
cat > "$tmp/bun.plist" <<'PLIST'
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict>
<key>com.apple.security.cs.allow-jit</key><true/>
<key>com.apple.security.device.audio-input</key><true/>
</dict></plist>
PLIST

# Refuse an unexpected Mach-O layout instead of silently letting new binaries
# through unprepared. The launcher is signed with its enclosing app by Xcode.
find "$contents" -type f -print0 > "$tmp/files"
while IFS= read -r -d '' file; do
    [[ "$(/usr/bin/file -b "$file")" == *Mach-O* ]] || continue
    case "${file#"$mac/"}" in
        launcher|bun|zig-zstd|bspatch|uninstall|libasar.dylib|libElectrobunCore.dylib|libNativeWrapper.dylib|dictation-target|capture-system-audio|transcribe-audio) ;;
        *) fail "unhandled executable: ${file#"$contents/"}" ;;
    esac
done < "$tmp/files"

for name in bun zig-zstd bspatch uninstall libasar.dylib libElectrobunCore.dylib libNativeWrapper.dylib dictation-target capture-system-audio transcribe-audio; do
    file="$mac/$name"
    [[ -f "$file" && ! -L "$file" && "$(/usr/bin/file -b "$file")" == *Mach-O* ]] ||
        fail "missing Mach-O: $name"
    case "$name" in
        bun) suffix=bun ;;
        capture-system-audio) suffix=capture ;;
        transcribe-audio) suffix=transcribe ;;
        *) suffix="$name" ;;
    esac
    if [[ "$name" == bun ]]; then
        /usr/bin/codesign --force --sign - --options runtime --identifier "$id.$suffix" --entitlements "$tmp/bun.plist" "$file"
    else
        /usr/bin/codesign --force --sign - --options runtime --identifier "$id.$suffix" "$file"
    fi
    /usr/bin/codesign --verify --strict "$file"
    signature="$(/usr/bin/codesign -dv --verbose=4 "$file" 2>&1)"
    [[ "$signature" =~ \([^\)]*runtime ]] || fail "missing Hardened Runtime: $name"
    printf 'Prepared MacOS/%s (%s.%s) for export\n' "$name" "$id" "$suffix"
done
