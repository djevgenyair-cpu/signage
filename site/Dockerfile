# Сайт gethelps.ru: статические страницы и передача запросов старых серверов Signage порталу лицензий.
FROM nginx:1.28-alpine
ENV PORTAL_UPSTREAM=http://host.docker.internal:8090 \
    PORTAL_URL=https://portal.gethelps.ru \
    NGINX_ENVSUBST_FILTER=^PORTAL_
COPY nginx.conf.template /etc/nginx/templates/default.conf.template
COPY public /usr/share/nginx/html
EXPOSE 80
