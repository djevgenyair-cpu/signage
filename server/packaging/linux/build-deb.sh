#!/usr/bin/env bash
# Сборка .deb-пакета сервера для Ubuntu/Debian со встроенным Node.js.
# Использование: build-deb.sh <amd64|arm64> [версия Node, например 24.11.1]
set -euo pipefail

ARCH="${1:?укажите архитектуру: amd64 или arm64}"
HERE="$(cd "$(dirname "$0")" && pwd)"
SERVER="$(cd "$HERE/../.." && pwd)"
OUT="${OUT_DIR:-$SERVER/dist}"
VERSION="$(node -p "require('$SERVER/package.json').version")"

case "$ARCH" in
  amd64) NODE_ARCH=x64 ;;
  arm64) NODE_ARCH=arm64 ;;
  *) echo "неизвестная архитектура: $ARCH" >&2; exit 1 ;;
esac

NODE_VERSION="${2:-}"
if [ -z "$NODE_VERSION" ]; then
  # Последний LTS ветки 24.
  NODE_VERSION="$(curl -fsSL https://nodejs.org/dist/index.json \
    | node -e 'let s="";process.stdin.on("data",d=>s+=d).on("end",()=>{const v=JSON.parse(s).find(r=>r.version.startsWith("v24."));console.log(v.version.slice(1))})')"
fi

WORK="$(mktemp -d)"
trap 'rm -rf "$WORK"' EXIT
ROOT="$WORK/root"
APP="$ROOT/opt/tveasy-server"
mkdir -p "$APP" "$ROOT/lib/systemd/system" "$ROOT/etc/tveasy-server" "$ROOT/DEBIAN"

echo "== Node.js $NODE_VERSION ($NODE_ARCH)"
curl -fsSL "https://nodejs.org/dist/v$NODE_VERSION/node-v$NODE_VERSION-linux-$NODE_ARCH.tar.xz" \
  | tar -xJ -C "$WORK"
mkdir -p "$APP/node/bin"
cp "$WORK/node-v$NODE_VERSION-linux-$NODE_ARCH/bin/node" "$APP/node/bin/node"
cp "$WORK/node-v$NODE_VERSION-linux-$NODE_ARCH/LICENSE" "$APP/node/LICENSE"

echo "== Сервер $VERSION"
cp -r "$SERVER/src" "$SERVER/public" "$SERVER/package.json" "$SERVER/package-lock.json" "$APP/"
(cd "$APP" && npm ci --omit=dev --ignore-scripts --no-audit --no-fund >/dev/null)
rm -f "$APP/package-lock.json"

install -m 0644 "$HERE/tveasy-server.service" "$ROOT/lib/systemd/system/"
install -m 0640 "$HERE/tveasy-server.env" "$ROOT/etc/tveasy-server/tveasy-server.env"
for f in config postinst prerm postrm conffiles templates; do install -m 0755 "$HERE/debian/$f" "$ROOT/DEBIAN/"; done
chmod 0644 "$ROOT/DEBIAN/conffiles" "$ROOT/DEBIAN/templates"

SIZE="$(du -sk "$ROOT" | cut -f1)"
cat > "$ROOT/DEBIAN/control" <<CTRL
Package: tveasy-server
Version: $VERSION
Architecture: $ARCH
Maintainer: TVEasy <noreply@localhost>
Installed-Size: $SIZE
Depends: adduser, openssl, debconf (>= 0.5) | debconf-2.0
Conflicts: tvizion-server, signage-server
Replaces: tvizion-server, signage-server
Section: web
Priority: optional
Description: Сервер цифровых вывесок TVEasy
 Админ-панель, API для плееров и хранилище медиафайлов.
 Включает Node.js $NODE_VERSION. Работает как служба systemd tveasy-server.
CTRL

mkdir -p "$OUT"
DEB="$OUT/tveasy-server_${VERSION}_${ARCH}.deb"
dpkg-deb --root-owner-group --build -Zxz "$ROOT" "$DEB" >/dev/null
echo "== Готово: $DEB"
