#!/usr/bin/env bash
# Проверка облачных серверов: два клиента рядом с обычным сервером, копии и перенос на «арендованный» сервер с HTTPS.
# Запуск: server/cloud/test.sh <образ сервера>. Нужны docker compose, curl, jq и свободные порты 80, 443, 8080, 8101, 8102.
set -euo pipefail
IMAGE=$1
HERE=$(cd "$(dirname "$0")" && pwd)
DIR=$(mktemp -d); NAS=$DIR/nas; VPS=$DIR/vps
mkdir -p "$NAS/clients/demo" "$NAS/clients/romashka" "$VPS/clients"
cleanup() {
  docker rm -f tvizion-own >/dev/null 2>&1 || true
  for d in "$NAS" "$VPS"; do (cd "$d" && docker compose down >/dev/null 2>&1) || true; done
}
trap cleanup EXIT
fail() { echo "::error::$1"; docker ps -a; (cd "$NAS" && docker compose logs) || true; (cd "$VPS" && docker compose logs) || true; exit 1; }
wait_for() { for _ in $(seq 40); do curl -fsSk -o /dev/null "$@" 2>/dev/null && return 0; sleep 1; done; fail "не отвечает: $*"; }

# Второй клиент добавляется так, как написано в инструкции: копия блока demo с другим именем и портом.
sed -e "s#ghcr.io/djevgenyair-cpu/tvizion-server:latest#$IMAGE#" -e 's/pull_policy: always/pull_policy: never/' \
  "$HERE/docker-compose.yml" > "$NAS/docker-compose.yml"
sed -n '/^  demo:/,$p' "$NAS/docker-compose.yml" | sed -e 's/demo/romashka/g' -e 's/8101/8102/' > "$DIR/block"
cat "$DIR/block" >> "$NAS/docker-compose.yml"

# Собственный сервер владельца NAS: сеть хоста, порт 8080, автопоиск.
docker run -d --name tvizion-own --network host -e PORT=8080 -e LICENSE_PORTAL_URL= "$IMAGE" >/dev/null
cd "$NAS"; docker compose up -d
wait_for http://localhost:8080/; wait_for http://localhost:8101/; wait_for http://localhost:8102/
id() { curl -fsSk "$@" | jq -r .serverId; }
OWN=$(id http://localhost:8080/api/player/hello)
DEMO=$(id http://localhost:8101/api/player/hello)
ROMASHKA=$(id http://localhost:8102/api/player/hello)
[ "$OWN" != "$DEMO" ] && [ "$DEMO" != "$ROMASHKA" ] || fail 'у серверов одинаковые номера'

docker run --rm --network host -e OWN="$OWN" "$IMAGE" node -e '
  const s = require("dgram").createSocket("udp4"); const ids = new Set();
  s.on("message", (m) => ids.add(JSON.parse(m).id));
  s.bind(() => { s.setBroadcast(true); s.send("SIGNAGE_DISCOVER 1", 41980, "255.255.255.255"); });
  setTimeout(() => { console.log("на автопоиск ответили:", [...ids]); process.exit(ids.size === 1 && ids.has(process.env.OWN) ? 0 : 1); }, 2000);' \
  || fail 'на автопоиск должен отвечать только собственный сервер'

login() { curl -fsSk "$@" -H 'content-type: application/json' -d '{"login":"client@example.com","password":"смените-этот-пароль"}' | jq -r .token; }
TOKEN=$(login http://localhost:8102/api/admin/login)
head -c 3000000 /dev/urandom > "$DIR/file.png"
curl -fsS -H "Authorization: Bearer $TOKEN" -F "file=@$DIR/file.png;type=image/png" http://localhost:8102/api/admin/media >/dev/null
[ "$(curl -fsS -H "Authorization: Bearer $TOKEN" http://localhost:8102/api/admin/info | jq -r .publicUrl)" = https://romashka.tvizion.ru ] || fail 'внешний адрес не задан'
[ "$(curl -fsS -H "Authorization: Bearer $TOKEN" http://localhost:8102/api/admin/storage | jq -r .limit)" = 1073741824 ] || fail 'нет облачного лимита места'

# «Скопировать сейчас» — перезапуск контейнера backup.
docker compose restart backup
for _ in $(seq 20); do [ -f backups/latest/romashka/signage.db ] && ls backups/latest/romashka/media/* >/dev/null 2>&1 && break; sleep 1; done
sleep 1
[ "$(stat -c %a backups/latest/romashka/secret)" = 644 ] || fail 'secret не прочитать из File Station'
[ "$(stat -c %h backups/latest/romashka/media/*)" = 3 ] || fail 'ролики в копиях занимают место повторно'

# Перенос: останавливаем, на новый сервер едут настройки и backups/latest.
docker compose down
cp docker-compose.yml "$VPS/"; cp -r backups/latest/. "$VPS/clients/"
cp "$HERE/docker-compose.https.yml" "$HERE/Caddyfile" "$VPS/"
sed -n '/^demo\./,/^}/p' "$HERE/Caddyfile" | sed 's/demo/romashka/g' >> "$VPS/Caddyfile"
sed -i 's/^\treverse_proxy \(demo\|romashka\):/\ttls internal\n&/' "$VPS/Caddyfile" # в проверке сертификаты свои, а не Let's Encrypt
printf 'BIND=127.0.0.1\nCOMPOSE_FILE=docker-compose.yml:docker-compose.https.yml\n' > "$VPS/.env"
cd "$VPS"; docker compose up -d
R=(--resolve romashka.tvizion.ru:443:127.0.0.1)
wait_for "${R[@]}" https://romashka.tvizion.ru/
[ "$(id "${R[@]}" https://romashka.tvizion.ru/api/player/hello)" = "$ROMASHKA" ] || fail 'после переноса изменился номер сервера'
TOKEN=$(login "${R[@]}" https://romashka.tvizion.ru/api/admin/login)
MEDIA=$(curl -fsSk "${R[@]}" -H "Authorization: Bearer $TOKEN" https://romashka.tvizion.ru/api/admin/media | jq -r '.[0].id')
curl -fsSk "${R[@]}" -H "Authorization: Bearer $TOKEN" "https://romashka.tvizion.ru/api/admin/media/$MEDIA/file" | cmp - "$DIR/file.png" || fail 'файл после переноса отличается'
docker port tvizion-romashka | grep -q '^8080/tcp -> 127.0.0.1:8102$' || fail 'порт клиента открыт наружу'
echo 'OK: облачные серверы, копии и перенос'
