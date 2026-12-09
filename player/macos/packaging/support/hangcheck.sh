#!/bin/sh
# Проверка зависания Signage Player. Работает постоянно (launchd держит её запущенной)
# и проверяет раз в 15 с: плеер обновляет файл-пульс раз в 5 с; если пульса нет
# больше 60 с при двух проверках подряд — плеер закрывается, launchd запускает его снова.
# Свой цикл вместо StartInterval: таймеры фоновых заданий macOS может откладывать.
STOP=/private/tmp/signage-player-watchdog.stopped
BEAT="$HOME/Library/Application Support/SignagePlayer/player.heartbeat"
MARK="${TMPDIR:-/tmp}/signage-player-hang.$(id -u)"
LOGDIR="$HOME/Library/Logs/SignagePlayer"

log() {
  mkdir -p "$LOGDIR"
  echo "$(date '+%Y-%m-%d %H:%M:%S')  $*" >> "$LOGDIR/watchdog.log"
}

check() {
  if [ -e "$STOP" ]; then rm -f "$MARK"; return; fi
  PID=$(pgrep -u "$(id -u)" -x signage_player | head -1)
  if [ -z "$PID" ]; then rm -f "$MARK"; return; fi

  NOW=$(date +%s)
  if [ -f "$BEAT" ]; then AGE=$((NOW - $(stat -f %m "$BEAT"))); else AGE=99999; fi
  if [ "$AGE" -le 60 ]; then rm -f "$MARK"; return; fi

  if [ -f "$MARK" ] && [ "$(cat "$MARK")" = "$PID" ]; then
    log "нет пульса ${AGE} с — зависший плеер (pid $PID) закрывается, launchd запустит его снова"
    kill -9 "$PID"
    rm -f "$MARK"
  else
    echo "$(date '+%H:%M:%S') нет пульса ${AGE} с у pid $PID — проверю ещё раз"
    echo "$PID" > "$MARK"
  fi
}

echo "$(date '+%H:%M:%S') проверка зависания запущена (HOME=$HOME)"
while :; do
  check
  sleep 15
done
