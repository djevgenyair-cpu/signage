# Установка Signage на Debian и Ubuntu с нуля

Инструкция по шагам: сначала сервер (админка и хранилище роликов), затем плеер на экране.
Сервер и плеер можно ставить на разные компьютеры или на один и тот же.

| | Сервер | Плеер |
|---|---|---|
| Системы | Debian 11, 12, 13; Ubuntu 22.04, 24.04 и новее | Debian 12, 13; Ubuntu 24.04 и новее; Raspberry Pi OS 64-bit |
| Процессор | x86-64 (amd64) или ARM64 | x86-64 (amd64) или ARM64 |
| Рабочий стол | не нужен (подходит серверная установка) | нужен: GNOME, KDE, Xfce, LXQt или стол Raspberry Pi OS |
| Ресурсы | 1 ГБ ОЗУ; на диске — место под ролики | 2 ГБ ОЗУ, видео с аппаратным ускорением |
| Сеть | постоянный IP-адрес в локальной сети | доступ к серверу по сети |

---

## 1. Скачать файлы

Все файлы лежат в выпуске на GitHub:
**https://github.com/djevgenyair-cpu/signage/releases/latest**

Узнайте архитектуру компьютера:

```bash
dpkg --print-architecture      # amd64 или arm64
```

Нужные файлы (вместо `0.3.0` — номер версии из выпуска):

| Что | amd64 | arm64 |
|---|---|---|
| Сервер | `signage-server_0.3.0_amd64.deb` | `signage-server_0.3.0_arm64.deb` |
| Плеер | `signage-player_0.3.0_amd64.deb` | `signage-player_0.3.0_arm64.deb` |

Если репозиторий приватный, по прямой ссылке через `wget` файл не скачается. Есть три способа:

- **через браузер** на этом компьютере: войдите в GitHub, откройте выпуск, нажмите на файл;
- **с другого компьютера**: скачайте в браузере и перенесите на флешке или командой
  `scp signage-server_0.3.0_amd64.deb user@192.168.1.10:~`;
- **через GitHub CLI**:
  ```bash
  sudo apt install gh
  gh auth login
  gh release download --repo djevgenyair-cpu/signage --pattern "signage-server_*_$(dpkg --print-architecture).deb"
  ```

---

## 2. Сервер

### 2.1. Подготовка

Обновите систему:

```bash
sudo apt update && sudo apt upgrade -y
```

Серверу нужен **постоянный IP-адрес**, иначе плееры потеряют его после перезагрузки роутера.
Проще всего закрепить адрес за компьютером в настройках роутера (DHCP-резервирование).
Узнать текущий адрес:

```bash
hostname -I
```

### 2.2. Установка

Перейдите в папку со скачанным файлом (обычно `~/Загрузки` или `~/Downloads`) и выполните:

```bash
cd ~/Загрузки
sudo apt install ./signage-server_0.3.0_amd64.deb
```

`./` в начале обязательно, иначе apt будет искать пакет в интернете.

В конце установки появится сообщение:

```
  Signage server установлен.
  Админка:  http://192.168.1.10:8080
  Пароль:   Xk3mP9qL2vRt
```

**Запишите пароль.** Если сообщение потерялось, посмотреть пароль можно так:

```bash
sudo grep ADMIN_PASSWORD /etc/signage-server/signage-server.env
```

### 2.3. Проверка

```bash
systemctl status signage-server
```

Должно быть `enabled` (запуск при загрузке) и `active (running)`. Выход — клавиша `q`.

Откройте в браузере на любом компьютере в той же сети адрес из сообщения, например
`http://192.168.1.10:8080`, и войдите с паролем.

### 2.4. Брандмауэр

Если на сервере включён брандмауэр `ufw` (обычно на Ubuntu Server), откройте порт:

```bash
sudo ufw allow 8080/tcp
```

Проверить, включён ли он: `sudo ufw status`. На Debian брандмауэр по умолчанию не включён.

### 2.5. Настройки: пароль, порт, размер файлов

```bash
sudo nano /etc/signage-server/signage-server.env
```

```ini
ADMIN_PASSWORD=новый-пароль
PORT=8080
MAX_UPLOAD_MB=2048
```

Сохраните (`Ctrl+O`, `Enter`, `Ctrl+X`) и перезапустите сервер:

```bash
sudo systemctl restart signage-server
```

Если поменяли порт, откройте новый порт в брандмауэре и смените адрес в плеерах.

### 2.6. Где что лежит

| | |
|---|---|
| База, ролики, ключ | `/var/lib/signage-server` |
| Настройки | `/etc/signage-server/signage-server.env` |
| Программа | `/opt/signage-server` (Node.js встроен) |
| Журнал | `journalctl -u signage-server -f` |

**Резервная копия** — это просто архив папки с данными:

```bash
sudo systemctl stop signage-server
sudo tar -czf ~/signage-backup-$(date +%F).tar.gz -C /var/lib signage-server
sudo systemctl start signage-server
```

---

## 3. Плеер

### 3.1. Подготовка компьютера

1. Установите **Debian 12/13 с рабочим столом** (GNOME или Xfce), **Ubuntu Desktop 24.04**
   или **Raspberry Pi OS 64-bit**. Создайте обычного пользователя, например `signage`.
2. Обновите систему:
   ```bash
   sudo apt update && sudo apt upgrade -y
   ```

