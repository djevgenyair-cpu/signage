#!/usr/bin/env bash
# Единая версия Signage: плеер (все платформы), сервер, установщики и выпуск.
#   scripts/set-version.sh 0.4.0     — поменять версию везде
#   scripts/set-version.sh --check   — проверить, что везде одинаковая (exit 1, если нет)
set -euo pipefail
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
cd "$ROOT"

pubspec_version() { sed -n 's/^version:[[:space:]]*\([^+[:space:]]*\).*/\1/p' player/pubspec.yaml; }
dart_version() { sed -n "s/^const appVersion = '\(.*\)';/\1/p" player/lib/src/api.dart; }
server_version() { node -p "require('./server/package.json').version"; }
lock_version() { node -p "const l=require('./server/package-lock.json'); l.version + ' ' + l.packages[''].version"; }

if [ "${1:-}" = "--check" ]; then
  V="$(cat VERSION)"
  ok=1
  check() { if [ "$2" != "$3" ]; then echo "✗ $1: $2 (ожидалось $3)"; ok=0; else echo "✓ $1: $2"; fi; }
  check "player/pubspec.yaml" "$(pubspec_version)" "$V"
  check "player/lib/src/api.dart" "$(dart_version)" "$V"
  check "server/package.json" "$(server_version)" "$V"
  check "server/package-lock.json" "$(lock_version)" "$V $V"
  [ $ok = 1 ] || { echo "Исправить: scripts/set-version.sh $V"; exit 1; }
  exit 0
fi

V="${1:?укажите версию, например 0.4.0}"
[[ "$V" =~ ^([0-9]+)\.([0-9]+)\.([0-9]+)$ ]] || { echo "версия должна быть вида X.Y.Z" >&2; exit 1; }
# Номер сборки Android (versionCode) растёт вместе с версией: 0.3.0 -> 300, 1.2.3 -> 10203.
CODE=$(( BASH_REMATCH[1] * 10000 + BASH_REMATCH[2] * 100 + BASH_REMATCH[3] ))

echo "$V" > VERSION
sed -i.bak -E "s/^version:.*/version: $V+$CODE/" player/pubspec.yaml && rm player/pubspec.yaml.bak
sed -i.bak -E "s/^const appVersion = '.*';/const appVersion = '$V';/" player/lib/src/api.dart && rm player/lib/src/api.dart.bak
node -e "
  const fs = require('fs');
  for (const f of ['server/package.json', 'server/package-lock.json']) {
    const j = JSON.parse(fs.readFileSync(f, 'utf8'));
    j.version = '$V';
    if (j.packages && j.packages['']) j.packages[''].version = '$V';
    fs.writeFileSync(f, JSON.stringify(j, null, 2) + '\n');
  }"
echo "Версия $V (Android versionCode $CODE)"
"$0" --check
