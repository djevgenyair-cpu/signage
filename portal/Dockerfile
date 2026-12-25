FROM node:24-alpine
WORKDIR /app
COPY package*.json ./
RUN npm ci --omit=dev
COPY src ./src
COPY assets ./assets
COPY public ./public
ENV DATA_DIR=/data PORT=8090
VOLUME /data
EXPOSE 8090
CMD ["node", "src/index.js"]
