#!/bin/bash
set -euo pipefail
root="$(cd "$(dirname "$0")/../../.." && pwd)"
cd "$root"

# Keep the proof opt-in. Never run this build during unrelated Archive actions.
if [[ "${CI_XCODEBUILD_ACTION:-}" != archive || "${CROSS_CLOUD_PROOF:-}" != 1 ]]; then
    echo 'Cross Recorder cloud proof requires an Archive action with CROSS_CLOUD_PROOF=1.' >&2
    exit 1
fi

# A local invocation can provide Node 22 on PATH. On the Xcode Cloud image,
# install the Node 22 major if it is not already usable; pnpm is locked below.
if ! command -v node >/dev/null || [[ "$(node -p 'process.versions.node.split(".")[0]')" != 22 ]]; then
    brew install node@22
    export PATH="$(brew --prefix node@22)/bin:$PATH"
fi
pm=(npx --yes pnpm@10.30.3)
"${pm[@]}" install --frozen-lockfile
"${pm[@]}" sdk:sync
"${pm[@]}" build:native
"${pm[@]}" build:vite
CROSS_SIGN_MAC_RELEASE=0 "${pm[@]}" exec electrobun build --env=stable
bash scripts/verify-macos-release.sh --layout-only
