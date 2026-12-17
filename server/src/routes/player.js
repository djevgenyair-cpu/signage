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
  const { db, auth, mediaDir } = ctx;

  // Новое устройство получает токен и код привязки.
  app.post('/register', async (req) => {
    const { platform = null, appVersion = null } = req.body || {};
    db.prepare("DELETE FROM displays WHERE paired = 0 AND last_seen < datetime('now', '-1 day')").run();
    const token = auth.newDeviceToken();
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
    return { status: 'ok', serverId: auth.serverId, ...buildManifest(db, d) };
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
