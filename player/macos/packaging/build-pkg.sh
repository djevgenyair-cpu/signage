#!/bin/sh
# Сборка установщика TVIZION Player для macOS (на Mac, после `flutter build macos --release`).
# Результат: player/dist/tvizion-player-<версия>.pkg
set -eu
HERE="$(cd "$(dirname "$0")" && pwd)"
PLAYER="$(cd "$HERE/../.." && pwd)"
APP="$PLAYER/build/macos/Build/Products/Release/tvizion_player.app"
[ -d "$APP" ] || { echo "нет сборки: $APP" >&2; exit 1; }
VERSION="$(sed -n 's/^version:[[:space:]]*\([^+[:space:]]*\).*/\1/p' "$PLAYER/pubspec.yaml")"
OUT="$PLAYER/dist"
WORK="$(mktemp -d)"
trap 'rm -rf "$WORK"' EXIT

ROOT="$WORK/root"
mkdir -p "$ROOT/Applications" "$ROOT/Library/LaunchAgents" "$ROOT/Library/Application Support/TvizionPlayer"
ditto "$APP" "$ROOT/Applications/TVIZION Player.app"
cp "$HERE"/ru.tvizion.player.agent*.plist "$ROOT/Library/LaunchAgents/"
cp "$HERE"/support/* "$ROOT/Library/Application Support/TvizionPlayer/"
chmod 755 "$ROOT/Library/Application Support/TvizionPlayer/"*
chmod 755 "$HERE"/scripts/*

# Приложение всегда ставится в /Applications (иначе installer «переносит» его
# туда, где нашёл копию с тем же идентификатором).
pkgbuild --analyze --root "$ROOT" "$WORK/components.plist"
plutil -replace 0.BundleIsRelocatable -bool NO "$WORK/components.plist"

pkgbuild --root "$ROOT" --component-plist "$WORK/components.plist" \
  --identifier ru.tvizion.player --version "$VERSION" \
  --scripts "$HERE/scripts" --install-location / "$WORK/component.pkg"

mkdir -p "$OUT"
productbuild --package "$WORK/component.pkg" "$OUT/tvizion-player-$VERSION.pkg"
echo "== Готово: $OUT/tvizion-player-$VERSION.pkg"
