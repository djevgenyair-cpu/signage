#!/usr/bin/env bash
# Проверка автозапуска без режима киоска на запущенном эмуляторе Android 10+.
# autostart-test.sh tveasy-player.apk
set -euo pipefail

APK=$1
PKG=ru.tveasy.player
mkdir -p shots

log() { echo "$(date +%T) $*"; }
fail() { log "ОШИБКА: $*"; shot fail; perm; activity_log; adb logcat -d | grep -iE 'Tveasy(AutoStart|Return)|Background activity|FATAL|START u0.*tveasy|START u0.*HOME' | tail -40; adb logcat -d -b crash | tail -40; exit 1; }
shot() { adb exec-out screencap -p > "shots/$1.png" || true; }
top() { adb shell dumpsys activity activities | grep -m1 -E 'topResumedActivity|ResumedActivity' || true; }
on_top() { top | grep -q "$PKG/"; }
perm() { log "разрешение: $(adb shell appops get $PKG SYSTEM_ALERT_WINDOW | tr '\r\n' '  ')"; }
# Создание и пересоздание экрана плеера системой.
activity_log() { adb logcat -d -b events | grep -E "wm_(create|on_create|relaunch|on_destroy|destroy).*$PKG" | tail -20 || true; }
# Тексты на экране: Flutter отдаёт их службе доступности.
ui() { adb shell uiautomator dump /sdcard/ui.xml > /dev/null 2>&1; adb shell cat /sdcard/ui.xml | grep -oE '(text|content-desc)="[^"]+"|focused="true"' | sort -u | tr '\n' ' '; echo; }
key() { adb shell input keyevent "$1"; sleep 2; }
# На образе с сенсорным экраном первое нажатие стрелки только выключает режим касаний.
# На ТВ режима касаний нет, а «вверх» здесь ничего не меняет.
leave_touch_mode() { key KEYCODE_DPAD_UP; }
open_player() { adb shell am start -W -n $PKG/.MainActivity > /dev/null; sleep 6; on_top || fail "плеер не открылся"; }
wait_top() { for _ in $(seq "$1"); do on_top && return 0; sleep 1; done; return 1; }
wait_boot() {
  timeout 300 adb wait-for-device || { echo "эмулятор недоступен"; tail -30 emulator.log; exit 1; }
  for _ in $(seq 300); do [ "$(adb shell getprop sys.boot_completed 2>/dev/null | tr -d '\r')" = 1 ] && return 0; sleep 1; done
  echo "эмулятор не загрузился"; exit 1
}
reboot() { adb reboot; sleep 10; wait_boot; }

wait_boot
sleep 20
log "Android $(adb shell getprop ro.build.version.release), $(adb shell getprop ro.product.model)"
adb install -r "$APK"

log "1. Без разрешения: плеер сам предлагает его выдать"
open_player; shot 1-ask
log "на экране: $(ui)"
leave_touch_mode
key KEYCODE_DPAD_CENTER; sleep 3; shot 2-permission-screen
log "экран разрешения: $(top)"
log "на экране: $(ui)"
if on_top; then fail "экран разрешения не открылся"; fi
adb shell am force-stop $PKG
open_player

log "2. Без разрешения Android не даёт открыться после перезагрузки"
reboot
if wait_top 45; then fail "плеер открылся без разрешения — проверка ниже ничего не доказывает"; fi

log "3. С разрешением: после «Домой» возвращается"
adb shell appops set $PKG SYSTEM_ALERT_WINDOW allow
perm
open_player
key KEYCODE_HOME
if on_top; then fail "«Домой» не вывела из плеера"; fi
wait_top 45 || fail "плеер не вернулся после «Домой»"

log "4. После сбоя возвращается"
sleep 5
OLD=$(adb shell pidof $PKG)
adb shell am crash $PKG
sleep 1
for _ in $(seq 45); do NEW=$(adb shell pidof $PKG || true); [ -n "$NEW" ] && [ "$NEW" != "$OLD" ] && on_top && break; sleep 1; done
[ -n "$NEW" ] && [ "$NEW" != "$OLD" ] && on_top || fail "плеер не вернулся после сбоя"

log "5. После перезагрузки открывается"
# Штатная перезагрузка, как из меню приставки: Android 14 записывает выданное разрешение на диск
# не сразу, и резкая (adb reboot, выдернутое питание) его теряет.
adb shell svc power reboot || true; sleep 15; wait_boot
perm
wait_top 90 || fail "плеер не открылся после перезагрузки"
sleep 45
on_top || fail "плеер не остался на экране"
shot 3-after-boot

log "6. «Назад» открывает меню, плеер остаётся на экране"
leave_touch_mode
key KEYCODE_BACK; shot 4-back-menu
log "на экране: $(ui)"
on_top || fail "«Назад» закрыла плеер"

log "7. «Выйти из плеера»: сам не возвращается"
key KEYCODE_DPAD_DOWN; key KEYCODE_DPAD_DOWN; shot 5-exit-focused; key KEYCODE_DPAD_CENTER
sleep 3
if on_top; then fail "плеер не закрылся"; fi
if wait_top 45; then fail "плеер вернулся после намеренного выхода"; fi

log "8. После выхода и перезагрузки снова открывается"
reboot
perm
wait_top 90 || fail "плеер не открылся после выхода и перезагрузки"

log "9. Режим киоска работает как раньше"
if adb shell dpm set-device-owner $PKG/.TveasyAdminReceiver; then
  adb shell am force-stop $PKG
  open_player
  adb shell dumpsys activity activities | grep -q 'mLockTaskModeState=LOCKED' || fail "Lock Task не включился"
  key KEYCODE_HOME; on_top || fail "«Домой» вывела из киоска"
  key KEYCODE_BACK; sleep 2; on_top || fail "«Назад» вывела из киоска"
  shot 6-kiosk
  if adb shell dumpsys activity services $PKG | grep -q ReturnService; then fail "в киоске не должна работать служба возврата"; fi
else
  log "владелец устройства на этом образе не назначается — киоск не проверен"
fi
log OK
