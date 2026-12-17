# Портал лицензий на Synology (Container Manager)

Нужно: DSM 7.2 и новее, пакет **Container Manager**, домен или DDNS (например `licenses.example.com`
или `имя.synology.me`), проброс портов 80 и 443 на роутере к NAS.

## 1. Папка проекта

1. **File Station** → папка `docker` → создайте `signage-portal`, в ней пустую папку `data`.
2. Скопируйте в `docker/signage-portal` файл [`portal/docker-compose.yml`](../portal/docker-compose.yml) и
   отредактируйте его (текстовым редактором DSM или на компьютере):
   - `PORTAL_ADMIN_PASSWORD` — ваш пароль входа в портал;
   - `PORTAL_URL` — будущий адрес портала с `https://`;
   - `SMTP_URL` и `MAIL_FROM` — почта, с которой уходят коды подтверждения. Для Яндекса или Mail.ru нужен
     «пароль приложения» из настроек почтового ящика; `@` в логине записывается как `%40`.

Образ `ghcr.io/djevgenyair-cpu/signage-portal:latest` собирается в GitHub Actions после слияния в main
(amd64 и arm64). Если GitHub покажет его как приватный: репозиторий → Packages → `signage-portal` →
Package settings → Change visibility → Public. Другой вариант — без образа: скопируйте всю папку `portal`
из репозитория в `docker/signage-portal`, в compose закомментируйте `image:` и раскомментируйте `build: .`.

## 2. Проект в Container Manager

**Container Manager** → **Проект** → **Создать**:
- Имя: `signage-portal`;
- Путь: `/docker/signage-portal`;
- Источник: «Использовать существующий docker-compose.yml»;
- Портал веб-службы не включайте → **Готово**. Контейнер скачается и запустится.

Проверка: `http://<IP-NAS>:8090` открывает вход в портал. В **Контейнер → signage-portal → Журнал**
есть строка «Открытый ключ проверки лицензий…»: его нужно вписать в `server/src/license-keys.js` сервера Signage (или передать серверу в `LICENSE_PUBLIC_KEY`).

## 3. HTTPS через обратный прокси DSM

1. **Панель управления → Безопасность → Сертификат → Добавить → Получить сертификат от Let's Encrypt**,
   домен `licenses.example.com` (для этого нужен открытый порт 80).
2. **Панель управления → Портал входа → Дополнительно → Обратный прокси → Создать**:
   - Источник: протокол HTTPS, имя хоста `licenses.example.com`, порт 443;
   - Назначение: протокол HTTP, имя хоста `localhost`, порт 8090.
3. **Сертификат → Настройки**: для службы `licenses.example.com` выберите новый сертификат.
4. На роутере проброс TCP 443 (и 80 для продления сертификата) на NAS.
   Порт 8090 наружу не открывайте.

Проверка: `https://licenses.example.com` открывает портал с замком в адресной строке.

## 4. Резервная копия ключа подписи

`docker/signage-portal/data/signing-key.pem` — закрытый ключ, которым подписываются все лицензии.
Добавьте папку `docker/signage-portal/data` в **Hyper Backup** (там же база ключей `portal.db`) и
храните копию отдельно от NAS. Без ключа нельзя выпускать лицензии, с ним их может выпускать кто угодно.

## 5. Обновление

**Container Manager → Проект → signage-portal → Действие → Собрать** (или «Остановить», затем
**Образ → signage-portal → Обновить** и «Запустить»). Данные в `data` сохраняются.
