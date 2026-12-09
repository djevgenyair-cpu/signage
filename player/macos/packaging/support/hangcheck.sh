#!/bin/sh
# Проверка зависания Signage Player (запускается launchd раз в 30 с).
# Плеер раз в 5 с обновляет файл-пульс. Если пульса нет больше 60 с при двух
# проверках подряд — плеер закрывается, и launchd запускает его снова.
STOP=/private/tmp/signage-player-watchdog.stopped
BEAT="$HOME/Library/Application Support/SignagePlayer/player.heartbeat"
MARK="${TMPDIR:-/tmp}/signage-player-hang.$(id -u)"
LOGDIR="$HOME/Library/Logs/SignagePlayer"

log() {
  mkdir -p "$LOGDIR"
  echo "$(date '+%Y-%m-%d %H:%M:%S')  $*" >> "$LOGDIR/watchdog.log"
}

if [ -e "$STOP" ]; then rm -f "$MARK"; exit 0; fi
PID=$(pgrep -u "$(id -u)" -x signage_player | head -1)
if [ -z "$PID" ]; then rm -f "$MARK"; exit 0; fi

NOW=$(date +%s)
if [ -f "$BEAT" ]; then AGE=$((NOW - $(stat -f %m "$BEAT"))); else AGE=99999; fi
if [ "$AGE" -le 60 ]; then rm -f "$MARK"; exit 0; fi

if [ -f "$MARK" ] && [ "$(cat "$MARK")" = "$PID" ]; then
  log "нет пульса ${AGE} с — зависший плеер (pid $PID) закрывается, launchd запустит его снова"
  kill -9 "$PID"
  rm -f "$MARK"
else
  echo "$PID" > "$MARK"
fi
