# Сайт gethelps.ru на Synology

Сайт лежит в папке [`site`](../site): страница `public/index.html`, стили, картинки и nginx. На домене
gethelps.ru раньше работал портал лицензий, и серверы Signage до 0.5.1 включительно обращаются к нему по
этому адресу. Поэтому nginx сайта передаёт такие запросы порталу:

| Путь | Что делает сайт |
|---|---|
| `/api/activate`, `/api/license`, `/api/account/attach`, `/api/account/password` | передаёт порталу (`PORTAL_UPSTREAM`) |
| `/activate`, `/invite/…` | перенаправляет (307) на `PORTAL_URL` |
| остальное `/api/…` | 404 |

## Включение

**Сначала портал должен открываться на `https://portal.gethelps.ru`.** До этого gethelps.ru не переключайте.

1. **File Station**: создайте `docker/signage-site` и положите туда [`site/docker-compose.yml`](../site/docker-compose.yml).
2. **Container Manager → Проект → Создать**: путь `/docker/signage-site`, существующий docker-compose.yml.
3. Проверьте сайт по адресу `http://<IP-NAS>:8091`, а связь с порталом командой:

   ```bash
   curl -i -X POST -H 'content-type: application/json' -d '{}' http://<IP-NAS>:8091/api/activate
   ```

   Должен прийти ответ портала в JSON с текстом ошибки, а не 502 и не 404.
4. **Панель управления → Портал входа → Дополнительно → Обратный прокси**: у правила `gethelps.ru`
   поменяйте порт назначения с 8090 на 8091.
5. Проверьте `https://gethelps.ru` и обновление лицензии на одном из серверов.

Если что-то пошло не так, верните в правиле порт 8090: портал снова будет отвечать на gethelps.ru.

## Обновление

После слияния изменений в main GitHub Actions собирает образ `ghcr.io/djevgenyair-cpu/signage-site:latest`.
**Container Manager → Проект → signage-site → Действие → Собрать**. Ссылки на скачивание сами ведут на
последний выпуск.
