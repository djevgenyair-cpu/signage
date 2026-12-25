# Установка TVEasy на Debian и Ubuntu с нуля

Инструкция по шагам: сначала сервер (админка и хранилище роликов), затем плеер на экране.
Сервер и плеер можно ставить на разные компьютеры или на один и тот же.

| | Сервер | Плеер |
|---|---|---|
| Системы | Debian 12, 13; Ubuntu 22.04, 24.04 и новее | Debian 12, 13; Ubuntu 24.04 и новее; Raspberry Pi OS 64-bit |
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

Нужные файлы (вместо `0.10.0` — номер версии из выпуска):

| Что | amd64 | arm64 |
|---|---|---|
| Сервер | `tveasy-server_0.10.0_amd64.deb` | `tveasy-server_0.10.0_arm64.deb` |
| Плеер | `tveasy-player_0.10.0_amd64.deb` | `tveasy-player_0.10.0_arm64.deb` |

Скачать прямо на компьютер, где будете ставить (подставляет архитектуру сама):

```bash
V=0.10.0
ARCH=$(dpkg --print-architecture)
BASE=https://github.com/djevgenyair-cpu/signage/releases/download/v$V

wget "$BASE/tveasy-server_${V}_${ARCH}.deb"   # для сервера
wget "$BASE/tveasy-player_${V}_${ARCH}.deb"   # для плеера
```

Если на компьютере нет интернета — скачайте файл в браузере на другом компьютере и перенесите
на флешке или по сети: `scp tveasy-server_0.10.0_amd64.deb user@192.168.1.10:~`.

---

## 2. Сервер

### 2.1. Подготовка

Обновите систему:

```bash
sudo apt update && sudo apt upgrade -y
```

Плееры в той же сети находят сервер сами, в том числе если его IP-адрес сменится.
Но для входа в админку и для плееров в других сетях удобнее **постоянный IP-адрес**:
проще всего закрепить его за компьютером в настройках роутера (DHCP-резервирование).
Узнать текущий адрес:

```bash
hostname -I
```

### 2.2. Установка

В папке со скачанным файлом (после `wget` — текущая папка; из браузера — `~/Загрузки`) выполните:

```bash
sudo apt install ./tveasy-server_0.10.0_amd64.deb
```

`./` в начале обязательно, иначе apt будет искать пакет в интернете.

Установщик спросит **логин** и **пароль администратора** для входа в админ-панель:

- логин — латинские буквы, цифры и знаки `. _ - @` (по умолчанию `admin`);
- пароль — не короче 4 символов, латинские буквы, цифры и знаки, без пробелов и кавычек.

Если оставить пароль пустым, установщик создаст случайный и покажет его в конце:

```
  TVEasy Server установлен.
  Админка:  http://192.168.1.10:8080
  Логин:    admin
  Пароль:   Xk3mP9qL2vRt
```

**Запишите пароль.** Если сообщение потерялось, посмотреть логин и пароль, заданные при
установке, можно так:

```bash
sudo grep ADMIN_ /etc/tveasy-server/tveasy-server.env
```

Установка без вопросов (например, скриптом) — заранее задайте ответы:

```bash
echo "tveasy-server tveasy-server/admin-login string admin
tveasy-server tveasy-server/admin-password password мой-пароль" | sudo debconf-set-selections
sudo DEBIAN_FRONTEND=noninteractive apt install -y ./tveasy-server_0.10.0_amd64.deb
```

### 2.3. Проверка

```bash
systemctl status tveasy-server
```

Должно быть `enabled` (запуск при загрузке) и `active (running)`. Выход — клавиша `q`.

Откройте в браузере на любом компьютере в той же сети адрес из сообщения, например
`http://192.168.1.10:8080`, и войдите с логином и паролем.

### 2.4. Брандмауэр

Если на сервере включён брандмауэр `ufw` (обычно на Ubuntu Server), откройте порт админки и
порт автопоиска (по нему плееры находят сервер):

