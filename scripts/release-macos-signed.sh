#!/usr/bin/env bash
# Run only for a protected main-branch release, after dependencies and native code were built.
set +x
set -euo pipefail

[[ "$(uname -s)" == Darwin ]] || { echo 'macOS is required' >&2; exit 1; }
for name in APPLE_TEAM_ID APPLE_CERTIFICATE_P12_BASE64 APPLE_CERTIFICATE_PASSWORD APPLE_API_KEY_ID APPLE_API_ISSUER_ID APPLE_API_PRIVATE_KEY; do
  if [[ -z "${!name:-}" ]]; then
    echo "Missing macOS release setting: $name" >&2
    exit 1
  fi
done
[[ "$APPLE_TEAM_ID" =~ ^[A-Z0-9]{10}$ ]] || { echo 'Invalid Apple Team ID' >&2; exit 1; }

umask 077
tmp="$(mktemp -d "${RUNNER_TEMP:-${TMPDIR:-/tmp}}/cross-mac-sign.XXXXXXXX")"
keychain="$tmp/release.keychain-db"
original=()
list_saved=false
cleanup() {
  status=$?
  trap - EXIT
  set +e
  if "$list_saved"; then
    security list-keychains -d user -s "${original[@]}" >/dev/null 2>&1 || status=1
  fi
  if [[ -e "$keychain" ]]; then
    security delete-keychain "$keychain" >/dev/null 2>&1 || status=1
  fi
  rm -rf -- "$tmp" || status=1
  exit "$status"
}
trap cleanup EXIT
trap 'exit 130' INT
trap 'exit 143' TERM HUP

security list-keychains -d user > "$tmp/original-search-list"
while IFS= read -r line; do
  entry="${line#*\"}"
  entry="${entry%\"}"
  [[ -n "$entry" ]] && original+=("$entry")
done < "$tmp/original-search-list"
# Bash 3.2 plus nounset does not accept an empty array expansion.
[[ -n "${original[0]:-}" ]] || { echo 'No existing user keychain search path on runner' >&2; exit 1; }
list_saved=true

password="$(openssl rand -hex 32)"
security create-keychain -p "$password" "$keychain" >/dev/null
security set-keychain-settings -lut 7200 "$keychain"
security unlock-keychain -p "$password" "$keychain"

# An ephemeral runner may not have Apple’s Developer ID G2 intermediate yet.
# Import only into the temporary keychain; never override trust settings.
script_dir="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)"
security import "$script_dir/certificates/AppleDeveloperIDG2CA.pem" -k "$keychain" >/dev/null
printf '%s' "$APPLE_CERTIFICATE_P12_BASE64" | /usr/bin/base64 -D > "$tmp/release.p12"
printf '%s\n' "$APPLE_API_PRIVATE_KEY" > "$tmp/notary-key.p8"
unset APPLE_CERTIFICATE_P12_BASE64 APPLE_API_PRIVATE_KEY
security import "$tmp/release.p12" -k "$keychain" -P "$APPLE_CERTIFICATE_PASSWORD" -T /usr/bin/codesign >/dev/null
rm -- "$tmp/release.p12"
unset APPLE_CERTIFICATE_PASSWORD
security set-key-partition-list -S apple-tool:,apple: -s -k "$password" "$keychain" >/dev/null
security list-keychains -d user -s "$keychain" "${original[@]}"

identity="$(security find-identity -v -p codesigning "$keychain" | awk -v suffix="($APPLE_TEAM_ID)" '
  $3 == "\"Developer" && $4 == "ID" && $5 == "Application:" &&
  index($0, suffix "\"") == length($0) - length(suffix) { count++; fingerprint = $2 }
  END { if (count != 1) exit 1; print fingerprint }
')" || { echo 'Expected exactly one valid Developer ID Application identity for APPLE_TEAM_ID' >&2; exit 1; }
[[ "$identity" =~ ^[A-F0-9]{40}$ ]] || exit 1
export ELECTROBUN_DEVELOPER_ID="$identity"
export ELECTROBUN_APPLEAPIKEYPATH="$tmp/notary-key.p8"
export ELECTROBUN_APPLEAPIKEY="$APPLE_API_KEY_ID"
export ELECTROBUN_APPLEAPIISSUER="$APPLE_API_ISSUER_ID"
export CROSS_SIGN_MAC_RELEASE=1
unset APPLE_API_KEY_ID APPLE_API_ISSUER_ID ELECTROBUN_SKIP_NOTARIZATION
pnpm exec electrobun build --env=stable
