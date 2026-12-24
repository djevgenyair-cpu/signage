import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import Fastify from 'fastify';
import formbody from '@fastify/formbody';
import fastifyStatic from '@fastify/static';
import { createMailer } from './mail.js';
import { loadSigningKey, newCode, normalizeCode, normalizeEmail, normalizeServerId, openStore } from './store.js';

const here = path.dirname(fileURLToPath(import.meta.url));
const esc = (v) => String(v ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
const eq = (a, b) => {
  const ba = Buffer.from(String(a));
  const bb = Buffer.from(String(b));
  return ba.length === bb.length && crypto.timingSafeEqual(ba, bb);
};

/** Ограничение частоты запросов с одного адреса: limit за windowMs. */
function rateLimiter(limit, windowMs) {
  const hits = new Map();
  return (ip) => {
    const now = Date.now();
    const h = hits.get(ip);
    if (!h || now - h.at > windowMs) {
      hits.set(ip, { at: now, n: 1 });
      if (hits.size > 10_000) hits.clear();
      return true;
    }
    h.n += 1;
    return h.n <= limit;
  };
}

export async function buildPortal({ dataDir, adminLogin, adminPassword, logger = false, sendCode = null, publicUrl = '' }) {
  fs.mkdirSync(dataDir, { recursive: true });
  const app = Fastify({ logger, trustProxy: true });
  const signingKey = loadSigningKey(dataDir, logger ? app.log : {});
  const store = openStore(path.join(dataDir, 'portal.db'), signingKey);
  const { db, log, PortalError } = store;
  const mail = sendCode || createMailer({ log: app.log });

  const secretFile = path.join(dataDir, 'secret');
  if (!fs.existsSync(secretFile)) fs.writeFileSync(secretFile, crypto.randomBytes(32).toString('hex'), { mode: 0o600 });
  const secret = fs.readFileSync(secretFile, 'utf8').trim();
  const adminToken = crypto.createHmac('sha256', secret).update(`admin:${adminLogin}:${adminPassword}`).digest('hex');

  app.setErrorHandler((err, req, reply) => {
    const status = err.statusCode && err.statusCode < 500 ? err.statusCode : 500;
    if (status === 500) req.log.error(err);
    reply.code(status).send({ error: status === 500 ? 'Внутренняя ошибка' : err.message });
  });
  await app.register(formbody);
  await app.register(fastifyStatic, { root: path.join(here, '..', 'public') });

  // ---------- Для серверов клиентов ----------
  const activateLimit = rateLimiter(30, 60_000);
  app.post('/api/activate', async (req, reply) => {
    if (!activateLimit(req.ip)) return reply.code(429).send({ error: 'Слишком много попыток, повторите через минуту' });
    try {
      const { file, license } = store.activate(req.body?.code, req.body?.serverId, req.ip, { transfer: req.body?.transfer === true });
      return { licenseFile: file, maxDisplays: license.maxDisplays, maxUsers: license.maxUsers };
    } catch (e) {
      if (e.transfer) return reply.code(409).send({ error: e.message, transfer: e.transfer });
      throw e;
    }
  });

  // Ежедневное обновление лицензии сервером: так до него доходят перенос и отзыв ключей.
  app.post('/api/license', async (req, reply) => {
    if (!activateLimit(req.ip)) return reply.code(429).send({ error: 'Слишком много запросов' });
    const { file, license } = store.refresh(req.body?.serverId, req.ip);
    return { licenseFile: file, maxDisplays: license.maxDisplays, maxUsers: license.maxUsers };
  });

  // Офлайн-активация: сервер без интернета показывает ссылку, её открывают на телефоне или другом компьютере.
  const page = (title, body) => `<!doctype html><html lang="ru"><head><meta charset="utf-8">
    <meta name="viewport" content="width=device-width,initial-scale=1"><title>${esc(title)}</title>
    <link rel="stylesheet" href="/style.css"></head><body class="public"><main class="card narrow">${body}</main></body></html>`;
  const activateForm = (code, server, error, transfer) => page('Активация лицензии', `
    <h1>Активация лицензии</h1>
    <p class="muted">Для сервера без интернета. Введите код и номер сервера (он показан в админке сервера:
      Настройки → Лицензия), скачайте файл лицензии и загрузите его в админку сервера.</p>
    <form method="post" action="/activate" class="grid">
      <label>Код активации<input name="code" value="${esc(code)}" placeholder="SSG-XXXX-XXXX-XXXX-XXXX" required></label>
      <label>Номер сервера<input name="server" value="${esc(server)}" placeholder="16 символов" required></label>
      ${error ? `<p class="error">${esc(error)}</p>` : ''}
      ${transfer ? `<input type="hidden" name="transfer" value="1">
        <button>Перенести лицензии на этот сервер и скачать файл</button>` : '<button>Скачать файл лицензии</button>'}
    </form>`);
  app.get('/activate', async (req, reply) =>
    reply.type('text/html').send(activateForm(req.query?.code ?? '', req.query?.server ?? '')));
  app.post('/activate', async (req, reply) => {
    if (!activateLimit(req.ip)) return reply.code(429).type('text/html').send(activateForm(req.body?.code, req.body?.server, 'Слишком много попыток, повторите через минуту'));
    try {
      const { file } = store.activate(req.body?.code, req.body?.server, req.ip, { transfer: req.body?.transfer === '1' });
      const serverId = normalizeServerId(req.body?.server);
      return reply
        .header('Content-Disposition', `attachment; filename="license-${serverId}.lic"`)
        .type('application/octet-stream')
        .send(file);
    } catch (e) {
      if (!(e instanceof PortalError)) throw e;
      return reply.code(e.statusCode).type('text/html').send(activateForm(req.body?.code, req.body?.server, e.message, !!e.transfer));
    }
  });

  // Вход клиента с его сервера: e-mail и пароль аккаунта.
  const accountLimit = rateLimiter(30, 60_000);
  app.post('/api/account/attach', async (req, reply) => {
    if (!accountLimit(req.ip)) return reply.code(429).send({ error: 'Слишком много попыток. Повторите через минуту' });
    const b = req.body || {};
    const r = store.attach(b.email, b.password, b.serverId, req.ip, { fromServer: b.fromServer, emailCode: b.emailCode });
    if (r.needCode) {
      if (r.sendCode) {
        try {
          await mail(r.email, r.sendCode);
        } catch (e) {
          req.log.error(e, 'письмо с кодом не отправлено');
          return reply.code(502).send({ error: 'Не удалось отправить письмо с кодом. Проверьте e-mail или повторите позже' });
        }
      }
      return reply.code(403).send({ error: `Подтвердите почту: на ${r.email} отправлен код`, needCode: true, email: r.email });
    }
    return { licenseFile: r.file, maxDisplays: r.license.maxDisplays, maxUsers: r.license.maxUsers, account: r.account, servers: r.servers, created: r.created };
  });
  app.post('/api/account/password', async (req, reply) => {
    if (!accountLimit(req.ip)) return reply.code(429).send({ error: 'Слишком много попыток. Повторите через минуту' });
    store.changePassword(req.body?.email, req.body?.oldPassword, req.body?.newPassword);
    return { ok: true };
  });

  // Приглашение: клиент задаёт пароль аккаунта.
  const inviteForm = (token, c, error) => page('Пароль для входа', `
    <h1>Пароль для входа</h1>
    <p class="muted">Аккаунт лицензий <b>${esc(c.email)}</b>${c.name && c.name !== c.email ? ` (${esc(c.name)})` : ''}. Задайте тот же пароль,
      что и для входа в админку вашего сервера Signage: сервер входит в аккаунт с логином и паролем админки.</p>
    <form method="post" action="/invite/${esc(token)}" class="grid">
      <label>Пароль<input type="password" name="password" autocomplete="new-password" minlength="4" required></label>
      <label>Ещё раз<input type="password" name="password2" autocomplete="new-password" minlength="4" required></label>
      ${error ? `<p class="error">${esc(error)}</p>` : ''}
      <button>Сохранить пароль</button>
    </form>`);
  const gone = () => page('Ссылка устарела', '<h1>Ссылка устарела</h1><p class="muted">Попросите продавца прислать новую ссылку.</p>');
  app.get('/invite/:token', async (req, reply) => {
    const c = store.inviteCustomer(req.params.token);
    return reply.code(c ? 200 : 410).type('text/html').send(c ? inviteForm(req.params.token, c) : gone());
  });
  app.post('/invite/:token', async (req, reply) => {
    const c = store.inviteCustomer(req.params.token);
    if (!c) return reply.code(410).type('text/html').send(gone());
    if (req.body?.password !== req.body?.password2) return reply.code(400).type('text/html').send(inviteForm(req.params.token, c, 'Пароли не совпадают'));
    try {
      store.setPassword(req.params.token, req.body?.password);
    } catch (e) {
      if (!(e instanceof PortalError)) throw e;
      return reply.code(e.statusCode).type('text/html').send(inviteForm(req.params.token, c, e.message));
    }
    return reply.type('text/html').send(page('Пароль сохранён', `<h1>Пароль сохранён</h1>
      <p class="muted">Войдите в админку своего сервера Signage с логином <b>${esc(c.email)}</b> и этим паролем —
      сервер подключится к аккаунту лицензий сам.</p>`));
  });

  // ---------- Кабинет продавца ----------
  const loginLimit = rateLimiter(5, 60_000);
  app.post('/api/admin/login', async (req, reply) => {
    if (!loginLimit(req.ip)) return reply.code(429).send({ error: 'Слишком много попыток. Повторите через минуту' });
    const ok = eq(String(req.body?.login ?? '').trim().toLowerCase(), adminLogin.toLowerCase()) & eq(req.body?.password ?? '', adminPassword);
    if (!ok) return reply.code(401).send({ error: 'Неверный логин или пароль' });
    log('admin', 'login', req.ip);
    return { token: adminToken };
  });
  app.addHook('onRequest', async (req, reply) => {
    const url = req.routeOptions.url || '';
    if (!url.startsWith('/api/admin') || url === '/api/admin/login') return;
    const h = req.headers.authorization || '';
    const t = h.startsWith('Bearer ') ? h.slice(7) : req.query?.t;
    if (!t || !eq(t, adminToken)) return reply.code(401).send({ error: 'Требуется вход' });
  });

  const bad = (m) => new PortalError(400, m);
  /** E-mail клиента из формы: пусто → null, неверный или занятый → ошибка. */
  const emailOf = (input, exceptId = 0) => {
    if (!String(input ?? '').trim()) return null;
    const email = normalizeEmail(input);
    if (!email) throw bad('Неверный e-mail');
    if (db.prepare('SELECT 1 FROM customers WHERE email = ? AND id != ?').get(email, exceptId)) throw new PortalError(409, `E-mail ${email} уже у другого клиента`);
    return email;
  };
  const int = (v, name, min, max) => {
    const n = Number(v);
    if (!Number.isInteger(n) || n < min || n > max) throw bad(`${name}: целое число от ${min} до ${max}`);
    return n;
  };

  app.get('/api/admin/summary', async () => {
    const one = (sql) => db.prepare(sql).get();
    return {
      sold: one(`SELECT coalesce(sum(displays),0) AS displays, coalesce(sum(users),0) AS users, count(*) AS codes FROM codes WHERE status != 'revoked'`),
      month: one(`SELECT coalesce(sum(displays),0) AS displays, coalesce(sum(users),0) AS users, count(*) AS codes FROM codes
                  WHERE status != 'revoked' AND created_at >= datetime('now', 'start of month')`),
      notActivated: one(`SELECT count(*) AS n FROM codes WHERE status = 'new'`).n,
      servers: one(`SELECT count(DISTINCT server_id) AS n FROM codes WHERE status = 'active'`).n,
      customers: one('SELECT count(*) AS n FROM customers').n,
    };
  });

  app.get('/api/admin/customers', async () =>
    db.prepare(`SELECT cu.id, cu.name, cu.email, cu.note, cu.created_at, cu.pass_hash IS NOT NULL AS hasPassword, cu.email_verified AS emailVerified, (SELECT coalesce(sum(displays),0) FROM codes c WHERE c.customer_id = cu.id AND c.status != 'revoked') AS displays,
                       (SELECT coalesce(sum(users),0) FROM codes c WHERE c.customer_id = cu.id AND c.status != 'revoked') AS users,
                       (SELECT count(*) FROM codes c WHERE c.customer_id = cu.id) AS codes
                FROM customers cu ORDER BY cu.name COLLATE NOCASE`).all());

  app.post('/api/admin/customers', async (req) => {
    const name = String(req.body?.name ?? '').trim();
    if (!name) throw bad('Укажите название клиента');
    const exists = db.prepare('SELECT id FROM customers WHERE lower(name) = lower(?)').get(name);
    if (exists) throw new PortalError(409, `Клиент «${name}» уже есть`);
    const email = emailOf(req.body?.email);
    const r = db.prepare('INSERT INTO customers (name, email, note) VALUES (?, ?, ?)').run(name, email, String(req.body?.note ?? '').trim() || null);
    log('admin', 'customer', name);
    return { id: Number(r.lastInsertRowid) };
  });

  // { name, email, note } — изменить клиента. Смена e-mail меняет логин его аккаунта.
  app.put('/api/admin/customers/:id', async (req) => {
    const c = db.prepare('SELECT * FROM customers WHERE id = ?').get(Number(req.params.id));
    if (!c) throw new PortalError(404, 'Клиент не найден');
    const name = String(req.body?.name ?? '').trim();
    if (!name) throw bad('Укажите название клиента');
    if (db.prepare('SELECT 1 FROM customers WHERE lower(name) = lower(?) AND id != ?').get(name, c.id)) throw new PortalError(409, `Клиент «${name}» уже есть`);
    const email = emailOf(req.body?.email, c.id);
    db.prepare('UPDATE customers SET name = ?, email = ?, note = ? WHERE id = ?').run(name, email, String(req.body?.note ?? '').trim() || null, c.id);
    if (email !== c.email) log('admin', 'email', `${name}: ${c.email ?? '—'} → ${email ?? '—'}`);
    return { ok: true };
  });

  // Удалить клиента. Нельзя, пока у него есть активированные ключи: лицензии серверов не должны
  // остаться без владельца. Его новые и отозванные ключи остаются в списке без клиента.
  app.delete('/api/admin/customers/:id', async (req) => {
    const c = db.prepare('SELECT * FROM customers WHERE id = ?').get(Number(req.params.id));
    if (!c) throw new PortalError(404, 'Клиент не найден');
    const active = db.prepare("SELECT count(*) AS n FROM codes WHERE customer_id = ? AND status = 'active'").get(c.id).n;
    if (active) throw new PortalError(409, `У клиента активированных ключей: ${active}. Сначала отвяжите или отзовите их`);
    const keys = db.prepare('SELECT count(*) AS n FROM codes WHERE customer_id = ?').get(c.id).n;
    db.prepare('DELETE FROM customers WHERE id = ?').run(c.id);
    log('admin', 'customer-delete', `${c.name}${c.email ? ` (${c.email})` : ''}${keys ? `, ключей без клиента: ${keys}` : ''}`);
    return { ok: true };
  });

  // Ссылка, по которой клиент задаёт пароль (или сбрасывает забытый). Отправьте её клиенту.
  app.post('/api/admin/customers/:id/invite', async (req) => {
    const token = store.invite(Number(req.params.id));
    return { url: `${publicUrl ? publicUrl.replace(/\/+$/, '') : `${req.protocol}://${req.host}`}/invite/${token}` };
  });

  // Карточка клиента: ключи и итог по каждому серверу.
  app.get('/api/admin/customers/:id', async (req) => {
    const c = db.prepare('SELECT id, name, email, note, created_at, pass_hash IS NOT NULL AS hasPassword, email_verified AS emailVerified, invite_expires AS inviteExpires FROM customers WHERE id = ?').get(Number(req.params.id));
    if (!c) throw new PortalError(404, 'Клиент не найден');
    const servers = db
      .prepare(`SELECT c.server_id AS serverId, sum(c.displays) AS displays, sum(c.users) AS users, s.last_seen AS lastSeen
                FROM codes c LEFT JOIN servers s ON s.server_id = c.server_id
                WHERE c.customer_id = ? AND c.status = 'active' GROUP BY c.server_id`)
      .all(c.id)
      .map((s) => ({ ...s, ...(({ maxDisplays, maxUsers }) => ({ maxDisplays, maxUsers }))(store.licenseFor(s.serverId).license) }));
    return { ...c, servers };
  });

  const codeRows = (where = '', args = []) =>
    db.prepare(`SELECT c.id, c.code, c.displays, c.users, c.basis, c.status, c.server_id AS serverId, c.activated_at AS activatedAt,
                       c.created_at AS createdAt, c.customer_id AS customerId, cu.name AS customer
                FROM codes c LEFT JOIN customers cu ON cu.id = c.customer_id ${where} ORDER BY c.id DESC LIMIT 1000`).all(...args);

  app.get('/api/admin/codes', async (req) => {
    const q = String(req.query?.q ?? '').trim();
    const status = String(req.query?.status ?? '');
    const where = [];
    const args = [];
    if (['new', 'active', 'revoked'].includes(status)) where.push('c.status = ?'), args.push(status);
    if (q) {
      where.push('(c.code LIKE ? OR c.server_id LIKE ? OR cu.name LIKE ? OR c.basis LIKE ?)');
      const like = `%${q}%`;
      args.push(like, like.toLowerCase(), like, like);
    }
    return codeRows(where.length ? `WHERE ${where.join(' AND ')}` : '', args);
  });

  // { customerId | customerName, displays, users, count, basis } — новые ключи.
  app.post('/api/admin/codes', async (req) => {
    const b = req.body || {};
    const displays = int(b.displays ?? 0, 'Экраны', 0, 100_000);
    const users = int(b.users ?? 0, 'Аккаунты', 0, 10_000);
    if (!displays && !users) throw bad('Ключ должен добавлять хотя бы один экран или аккаунт');
    const count = int(b.count ?? 1, 'Количество ключей', 1, 500);
    let customerId = b.customerId ? Number(b.customerId) : null;
    if (customerId && !db.prepare('SELECT 1 FROM customers WHERE id = ?').get(customerId)) throw bad('Клиент не найден');
    const newName = String(b.customerName ?? '').trim();
    if (!customerId && newName) {
      const ex = db.prepare('SELECT id FROM customers WHERE lower(name) = lower(?)').get(newName);
      customerId = ex ? ex.id : Number(db.prepare('INSERT INTO customers (name) VALUES (?)').run(newName).lastInsertRowid);
    }
    const basis = String(b.basis ?? '').trim() || null;
    const ins = db.prepare('INSERT INTO codes (code, customer_id, displays, users, basis) VALUES (?, ?, ?, ?, ?)');
    const ids = [];
    db.exec('BEGIN');
    try {
      for (let i = 0; i < count; i++) {
        for (;;) {
          try {
            ids.push(Number(ins.run(newCode(), customerId, displays, users, basis).lastInsertRowid));
            break;
          } catch (e) {
            if (!/UNIQUE/.test(e.message)) throw e; // совпадение кода — пробуем ещё раз
          }
        }
      }
      db.exec('COMMIT');
    } catch (e) {
      db.exec('ROLLBACK');
      throw e;
    }
    log('admin', 'create', `${count} × (${displays} экр., ${users} акк.)${basis ? `, ${basis}` : ''}`);
    return codeRows(`WHERE c.id IN (${ids.map(() => '?').join(',')})`, ids);
  });

  const codeById = (req) => {
    const c = db.prepare('SELECT * FROM codes WHERE id = ?').get(Number(req.params.id));
    if (!c) throw new PortalError(404, 'Ключ не найден');
    return c;
  };
  // Отвязать от сервера (для переноса на другой сервер): ключ снова можно активировать.
  app.post('/api/admin/codes/:id/unbind', async (req) => {
    const c = codeById(req);
    if (c.status !== 'active') throw bad('Ключ не активирован');
    db.prepare("UPDATE codes SET status = 'new', server_id = NULL, activated_at = NULL WHERE id = ?").run(c.id);
    log('admin', 'unbind', `${c.code} от ${c.server_id}`);
    return { ok: true };
  });
  app.post('/api/admin/codes/:id/revoke', async (req) => {
    const c = codeById(req);
    db.prepare("UPDATE codes SET status = 'revoked' WHERE id = ?").run(c.id);
    log('admin', 'revoke', c.code + (c.server_id ? ` (сервер ${c.server_id})` : ''));
    return { ok: true };
  });

  // Удалить ключ можно только отозванный: в лицензию он уже не входит (лицензия собирается из активных
  // ключей), а сервер, который ещё не узнал об отзыве, при обновлении получит лицензию без него.
  // Удалённый код портал больше не знает — активировать его снова нельзя.
  app.delete('/api/admin/codes/:id', async (req) => {
    const c = codeById(req);
    if (c.status !== 'revoked') throw new PortalError(409, 'Удалить можно только отозванный ключ. Сначала отзовите его');
    db.prepare('DELETE FROM codes WHERE id = ?').run(c.id);
    log('admin', 'code-delete', c.code + (c.server_id ? ` (был на сервере ${c.server_id})` : ''));
    return { ok: true };
  });

  // Текущий файл лицензии сервера — чтобы отправить клиенту вручную.
  app.get('/api/admin/servers/:serverId/license', async (req, reply) => {
    const serverId = normalizeServerId(req.params.serverId);
    if (!serverId) throw bad('Неверный номер сервера');
    log('admin', 'download', serverId);
    return reply
      .header('Content-Disposition', `attachment; filename="license-${serverId}.lic"`)
      .type('application/octet-stream')
      .send(store.licenseFor(serverId).file);
  });

  app.get('/api/admin/settings', async () => ({ publicKey: signingKey.publicKey }));
  app.get('/api/admin/log', async () => db.prepare('SELECT * FROM log ORDER BY id DESC LIMIT 300').all());

  return { app, store, signingKey, normalizeCode };
}
