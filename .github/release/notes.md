## Плеер

| Файл | Для чего |
|---|---|
| `signage-player-setup-*.exe` | **Windows 10/11 x64.** Установщик плеера вместе со сторожем |
| `signage-player-windows-x64.zip` | Windows, переносная версия без установки |
| `signage-player_*_amd64.deb` | **Debian 12/13, Ubuntu 24.04+ (x86-64).** `sudo apt install ./signage-player_*_amd64.deb` |
| `signage-player_*_arm64.deb` | **Debian 12/13, Ubuntu 24.04+, Raspberry Pi OS 64-bit (ARM64)** |
| `signage-player-linux-*.tar.gz` | Linux amd64/arm64, архив без установки (нужен `libmpv2`) |
| `signage-player-*.pkg` | **macOS 12+ (Intel и Apple Silicon).** Установщик плеера вместе со сторожем |
| `signage-player-*.apk` | **Android TV и Android-приставки.** Режим киоска — см. README |

**Сторож.** Плеер запускается при входе в систему и перезапускается, если его закрыли, он упал
или завис (60 секунд без «пульса»).
- Windows: значок в трее, через него можно «Остановить сторожа» (плеер продолжит работать) или
  «Закрыть плеер и сторожа». Те же пункты есть в меню «Пуск».
- Debian/Ubuntu: плеер работает как пользовательская служба systemd, остановить: `systemctl --user stop signage-player`.
- macOS: сторож работает через launchd. Остановить его можно в меню «Сторож» (подведите курсор к верху экрана)
  или командой `signage-watchdog stop-watchdog`, а закрыть плеер вместе со сторожем — командой `signage-watchdog stop`.

Для экрана без клавиатуры включите автоматический вход пользователя.

## Сервер

| Файл | Для чего |
|---|---|
| `signage-server-setup-*.exe` | **Windows 10/11, Server 2019+ x64.** Служба «Signage Server» |
| `signage-server_*_amd64.deb` | **Debian 12+, Ubuntu 22.04+ (x86-64).** `sudo apt install ./signage-server_*_amd64.deb` |
| `signage-server_*_arm64.deb` | **Debian 12+, Ubuntu 22.04+, Raspberry Pi OS 64-bit (ARM64)** |

Node.js уже встроен в пакеты. Сервер работает как служба: запускается при загрузке системы без
входа пользователя и перезапускается при сбое.
- Windows: установщик спрашивает порт и пароль администратора и открывает порт в брандмауэре.
  Данные хранятся в `C:\ProgramData\Signage Server`.
- Ubuntu: в конце установки выводятся адрес админки и сгенерированный пароль.
  Настройки лежат в `/etc/signage-server/signage-server.env`, данные в `/var/lib/signage-server`.

Пошаговая установка на Debian и Ubuntu: [docs/install-debian-ubuntu.md](../../blob/main/docs/install-debian-ubuntu.md).
Подробности в [README](../../blob/main/README.md).

> Установщик для macOS не подписан и не заверен Apple, поэтому при первом открытии щёлкните
> правой кнопкой → «Открыть» или разрешите его в «Системные настройки» → «Конфиденциальность и безопасность».
>
> Установщики для Windows не подписаны цифровой подписью, поэтому SmartScreen покажет
> предупреждение. Нажмите «Подробнее» → «Выполнить в любом случае».
