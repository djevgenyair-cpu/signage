import { bearer } from '../auth.js';
import { buildManifest } from '../manifest.js';

const CODE_ALPHABET = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789'; // без 0/O, 1/I/L

function newPairCode(db) {
  const exists = db.prepare('SELECT 1 FROM displays WHERE paired = 0 AND pair_code = ?');
  for (;;) {
    let code = '';
    for (let i = 0; i < 6; i++) code += CODE_ALPHABET[Math.floor(Math.random() * CODE_ALPHABET.length)];
    if (!exists.get(code)) return code;
  }
}

export default async function playerRoutes(app, { ctx }) {
  const { db, auth, license, excess, subscription, pairing, mediaDir } = ctx;

  // По этому ответу сервер узнаёт сам себя, когда проверяет внешний адрес из настроек.
  app.get('/hello', async () => ({ signage: 1, serverId: auth.serverId }));

  // Новое устройство получает токен и код привязки. С ticket от портала (код уже ввели в админке)
  // экран подключается сразу; если ticket устарел или мест по лицензии нет — ждёт, как обычный.
  app.post('/register', async (req) => {
    const { platform = null, appVersion = null } = req.body || {};
    db.prepare("DELETE FROM displays WHERE paired = 0 AND last_seen < datetime('now', '-1 day')").run();
    const ticket = pairing.findTicket(req.body?.ticket);
    if (ticket?.display_id) {
      const { token } = db.prepare('SELECT token FROM displays WHERE id = ?').get(ticket.display_id);
      return { token, pairCode: null, serverId: auth.serverId };
    }
    const token = auth.newDeviceToken();
    if (ticket && db.prepare('SELECT count(*) AS n FROM displays WHERE paired = 1').get().n < license.maxDisplays) {
      const r = db.prepare(
        `INSERT INTO displays (token, paired, name, group_id, playlist_id, platform, app_version, ip, last_seen)
         VALUES (?, 1, ?, ?, ?, ?, ?, ?, datetime('now'))`,
      ).run(token, ticket.name, ticket.group_id, ticket.playlist_id, platform, appVersion, req.ip);
      pairing.useTicket(ticket, Number(r.lastInsertRowid));
      req.log.info(`Экран «${ticket.name}» подключён по коду ${ticket.code} через портал`);
      return { token, pairCode: null, serverId: auth.serverId };
    }
    const pairCode = newPairCode(db);
    db.prepare(
      "INSERT INTO displays (token, pair_code, platform, app_version, ip, last_seen) VALUES (?, ?, ?, ?, ?, datetime('now'))",
    ).run(token, pairCode, platform, appVersion, req.ip);
    return { token, pairCode, serverId: auth.serverId };
  });

  function device(req, reply) {
    const t = bearer(req);
    const d = t ? db.prepare('SELECT * FROM displays WHERE token = ?').get(t) : null;
    if (!d) reply.code(401).send({ error: 'unknown device' });
    return d;
  }

  // Плеер опрашивает этот адрес; запрос заодно служит heartbeat.
  app.get('/manifest', async (req, reply) => {
    const d = device(req, reply);
    if (!d) return reply;
    db.prepare(
      "UPDATE displays SET last_seen = datetime('now'), ip = ?, platform = coalesce(?, platform), app_version = coalesce(?, app_version) WHERE id = ?",
    ).run(req.ip, req.headers['x-player-platform'] ?? null, req.headers['x-player-version'] ?? null, d.id);
    if (!d.paired) return { status: 'pending', pairCode: d.pair_code, serverId: auth.serverId };
    // Строка о неоплаченной подписке не входит в version: она появляется и исчезает, не перезапуская показ.
    return { status: 'ok', serverId: auth.serverId, ...excess.manifest(d, () => buildManifest(db, d)), notice: subscription.screenNotice() };
  });

  app.get('/media/:id', async (req, reply) => {
    const d = device(req, reply);
    if (!d) return reply;
    if (!d.paired) return reply.code(403).send({ error: 'not paired' });
    const m = db.prepare('SELECT filename FROM media WHERE id = ?').get(Number(req.params.id));
    if (!m) return reply.code(404).send({ error: 'not found' });
    return reply.sendFile(m.filename, mediaDir);
  });
}