```bash
sudo ufw allow 8080/tcp
sudo ufw allow 41980/udp
```

Проверить, включён ли он: `sudo ufw status`. На Debian брандмауэр по умолчанию не включён.

### 2.5. Логин и пароль

Сменить логин и пароль проще всего в самой админ-панели: **Настройки → Учётные записи**
(нужно ввести текущий пароль). После смены другие браузеры выйдут из админ-панели.

**Забыли пароль?** Задайте новый в файле настроек — при перезапуске он заменит пароль,
заданный в админ-панели:

```bash
sudo nano /etc/tveasy-server/tveasy-server.env
```

```ini
ADMIN_LOGIN=admin
ADMIN_PASSWORD=новый-пароль
```

```bash
sudo systemctl restart tveasy-server
```

Пока строки `ADMIN_LOGIN` и `ADMIN_PASSWORD` в файле не меняются, действуют логин и
пароль из админ-панели — в том числе после перезагрузки и обновления.

### 2.6. Настройки: порт, размер файлов

```bash
sudo nano /etc/tveasy-server/tveasy-server.env
```

```ini
PORT=8080
MAX_UPLOAD_MB=2048
```

Сохраните (`Ctrl+O`, `Enter`, `Ctrl+X`) и перезапустите сервер:

```bash
sudo systemctl restart tveasy-server
```

Если поменяли порт, откройте новый порт в брандмауэре и смените адрес в плеерах.

### 2.7. Где что лежит

| | |
|---|---|
| База, ролики, ключ | `/var/lib/tveasy-server` |
| Настройки | `/etc/tveasy-server/tveasy-server.env` |
| Программа | `/opt/tveasy-server` (Node.js встроен) |
| Журнал | `journalctl -u tveasy-server -f` |

**Резервная копия** — это просто архив папки с данными:

```bash
sudo systemctl stop tveasy-server
sudo tar -czf ~/tveasy-backup-$(date +%F).tar.gz -C /var/lib tveasy-server
sudo systemctl start tveasy-server
```

---

## 3. Плеер

### 3.1. Подготовка компьютера

1. Установите **Debian 12/13 с рабочим столом** (GNOME или Xfce), **Ubuntu Desktop 24.04**
   или **Raspberry Pi OS 64-bit**. Создайте обычного пользователя, например `tveasy`.
2. Обновите систему:
   ```bash
   sudo apt update && sudo apt upgrade -y
   ```

### 3.2. Установка

```bash
sudo apt install ./tveasy-player_0.10.0_amd64.deb
```

apt сам доставит нужные библиотеки (видео libmpv и GTK). Запустите плеер сразу, без выхода из системы:

```bash
/opt/tveasy-player/tveasy-player-start
```

или через меню приложений → **TVEasy Player**.

### 3.3. Подключение к серверу

1. Плеер откроется на весь экран и сам найдёт сервер в сети — на экране появится
   **код из 6 символов**. Если серверов несколько, выберите нужный стрелками и Enter.
   Если сервер не находится (плеер в другой сети или порт 41980/udp закрыт брандмауэром),
   нажмите «Ввести адрес вручную» и введите адрес из шага 2.2, например `http://192.168.1.10:8080`.
2. В админке: **Экраны** — экран появится в «Ожидают подключения». Сверьте код, впишите в форму
   имя экрана, группу и плейлист и нажмите **Добавить**. (Можно и ввести код в поле «Код с экрана».)
3. Через несколько секунд плеер начнёт показ.
4. Если плейлист не выбран, назначьте его экрану или расписанию группы — плеер скачает ролики.
   Скачанное хранится на диске, и показ продолжится, даже если сервер станет недоступен.

Открыть настройки плеера во время показа (сменить сервер): клавиша **F2** или **S**.

### 3.4. Автоматический вход

Чтобы после включения питания плеер запускался без клавиатуры, включите автовход пользователя.

