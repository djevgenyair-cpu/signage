import crypto from 'node:crypto';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { buildPortal } from './app.js';

const here = path.dirname(fileURLToPath(import.meta.url));
const dataDir = path.resolve(process.env.DATA_DIR || path.join(here, '..', 'data'));
let adminPassword = process.env.PORTAL_ADMIN_PASSWORD;
if (!adminPassword) {
  adminPassword = crypto.randomBytes(9).toString('base64url');
  console.warn(`PORTAL_ADMIN_PASSWORD не задан. Пароль на этот запуск: ${adminPassword}`);
}
const { app, signingKey } = await buildPortal({
  dataDir,
  adminLogin: String(process.env.PORTAL_ADMIN_LOGIN || 'admin').trim(),
  adminPassword,
  logger: { level: process.env.LOG_LEVEL || 'info' },
  publicUrl: process.env.PORTAL_URL || '',
});
app.log.info(`Открытый ключ проверки лицензий (для server/src/license-keys.js): ${signingKey.publicKey}`);
await app.listen({ port: Number(process.env.PORT || 8090), host: process.env.HOST || '0.0.0.0' });
