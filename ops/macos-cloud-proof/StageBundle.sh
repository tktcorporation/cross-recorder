#!/bin/bash
set -euo pipefail
source_app="${CROSS_POC_APP:-${SRCROOT:?}/../../build/stable-macos-arm64/Cross Recorder.app}"
destination="${TARGET_BUILD_DIR:?}/${FULL_PRODUCT_NAME:?}"
[[ "$destination" == */"Cross Recorder.app" && "$source_app" != "$destination" ]]
[[ -f "$source_app/Contents/Info.plist" && -d "$destination" ]]
/usr/libexec/PlistBuddy -c 'Print :CFBundleIdentifier' "$source_app/Contents/Info.plist" | grep -Fx 'dev.crossrecorder.app'
# Replace only the Xcode-created product in this verification target, not the source bundle.
/usr/bin/rsync -a --delete "$source_app/" "$destination/"

/bin/bash "${SRCROOT:?}/PrepareNestedCode.sh" "$destination"
