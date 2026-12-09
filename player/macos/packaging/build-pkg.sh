#!/bin/sh
# Сборка установщика Signage Player для macOS (на Mac, после `flutter build macos --release`).
# Результат: player/dist/signage-player-<версия>.pkg
set -eu
HERE="$(cd "$(dirname "$0")" && pwd)"
PLAYER="$(cd "$HERE/../.." && pwd)"
APP="$PLAYER/build/macos/Build/Products/Release/signage_player.app"
[ -d "$APP" ] || { echo "нет сборки: $APP" >&2; exit 1; }
VERSION="$(sed -n 's/^version:[[:space:]]*\([^+[:space:]]*\).*/\1/p' "$PLAYER/pubspec.yaml")"
OUT="$PLAYER/dist"
WORK="$(mktemp -d)"
trap 'rm -rf "$WORK"' EXIT

ROOT="$WORK/root"
mkdir -p "$ROOT/Applications" "$ROOT/Library/LaunchAgents" "$ROOT/Library/Application Support/SignagePlayer"
ditto "$APP" "$ROOT/Applications/Signage Player.app"
cp "$HERE"/com.simplesignage.signage-player*.plist "$ROOT/Library/LaunchAgents/"
cp "$HERE"/support/* "$ROOT/Library/Application Support/SignagePlayer/"
chmod 755 "$ROOT/Library/Application Support/SignagePlayer/"*
chmod 755 "$HERE"/scripts/*

# Приложение всегда ставится в /Applications (иначе installer «переносит» его
# туда, где нашёл копию с тем же идентификатором).
pkgbuild --analyze --root "$ROOT" "$WORK/components.plist"
plutil -replace 0.BundleIsRelocatable -bool NO "$WORK/components.plist"

pkgbuild --root "$ROOT" --component-plist "$WORK/components.plist" \
  --identifier com.simplesignage.signage-player --version "$VERSION" \
  --scripts "$HERE/scripts" --install-location / "$WORK/component.pkg"

mkdir -p "$OUT"
productbuild --package "$WORK/component.pkg" "$OUT/signage-player-$VERSION.pkg"
echo "== Готово: $OUT/signage-player-$VERSION.pkg"
