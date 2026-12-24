#!/bin/sh
# Удаление TVIZION Player: sudo "/Library/Application Support/TvizionPlayer/uninstall.sh"
set -e
[ "$(id -u)" = 0 ] || { echo "Запустите через sudo"; exit 1; }
LABEL=ru.tvizion.player.agent
USER_ID=$(stat -f %u /dev/console)
for L in "$LABEL.hangcheck" "$LABEL"; do
  [ "$USER_ID" != 0 ] && launchctl bootout "gui/$USER_ID/$L" 2>/dev/null || true
  rm -f "/Library/LaunchAgents/$L.plist"
done
rm -rf "/Applications/TVIZION Player.app" "/Library/Application Support/TvizionPlayer"
rm -f /usr/local/bin/tvizion-watchdog /private/tmp/tvizion-player-watchdog.stopped
pkgutil --forget ru.tvizion.player >/dev/null 2>&1 || true
echo "TVIZION Player удалён. Кэш и настройки остались в ~/Library/Application Support (папки TvizionPlayer и ru.tvizion.player)."
