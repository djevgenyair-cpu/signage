## Плеер

| Файл | Для чего |
|---|---|
| `signage-player-setup-*.exe` | **Windows 10/11 x64.** Установщик плеера вместе со сторожем |
| `signage-player-windows-x64.zip` | Windows, переносная версия без установки |
| `signage-player_*_amd64.deb` | **Ubuntu 24.04+.** `sudo apt install ./signage-player_*_amd64.deb` |
| `signage-player-linux-x64.tar.gz` | Linux, архив без установки (нужен `libmpv2`) |
| `signage-player-*.apk` | **Android TV и Android-приставки.** Режим киоска — см. README |

**Сторож.** Плеер запускается при входе в систему и перезапускается, если его закрыли, он упал
или завис (60 секунд без «пульса»).
- Windows: значок в трее, через него можно «Остановить сторожа» (плеер продолжит работать) или
  «Закрыть плеер и сторожа». Те же пункты есть в меню «Пуск».
- Ubuntu: плеер работает как пользовательская служба systemd, остановить: `systemctl --user stop signage-player`.

Для экрана без клавиатуры включите автоматический вход пользователя.

## Сервер

| Файл | Для чего |
|---|---|
| `signage-server-setup-*.exe` | **Windows 10/11, Server 2019+ x64.** Служба «Signage Server» |
| `signage-server_*_amd64.deb` | **Ubuntu/Debian x64.** `sudo apt install ./signage-server_*_amd64.deb` |
| `signage-server_*_arm64.deb` | Ubuntu/Debian ARM64 |

Node.js уже встроен в пакеты. Сервер работает как служба: запускается при загрузке системы без
входа пользователя и перезапускается при сбое.
- Windows: установщик спрашивает порт и пароль администратора и открывает порт в брандмауэре.
  Данные хранятся в `C:\ProgramData\Signage Server`.
- Ubuntu: в конце установки выводятся адрес админки и сгенерированный пароль.
  Настройки лежат в `/etc/signage-server/signage-server.env`, данные в `/var/lib/signage-server`.

Подробности в [README](../../blob/main/README.md).

> Установщики для Windows не подписаны цифровой подписью, поэтому SmartScreen покажет
> предупреждение. Нажмите «Подробнее» → «Выполнить в любом случае».
