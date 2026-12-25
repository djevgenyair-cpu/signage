#!/usr/bin/env bash
# Проверка прокси для Synology: демо, портал, сайт и настоящий выпуск сертификатов через Pebble (учебный Let's Encrypt).
# Порты 80 и 443 заняты, как на NAS, а Pebble проверяет адреса через 18080 и 18443, как после переключения роутера.
# Запуск: server/cloud/proxy/test.sh <образ сервера> <образ портала>. Нужны docker compose, go, curl, jq, openssl.
set -euo pipefail
IMAGE=$1; PORTAL=$2
HERE=$(cd "$(dirname "$0")" && pwd)
DIR=$(mktemp -d); mkdir -p "$DIR/demo" "$DIR/portal" "$DIR/proxy"
HOST=$(docker network inspect bridge -f '{{(index .IPAM.Config 0).Gateway}}')
PIDS=()
cleanup() {
  kill "${PIDS[@]}" 2>/dev/null || true
  for p in proxy demo; do (cd "$DIR/$p" && docker compose -p "tveasy-$p-test" down >/dev/null 2>&1) || true; done
  docker rm -f tveasy-test-portal tveasy-test-site tveasy-test-dsm $(docker ps -aq --filter label=ru.tveasy.auto) >/dev/null 2>&1 || true
  docker network rm tveasy-auto >/dev/null 2>&1 || true
}
trap cleanup EXIT
fail() { echo "::error::$1"; docker ps -a; for c in tvizion-helper tveasy-proxy tveasy-https; do echo "--- $c"; docker logs --tail 40 "$c" 2>&1 || true; done; tail -20 "$DIR/pebble.log"; exit 1; }

V=v2.8.0; M=github.com/letsencrypt/pebble/v2
GOBIN="$DIR/bin" go install "$M/cmd/pebble@$V" "$M/cmd/pebble-challtestsrv@$V"
CERTS=$(go env GOMODCACHE)/$M@$V/test/certs
cat > "$DIR/pebble.json" <<J
{"pebble":{"listenAddress":"127.0.0.1:14000","managementListenAddress":"127.0.0.1:15000","certificate":"$CERTS/localhost/cert.pem","privateKey":"$CERTS/localhost/key.pem","httpPort":18080,"tlsPort":18443}}
J
"$DIR/bin/pebble-challtestsrv" -defaultIPv4 127.0.0.1 -defaultIPv6 "" -http01 "" -https01 "" -tlsalpn01 "" -doh "" -dns01 127.0.0.1:8053 -management 127.0.0.1:8055 >/dev/null 2>&1 & PIDS+=($!)
PEBBLE_VA_NOSLEEP=1 PEBBLE_WFE_NONCEREJECT=0 "$DIR/bin/pebble" -config "$DIR/pebble.json" -dnsserver 127.0.0.1:8053 > "$DIR/pebble.log" 2>&1 & PIDS+=($!)