### 3.2. Установка

```bash
cd ~/Загрузки
sudo apt install ./signage-player_0.3.0_amd64.deb
```

apt сам доставит нужные библиотеки (видео libmpv и GTK). Запустите плеер сразу, без выхода из системы:

```bash
/opt/signage-player/signage-player-start
```

или через меню приложений → **Signage Player**.

### 3.3. Подключение к серверу

1. Плеер откроется на весь экран и попросит **адрес сервера**: введите адрес из шага 2.2,
   например `http://192.168.1.10:8080`.
2. На экране появится **код из 6 символов**.
3. В админке: **Экраны → Добавить экран** — введите код, имя экрана и, если нужно, группу.
4. Назначьте экрану плейлист или расписание — плеер скачает ролики и начнёт показ.
   Скачанное хранится на диске, и показ продолжится, даже если сервер станет недоступен.

Открыть настройки плеера во время показа (сменить сервер): клавиша **F2** или **S**.

### 3.4. Автоматический вход

Чтобы после включения питания плеер запускался без клавиатуры, включите автовход пользователя.

**Ubuntu Desktop и Debian с GNOME** — «Настройки» → «Пользователи» → «Автоматический вход».
Или вручную в файле `/etc/gdm3/custom.conf` (Ubuntu) / `/etc/gdm3/daemon.conf` (Debian):

```ini
[daemon]
AutomaticLoginEnable=true
AutomaticLogin=signage
```

**Debian с Xfce, LXQt (LightDM)** — в файле `/etc/lightdm/lightdm.conf`, раздел `[Seat:*]`:

```ini
[Seat:*]
autologin-user=signage
```

**Raspberry Pi OS** — `sudo raspi-config` → System Options → Boot / Auto Login → Desktop Autologin.

### 3.5. Экран не должен гаснуть

Плеер сам просит систему не выключать экран, но надёжнее отключить это и в настройках.

```bash
# Не уходить в сон (для всех рабочих столов):
sudo systemctl mask sleep.target suspend.target hibernate.target hybrid-sleep.target

# GNOME (Ubuntu Desktop, Debian GNOME) — выполнить от пользователя плеера:
gsettings set org.gnome.desktop.session idle-delay 0
gsettings set org.gnome.desktop.screensaver lock-enabled false
gsettings set org.gnome.settings-daemon.plugins.power sleep-inactive-ac-type 'nothing'
```

**Xfce**: «Настройки» → «Менеджер питания» → вкладка «Экран»: все таймеры — «Никогда»;
«Хранитель экрана» — выключить.

Отключите также автоматическую блокировку экрана и уведомления об обновлениях, которые могут
всплывать поверх показа.

### 3.6. Перезагрузите и проверьте

```bash
sudo reboot
```

После перезагрузки компьютер должен сам войти в систему, а плеер — открыться и продолжить показ.

### 3.7. Сторож

Плеер работает как служба systemd. Если его закрыли, он упал или завис больше чем на 60 секунд,
systemd запустит его снова через 3 секунды.

| Команда | Что делает |
|---|---|
| `systemctl --user status signage-player` | состояние |
| `systemctl --user stop signage-player` | закрыть плеер, перезапусков не будет до следующего входа |
| `/opt/signage-player/signage-player-start` | запустить снова |
| `systemctl --user restart signage-player` | перезапустить |
| `journalctl --user -u signage-player -f` | журнал |

Отключить плеер для этого пользователя совсем (без автозапуска и перезапусков):
`systemctl --user mask signage-player`, включить обратно — `systemctl --user unmask signage-player`.

---

## 4. Обновление

Скачайте новые `.deb` из выпуска и установите их поверх — так же, как при первой установке:

```bash
sudo apt install ./signage-server_0.4.0_amd64.deb   # сервер: данные и пароль сохранятся
sudo apt install ./signage-player_0.4.0_amd64.deb   # плеер: сервер и кэш сохранятся
```

Плеер после обновления перезапустите (`systemctl --user restart signage-player`) или перезагрузите компьютер.

## 5. Удаление

```bash
sudo apt remove signage-server     # удалить программу, данные останутся в /var/lib/signage-server
sudo apt purge signage-server      # удалить вместе с данными и настройками

sudo apt remove signage-player     # удалить плеер
rm -rf ~/.local/share/com.simplesignage.signage_player   # кэш роликов и настройки плеера
```

## 6. Если что-то не работает

| Проблема | Что проверить |
|---|---|
| Админка не открывается | `systemctl status signage-server`; брандмауэр (`sudo ufw status`); правильный ли IP (`hostname -I`) |
| Плеер не подключается к серверу | открывается ли `http://адрес:8080` в браузере на этом же компьютере; адрес начинается с `http://` |
| Плеер не запускается после входа | `systemctl --user status signage-player`; включён ли автовход; `journalctl --user -u signage-player -b` |
| `apt` пишет «Unable to locate package» | перед именем файла нет `./` или вы не в той папке (`ls *.deb`) |
| `apt` не находит `libmpv2` | система старее Debian 12 / Ubuntu 24.04 — обновите систему |
| Видео тормозит | на слабых платах используйте ролики 1080p, H.264 |
| Забыли пароль админки | `sudo grep ADMIN_PASSWORD /etc/signage-server/signage-server.env` |
