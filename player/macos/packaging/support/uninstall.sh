#!/bin/sh
# Удаление TVIZION Player: sudo "/Library/Application Support/SignagePlayer/uninstall.sh"
set -e
[ "$(id -u)" = 0 ] || { echo "Запустите через sudo"; exit 1; }
LABEL=com.simplesignage.signage-player
USER_ID=$(stat -f %u /dev/console)
for L in "$LABEL.hangcheck" "$LABEL"; do
  [ "$USER_ID" != 0 ] && launchctl bootout "gui/$USER_ID/$L" 2>/dev/null || true
  rm -f "/Library/LaunchAgents/$L.plist"
done
rm -rf "/Applications/TVIZION Player.app" "/Applications/Signage Player.app" "/Library/Application Support/SignagePlayer"
rm -f /usr/local/bin/signage-watchdog /private/tmp/signage-player-watchdog.stopped
pkgutil --forget "$LABEL" >/dev/null 2>&1 || true
echo "TVIZION Player удалён. Кэш и настройки остались в ~/Library/Application Support (папки SignagePlayer и com.simplesignage.signagePlayer)."