docker run -d --name tveasy-test-dsm -p 80:80 -p 443:80 caddy:2-alpine caddy respond --listen :80 'dsm' >/dev/null
docker run -d --name tveasy-test-site -p 8091:80 caddy:2-alpine caddy respond --listen :80 'site' >/dev/null
docker run -d --name tveasy-test-portal -p 8090:8090 -v "$DIR/portal:/data" -e PORTAL_ADMIN_PASSWORD=pw "$PORTAL" >/dev/null
for _ in $(seq 60); do curl -fsS -o /dev/null http://localhost:8090/ 2>/dev/null && break; sleep 0.5; done
TOKEN=$(curl -fsS http://localhost:8090/api/admin/login -H 'content-type: application/json' -d '{"login":"admin","password":"pw"}' | jq -r .token)
api() { curl -fsS -X "$1" "http://localhost:8090/api/admin$2" -H "Authorization: Bearer $TOKEN" ${3:+-H 'content-type: application/json' -d "$3"}; }
until_demo() { for _ in $(seq 90); do [ "$(api GET /demos | jq "$1")" = true ] && return 0; sleep 1; done; api GET /demos | jq .demos; fail "не дождались: $1"; }

# Демо, созданное раньше с локальным адресом. Контейнер помощника — с именем до версии 0.7.0, как у первых установок.
CODE=$(api POST /demo-helper | jq -r .token)
sed -e "s#ghcr.io/djevgenyair-cpu/tveasy-server:latest#$IMAGE#" -e 's/pull_policy: always/pull_policy: never/' -e 's/: tveasy-helper/: tvizion-helper/' \
  -e "s#http://192.168.1.10:8090#http://$HOST:8090#" -e "s/вставьте-код-с-портала/$CODE/" -e "s/\"192.168.1.10\"/\"$HOST\"/" \
  -e 's/MIN_FREE_GB: "20"/MIN_FREE_GB: "1"/' -e 's/^      PORT_FROM:/      SYNC_SECONDS: "1"\n&/' "$HERE/../demo/docker-compose.yml" > "$DIR/demo/docker-compose.yml"
cd "$DIR/demo"; docker compose -p tveasy-demo-test up -d
PASS=$(api POST /demos '{"company":"Ромашка","email":"r@example.ru"}' | jq -r .password)
until_demo '.demos[0].state == "running"'
LOCAL=$(api GET /demos | jq -r '.demos[0].url'); echo "было: $LOCAL"
ID=$(curl -fsS "$LOCAL/api/player/hello" | jq -r .serverId)

# Прокси из репозитория; отличие одно: сертификаты выдаёт Pebble.
cp "$HERE"/{docker-compose.yml,proxy.Caddyfile,demo.Caddyfile} "$DIR/proxy/"
mkdir "$DIR/proxy/data"; cp "$CERTS/pebble.minica.pem" "$DIR/proxy/data/ca.pem"
sed -i 's#^\tadmin off#&\n\tacme_ca https://localhost:14000/dir\n\tacme_ca_root /data/ca.pem#' "$DIR/proxy/proxy.Caddyfile"
cd "$DIR/proxy"; docker compose -p tveasy-proxy-test up -d
sed -i 's/DOMAIN: ""/DOMAIN: "tveasy.ru"/' "$DIR/demo/docker-compose.yml"
cd "$DIR/demo"; docker compose -p tveasy-demo-test up -d
until_demo '.demos[0] | .state == "running" and .url == "https://romashka.tveasy.ru"'
for _ in $(seq 30); do docker inspect tveasy-https -f '{{json .NetworkSettings.Networks}}' | grep -q tveasy-auto && break; sleep 1; done

# «Интернет»: внешние 80 и 443 роутер направляет на 18080 и 18443.
curl -sSk https://127.0.0.1:15000/roots/0 > "$DIR/root.pem"
C=(--noproxy '*' --cacert "$DIR/root.pem" -m 20 --connect-to ::127.0.0.1:18443)
get() { curl -fsS "${C[@]}" "$@"; }
[ "$(get https://tveasy.ru/)" = site ] || fail 'сайт не открывается'
get https://portal.tveasy.ru/ | grep -q TVEasy || fail 'портал не открывается'
[ "$(curl -sS "${C[@]}" -o /dev/null -w '%{redirect_url}' https://www.tveasy.ru/x)" = https://tveasy.ru/x ] || fail 'www не ведёт на сайт'
[ "$(get https://romashka.tveasy.ru/api/player/hello | jq -r .serverId)" = "$ID" ] || fail 'у демо другой сервер'
curl -sS "${C[@]}" -o /dev/null https://net-takogo.tveasy.ru/ 2>/dev/null && fail 'сертификат выпущен для чужого имени'
curl -sS "${C[@]}" -o /dev/null https://gethelps.ru/ 2>/dev/null && fail 'сертификат выпущен для чужого домена'
[ "$(curl -sS --noproxy '*' --connect-to ::127.0.0.1:18080 -o /dev/null -w '%{redirect_url}' http://romashka.tveasy.ru/a)" = https://romashka.tveasy.ru/a ] || fail 'http не переходит на https без порта'
[ "$(curl -fsS "$LOCAL/api/player/hello" | jq -r .serverId)" = "$ID" ] || fail 'локальный адрес перестал работать'
[ "$(curl -fsS --noproxy '*' http://127.0.0.1/)" = dsm ] || fail 'порт 80 DSM задет'

# Портал и сервер видят адрес посетителя, а не прокси, и подставить чужой нельзя.
for i in $(seq 6); do S=$(curl -sS "${C[@]}" -o /dev/null -w '%{http_code}' -H "X-Forwarded-For: 203.0.113.$i" https://portal.tveasy.ru/api/admin/login -H 'content-type: application/json' -d '{"login":"admin","password":"x"}'); done
[ "$S" = 429 ] || fail 'ограничение попыток входа обходится подделкой адреса'
[ "$(curl -sS --noproxy '*' --cacert "$DIR/root.pem" --connect-to "::$HOST:18443" -o /dev/null -w '%{http_code}' https://portal.tveasy.ru/api/admin/login -H 'content-type: application/json' -d '{"login":"admin","password":"pw"}')" = 200 ] || fail 'другой посетитель заблокирован вместе с первым'

T=$(get https://romashka.tveasy.ru/api/admin/login -H 'content-type: application/json' -d "{\"login\":\"r@example.ru\",\"password\":\"$PASS\"}" | jq -r .token)
head -c 60000000 /dev/urandom > "$DIR/f.png"
get -H "Authorization: Bearer $T" -F "file=@$DIR/f.png;type=image/png" https://romashka.tveasy.ru/api/admin/media >/dev/null || fail 'большой файл не загружается'

# Прокси перезапущен без помощника (NAS перезагрузился): сайт и портал работают сразу, демо — когда поднимется помощник.
cd "$DIR/demo"; docker compose -p tveasy-demo-test stop helper >/dev/null 2>&1
get https://romashka.tveasy.ru/ >/dev/null || fail 'работающий демо-сервер зависит от помощника'
docker restart tveasy-proxy tveasy-https >/dev/null; sleep 2
get https://portal.tveasy.ru/ >/dev/null || fail 'портал зависит от помощника'
docker compose -p tveasy-demo-test start helper >/dev/null 2>&1
for _ in $(seq 20); do get https://romashka.tveasy.ru/ >/dev/null 2>&1 && break; sleep 1; done
[ "$(get https://romashka.tveasy.ru/api/player/hello | jq -r .serverId)" = "$ID" ] || fail 'после перезапуска демо не открывается'
echo 'OK: прокси, сертификаты, адреса посетителей'
