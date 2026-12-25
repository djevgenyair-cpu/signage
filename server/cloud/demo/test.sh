#!/usr/bin/env bash
# Проверка демо от портала до сертификата: портал, помощник и Caddy в Docker.
# Запуск: server/cloud/demo/test.sh <образ сервера> <образ портала>. Нужны docker compose, curl, jq, порты 443, 8090, 8101, 8201.
set -euo pipefail
IMAGE=$1; PORTAL=$2
HERE=$(cd "$(dirname "$0")" && pwd)
DIR=$(mktemp -d); mkdir -p "$DIR/demo" "$DIR/portal"
HOST=$(docker network inspect bridge -f '{{(index .IPAM.Config 0).Gateway}}')
export COMPOSE_PROJECT_NAME=tveasy-demo-test
cleanup() {
  (cd "$DIR/demo" && docker compose down >/dev/null 2>&1) || true
  docker rm -f tveasy-test-portal tveasy-https tveasy-manual $(docker ps -aq --filter label=ru.tveasy.auto) >/dev/null 2>&1 || true
  docker network rm tveasy-auto >/dev/null 2>&1 || true
}
trap cleanup EXIT
fail() { echo "::error::$1"; docker ps -a; for c in tveasy-test-portal tveasy-helper tveasy-https tveasy-auto-romashka; do echo "--- $c"; docker logs --tail 30 "$c" 2>&1 || true; done; exit 1; }

