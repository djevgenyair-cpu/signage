# Сервер Signage на Synology (Container Manager)

Нужно: DSM 7.2 и новее, пакет **Container Manager** и постоянный IP-адрес NAS в локальной сети.
Готовый образ `ghcr.io/djevgenyair-cpu/signage-server:latest` (amd64 и arm64) собирается в GitHub Actions
после слияния в main.

## 1. Папка проекта

1. **File Station** → папка `docker` → создайте `signage-server`, в ней пустую папку `data`.
2. Скопируйте в `docker/signage-server` файл [`server/docker-compose.yml`](../server/docker-compose.yml) и
   отредактируйте его (текстовым редактором DSM или на компьютере):
   - `ADMIN_LOGIN` — ваш e-mail: логин админки и аккаунт лицензий;
   - `ADMIN_PASSWORD` — ваш пароль (знак `$` пишется дважды: `$$`);
   - `PORT` — оставьте `8080` или укажите другой, если порт на NAS занят.

## 2. Проект в Container Manager

**Container Manager** → **Проект** → **Создать**:
- Имя: `signage-server`;
- Путь: `/docker/signage-server`;
- Источник: «Использовать существующий docker-compose.yml»;
- Портал веб-службы не включайте → **Готово**. Образ скачается, контейнер запустится.

Проверка: `http://<IP-NAS>:8080` открывает вход в админку.

Если на NAS включён брандмауэр (**Панель управления → Безопасность → Брандмауэр**), разрешите порт
админки (TCP 8080) и UDP 41980: по нему плееры сами находят сервер.

Если скачать образ не удаётся (`denied` или `unauthorized`), он закрыт. Владелец репозитория открывает его один
раз: GitHub → профиль → Packages → `signage-server` → Package settings → Change visibility → Public.

## 3. Обновление

**Container Manager → Образ**: у `signage-server` появится «Доступно обновление» → **Обновить**.
Другой способ: **Проект → signage-server → Остановить**, затем **Собрать**. Данные в `data` сохраняются.

Если сервер раньше собирался на NAS из исходников, остановите проект, замените `docker-compose.yml` новым
(перенесите в него свои логин, пароль и порт) и нажмите **Собрать**. Папку `data` не трогайте,
а `src`, `public`, `Dockerfile` и `package*.json` можно удалить.

## 4. Резервная копия

Добавьте папку `docker/signage-server/data` в **Hyper Backup**: там база, ролики и лицензия.

## Забыли пароль

Укажите в `docker-compose.yml` новый `ADMIN_PASSWORD`, не совпадающий с прежним значением, затем
остановите проект и нажмите **Собрать**.
