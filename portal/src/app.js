import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import Fastify from 'fastify';
import formbody from '@fastify/formbody';
import fastifyStatic from '@fastify/static';
import { exampleEmailError, isExampleEmail } from './email.js';
import { createMailer } from './mail.js';
import { rateLimiter, trustProxy } from './net.js';
import { registerDemo } from './demo-routes.js';
import { registerPairing } from './pairing.js';
import { registerPayments } from './payments.js';
import { CHECK_DAYS, CLOUD, FREE_STORAGE_GB, OFFLINE_DAYS, STORAGE_KEYS, TARIFF_GRACE_DAYS, cloudGb, keyContents, loadSigningKey, newCode, normalizeEmail, normalizeServerId, openStore } from './store.js';

const here = path.dirname(fileURLToPath(import.meta.url));
const esc = (v) => String(v ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
const eq = (a, b) => {
  const ba = Buffer.from(String(a));
  const bb = Buffer.from(String(b));
  return ba.length === bb.length && crypto.timingSafeEqual(ba, bb);
};

export async function buildPortal({ dataDir, adminLogin, adminPassword, logger = false, sendCode = null, sendMail = null, publicUrl = '', clock = () => Date.now(), payments }) {
  fs.mkdirSync(dataDir, { recursive: true });
  const app = Fastify({ logger, trustProxy });
  const signingKey = loadSigningKey(dataDir, logger ? app.log : {});
  const store = openStore(path.join(dataDir, 'portal.db'), signingKey, clock);
  const { db, log, PortalError } = store;
  const mailer = createMailer({ log: app.log, deliver: sendMail });
  const mail = sendCode || mailer.sendCode;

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
      const { file, license, check, copy } = store.activate(req.body?.code, req.body?.serverId, req.ip, { transfer: req.body?.transfer === true, cloud: req.body?.cloud, check: req.body?.check });
      return { check, copy, licenseFile: file, maxDisplays: license.maxDisplays, maxUsers: license.maxUsers };
    } catch (e) {
      if (e.transfer) return reply.code(409).send({ error: e.message, transfer: e.transfer });
      throw e;
    }
  });

  // Регулярная сверка лицензии сервером: так до него доходят перенос и отзыв ключей, а портал находит копии.
  app.post('/api/license', async (req, reply) => {
    if (!activateLimit(req.ip)) return reply.code(429).send({ error: 'Слишком много запросов' });
    const { file, license, check, copy } = store.refresh(req.body?.serverId, req.ip, req.body?.cloud, req.body?.check);
    return { check, copy, licenseFile: file, maxDisplays: license.maxDisplays, maxUsers: license.maxUsers };
  });

  // Офлайн-активация: сервер без интернета показывает ссылку, её открывают на телефоне или другом компьютере.
  const page = (title, body) => `<!doctype html><html lang="ru"><head><meta charset="utf-8">
    <meta name="viewport" content="width=device-width,initial-scale=1"><title>${esc(title)}</title>
    <link rel="icon" href="/favicon.svg" type="image/svg+xml"><link rel="stylesheet" href="/style.css"></head><body class="public">
    <picture class="brand"><source srcset="/logo-dark.svg" media="(prefers-color-scheme: dark)"><img src="/logo.svg" alt="TVEasy"></picture><main class="card narrow">${body}</main></body></html>`;
  const activateForm = (code, server, error, transfer) => page('Активация лицензии', `
    <h1>Активация лицензии</h1>
    <p class="muted">Для сервера без интернета. Введите код и номер сервера (он показан в админке сервера:
      Настройки → Лицензия), скачайте файл лицензии и загрузите его в админку сервера.</p>
    <p class="muted">Файл действует ${CHECK_DAYS} дней, если сервер за это время не выйдет в интернет. Интернета не будет совсем? Напишите на
      <a href="mailto:info@tveasy.ru">info@tveasy.ru</a> номер сервера: мы включим работу без интернета, и файл со страницы будет действовать год.</p>
    <form method="post" action="/activate" class="grid">
      <label>Код активации<input name="code" value="${esc(code)}" placeholder="TVE-XXXX-XXXX-XXXX-XXXX" required></label>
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
      const { file } = store.activate(req.body?.code, req.body?.server, req.ip, { transfer: req.body?.transfer === '1', page: true });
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
    const r = store.attach(b.email, b.password, b.serverId, req.ip, { fromServer: b.fromServer, emailCode: b.emailCode, cloud: b.cloud, check: b.check });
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
    return { check: r.check, copy: r.copy, licenseFile: r.file, maxDisplays: r.license.maxDisplays, maxUsers: r.license.maxUsers, account: r.account, servers: r.servers, created: r.created };
  });
  app.post('/api/account/password', async (req, reply) => {
    if (!accountLimit(req.ip)) return reply.code(429).send({ error: 'Слишком много попыток. Повторите через минуту' });
    store.changePassword(req.body?.email, req.body?.oldPassword, req.body?.newPassword);
    return { ok: true };
  });

  // Приглашение: клиент задаёт пароль аккаунта.
  const inviteForm = (token, c, error) => page('Пароль для входа', `
    <h1>Пароль для входа</h1>
    <p class="muted">${store.demos.urlFor(c.id) ? `Придумайте пароль для входа на ваш сервер <b>${esc(store.demos.urlFor(c.id))}</b>. Логин: <b>${esc(c.email)}</b>.`
      : `Аккаунт лицензий <b>${esc(c.email)}</b>${c.name && c.name !== c.email ? ` (${esc(c.name)})` : ''}. Задайте тот же пароль,
      что и для входа в админку вашего сервера TVEasy: сервер входит в аккаунт с логином и паролем админки.`}</p>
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
    const url = store.demos.urlFor(c.id);
    if (url) {
      return reply.type('text/html').send(page('Пароль сохранён', `<h1>Пароль сохранён</h1>
        <p class="muted">Сервер примет его через минуту-две. Логин: <b>${esc(c.email)}</b>.</p>
        <p><a class="button" href="${esc(url)}">Открыть сервер</a></p>`));
    }
    return reply.type('text/html').send(page('Пароль сохранён', `<h1>Пароль сохранён</h1>
      <p class="muted">Войдите в админку своего сервера TVEasy с логином <b>${esc(c.email)}</b> и этим паролем —
      сервер подключится к аккаунту лицензий сам.</p>`));
  });

  // Подключение плееров по коду, когда плеер и сервер в разных сетях.
  registerPairing(app, store);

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

  // Демо облачных серверов: регистрация с сайта, сроки, помощник, который создаёт серверы.
  registerDemo(app, store, { page, esc, secret, clock, publicUrl, notify: mailer.send, mailReady: mailer.enabled });

  // Оплата облачной подписки через Т-Банк. payments — настройки для тестов, иначе из переменных TBANK_….
  const { checkAll: checkPayments } = registerPayments(app, store, { page, esc, clock, publicUrl, ...payments });

  const bad = (m) => new PortalError(400, m);
  /** E-mail клиента из формы: пусто → null, неверный, занятый или из примера → ошибка. */
  const emailOf = (input, exceptId = 0) => {
    if (!String(input ?? '').trim()) return null;
    const email = normalizeEmail(input);
    if (!email) throw bad('Неверный e-mail');
    if (isExampleEmail(email)) throw bad(exampleEmailError(email));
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
      sold: one(`SELECT coalesce(sum(displays),0) AS displays, coalesce(sum(users),0) AS users, coalesce(sum(storage_gb),0) AS storageGb, count(*) AS codes FROM codes WHERE status != 'revoked'`),
      month: one(`SELECT coalesce(sum(displays),0) AS displays, coalesce(sum(users),0) AS users, coalesce(sum(storage_gb),0) AS storageGb, count(*) AS codes FROM codes
                  WHERE status != 'revoked' AND created_at >= datetime('now', 'start of month')`),
      notActivated: one(`SELECT count(*) AS n FROM codes WHERE status = 'new'`).n,
      servers: one(`SELECT count(DISTINCT server_id) AS n FROM codes WHERE status = 'active'`).n,
      customers: one('SELECT count(*) AS n FROM customers').n,
      cloud: one(`SELECT count(*) AS servers, coalesce(sum(tariff_displays),0) AS displays FROM servers
                  WHERE cloud AND tariff_gb > 0 AND date(tariff_until, '+${TARIFF_GRACE_DAYS} days') >= date('now')`),
    };
  });

  /** Имя и адрес облачного сервера, который создал портал. */
  const placeOf = (serverId) => db.prepare('SELECT name, url FROM demos WHERE server_id = ? AND gone_at IS NULL').get(serverId) ?? { name: null, url: null };

  // Серверы с ключами клиента и те, где он входил в админку: облачному серверу тариф задают и до первого ключа.
  const serversOf = (customerId) => db
    .prepare(`SELECT s.server_id AS serverId, s.last_seen AS lastSeen, coalesce(sum(c.displays), 0) AS displays,
                     coalesce(sum(c.users), 0) AS users, coalesce(sum(c.storage_gb), 0) AS storageGb
              FROM servers s LEFT JOIN codes c ON c.server_id = s.server_id AND c.customer_id = ? AND c.status = 'active'
              WHERE s.customer_id = ? OR c.id IS NOT NULL GROUP BY s.server_id ORDER BY s.last_seen DESC`)
    .all(customerId, customerId);

  // displays и users — итог лицензий всех серверов клиента, как в его карточке; newDisplays и newUsers — в ключах, которые он ещё не активировал.
  app.get('/api/admin/customers', async () =>
    db.prepare(`SELECT cu.id, cu.number, cu.name, cu.email, cu.note, cu.created_at, cu.pass_hash IS NOT NULL AS hasPassword, cu.email_verified AS emailVerified,
                       (SELECT coalesce(sum(displays),0) FROM codes c WHERE c.customer_id = cu.id AND c.status = 'new') AS newDisplays,
                       (SELECT coalesce(sum(users),0) FROM codes c WHERE c.customer_id = cu.id AND c.status = 'new') AS newUsers,
                       (SELECT count(*) FROM codes c WHERE c.customer_id = cu.id) AS codes
                FROM customers cu ORDER BY cu.name COLLATE NOCASE`).all()
      .map((c) => {
        const servers = serversOf(c.id).map((s) => s.serverId);
        const licenses = servers.map((id) => store.licenseFor(id).license);
        return { ...c, displays: licenses.reduce((n, l) => n + l.maxDisplays, 0), users: licenses.reduce((n, l) => n + l.maxUsers, 0),
          tariffs: servers.map((id) => store.tariffOf(id)).filter(Boolean) };
      }));

  app.post('/api/admin/customers', async (req) => {
    const name = String(req.body?.name ?? '').trim();
    if (!name) throw bad('Укажите название клиента');
    const exists = db.prepare('SELECT id FROM customers WHERE lower(name) = lower(?)').get(name);
    if (exists) throw new PortalError(409, `Клиент «${name}» уже есть`);
    const email = emailOf(req.body?.email);
    const r = db.prepare('INSERT INTO customers (name, email, note) VALUES (?, ?, ?)').run(name, email, String(req.body?.note ?? '').trim() || null);
    const { id, number } = db.prepare('SELECT id, number FROM customers WHERE id = ?').get(r.lastInsertRowid);
    log('admin', 'customer', `${name}, № ${number}`);
    return { id, number };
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
    const cloud = db.prepare('SELECT name FROM demos WHERE customer_id = ? AND gone_at IS NULL').get(c.id);
    if (cloud) throw new PortalError(409, `У клиента есть облачный сервер ${cloud.name}. Сначала удалите его в разделе «Облако»`);
    const keys = db.prepare('SELECT count(*) AS n FROM codes WHERE customer_id = ?').get(c.id).n;
    db.prepare('DELETE FROM customers WHERE id = ?').run(c.id);
    log('admin', 'customer-delete', `${c.name}, № ${c.number}${c.email ? ` (${c.email})` : ''}${keys ? `, ключей без клиента: ${keys}` : ''}`);
    return { ok: true };
  });

  // Ссылка, по которой клиент задаёт пароль (или сбрасывает забытый). Отправьте её клиенту.
  app.post('/api/admin/customers/:id/invite', async (req) => {
    const token = store.invite(Number(req.params.id));
    return { url: `${publicUrl ? publicUrl.replace(/\/+$/, '') : `${req.protocol}://${req.host}`}/invite/${token}` };
  });

  // Карточка клиента: ключи и итог по каждому серверу.
  app.get('/api/admin/customers/:id', async (req) => {
    const c = db.prepare('SELECT id, number, name, email, note, created_at, pass_hash IS NOT NULL AS hasPassword, email_verified AS emailVerified, invite_expires AS inviteExpires FROM customers WHERE id = ?').get(Number(req.params.id));
    if (!c) throw new PortalError(404, 'Клиент не найден');
    const servers = serversOf(c.id)
      .map((s) => {
        const { maxDisplays, maxUsers, maxStorageGb = null } = store.licenseFor(s.serverId).license;
        const { cloud, paid, gb, displays: tariffDisplays, until } = store.cloudOf(s.serverId);
        return { ...s, ...placeOf(s.serverId), tariff: store.tariffOf(s.serverId), maxDisplays, maxUsers, maxStorageGb, cloud, tariffGb: gb, tariffDisplays, tariffUntil: until, tariffPaid: paid, offline: store.isOffline(s.serverId), copy: store.checks.copyOf(s.serverId) };
      });
    return { ...c, servers };
  });

  const codeRows = (where = '', args = []) =>
    db.prepare(`SELECT c.id, c.code, c.displays, c.users, c.storage_gb AS storageGb, c.basis, c.status, c.server_id AS serverId, c.activated_at AS activatedAt,
                       c.created_at AS createdAt, c.customer_id AS customerId, cu.name AS customer, cu.number AS customerNumber
                FROM codes c LEFT JOIN customers cu ON cu.id = c.customer_id ${where} ORDER BY c.id DESC LIMIT 1000`).all(...args);

  app.get('/api/admin/codes', async (req) => {
    const q = String(req.query?.q ?? '').replace(/^\s*№/, '').trim();
    const status = String(req.query?.status ?? '');
    const where = [];
    const args = [];
    if (['new', 'active', 'revoked'].includes(status)) where.push('c.status = ?'), args.push(status);
    if (q) {
      where.push('(c.code LIKE ? OR c.server_id LIKE ? OR cu.name LIKE ? OR c.basis LIKE ? OR cu.email LIKE ? OR cu.number LIKE ?)');
      const like = `%${q}%`;
      args.push(like, like.toLowerCase(), like, like, like.toLowerCase(), like);
    }
    return codeRows(where.length ? `WHERE ${where.join(' AND ')}` : '', args);
  });

  // { customerId | customerName, displays, users, storageGb, count, basis } — новые ключи.
  app.post('/api/admin/codes', async (req) => {
    const b = req.body || {};
    const displays = int(b.displays ?? 0, 'Экраны', 0, 100_000);
    const users = int(b.users ?? 0, 'Аккаунты', 0, 10_000);
    const storageGb = Number(b.storageGb ?? 0);
    if (storageGb && !STORAGE_KEYS.includes(storageGb)) throw bad(`Место: ${STORAGE_KEYS.join(', ')} ГБ`);
    // Ключ на место действует только в облаке, поэтому не смешивается с экранами, которые нужны везде.
    if (storageGb && (displays || users)) throw bad('Ключ на место выпускается отдельно от экранов и аккаунтов');
    if (!displays && !users && !storageGb) throw bad('Ключ должен добавлять экраны, аккаунты или место');
    const count = int(b.count ?? 1, 'Количество ключей', 1, 500);
    let customerId = b.customerId ? Number(b.customerId) : null;
    if (customerId && !db.prepare('SELECT 1 FROM customers WHERE id = ?').get(customerId)) throw bad('Клиент не найден');
    const newName = String(b.customerName ?? '').trim();
    if (!customerId && newName) {
      const ex = db.prepare('SELECT id FROM customers WHERE lower(name) = lower(?)').get(newName);
      customerId = ex ? ex.id : Number(db.prepare('INSERT INTO customers (name) VALUES (?)').run(newName).lastInsertRowid);
    }
    const basis = String(b.basis ?? '').trim() || null;
    const ins = db.prepare('INSERT INTO codes (code, customer_id, displays, users, storage_gb, basis) VALUES (?, ?, ?, ?, ?, ?)');
    const ids = [];
    db.exec('BEGIN');
    try {
      for (let i = 0; i < count; i++) {
        for (;;) {
          try {
            ids.push(Number(ins.run(newCode(), customerId, displays, users, storageGb, basis).lastInsertRowid));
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
    log('admin', 'create', `${count} × (${keyContents({ displays, users, storage_gb: storageGb })})${basis ? `, ${basis}` : ''}`);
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

  // Серверы, которые сверялись с порталом или получили ключи. Сначала те, у которых нашлась копия.
  app.get('/api/admin/servers', async () => {
    const rows = db.prepare(`SELECT s.server_id AS serverId, s.last_seen AS lastSeen, s.ip, s.cloud, s.offline,
                                    (SELECT cu.id FROM customers cu WHERE cu.id = coalesce(s.customer_id, (SELECT c.customer_id FROM codes c WHERE c.server_id = s.server_id AND c.status = 'active' AND c.customer_id IS NOT NULL LIMIT 1))) AS customerId
                             FROM servers s ORDER BY s.last_seen DESC LIMIT 1000`).all();
    const owner = db.prepare('SELECT name, number FROM customers WHERE id = ?');
    return rows
      .map((s) => {
        const { maxDisplays, maxUsers } = store.licenseFor(s.serverId).license;
        const places = store.checks.places(s.serverId);
        const c = s.customerId ? owner.get(s.customerId) : null;
        return { ...s, ...placeOf(s.serverId), cloud: !!s.cloud, offline: !!s.offline, customer: c?.name ?? null, customerNumber: c?.number ?? null, maxDisplays, maxUsers, tariff: store.tariffOf(s.serverId),
          copy: store.checks.copyOf(s.serverId), places, claimed: places.some((p) => p.retired) };
      })
      .sort((a, b) => !!b.copy - !!a.copy);
  });
  const ownServer = (req) => {
    const serverId = normalizeServerId(req.params.serverId);
    if (!serverId || !db.prepare('SELECT 1 FROM servers WHERE server_id = ?').get(serverId)) throw new PortalError(404, 'Сервер не найден');
    return serverId;
  };
  // { offline } — сервер без интернета: файл лицензии действует OFFLINE_DAYS дней, а его ключи переносит только продавец.
  app.put('/api/admin/servers/:serverId/offline', async (req) => {
    const serverId = ownServer(req);
    const offline = req.body?.offline === true;
    if (offline && store.cloudOf(serverId).cloud) throw bad('Облачный сервер всегда на связи с порталом');
    db.prepare('UPDATE servers SET offline = ? WHERE server_id = ?').run(offline ? 1 : 0, serverId);
    log('admin', 'offline', `сервер ${serverId}: ${offline ? 'включена' : 'выключена'}`);
    return { ok: true };
  });
  // Убрать сервер из списка портала. На сам сервер и его файлы это не влияет; если он работает, то при сверке появится снова,
  // уже без клиента. Купленное так потерять нельзя: ключи, действующий тариф и неоплаченный счёт сначала убирают явно.
  app.delete('/api/admin/servers/:serverId', async (req) => {
    const serverId = ownServer(req);
    const keys = db.prepare("SELECT count(*) AS n FROM codes WHERE server_id = ? AND status = 'active'").get(serverId).n;
    if (keys) throw new PortalError(409, `На сервере активированных ключей: ${keys}. Сначала отвяжите или отзовите их в разделе «Ключи»`);
    const cloud = db.prepare('SELECT name, gone_at AS goneAt FROM demos WHERE server_id = ? ORDER BY gone_at IS NULL DESC').get(serverId);
    if (cloud && !cloud.goneAt) throw new PortalError(409, `Облачный сервер ${cloud.name} ещё существует. Сначала удалите его и сотрите данные в разделе «Облако»`);
    if (!cloud && store.cloudOf(serverId).paid) throw new PortalError(409, 'У сервера действует облачный тариф. Сначала снимите его в карточке клиента: поставьте 0 экранов');
    const invoice = db.prepare("SELECT number FROM payments WHERE server_id = ? AND number IS NOT NULL AND status = 'new'").get(serverId);
    if (invoice) throw new PortalError(409, `На сервер выписан неоплаченный счёт № ${invoice.number}. Сначала отмените его в разделе «Платежи»`);
    store.checks.reset(serverId);
    db.prepare('DELETE FROM servers WHERE server_id = ?').run(serverId);
    log('admin', 'server-delete', `сервер ${serverId}`);
    return { ok: true };
  });
  app.post('/api/admin/servers/:serverId/not-copy', async (req) => {
    const serverId = ownServer(req);
    store.checks.reset(serverId);
    log('admin', 'copy-reset', `сервер ${serverId}`);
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

  // { displays, until } — тариф облачного сервера: число экранов, оплачено до дня until (ГГГГ-ММ-ДД) включительно; displays: 0 — без тарифа.
  app.put('/api/admin/servers/:serverId/tariff', async (req) => {
    const serverId = normalizeServerId(req.params.serverId);
    if (!serverId || !store.cloudOf(serverId).cloud) throw new PortalError(404, 'Облачный сервер не найден');
    const displays = Number(req.body?.displays);
    const until = String(req.body?.until ?? '');
    if (displays !== 0 && !(Number.isInteger(displays) && displays >= CLOUD.minDisplays && displays <= CLOUD.maxDisplays)) throw bad(`Экранов в тарифе: от ${CLOUD.minDisplays} до ${CLOUD.maxDisplays}`);
    if (displays && (!/^\d{4}-\d\d-\d\d$/.test(until) || Number.isNaN(Date.parse(until)) || new Date(until).toISOString().slice(0, 10) !== until)) throw bad('Укажите, до какого дня оплачен тариф');
    db.prepare('UPDATE servers SET tariff_displays = ?, tariff_gb = ?, tariff_until = ? WHERE server_id = ?')
      .run(displays || null, displays ? cloudGb(displays) : null, displays ? until : null, serverId);
    if (displays) store.demos.markPaid(serverId);
    log('admin', 'tariff', `сервер ${serverId}: ${displays ? `${displays} экр. до ${until}` : 'без тарифа'}`);
    return { ok: true };
  });

  // { to } — пробное письмо. Дошло — портал сразу повторяет и письма клиентам, которые раньше не ушли.
  app.post('/api/admin/mail-test', async (req, reply) => {
    const to = normalizeEmail(req.body?.to);
    if (!to) throw bad('Укажите адрес, на который отправить письмо');
    let error = null;
    try {
      if (!(await mailer.send(to, 'Пробное письмо TVEasy', 'Почта портала TVEasy работает: это письмо отправлено кнопкой «Отправить пробное письмо».'))) error = mailer.status().problem ?? 'Почта портала не настроена';
    } catch (e) {
      error = e.message;
    }
    log('admin', error ? 'mail-fail' : 'mail-test', error ? `${to}: ${error}` : to);
    if (error) return reply.code(502).send({ error });
    store.demos.retryMail();
    return { ok: true };
  });

  app.get('/api/admin/settings', async () => ({
    mail: mailer.status(),
    publicKey: signingKey.publicKey,
    storageKeys: STORAGE_KEYS,
    cloud: CLOUD,
    freeStorageGb: FREE_STORAGE_GB,
    graceDays: TARIFF_GRACE_DAYS,
    checkDays: CHECK_DAYS,
    offlineDays: OFFLINE_DAYS,
    payments: store.payments,
  }));
  app.get('/api/admin/log', async () => db.prepare('SELECT * FROM log ORDER BY id DESC LIMIT 300').all());

  return { app, store, signingKey, checkPayments };
}