docker run -d --name tveasy-test-portal -p 8090:8090 -v "$DIR/portal:/data" -e PORTAL_ADMIN_PASSWORD=pw "$PORTAL" >/dev/null
for _ in $(seq 60); do curl -fsS -o /dev/null http://localhost:8090/ 2>/dev/null && break; sleep 0.5; done
TOKEN=$(curl -fsS http://localhost:8090/api/admin/login -H 'content-type: application/json' -d '{"login":"admin","password":"pw"}' | jq -r .token)
api() { curl -fsS -X "$1" "http://localhost:8090/api/admin$2" -H "Authorization: Bearer $TOKEN" ${3:+-H 'content-type: application/json' -d "$3"}; }
# Ждёт, пока выражение jq для списка серверов не станет истинным.
until_demo() { for _ in $(seq 90); do [ "$(api GET /demos | jq "$1")" = true ] && return 0; sleep 1; done; api GET /demos | jq .demos; fail "не дождались: $1"; }

KEY=$(api GET /settings | jq -r .publicKey)
CODE=$(api POST /demo-helper | jq -r .token)
# Ключ проверки лицензий зашит в сервер, настройкой его не задать: для пробного портала собираем образ с его ключом.
docker build -q -t tveasy-server:demo-test - >/dev/null <<EOF
FROM $IMAGE
RUN sed -i "s#^export const TRUSTED_LICENSE_KEYS = \\[#&'$KEY',#" src/license-keys.js && grep -q "$KEY" src/license-keys.js
EOF
IMAGE=tveasy-server:demo-test
sed -e "s#ghcr.io/djevgenyair-cpu/tveasy-server:latest#$IMAGE#" -e 's/pull_policy: always/pull_policy: never/' \
  -e "s#http://192.168.1.10:8090#http://$HOST:8090#" -e "s/вставьте-код-с-портала/$CODE/" -e "s/\"192.168.1.10\"/\"$HOST\"/" \
  -e 's/MIN_FREE_GB: "20"/MIN_FREE_GB: "1"/' -e "s/^      PORT_FROM:/      SYNC_SECONDS: \"1\"\n&/" \
  "$HERE/docker-compose.yml" > "$DIR/demo/docker-compose.yml"
docker run -d --name tveasy-manual -p 8101:8080 "$IMAGE" >/dev/null # клиент, заведённый вручную
cd "$DIR/demo"; docker compose up -d

MADE=$(api POST /demos '{"company":"ООО «Ромашка»","email":"r@example.ru"}'); ID=$(jq -r .id <<<"$MADE"); PASS=$(jq -r .password <<<"$MADE")
until_demo '.demos[0] | .state == "running" and .phase == "demo"'
URL=$(api GET /demos | jq -r '.demos[0].url'); echo "создан: $URL"
login() { curl -fsSk "$@" -H 'content-type: application/json' -d "{\"login\":\"r@example.ru\",\"password\":\"$PASS\"}" | jq -r .token; }
T=$(login "$URL/api/admin/login") || fail 'не входит с паролем с портала'
head -c 2000000 /dev/urandom > "$DIR/f.png"
curl -fsS -H "Authorization: Bearer $T" -F "file=@$DIR/f.png;type=image/png" "$URL/api/admin/media" >/dev/null || fail 'файл не загружается'
curl -fsS -X POST -H "Authorization: Bearer $T" "$URL/api/admin/license/refresh" >/dev/null || fail 'лицензия не обновляется'
[ "$(curl -fsS -H "Authorization: Bearer $T" "$URL/api/admin/license" | jq -c '[.maxDisplays,.maxStorageGb]')" = '[3,5]' ] || fail 'в лицензии нет демо'
[ "$(curl -fsS -H "Authorization: Bearer $T" "$URL/api/admin/info" | jq -r .publicUrl)" = "$URL" ] || fail 'внешний адрес не задан'

api POST "/demos/$ID/stop" '{}' >/dev/null; until_demo '.demos[0].state == "stopped"'
curl -fsS -m 3 -o /dev/null "$URL" 2>/dev/null && fail 'сервер не остановлен'
api POST "/demos/$ID/start" '{}' >/dev/null; until_demo '.demos[0].state == "running"'

# Адреса в интернете: тот же помощник с доменом и Caddy с Caddyfile из репозитория (сертификаты свои, не Let's Encrypt).
sed -i -e 's/DOMAIN: ""/DOMAIN: "tveasy.ru"/' docker-compose.yml
sed 's/^\ttls {/\ttls internal {/' "$HERE/../Caddyfile" > "$DIR/Caddyfile"
docker run -d --name tveasy-https -p 443:443 -v "$DIR/Caddyfile:/etc/caddy/Caddyfile:ro" caddy:2-alpine >/dev/null
docker compose up -d; until_demo '.demos[0] | .state == "running" and .url == "https://romashka.tveasy.ru"'
R=(--noproxy '*' --resolve '*:443:127.0.0.1') # только этот компьютер: настоящий домен не нужен
for _ in $(seq 30); do curl -fsSk "${R[@]}" -o /dev/null https://romashka.tveasy.ru/ 2>/dev/null && break; sleep 1; done
T=$(login "${R[@]}" https://romashka.tveasy.ru/api/admin/login) || fail 'не открывается по адресу с HTTPS'
[ "$(curl -fsSk "${R[@]}" -H "Authorization: Bearer $T" https://romashka.tveasy.ru/api/admin/media | jq length)" = 1 ] || fail 'после пересоздания пропал файл'
curl -sk -m 5 "${R[@]}" -o /dev/null https://net-takogo.tveasy.ru/ && fail 'сертификат выпущен для чужого имени'

api DELETE "/demos/$ID" '{"confirm":"romashka"}' >/dev/null; until_demo '.demos[0].state == "trash"'
[ -z "$(docker ps -aq --filter name=tveasy-auto-romashka)" ] || fail 'контейнер не удалён'
docker compose exec -T helper test -f "/cloud/trash/$ID/signage.db" || fail 'данных нет в корзине'
api POST "/demos/$ID/restore" '{}' >/dev/null; until_demo '.demos[0].state == "running"'
T=$(login "${R[@]}" https://romashka.tveasy.ru/api/admin/login)
[ "$(curl -fsSk "${R[@]}" -H "Authorization: Bearer $T" https://romashka.tveasy.ru/api/admin/media | jq length)" = 1 ] || fail 'после возврата пропал файл'

# Проект помощника остановили и собрали заново: серверы демо и клиент, заведённый вручную, не затронуты.
docker compose down
curl -fsSk "${R[@]}" -o /dev/null https://romashka.tveasy.ru/ || fail 'демо зависит от помощника'
[ "$(docker inspect tveasy-manual -f '{{.State.Running}} {{.RestartCount}}')" = 'true 0' ] || fail 'затронут клиент, заведённый вручную'
echo 'OK: демо, остановка, HTTPS, корзина и возврат'
