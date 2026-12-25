#!/bin/sh
# Удаление TVEasy Player: sudo "/Library/Application Support/TveasyPlayer/uninstall.sh"
set -e
[ "$(id -u)" = 0 ] || { echo "Запустите через sudo"; exit 1; }
LABEL=ru.tveasy.player.agent
USER_ID=$(stat -f %u /dev/console)
for L in "$LABEL.hangcheck" "$LABEL"; do
  [ "$USER_ID" != 0 ] && launchctl bootout "gui/$USER_ID/$L" 2>/dev/null || true
  rm -f "/Library/LaunchAgents/$L.plist"
done
rm -rf "/Applications/TVEasy Player.app" "/Library/Application Support/TveasyPlayer"
rm -f /usr/local/bin/tveasy-watchdog /private/tmp/tveasy-player-watchdog.stopped
pkgutil --forget ru.tveasy.player >/dev/null 2>&1 || true
echo "TVEasy Player удалён. Кэш и настройки остались в ~/Library/Application Support (папки TveasyPlayer и ru.tveasy.player)."
