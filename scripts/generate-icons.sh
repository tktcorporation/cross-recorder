#!/usr/bin/env bash
# Regenerate the platform icons from assets/icons/icon.svg and commit the results.
# Needs rsvg-convert (librsvg) and ImageMagick.
set -euo pipefail

cd "$(dirname "$0")/../assets/icons"
set_dir=AppIcon.iconset
mkdir -p "$set_dir"
for size in 16 32 128 256 512; do
  rsvg-convert -w "$size" -h "$size" icon.svg -o "$set_dir/icon_${size}x${size}.png"
  rsvg-convert -w "$((size * 2))" -h "$((size * 2))" icon.svg -o "$set_dir/icon_${size}x${size}@2x.png"
done

# Windows and Linux do not pad their icons, so crop the canvas to the tile.
tmp="$(mktemp -d)"
trap 'rm -rf -- "$tmp"' EXIT
sed 's/viewBox="0 0 1024 1024"/viewBox="100 100 824 824"/' icon.svg > "$tmp/tile.svg"
images=()
for size in 16 24 32 48 64 128 256; do
  rsvg-convert -w "$size" -h "$size" "$tmp/tile.svg" -o "$tmp/$size.png"
  images+=("$tmp/$size.png")
done
convert "${images[@]}" app.ico
rsvg-convert -w 512 -h 512 "$tmp/tile.svg" -o app.png
