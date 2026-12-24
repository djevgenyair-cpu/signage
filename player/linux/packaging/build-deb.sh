#!/usr/bin/env bash
# Сборка .deb плеера из готового Linux-бандла (после `flutter build linux --release`).
# Использование: build-deb.sh [amd64|arm64]
set -euo pipefail

ARCH="${1:-amd64}"
HERE="$(cd "$(dirname "$0")" && pwd)"
PLAYER="$(cd "$HERE/../.." && pwd)"
case "$ARCH" in amd64) FARCH=x64 ;; arm64) FARCH=arm64 ;; *) echo "архитектура?" >&2; exit 1 ;; esac
BUNDLE="$PLAYER/build/linux/$FARCH/release/bundle"
[ -x "$BUNDLE/tvizion_player" ] || { echo "нет сборки: $BUNDLE" >&2; exit 1; }
VERSION="$(sed -n 's/^version:[[:space:]]*\([^+[:space:]]*\).*/\1/p' "$PLAYER/pubspec.yaml")"
OUT="${OUT_DIR:-$PLAYER/dist}"

WORK="$(mktemp -d)"
trap 'rm -rf "$WORK"' EXIT
ROOT="$WORK/root"
mkdir -p "$ROOT/opt/tvizion-player" "$ROOT/usr/lib/systemd/user" "$ROOT/usr/share/applications" "$ROOT/DEBIAN"
cp -r "$BUNDLE"/. "$ROOT/opt/tvizion-player/"
install -m 0644 "$HERE/tvizion-player.service" "$ROOT/usr/lib/systemd/user/"
install -m 0644 "$HERE/tvizion-player.desktop" "$ROOT/usr/share/applications/"
install -D -m 0644 "$HERE/tvizion-player.png" "$ROOT/usr/share/icons/hicolor/256x256/apps/tvizion-player.png"
install -m 0755 "$HERE/tvizion-player-start" "$ROOT/opt/tvizion-player/"
# Автозапуск через XDG: работает во всех рабочих столах (Xfce, LXQt, Raspberry Pi OS…),
# а не только в тех, что запускают graphical-session.target (GNOME, KDE).
mkdir -p "$ROOT/etc/xdg/autostart"
install -m 0644 "$HERE/tvizion-player-autostart.desktop" "$ROOT/etc/xdg/autostart/tvizion-player.desktop"
install -m 0755 "$HERE/debian/postinst" "$HERE/debian/prerm" "$ROOT/DEBIAN/"

cat > "$ROOT/DEBIAN/control" <<CTRL
Package: tvizion-player
Version: $VERSION
Architecture: $ARCH
Maintainer: TVIZION <noreply@localhost>
Installed-Size: $(du -sk "$ROOT" | cut -f1)
Depends: libgtk-3-0t64 | libgtk-3-0, libmpv2, libegl1, libgles2, libgl1-mesa-dri, systemd
Conflicts: signage-player
Replaces: signage-player
Section: video
Priority: optional
Description: Плеер цифровых вывесок TVIZION
 Показывает плейлисты с сервера TVIZION и работает офлайн.
 Запускается при входе в сеанс; systemd перезапускает его при сбое и зависании.
CTRL

mkdir -p "$OUT"
DEB="$OUT/tvizion-player_${VERSION}_${ARCH}.deb"
dpkg-deb --root-owner-group --build -Zxz "$ROOT" "$DEB" >/dev/null
echo "== Готово: $DEB"
