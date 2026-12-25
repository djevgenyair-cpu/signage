#!/bin/sh
# Сборка установщика TVEasy Player для macOS (на Mac, после `flutter build macos --release`).
# Результат: player/dist/tveasy-player-<версия>.pkg
set -eu
HERE="$(cd "$(dirname "$0")" && pwd)"
PLAYER="$(cd "$HERE/../.." && pwd)"
APP="$PLAYER/build/macos/Build/Products/Release/tveasy_player.app"
[ -d "$APP" ] || { echo "нет сборки: $APP" >&2; exit 1; }
VERSION="$(sed -n 's/^version:[[:space:]]*\([^+[:space:]]*\).*/\1/p' "$PLAYER/pubspec.yaml")"
OUT="$PLAYER/dist"
WORK="$(mktemp -d)"
trap 'rm -rf "$WORK"' EXIT

ROOT="$WORK/root"
mkdir -p "$ROOT/Applications" "$ROOT/Library/LaunchAgents" "$ROOT/Library/Application Support/TveasyPlayer"
ditto "$APP" "$ROOT/Applications/TVEasy Player.app"
cp "$HERE"/ru.tveasy.player.agent*.plist "$ROOT/Library/LaunchAgents/"
cp "$HERE"/support/* "$ROOT/Library/Application Support/TveasyPlayer/"
chmod 755 "$ROOT/Library/Application Support/TveasyPlayer/"*
chmod 755 "$HERE"/scripts/*

# Приложение всегда ставится в /Applications (иначе installer «переносит» его
# туда, где нашёл копию с тем же идентификатором).
pkgbuild --analyze --root "$ROOT" "$WORK/components.plist"
plutil -replace 0.BundleIsRelocatable -bool NO "$WORK/components.plist"

pkgbuild --root "$ROOT" --component-plist "$WORK/components.plist" \
  --identifier ru.tveasy.player --version "$VERSION" \
  --scripts "$HERE/scripts" --install-location / "$WORK/component.pkg"

mkdir -p "$OUT"
productbuild --package "$WORK/component.pkg" "$OUT/tveasy-player-$VERSION.pkg"
echo "== Готово: $OUT/tveasy-player-$VERSION.pkg"
