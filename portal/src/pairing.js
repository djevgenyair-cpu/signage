import crypto from 'node:crypto';
import { rateLimiter } from './net.js';
import { normalizeServerId } from './store.js';

/**
 * Знакомство плеера с сервером, когда они в разных сетях.
 *
 *   1. Плеер:  POST /api/pair/start            → { code, secret }; код показывает на экране.
 *   2. Сервер: POST /api/pair/claim { code, url, serverId, ticket } — код ввели в его админке.
 *   3. Плеер:  POST /api/pair/poll { secret }  → { status: 'claimed', url, serverId, ticket }
 *      и дальше работает с сервером напрямую: по одноразовому ticket сервер сразу добавляет экран.
 *
 * Код виден на экране, поэтому сам по себе ничего не раскрывает: адрес сервера и ticket получает только
 * тот, у кого есть secret (192 бита), то есть сам плеер. Код принимается один раз: кто назвал его первым,
 * того адрес и получит плеер, заменить его потом нельзя. От подбора: 31^8 вариантов, короткий срок и
 * ограничение неверных попыток с одного адреса.
 */

const CODE_ALPHABET = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789'; // без 0/O, 1/I/L
export const PAIR_CODE_LENGTH = 8; // у сервера в локальной сети код из 6 символов: по длине их и различают
const CODE_TTL_MIN = 30;
/** Столько после ввода кода плеер ещё может забрать адрес (и столько же сервер ждёт его с ticket). */
const CLAIMED_TTL_MIN = 15;
const POLL_SEC = 5;
/** Больше ожидающих кодов одновременно не выдаём: защита базы от заполнения. */
const MAX_ACTIVE = 20_000;
const MAX_ACTIVE_PER_IP = 300;

const newCode = () => Array.from({ length: PAIR_CODE_LENGTH }, () => CODE_ALPHABET[crypto.randomInt(CODE_ALPHABET.length)]).join('');
const sha = (s) => crypto.createHash('sha256').update(String(s)).digest('hex');
const short = (v, max) => String(v ?? '').replace(/[\u0000-\u001f\u007f]/g, '').slice(0, max) || null;

/** Адрес сервера для плеера: http(s)://хост[:порт][/путь] без логина, параметров и / в конце. Иначе null. */
export function normalizeServerUrl(input) {
  const s = String(input ?? '').trim();
  if (s.length > 200 || !URL.canParse(s)) return null;
  const u = new URL(s);
  if (!['http:', 'https:'].includes(u.protocol) || u.username || u.password || u.search || u.hash) return null;
  if (/^(localhost|127\.|0\.0\.0\.0|\[::1?\])/i.test(u.hostname)) return null;
  return `${u.origin}${u.pathname}`.replace(/\/+$/, '');
}

export function registerPairing(app, { db, log, PortalError }) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS pair_requests (
      code        TEXT PRIMARY KEY,
      secret_hash TEXT NOT NULL UNIQUE,
      platform    TEXT,
      ip          TEXT,
      expires_at  TEXT NOT NULL,
      server_id   TEXT,             -- сервер, в админке которого ввели код
      url         TEXT,
      ticket      TEXT
    );
    CREATE INDEX IF NOT EXISTS pair_requests_expires ON pair_requests(expires_at);
  `);
  const tooMany = (reply) => reply.code(429).send({ error: 'Слишком много запросов. Повторите через минуту' });

  const startLimit = rateLimiter(60, 60_000);
  app.post('/api/pair/start', async (req, reply) => {
    if (!startLimit(req.ip)) return tooMany(reply);
    db.prepare("DELETE FROM pair_requests WHERE expires_at <= datetime('now')").run();
    const active = db.prepare('SELECT count(*) AS n, coalesce(sum(ip = ?), 0) AS mine FROM pair_requests').get(req.ip ?? '');
    if (active.n >= MAX_ACTIVE || active.mine >= MAX_ACTIVE_PER_IP) return tooMany(reply);
    const secret = crypto.randomBytes(24).toString('base64url');
    const ins = db.prepare(`INSERT OR IGNORE INTO pair_requests (code, secret_hash, platform, ip, expires_at)
                            VALUES (?, ?, ?, ?, datetime('now', '+${CODE_TTL_MIN} minutes'))`);
    let code;
    do code = newCode(); while (!ins.run(code, sha(secret), short(req.body?.platform, 40), req.ip ?? null).changes);
    return { code, secret, expiresIn: CODE_TTL_MIN * 60, pollSeconds: POLL_SEC };
  });

  const pollLimit = rateLimiter(3000, 60_000); // за одним адресом может стоять много экранов
  app.post('/api/pair/poll', async (req, reply) => {
    if (!pollLimit(req.ip)) return tooMany(reply);
    const r = db.prepare("SELECT * FROM pair_requests WHERE secret_hash = ? AND expires_at > datetime('now')").get(sha(req.body?.secret ?? ''));
    if (!r) return reply.code(410).send({ error: 'Код устарел', expired: true });
    if (!r.url) return { status: 'waiting' };
    return { status: 'claimed', url: r.url, serverId: r.server_id, ticket: r.ticket };
  });

  const claimLimit = rateLimiter(60, 60_000);
  const wrongCodes = rateLimiter(10, 10 * 60_000);
  app.post('/api/pair/claim', async (req, reply) => {
    if (!claimLimit(req.ip)) return tooMany(reply);
    if (wrongCodes.blocked(req.ip)) return reply.code(429).send({ error: 'Слишком много неверных кодов. Повторите через 10 минут' });
    const b = req.body || {};
    const serverId = normalizeServerId(b.serverId);
    const url = normalizeServerUrl(b.url);
    const ticket = String(b.ticket ?? '');
    if (!serverId) throw new PortalError(400, 'Неверный номер сервера');
    if (!url) throw new PortalError(400, 'Неверный внешний адрес сервера');
    if (!/^[\w-]{32,100}$/.test(ticket)) throw new PortalError(400, 'Неверный запрос');
    const code = String(b.code ?? '').toUpperCase().replace(/[^0-9A-Z]/g, '');
    const row = db.prepare("SELECT code, platform FROM pair_requests WHERE code = ? AND url IS NULL AND expires_at > datetime('now')").get(code);
    if (!row) {
      wrongCodes(req.ip);
      // Использованный, устаревший и несуществующий код неотличимы: подбирающему это не подсказка.
      throw new PortalError(404, 'Код не найден. Проверьте код на экране: он меняется раз в полчаса');
    }
    db.prepare(`UPDATE pair_requests SET server_id = ?, url = ?, ticket = ?, expires_at = datetime('now', '+${CLAIMED_TTL_MIN} minutes')
                WHERE code = ? AND url IS NULL`).run(serverId, url, ticket, code);
    log(`server:${serverId}`, 'pair', `${code} → ${url}`);
    return { ok: true, platform: row.platform };
  });
}
