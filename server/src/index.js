import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import Fastify from 'fastify';
import multipart from '@fastify/multipart';
import fastifyStatic from '@fastify/static';
import { openDb } from './db.js';
import { createAuth } from './auth.js';
import { createLicense } from './license.js';
import { createExcess } from './excess.js';
import { removeExpired } from './expiry.js';
import { startDiscovery } from './discovery.js';
import { createPairing } from './pairing.js';
import { createStorage } from './storage.js';
import { createSubscription } from './subscription.js';
import adminRoutes from './routes/admin.js';
import playerRoutes from './routes/player.js';

const here = path.dirname(fileURLToPath(import.meta.url));
const DATA_DIR = path.resolve(process.env.DATA_DIR || path.join(here, '..', 'data'));
const MEDIA_DIR = path.join(DATA_DIR, 'media');
const MAX_UPLOAD_MB = Number(process.env.MAX_UPLOAD_MB || 2048);
fs.mkdirSync(MEDIA_DIR, { recursive: true });

const db = openDb(path.join(DATA_DIR, 'signage.db'));
const auth = createAuth(DATA_DIR, db);
const license = createLicense({
  dataDir: DATA_DIR,
  serverId: auth.serverId,
  proof: auth.licenseProof,
  cloud: /^(1|on|true)$/i.test(process.env.TVEASY_CLOUD ?? process.env.TVIZION_CLOUD ?? ''),
});
const ctx = {
  db,
  auth,
  license,
  excess: createExcess({ db, license }),
  subscription: createSubscription({ license }),
  storage: createStorage({ db, license, mediaDir: MEDIA_DIR }),
  pairing: createPairing({ db, serverId: auth.serverId }),
  mediaDir: MEDIA_DIR,
};

// X-Forwarded-For принимается только от обратного прокси на этой же машине или в локальной сети: иначе
// из интернета можно подставлять любой адрес и обходить паузу после неверных паролей.
const app = Fastify({ logger: { level: process.env.LOG_LEVEL || 'info' }, trustProxy: 'loopback,linklocal,uniquelocal' });
// Обработчик ошибок задаётся до плагинов, чтобы они его унаследовали.
app.setErrorHandler((err, req, reply) => {
  const status = err.statusCode && err.statusCode < 500 ? err.statusCode : 500;
  if (status === 500) req.log.error(err);
  reply.code(status).send({ error: status === 500 ? 'Внутренняя ошибка сервера' : err.message });
});

await app.register(multipart, { limits: { fileSize: MAX_UPLOAD_MB * 1024 * 1024, files: 1 } });
await app.register(fastifyStatic, { root: path.join(here, '..', 'public') });
await app.register(adminRoutes, { prefix: '/api/admin', ctx });
await app.register(playerRoutes, { prefix: '/api/player', ctx });

// Раз в минуту убираем из плейлистов медиа с истёкшим сроком действия.
const sweepExpired = () => {
  try {
    const n = removeExpired(ctx.db);
    if (n) app.log.info(`Убрано из плейлистов по сроку действия: ${n}`);
  } catch (e) {
    app.log.error(e);
  }
};
sweepExpired();
setInterval(sweepExpired, 60_000).unref();

// Раз в час (и через минуту после запуска) лицензия сверяется с порталом: отзыв ключей и их перенос
// на другой сервер доходят до этого сервера сами. Если портал недоступен, последний файл лицензии
// действует ещё 30 дней — уже подключённые экраны работают дальше. LICENSE_CHECK_MINUTES меняет период.
const refreshLicense = async () => {
  try {
    await ctx.license.refresh();
  } catch (e) {
    app.log.warn(`Лицензия не обновлена с портала: ${e.message}`);
  }
  // Начинает отсчёт отсрочки, даже если экраны выключены и админку никто не открывает.
  const { ids, freezeAt } = ctx.excess.state();
  if (ids.size) app.log.warn(`Экранов больше, чем лицензий, на ${ids.size}. Обновления на них останавливаются ${freezeAt}`);
};
const checkMinutes = Math.max(5, Number(process.env.LICENSE_CHECK_MINUTES) || 60);
setTimeout(refreshLicense, 60_000).unref();
setInterval(refreshLicense, checkMinutes * 60_000).unref();

const PORT = Number(process.env.PORT || 8080);
await app.listen({ port: PORT, host: process.env.HOST || '0.0.0.0' });
startDiscovery({
  port: PORT,
  serverId: ctx.auth.serverId,
  version: JSON.parse(fs.readFileSync(path.join(here, '..', 'package.json'), 'utf8')).version,
  log: app.log,
});
