#!/usr/bin/env bash
# Regenerate the platform icons from the SVG sources in assets/icons and commit the results.
# Needs rsvg-convert (librsvg) and ImageMagick.
# Up to 64px the icons use the small drawings: their water is more opaque, because the thin
# rim line of the large drawing disappears at those sizes.
# The wave is drawn separately in each SVG. When the artwork changes, redraw all six and the
# hand-made copies: the app bar mark (BrandMark.tsx), the favicon (src/mainview/index.html)
# and the menu bar glyph (status-item.swift).
set -euo pipefail

cd "$(dirname "$0")/.."
icons=assets/icons
set_dir="$icons/AppIcon.iconset"
tmp="$(mktemp -d)"
trap 'rm -rf -- "$tmp"' EXIT

render() { rsvg-convert -w "$2" -h "$2" "$icons/$1.svg" -o "$3"; }

# macOS: the tile sits inside a transparent margin.
mkdir -p "$set_dir"
render icon-small16 16 "$set_dir/icon_16x16.png"
render icon-small16 32 "$set_dir/icon_16x16@2x.png"
render icon-small 32 "$set_dir/icon_32x32.png"
render icon-small 64 "$set_dir/icon_32x32@2x.png"
for size in 128 256 512; do
  render icon "$size" "$set_dir/icon_${size}x${size}.png"
  render icon "$((size * 2))" "$set_dir/icon_${size}x${size}@2x.png"
done

# Windows and Linux do not pad their icons, and the dark taskbar needs a lighter sky.
render icon-tray 16 "$tmp/16.png"
for size in 20 24 32 48 64; do render icon-win-small "$size" "$tmp/$size.png"; done
# The large drawing keeps its canvas margin, so render it whole and crop to the tile:
# cropping with the viewBox would fade its blurred glow at the left and right edges.
render icon-win 2048 "$tmp/win.png"
tile() { convert "$tmp/win.png" -crop 1648x1648+200+200 +repage -resize "$1x$1" "$2"; }
for size in 128 256; do tile "$size" "$tmp/$size.png"; done
convert "$tmp"/{16,20,24,32,48,64,128,256}.png "$icons/app.ico"
tile 512 "$icons/app.png"

# The tray icons the app loads at run time.
convert "$tmp"/{16,20,24,32}.png src/bun/services/tray.ico
render icon-win-small 48 src/bun/services/tray.png