**Ubuntu Desktop и Debian с GNOME** — «Настройки» → «Пользователи» → «Автоматический вход».
Или вручную в файле `/etc/gdm3/custom.conf` (Ubuntu) / `/etc/gdm3/daemon.conf` (Debian):

```ini
[daemon]
AutomaticLoginEnable=true
AutomaticLogin=tveasy
```

**Debian с Xfce, LXQt (LightDM)** — в файле `/etc/lightdm/lightdm.conf`, раздел `[Seat:*]`:

```ini
[Seat:*]
autologin-user=tveasy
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
| `systemctl --user status tveasy-player` | состояние |
| `systemctl --user stop tveasy-player` | закрыть плеер, перезапусков не будет до следующего входа |
| `/opt/tveasy-player/tveasy-player-start` | запустить снова |
| `systemctl --user restart tveasy-player` | перезапустить |
| `journalctl --user -u tveasy-player -f` | журнал |

Отключить плеер для этого пользователя совсем (без автозапуска и перезапусков):
`systemctl --user mask tveasy-player`, включить обратно — `systemctl --user unmask tveasy-player`.

---

## 4. Обновление

Скачайте новые `.deb` из выпуска и установите их поверх — так же, как при первой установке:

```bash
sudo apt install ./tveasy-server_0.10.0_amd64.deb   # сервер: данные, логин и пароль сохранятся
sudo apt install ./tveasy-player_0.10.0_amd64.deb   # плеер: сервер и кэш сохранятся
```

Плеер после обновления перезапустите (`systemctl --user restart tveasy-player`) или перезагрузите компьютер.

**Переход с 0.6.0 и более ранних.** Раньше пакеты назывались `tvizion-server` и `tvizion-player`, а до 0.5.1
включительно — `signage-server` и `signage-player`. Новые заменяют
их сами. Сервер переносит базу, ролики, порт, логин и пароль в `/var/lib/tveasy-server` и
`/etc/tveasy-server/tveasy-server.env`; служба теперь `tveasy-server`. Плеер нужно привязать к экрану заново.
Остатки старого пакета сервера после проверки можно убрать: `sudo apt purge tvizion-server signage-server`.

## 5. Удаление

```bash
sudo apt remove tveasy-server     # удалить программу, данные останутся в /var/lib/tveasy-server
sudo apt purge tveasy-server      # удалить вместе с данными и настройками

sudo apt remove tveasy-player     # удалить плеер
rm -rf ~/.local/share/ru.tveasy.player   # кэш роликов и настройки плеера
```

## 6. Если что-то не работает

| Проблема | Что проверить |
|---|---|
| Админка не открывается | `systemctl status tveasy-server`; брандмауэр (`sudo ufw status`); правильный ли IP (`hostname -I`) |
| Плеер не находит сервер сам | плеер и сервер в одной сети (не гостевой Wi-Fi с изоляцией, не разные VLAN); на сервере открыт `41980/udp` (`sudo ufw allow 41980/udp`); иначе введите в админке код `XXXX-XXXX` с экрана (нужен внешний адрес сервера) или адрес на плеере вручную |
| Плеер не подключается к серверу | открывается ли `http://адрес:8080` в браузере на этом же компьютере; адрес начинается с `http://` |
| Плеер не запускается после входа | `systemctl --user status tveasy-player`; включён ли автовход; `journalctl --user -u tveasy-player -b` |
| `apt` пишет «Unable to locate package» | перед именем файла нет `./` или вы не в той папке (`ls *.deb`) |
| `apt` не находит `libmpv2` | система старее Debian 12 / Ubuntu 24.04 — обновите систему |
| Видео тормозит | на слабых платах используйте ролики 1080p, H.264 |
| Забыли пароль админки | задать новый в `/etc/tveasy-server/tveasy-server.env` (`ADMIN_PASSWORD=…`) и `sudo systemctl restart tveasy-server` — см. п. 2.5 |
