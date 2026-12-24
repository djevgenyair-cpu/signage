#!/usr/bin/env bash
# Проверка образа сайта: страница, передача запросов порталу и перенаправления.  site/test.sh <образ>
set -euo pipefail
IMAGE="${1:?укажите образ}"
NET="site-test-$$"
trap 'docker rm -f "$NET-site" "$NET-portal" >/dev/null 2>&1; docker network rm "$NET" >/dev/null 2>&1' EXIT
docker network create "$NET" >/dev/null
# Вместо портала: отвечает методом, путём, X-Forwarded-For и телом запроса.
docker run -d --name "$NET-portal" --network "$NET" --network-alias portal node:24-alpine node -e '
  require("http").createServer((q, r) => { let b = ""; q.on("data", (c) => b += c).on("end", () => {
    r.writeHead(402, {"content-type": "application/json"}); r.end([q.method, q.url, q.headers["x-forwarded-for"], b].join(" ")); }); }).listen(8090)' >/dev/null
docker run -d --name "$NET-site" --network "$NET" -p 127.0.0.1:0:80 -e PORTAL_UPSTREAM=http://portal:8090 "$IMAGE" >/dev/null
URL="http://$(docker port "$NET-site" 80/tcp | head -1)"
fail() { echo "✗ $1"; docker logs "$NET-site"; exit 1; }
for _ in $(seq 20); do curl -fsS -o /dev/null "$URL/" 2>/dev/null && break; sleep 0.5; done

curl -fsS "$URL/" | grep -q '<html lang="ru">' || fail 'главная не открывается'
for f in site.css site.js favicon.svg robots.txt; do curl -fsS -o /dev/null "$URL/$f" || fail "нет $f"; done
for p in activate license account/attach account/password; do
  R=$(curl -sS -w ' %{http_code}' -H 'content-type: application/json' -H 'X-Forwarded-For: 203.0.113.7' -d '{"a":1}' "$URL/api/$p")
  [[ "$R" == "POST /api/$p 203.0.113.7, "*' {"a":1} 402' ]] || fail "/api/$p не доходит до портала: $R"
done
for p in /activate?code=1 /invite/abc; do
  R=$(curl -sS -o /dev/null -w '%{http_code} %{redirect_url}' "$URL$p")
  [ "$R" = "307 https://portal.gethelps.ru$p" ] || fail "$p: $R"
done
for p in /api/admin/login /api/other /nothing; do
  [ "$(curl -sS -o /dev/null -w '%{http_code}' "$URL$p")" = 404 ] || fail "$p должен давать 404"
done
echo '✓ сайт, прокси к порталу и перенаправления работают'
