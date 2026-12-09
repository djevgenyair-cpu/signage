import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

const eq = (a, b) => {
  const ba = Buffer.from(String(a));
  const bb = Buffer.from(String(b));
  return ba.length === bb.length && crypto.timingSafeEqual(ba, bb);
};

export function createAuth(dataDir) {
  const secretFile = path.join(dataDir, 'secret');
  let secret = process.env.SECRET;
  if (!secret) {
    if (fs.existsSync(secretFile)) {
      secret = fs.readFileSync(secretFile, 'utf8').trim();
    } else {
      secret = crypto.randomBytes(32).toString('hex');
      fs.writeFileSync(secretFile, secret, { mode: 0o600 });
    }
  }

  const password = process.env.ADMIN_PASSWORD || 'admin';
  if (!process.env.ADMIN_PASSWORD) {
    console.warn('ВНИМАНИЕ: ADMIN_PASSWORD не задан, используется пароль "admin"');
  }
  // Токен зависит от пароля: смена пароля разлогинивает всех.
  const adminToken = crypto.createHmac('sha256', secret).update(`admin:${password}`).digest('hex');

  return {
    checkPassword: (p) => eq(p, password),
    adminToken,
    isAdmin: (t) => !!t && eq(t, adminToken),
    newDeviceToken: () => crypto.randomBytes(24).toString('hex'),
  };
}

/** Токен из заголовка Authorization: Bearer … или из ?t= (для <img src>). */
export function bearer(req) {
  const h = req.headers.authorization || '';
  if (h.startsWith('Bearer ')) return h.slice(7);
  return req.query?.t ?? null;
}
