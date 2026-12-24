#!/usr/bin/env bash
# Проверка образа сайта: страница и все файлы, на которые она ссылается.  site/test.sh <образ>
set -euo pipefail
IMAGE="${1:?укажите образ}"
ID=$(docker run -d -p 127.0.0.1:0:80 "$IMAGE")
trap 'docker rm -f "$ID" >/dev/null' EXIT
URL="http://$(docker port "$ID" 80/tcp | head -1)"
fail() { echo "✗ $1"; docker logs "$ID"; exit 1; }
for _ in $(seq 20); do curl -fsS -o /dev/null "$URL/" 2>/dev/null && break; sleep 0.5; done

PAGE=$(curl -fsS "$URL/")
grep -q '<html lang="ru">' <<<"$PAGE" || fail 'главная не открывается'
FILES=$( { grep -oE '(src|href)="[^":#]+"' <<<"$PAGE" | cut -d'"' -f2; curl -fsS "$URL/site.css" | grep -oE 'url\([^)]+\)' | tr -d ')' | cut -d'(' -f2; echo img/og.png; echo robots.txt; } | sort -u)
for f in $FILES; do curl -fsS -o /dev/null "$URL/$f" || fail "нет файла $f"; done
[ "$(curl -sS -o /dev/null -w '%{http_code}' "$URL/nothing")" = 404 ] || fail 'неизвестная страница должна давать 404'
echo "✓ сайт работает, файлов проверено: $(wc -w <<<"$FILES")"
