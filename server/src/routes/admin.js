import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Readable, Transform } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { bearer, loginError, passwordError } from '../auth.js';
import { tx } from '../db.js';
import { nowIso, removeExpired } from '../expiry.js';
import { PORTAL_CODE_LENGTH, normalizePublicUrl } from '../pairing.js';
import { createZip, safeNames } from '../zip.js';

const FORM_OVERHEAD = 4096;
const TIME_RE = /^(([01]\d|2[0-3]):[0-5]\d|24:00)$/;

class HttpError extends Error {
  constructor(statusCode, message) {
    super(message);
    this.statusCode = statusCode;
  }
}
const bad = (msg) => new HttpError(400, msg);
const notFound = () => new HttpError(404, 'Не найдено');
const id = (req) => Number(req.params.id);

/** Заголовок «сохранить как файл»: имя с кириллицей — по RFC 5987. */
const attachment = (name) =>
  `attachment; filename="${name.replace(/[^\x20-\x7e]|["\\%]/g, '_')}"; filename*=UTF-8''${encodeURIComponent(name).replace(/['()*]/g, (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`)}`;

/** Сравнение имён без учёта регистра (в т. ч. кириллицы) и пробелов по краям. */
const norm = (s) => String(s ?? '').trim().toLocaleLowerCase('ru');
const nameTaken = (rows, name, exceptId = null) => rows.some((r) => r.id !== exceptId && norm(r.name) === norm(name));

export default async function adminRoutes(app, { ctx }) {
  const { db, auth, license, excess, subscription, pairing, storage, mediaDir } = ctx;
  const pairedCount = () => db.prepare('SELECT count(*) AS n FROM displays WHERE paired = 1').get().n;
  const isEmail = (s) => /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(String(s ?? '').trim());

  // Логин админки — e-mail аккаунта лицензий: после входа сервер сам входит в аккаунт на портале,
  // получает ключи аккаунта и список других его серверов. В фоне — вход в админку не ждёт портал.
  const syncAccount = (login, password, log) => {
    if (!isEmail(login) || !license.portalUrl) return null;
    return license
      .login(login, password)
      .then((r) => log.info(`Аккаунт лицензий ${login}${r.created ? ' создан' : ''}: экранов ${license.maxDisplays}`))
      .catch((e) => log.warn(`Аккаунт лицензий ${login}: ${e.message}`));
  };

  app.post('/login', async (req, reply) => {
    const r = auth.tryLogin(req.body?.login ?? '', req.body?.password ?? '', req.ip);
    if (r.error) return reply.code(r.status).send({ error: r.error });
    if (r.admin.owner) syncAccount(auth.login, req.body?.password ?? '', req.log);
    return { token: r.token, login: r.admin.login, owner: r.admin.owner };
  });

  app.addHook('onRequest', async (req, reply) => {
    if (req.routeOptions.url === '/api/admin/login') return;
    req.admin = auth.adminFor(bearer(req));
    if (!req.admin) return reply.code(401).send({ error: 'Требуется вход' });
    // Лицензия, администраторы и внешний адрес — только у главного администратора.
    const url = req.routeOptions.url || '';
    if (!req.admin.owner && (url.startsWith('/api/admin/license/') || url.startsWith('/api/admin/admins') || url === '/api/admin/public-url')) {
      return reply.code(403).send({ error: 'Это может только главный администратор' });
    }
  });

  // ---------- Учётная запись администратора ----------
  app.get('/account', async (req) => ({ login: req.admin.login, owner: req.admin.owner }));

  // { currentPassword, login, newPassword? } — смена логина и/или пароля. Возвращает новый токен:
  // остальные сеансы (другие браузеры) после смены выходят.
  app.put('/account', async (req) => {
    const body = req.body || {};
    if (!auth.checkPassword(body.currentPassword ?? '', req.admin.id)) throw bad('Неверный текущий пароль');
    const login = String(body.login ?? '').trim();
    const lErr = loginError(login);
    if (lErr) throw bad(lErr);
    const newPassword = body.newPassword ? String(body.newPassword) : '';
    if (newPassword) {
      const pErr = passwordError(newPassword);
      if (pErr) throw bad(pErr);
    }
    if (!req.admin.owner) {
      let token;
      try {
        token = auth.updateUser(req.admin.id, { login, password: newPassword });
      } catch (e) {
        throw bad(e.message);
      }
      req.log.info(`Администратор «${req.admin.login}» изменил свою учётную запись (логин «${login}»)`);
      return { token, login };
    }
    if (auth.listUsers().some((u) => u.login.toLowerCase() === login.toLowerCase())) throw bad('Этот логин уже занят другим администратором');
    // Пароль аккаунта лицензий меняется вместе с паролем админки — у прежнего e-mail, до смены почты:
    // затем вход с новым e-mail переносит этот аккаунт на новую почту (после кода из письма).
    if (newPassword && isEmail(auth.login) && license.portalUrl) {
      try {
        await license.changePassword(auth.login, body.currentPassword, newPassword);
      } catch (e) {
        req.log.warn(`Пароль аккаунта лицензий не изменён: ${e.message}`);
      }
    }
    const token = auth.setAccount(login, newPassword);
    req.log.info(`Учётная запись администратора изменена (логин «${login}»${newPassword ? ', новый пароль' : ''})`);
    await syncAccount(login, newPassword || body.currentPassword, req.log);
    return { token, login };
  });

  // ---------- Администраторы (главный управляет остальными; число — по лицензии) ----------
  const adminsInfo = () => ({
    owner: auth.login,
    users: auth.listUsers(),
    used: 1 + auth.userCount,
    max: license.maxUsers,
  });
  app.get('/admins', async () => adminsInfo());

  // { login, password } — новый администратор. Сверх лицензии — 402.
  app.post('/admins', async (req) => {
    const login = String(req.body?.login ?? '').trim();
    const password = String(req.body?.password ?? '');
    const err = loginError(login) || passwordError(password);
    if (err) throw bad(err);
    if (1 + auth.userCount >= license.maxUsers) {
      throw new HttpError(402, `Лицензий на аккаунты: ${license.maxUsers}, все заняты. Добавьте лицензии или удалите администратора`);
    }
    try {
      auth.addUser(login, password);
    } catch (e) {
      throw new HttpError(409, e.message);
    }
    req.log.info(`Добавлен администратор «${login}»`);
    return adminsInfo();
  });

  // { login?, password? } — смена логина или сброс пароля администратора: его сеансы выходят.
  app.put('/admins/:id', async (req) => {
    const id = Number(req.params.id);
    const login = req.body?.login ? String(req.body.login).trim() : '';
    const password = req.body?.password ? String(req.body.password) : '';
    const err = (login && loginError(login)) || (password && passwordError(password));
    if (err) throw bad(err);
    if (!auth.listUsers().some((u) => u.id === id)) throw notFound();
    try {
      auth.updateUser(id, { login, password });
    } catch (e) {
      throw new HttpError(409, e.message);
    }
    return adminsInfo();
  });

  app.delete('/admins/:id', async (req) => {
    if (!auth.removeUser(Number(req.params.id))) throw notFound();
    req.log.info(`Удалён администратор #${req.params.id}`);
    return adminsInfo();
  });

  // ---------- Лицензия ----------
  const licenseInfo = () => {
    const l = license.license;
    const over = excess.state();
    return {
      serverId: auth.serverId,
      maxDisplays: license.maxDisplays,
      maxUsers: license.maxUsers,
      cloud: license.cloud,
      maxStorageGb: license.cloud ? license.maxStorageGb : null,
      usedDisplays: pairedCount(),
      usedUsers: 1 + auth.userCount,
      freezeAt: over.freezeAt,
      frozen: over.frozen,
      license: l && { licenseId: l.licenseId, customer: l.customer, account: l.account, accountNumber: l.accountNumber, codes: l.codes, issuedAt: l.issuedAt },
      problem: license.problem,
      portalUrl: license.portalUrl || null,
      check: license.check,
      confirm: license.confirm,
      copy: license.copy,
      login: auth.login,
      loginIsEmail: isEmail(auth.login),
      account: license.account,
    };
  };
  app.get('/license', async () => licenseInfo());

  // Срок подписки облачного сервера (на своём сервере — null) и предупреждение о лицензии, для всех администраторов.
  app.get('/subscription', async () => {
    await license.checkPayment();
    return { subscription: subscription.state(), license: license.notice, serverId: auth.serverId };
  });

  // Продление облачной подписки: { displays } → цены; { displays, months, email } → страница оплаты банка.
  // add вместо displays и months — добавить столько экранов к действующей подписке, а на своём сервере купить их навсегда.
  const viaPortalPay = async (fn) => {
    try {
      return await fn();
    } catch (e) {
      throw bad(e.message);
    }
  };
  // Последний счёт на продление и на новые экраны: чтобы скачать его снова и не вводить покупателя второй раз.
  // unpaid — с тех пор срок не продлён, а у счёта на экраны — их число не изменилось.
  const lastInvoice = (key) => {
    const saved = db.prepare('SELECT value FROM settings WHERE key = ?').get(key)?.value;
    if (!saved) return null;
    const { until, maxDisplays, ...invoice } = JSON.parse(saved);
    return { ...invoice, unpaid: key === 'last_add_invoice' ? maxDisplays === license.maxDisplays : until === license.storageUntil };
  };
  app.post('/license/pay/invoice', async (req) => {
    const { displays, months, add, email, buyer, inn, kpp } = req.body || {};
    const invoice = await viaPortalPay(() => license.payInvoice({ displays, months, add, email, buyer, inn, kpp }));
    db.prepare("INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value")
      .run(add == null ? 'last_invoice' : 'last_add_invoice', JSON.stringify({ ...invoice, buyer, inn, kpp, until: license.storageUntil, maxDisplays: license.maxDisplays }));
    return invoice;
  });
  app.post('/license/pay/offer', async (req) => {
    const o = await viaPortalPay(() => license.payOffer(req.body?.displays ?? Math.max(2, pairedCount()),
      req.body?.add ?? (license.cloud ? undefined : Math.max(1, pairedCount() - license.maxDisplays)))); // своему серверу сразу предлагаем недостающие
    return { ...o, email: isEmail(auth.login) ? auth.login : '', usedDisplays: pairedCount(), lastInvoice: lastInvoice('last_invoice'), lastAddInvoice: lastInvoice('last_add_invoice') };
  });
  app.post('/license/pay', async (req) => {
    const { displays, months, add, email } = req.body || {};
    return viaPortalPay(() => license.payStart({ displays, months, add, email, returnUrl: pairing.publicUrl }));
  });

  // Сверить лицензию с порталом сейчас (кнопка «Проверить сейчас»). Ошибка связи файл не меняет.
  app.post('/license/refresh', async () => {
    try {
      await license.refresh();
    } catch (e) {
      throw bad(e.message);
    }
    return licenseInfo();
  });

  // Портал нашёл копию этого сервера: закрепить лицензию здесь, копия перейдёт в бесплатный режим.
  app.post('/license/claim', async () => {
    try {
      await license.refresh({ claim: true });
    } catch (e) {
      throw bad(e.message);
    }
    return licenseInfo();
  });

  // { code, transfer? } — активация кода через портал лицензий. Код с другого сервера → 409 с transfer:
  // админка спрашивает, перенести ли сюда все лицензии того сервера, и повторяет запрос с transfer: true.
  app.post('/license/activate', async (req, reply) => {
    try {
      await license.activate(req.body?.code, { transfer: req.body?.transfer === true });
    } catch (e) {
      if (e.transfer) return reply.code(409).send({ error: e.message, transfer: e.transfer });
      throw bad(e.message);
    }
    req.log.info(`Лицензия активирована: экранов ${license.maxDisplays}, аккаунтов ${license.maxUsers}`);
    return licenseInfo();
  });

  // { password, fromServer? } — повторный вход в аккаунт лицензий (e-mail = логин админки) и перенос
  // сюда лицензий другого сервера аккаунта. Пароль — пароль админки, проверяется здесь же.
  app.post('/license/account', async (req) => {
    if (!isEmail(auth.login)) throw bad('Логин админки должен быть e-mail: смените его в «Учётной записи»');
    const password = String(req.body?.password ?? '');
    if (!auth.checkPassword(password)) throw bad('Неверный пароль');
    let r;
    try {
      r = await license.login(auth.login, password, { fromServer: req.body?.fromServer });
    } catch (e) {
      if (e.needCode) return { ...licenseInfo(), servers: [] };
      throw bad(e.message);
    }
    req.log.info(`Аккаунт лицензий${req.body?.fromServer ? `, перенос с сервера ${req.body.fromServer}` : ''}: экранов ${license.maxDisplays}`);
    return { ...licenseInfo(), servers: r.servers };
  });

  // { code } — подтверждение почты аккаунта кодом из письма; { resend: true } — отправить код ещё раз.
  app.post('/license/confirm', async (req) => {
    try {
      if (req.body?.resend) await license.resendCode();
      else await license.confirmEmail(req.body?.code);
    } catch (e) {
      if (!e.needCode) throw bad(e.message);
    }
    return licenseInfo();
  });

  // { code } — ссылка для активации с телефона или другого компьютера, если у сервера нет интернета.
  app.post('/license/offline', async (req) => ({ url: license.offlineUrl(req.body?.code) }));

  // { file } — содержимое файла лицензии, полученного на портале.
  app.post('/license/file', async (req) => {
    try {
      license.install(String(req.body?.file ?? ''));
    } catch (e) {
      throw bad(e.message);
    }
    req.log.info(`Файл лицензии установлен: экранов ${license.maxDisplays}, аккаунтов ${license.maxUsers}`);
    return licenseInfo();
  });

  // ---------- О сервере: адреса для плееров ----------
  app.get('/info', async (req) => {
    const port = Number(req.socket.localPort);
    const addresses = Object.values(os.networkInterfaces())
      .flat()
      // 198.18.0.0/15 — служебная сеть VPN/прокси-клиентов, из локальной сети недоступна.
      .filter((i) => i && i.family === 'IPv4' && !i.internal && !/^198\.(18|19)\./.test(i.address))
      .map((i) => `http://${i.address}:${port}`);
    const count = (t) => db.prepare(`SELECT count(*) AS n FROM ${t}`).get().n;
    return {
      version: JSON.parse(fs.readFileSync(new URL('../../package.json', import.meta.url), 'utf8')).version,
      port,
      // У облачного сервера адреса контейнера плеерам недоступны.
      addresses: license.cloud ? [pairing.publicUrl].filter(Boolean) : addresses,
      cloud: license.cloud,
      publicUrl: pairing.publicUrl,
      displays: pairedCount(),
      media: count('media'),
      playlists: count('playlists'),
    };
  });

  // { url } — внешний адрес сервера: его получают плееры из других сетей. Пустой — убрать.
  app.put('/public-url', async (req) => {
    const raw = String(req.body?.url ?? '').trim();
    if (!raw) {
      pairing.setPublicUrl(null);
      return { publicUrl: pairing.publicUrl, warning: null };
    }
    const url = normalizePublicUrl(raw);
    if (!url) throw bad('Введите адрес полностью, например https://tveasy.example.ru');
    const check = await pairing.checkPublicUrl(url);
    if (check === 'other') throw bad('По этому адресу отвечает другой сервер TVEasy');
    pairing.setPublicUrl(url);
    req.log.info(`Внешний адрес сервера: ${url} (проверка: ${check})`);
    return {
      publicUrl: url,
      warning: check === 'ok' ? null
        : 'Адрес сохранён, но изнутри сети его не удалось проверить. Откройте его с телефона через мобильный интернет: должна появиться админка',
    };
  });

  // ---------- Место для файлов ----------
  app.get('/storage', async () => storage.info());
  app.get('/storage/candidates', async () => storage.candidates());
  /** Ответ 413 с нехваткой в байтах: админка предложит выбрать файлы для удаления. */
  const storageError = (shortage) => {
    const e = new HttpError(413, 'Не хватает места для файла. Удалите ненужные файлы или добавьте место ключом');
    e.shortage = shortage;
    return e;
  };

  // ---------- Медиа ----------
  app.get('/media', async () => {
    removeExpired(db);
    const now = nowIso();
    return db
      .prepare('SELECT id, name, type, mime, size, created_at AS createdAt, expires_at AS expiresAt, folder_id AS folderId FROM media ORDER BY id DESC')
      .all()
      .map((m) => ({ ...m, expired: m.expiresAt != null && m.expiresAt <= now }));
  });

  // Частичное обновление: { name?, expiresAt?, folderId? }. Истёкший файл сразу убирается из плейлистов.
  app.put('/media/:id', async (req) => {
    const m = db.prepare('SELECT id, name FROM media WHERE id = ?').get(id(req));
    if (!m) throw notFound();
    const body = req.body || {};
    if ('name' in body) {
      const name = String(body.name ?? '').trim();
      const ext = path.extname(m.name);
      if (!name || name === ext) throw bad('Введите имя');
      if (name.length > 200 || /[\\/\u0000-\u001f]/.test(name)) throw bad('Недопустимое имя файла');
      if (path.extname(name).toLowerCase() !== ext.toLowerCase()) throw bad(`Расширение должно остаться ${ext || '(без расширения)'}`);
      if (nameTaken(db.prepare('SELECT id, name FROM media').all(), name, m.id)) {
        throw new HttpError(409, `Файл «${name}» уже есть в библиотеке`);
      }
      db.prepare('UPDATE media SET name = ? WHERE id = ?').run(name, m.id);
    }
    if ('folderId' in body) {
      db.prepare('UPDATE media SET folder_id = ? WHERE id = ?').run(mediaFolders.check(body.folderId), m.id);
    }
    let removed = 0;
    if ('expiresAt' in body) {
      const raw = body.expiresAt;
      let expiresAt = null;
      if (raw != null && raw !== '') {
        const d = new Date(raw);
        if (Number.isNaN(d.getTime())) throw bad('Неверная дата окончания');
        expiresAt = d.toISOString();
      }
      db.prepare('UPDATE media SET expires_at = ? WHERE id = ?').run(expiresAt, m.id);
      removed = removeExpired(db);
    }
    return { ok: true, removedFromPlaylists: removed };
  });

  app.post('/media', async (req, reply) => {
    try {
      return await receiveMedia(req);
    } catch (e) {
      if (e.shortage) return reply.code(e.statusCode).send({ error: e.message, shortage: e.shortage });
      throw e;
    }
  });

  async function receiveMedia(req) {
    const file = await req.file();
    if (!file) throw bad('Нет файла');
    const type = file.mimetype.startsWith('image/') ? 'image' : file.mimetype.startsWith('video/') ? 'video' : null;
    if (!type) {
      file.file.resume();
      throw bad('Поддерживаются только изображения и видео');
    }
    // Необязательное поле name (идёт в форме до файла) — новое имя при переименовании дубликата.
    const custom = String(file.fields?.name?.value ?? '').trim();
    let folderId = null;
    try {
      folderId = mediaFolders.check(file.fields?.folderId?.value); // тоже идёт до файла
    } catch (e) {
      file.file.resume();
      throw e;
    }
    const name = custom || file.filename;
    const fail = (err) => {
      file.file.resume();
      throw err;
    };
    if (custom) {
      if (custom.length > 200 || /[\\/\u0000-\u001f]/.test(custom)) fail(bad('Недопустимое имя файла'));
      if (path.extname(custom).toLowerCase() !== path.extname(file.filename).toLowerCase()) {
        fail(bad(`Расширение должно остаться ${path.extname(file.filename) || '(без расширения)'}`));
      }
    }
    if (nameTaken(db.prepare('SELECT id, name FROM media').all(), name)) {
      fail(new HttpError(409, `Файл «${name}» уже есть в библиотеке`));
    }
    // Размер запроса чуть больше файла (заголовки формы): явный перебор отклоняем сразу, точный размер сверяем после приёма.
    const expected = Math.max(0, (Number(req.headers['content-length']) || 0) - FORM_OVERHEAD);
    const early = storage.shortage(expected);
    if (early) fail(storageError(early));
    const release = storage.reserve(expected);
    const ext = path.extname(file.filename).toLowerCase().replace(/[^.a-z0-9]/g, '').slice(0, 10);
    const filename = crypto.randomUUID() + ext;
    const dest = path.join(mediaDir, filename);
    const hash = crypto.createHash('sha256');
    let size = 0;
    const meter = new Transform({
      transform(chunk, _enc, cb) {
        hash.update(chunk);
        size += chunk.length;
        cb(null, chunk);
      },
    });
    try {
      await pipeline(file.file, meter, fs.createWriteStream(dest));
      if (file.file.truncated) throw new HttpError(413, 'Файл слишком большой');
      release();
      const short = storage.shortage(size);
      if (short) throw storageError(short);
    } catch (e) {
      release();
      fs.rmSync(dest, { force: true });
      throw e;
    }
    const r = db
      .prepare('INSERT INTO media (name, type, filename, mime, size, sha256, folder_id) VALUES (?, ?, ?, ?, ?, ?, ?)')
      .run(name, type, filename, file.mimetype, size, hash.digest('hex'), folderId);
    return { id: Number(r.lastInsertRowid) };
  }

  app.get('/media/:id/file', async (req, reply) => {
    const m = db.prepare('SELECT name, filename FROM media WHERE id = ?').get(id(req));
    if (!m) throw notFound();
    if (req.query.download) reply.header('content-disposition', attachment(safeNames([m.name])[0])); // ?download=1 — сохранить под именем из библиотеки
    return reply.sendFile(m.filename, mediaDir);
  });

  // Скачивание нескольких файлов одним ZIP. { ids: [..] } → { key, files, size }, затем GET /media/zip/:key:
  // длинный список номеров не поместился бы в адрес, а скачивать должен сам браузер.
  const zips = new Map(); // key → { ids, until }
  const ZIP_TTL = 10 * 60_000;
  const zipEntries = (ids) => {
    const get = db.prepare('SELECT name, filename, created_at AS createdAt FROM media WHERE id = ?');
    const rows = ids.map((i) => get.get(i)).filter(Boolean).flatMap((m) => {
      const file = path.join(mediaDir, m.filename);
      const stat = fs.statSync(file, { throwIfNoEntry: false });
      return stat ? [{ name: m.name, path: file, size: stat.size, date: new Date(`${m.createdAt.replace(' ', 'T')}Z`) }] : [];
    });
    const names = safeNames(rows.map((r) => r.name));
    return rows.map((r, i) => ({ ...r, name: names[i] }));
  };

  app.post('/media/zip', async (req) => {
    const ids = [...new Set((Array.isArray(req.body?.ids) ? req.body.ids : []).map(Number))].filter(Number.isInteger);
    if (!ids.length) throw bad('Не выбраны файлы');
    const entries = zipEntries(ids);
    if (!entries.length) throw new HttpError(404, 'Выбранных файлов уже нет на сервере');
    for (const [k, z] of zips) if (z.until < Date.now()) zips.delete(k);
    const key = crypto.randomUUID();
    zips.set(key, { ids, until: Date.now() + ZIP_TTL });
    return { key, files: entries.length, size: createZip(entries).size };
  });

  app.get('/media/zip/:key', async (req, reply) => {
    const z = zips.get(req.params.key);
    const entries = z && z.until >= Date.now() ? zipEntries(z.ids) : [];
    if (!entries.length) throw new HttpError(404, 'Ссылка на архив устарела, скачайте файлы ещё раз');
    const zip = createZip(entries);
    const d = new Date();
    const day = [d.getFullYear(), d.getMonth() + 1, d.getDate()].map((n) => String(n).padStart(2, '0')).join('-');
    reply
      .type('application/zip')
      .header('content-length', zip.size)
      .header('cache-control', 'no-store')
      .header('content-disposition', attachment(`tveasy-media-${day}.zip`));
    return reply.send(Readable.from(zip.content(), { objectMode: false }));
  });

  // Удаление нескольких файлов: { ids: [..] }. Файлы пропадают и из всех плейлистов.
  app.post('/media/delete', async (req) => {
    const ids = [...new Set((Array.isArray(req.body?.ids) ? req.body.ids : []).map(Number))].filter(Number.isInteger);
    if (!ids.length) throw bad('Не выбраны файлы');
    const get = db.prepare('SELECT id, filename FROM media WHERE id = ?');
    const rows = ids.map((i) => get.get(i)).filter(Boolean);
    const inPlaylists = db
      .prepare(`SELECT count(DISTINCT playlist_id) AS n FROM playlist_items WHERE media_id IN (${rows.map(() => '?').join(',') || 'NULL'})`)
      .get(...rows.map((r) => r.id)).n;
    tx(db, () => {
      const del = db.prepare('DELETE FROM media WHERE id = ?');
      for (const r of rows) del.run(r.id);
    });
    for (const r of rows) fs.rmSync(path.join(mediaDir, r.filename), { force: true });
    return { deleted: rows.length, playlistsAffected: inPlaylists };
  });

  app.delete('/media/:id', async (req) => {
    const m = db.prepare('SELECT filename FROM media WHERE id = ?').get(id(req));
    if (!m) throw notFound();
    db.prepare('DELETE FROM media WHERE id = ?').run(id(req));
    fs.rmSync(path.join(mediaDir, m.filename), { force: true });
    return { ok: true };
  });

  // ---------- Плейлисты ----------
  app.get('/playlists', async () => {
    removeExpired(db);
    return db
      .prepare(
        `SELECT p.id, p.name, p.updated_at, p.folder_id AS folderId, f.name AS folderName, count(i.id) AS items
         FROM playlists p
         LEFT JOIN playlist_items i ON i.playlist_id = p.id
         LEFT JOIN playlist_folders f ON f.id = p.folder_id
         GROUP BY p.id ORDER BY p.name`,
      )
      .all();
  });

  app.get('/playlists/:id', async (req) => {
    removeExpired(db);
    const p = db.prepare('SELECT id, name, folder_id AS folderId FROM playlists WHERE id = ?').get(id(req));
    if (!p) throw notFound();
    const items = db
      .prepare(
        `SELECT i.media_id AS mediaId, i.duration, m.name, m.type, m.expires_at AS expiresAt
         FROM playlist_items i JOIN media m ON m.id = i.media_id
         WHERE i.playlist_id = ? ORDER BY i.position`,
      )
      .all(id(req));
    return { ...p, items };
  });

  app.post('/playlists', async (req) => {
    const name = String(req.body?.name ?? '').trim();
    if (!name) throw bad('Укажите название');
    if (nameTaken(db.prepare('SELECT id, name FROM playlists').all(), name)) {
      throw new HttpError(409, `Плейлист «${name}» уже существует`);
    }
    const r = db.prepare('INSERT INTO playlists (name, folder_id) VALUES (?, ?)').run(name, checkFolder(req.body?.folderId));
    return { id: Number(r.lastInsertRowid) };
  });

  app.put('/playlists/:id', async (req) => {
    const pid = id(req);
    if (!db.prepare('SELECT 1 FROM playlists WHERE id = ?').get(pid)) throw notFound();
    // Только перенос в другую папку: { folderId } без name и items.
    if (req.body && 'folderId' in req.body && !('name' in req.body) && !('items' in req.body)) {
      db.prepare('UPDATE playlists SET folder_id = ? WHERE id = ?').run(checkFolder(req.body.folderId), pid);
      return { ok: true };
    }
    const name = String(req.body?.name ?? '').trim();
    const items = Array.isArray(req.body?.items) ? req.body.items : [];
    if (!name) throw bad('Укажите название');
    if (nameTaken(db.prepare('SELECT id, name FROM playlists').all(), name, pid)) {
      throw new HttpError(409, `Плейлист «${name}» уже существует`);
    }
    const getMedia = db.prepare('SELECT name, expires_at FROM media WHERE id = ?');
    const now = nowIso();
    for (const it of items) {
      const m = getMedia.get(Number(it.mediaId));
      if (!m) throw bad(`Медиа ${it.mediaId} не существует`);
      if (m.expires_at != null && m.expires_at <= now) throw bad(`Срок действия «${m.name}» истёк`);
      if (it.duration != null && !(Number.isInteger(it.duration) && it.duration > 0)) {
        throw bad('Длительность должна быть целым числом секунд больше нуля');
      }
    }
    const folderId = req.body && 'folderId' in req.body ? checkFolder(req.body.folderId) : undefined;
    tx(db, () => {
      db.prepare("UPDATE playlists SET name = ?, updated_at = datetime('now') WHERE id = ?").run(name, pid);
      if (folderId !== undefined) db.prepare('UPDATE playlists SET folder_id = ? WHERE id = ?').run(folderId, pid);
      db.prepare('DELETE FROM playlist_items WHERE playlist_id = ?').run(pid);
      const ins = db.prepare('INSERT INTO playlist_items (playlist_id, media_id, position, duration) VALUES (?, ?, ?, ?)');
      items.forEach((it, pos) => ins.run(pid, Number(it.mediaId), pos, it.duration ?? null));
    });
    return { ok: true };
  });

  app.delete('/playlists/:id', async (req) => {
    db.prepare('DELETE FROM playlists WHERE id = ?').run(id(req));
    return { ok: true };
  });

  // ---------- Папки (плейлистов и медиа) ----------
  // Только для порядка в админке. Содержимое удалённой папки попадает в «Без папки».
  const checkFolder = (v) => playlistFolders.check(v);
  function folderRoutes(prefix, table, itemTable) {
    const check = (v) => {
      if (v == null || v === '') return null;
      if (!db.prepare(`SELECT 1 FROM ${table} WHERE id = ?`).get(Number(v))) throw bad('Папка не найдена');
      return Number(v);
    };
    const parentOf = (fid) => db.prepare(`SELECT parent_id AS p FROM ${table} WHERE id = ?`).get(fid)?.p ?? null;
    // Имя уникально среди папок одного уровня.
    const folderName = (name, parentId, exceptId = null) => {
      name = String(name ?? '').trim();
      if (!name) throw bad('Укажите название папки');
      const siblings = db.prepare(`SELECT id, name FROM ${table} WHERE parent_id IS ?`).all(parentId);
      if (nameTaken(siblings, name, exceptId)) throw new HttpError(409, `Папка «${name}» здесь уже есть`);
      return name;
    };
    app.get(prefix, async () =>
      db
        .prepare(
          `SELECT f.id, f.name, f.parent_id AS parentId, count(x.id) AS items
           FROM ${table} f LEFT JOIN ${itemTable} x ON x.folder_id = f.id
           GROUP BY f.id ORDER BY f.name COLLATE NOCASE`,
        )
        .all(),
    );
    app.post(prefix, async (req) => {
      const parentId = check(req.body?.parentId);
      const r = db.prepare(`INSERT INTO ${table} (name, parent_id) VALUES (?, ?)`).run(folderName(req.body?.name, parentId), parentId);
      return { id: Number(r.lastInsertRowid) };
    });
    // { name?, parentId? } — переименовать и/или переложить в другую папку (null — на верхний уровень).
    app.put(`${prefix}/:id`, async (req) => {
      const fid = id(req);
      const f = db.prepare(`SELECT id, name, parent_id AS parentId FROM ${table} WHERE id = ?`).get(fid);
      if (!f) throw notFound();
      const body = req.body || {};
      let parentId = f.parentId;
      if ('parentId' in body) {
        parentId = check(body.parentId);
        for (let p = parentId; p != null; p = parentOf(p)) {
          if (p === fid) throw bad('Нельзя положить папку саму в себя');
        }
      }
      const name = folderName('name' in body ? body.name : f.name, parentId, fid);
      db.prepare(`UPDATE ${table} SET name = ?, parent_id = ? WHERE id = ?`).run(name, parentId, fid);
      return { ok: true };
    });
    // Удаление: содержимое и подпапки переходят на уровень выше.
    app.delete(`${prefix}/:id`, async (req) => {
      const fid = id(req);
      const parentId = parentOf(fid);
      tx(db, () => {
        db.prepare(`UPDATE ${itemTable} SET folder_id = ? WHERE folder_id = ?`).run(parentId, fid);
        const taken = db.prepare(`SELECT id, name FROM ${table} WHERE parent_id IS ? AND id != ?`).all(parentId, fid);
        for (const sub of db.prepare(`SELECT id, name FROM ${table} WHERE parent_id = ?`).all(fid)) {
          let name = sub.name;
          for (let i = 2; nameTaken(taken, name); i++) name = `${sub.name} (${i})`;
          taken.push({ id: sub.id, name });
          db.prepare(`UPDATE ${table} SET parent_id = ?, name = ? WHERE id = ?`).run(parentId, name, sub.id);
        }
        db.prepare(`DELETE FROM ${table} WHERE id = ?`).run(fid);
      });
      return { ok: true };
    });
    return { check };
  }

  const playlistFolders = folderRoutes('/folders', 'playlist_folders', 'playlists');
  const mediaFolders = folderRoutes('/media-folders', 'media_folders', 'media');

  // ---------- Группы ----------
  app.get('/groups', async () =>
    db
      .prepare(
        `SELECT g.id, g.name,
                (SELECT count(*) FROM displays d WHERE d.group_id = g.id AND d.paired = 1) AS displays,
                (SELECT count(*) FROM schedules s WHERE s.group_id = g.id) AS schedules
         FROM display_groups g ORDER BY g.name COLLATE NOCASE`,
      )
      .all(),
  );

  const groupName = (req, exceptId = null) => {
    const name = String(req.body?.name ?? '').trim();
    if (!name) throw bad('Укажите название');
    if (nameTaken(db.prepare('SELECT id, name FROM display_groups').all(), name, exceptId)) {
      throw new HttpError(409, `Группа «${name}» уже существует`);
    }
    return name;
  };
  /** Пустое значение — «без группы». */
  const checkGroup = (v) => {
    if (v == null || v === '') return null;
    if (!db.prepare('SELECT 1 FROM display_groups WHERE id = ?').get(Number(v))) throw bad('Группа не найдена');
    return Number(v);
  };

  app.post('/groups', async (req) => {
    const r = db.prepare('INSERT INTO display_groups (name) VALUES (?)').run(groupName(req));
    return { id: Number(r.lastInsertRowid) };
  });

  app.put('/groups/:id', async (req) => {
    if (!db.prepare('SELECT 1 FROM display_groups WHERE id = ?').get(id(req))) throw notFound();
    db.prepare('UPDATE display_groups SET name = ? WHERE id = ?').run(groupName(req, id(req)), id(req));
    return { ok: true };
  });

  app.delete('/groups/:id', async (req) => {
    db.prepare('DELETE FROM display_groups WHERE id = ?').run(id(req));
    return { ok: true };
  });

  // ---------- Экраны ----------
  /** Пустое значение — «по расписанию группы». */
  const checkPlaylist = (v) => {
    if (v == null || v === '') return null;
    if (!db.prepare('SELECT 1 FROM playlists WHERE id = ?').get(Number(v))) throw bad('Плейлист не найден');
    return Number(v);
  };

  // over — экран сверх лицензии: null, 'grace' (работает до freezeAt) или 'frozen' (обновления остановлены).
  app.get('/displays', async () => {
    const over = excess.state();
    return db
      .prepare(
        `SELECT d.id, d.name, d.group_id AS groupId, g.name AS groupName, d.playlist_id AS playlistId, d.muted,
                d.platform, d.app_version AS appVersion,
                d.ip, d.last_seen AS lastSeen,
                CAST(strftime('%s', 'now') - strftime('%s', d.last_seen) AS INTEGER) AS seenAgo
         FROM displays d LEFT JOIN display_groups g ON g.id = d.group_id
         WHERE d.paired = 1 ORDER BY d.name`,
      )
      .all()
      .map((d) => (over.ids.has(d.id) ? { ...d, over: over.frozen ? 'frozen' : 'grace', freezeAt: over.freezeAt } : { ...d, over: null }));
  });

  // Ожидающие подключения: плееры, которые нашли сервер и показывают код, но ещё не добавлены.
  // Плеер в ожидании опрашивает сервер раз в несколько секунд; молчащие дольше 2 минут не показываем.
  // connecting — код уже принят порталом, плеер из другой сети вот-вот подключится сам.
  app.get('/displays/pending', async () => [
    ...pairing.waiting().map((w) => ({ connecting: true, code: w.code, name: w.name })),
    ...db
      .prepare(
        `SELECT id, pair_code AS code, platform, app_version AS appVersion, ip, last_seen AS lastSeen,
                CAST(strftime('%s', 'now') - strftime('%s', created_at) AS INTEGER) AS waiting
         FROM displays WHERE paired = 0 AND pair_code IS NOT NULL AND last_seen > datetime('now', '-2 minutes')
         ORDER BY created_at DESC LIMIT 50`,
      )
      .all(),
  ]);

  // Код из 6 символов выдал этот сервер, из 8 — портал (плеер в другой сети).
  app.post('/displays/pair', async (req, reply) => {
    const code = String(req.body?.code ?? '').trim().toUpperCase().replace(/[^A-Z0-9]/g, '');
    const name = String(req.body?.name ?? '').trim() || `Экран ${code}`;
    const groupId = checkGroup(req.body?.groupId);
    const playlistId = checkPlaylist(req.body?.playlistId);
    const viaPortal = code.length === PORTAL_CODE_LENGTH;
    const d = viaPortal ? null : db.prepare('SELECT id FROM displays WHERE paired = 0 AND pair_code = ?').get(code);
    if (!viaPortal && !d) throw bad('Код не найден. Проверьте код на экране устройства.');
    const used = pairedCount();
    if (used >= license.maxDisplays) {
      throw new HttpError(
        402,
        `Лицензий на экраны: ${license.maxDisplays}, все заняты. Удалите ненужный экран или ${license.cloud ? 'оплатите ещё экраны в Настройках → Подписка' : 'купите ещё экраны в Настройках → Лицензия'}.`,
      );
    }
    if (viaPortal) {
      const url = pairing.publicUrl;
      if (!url) {
        return reply.code(409).send({
          needPublicUrl: true,
          askPublicUrl: req.admin.owner, // админка сразу спросит адрес и повторит запрос
          error: req.admin.owner
            ? 'Этот экран в другой сети. Сначала укажите внешний адрес сервера в Настройках'
            : 'Этот экран в другой сети. Попросите главного администратора указать внешний адрес сервера в Настройках',
        });
      }
      const ticket = pairing.createTicket({ code, name, groupId, playlistId });
      try {
        await license.claimPlayer({ code, url, ticket });
      } catch (e) {
        // Связь пропала, но портал мог принять код — тогда плеер придёт, и место для него остаётся.
        if (e.rejected) pairing.dropTicket(ticket);
        throw bad(e.message);
      }
      req.log.info(`Код ${code} принят порталом, ждём экран по адресу ${url}`);
      return { connecting: true };
    }
    db.prepare('UPDATE displays SET paired = 1, pair_code = NULL, name = ?, group_id = ?, playlist_id = ? WHERE id = ?').run(
      name,
      groupId,
      playlistId,
      d.id,
    );
    return { id: d.id };
  });

  app.put('/displays/:id', async (req) => {
    // Только звук: { muted }.
    if (req.body && 'muted' in req.body && !('name' in req.body)) {
      const r = db.prepare('UPDATE displays SET muted = ? WHERE id = ? AND paired = 1').run(req.body.muted ? 1 : 0, id(req));
      if (r.changes === 0) throw notFound();
      return { ok: true };
    }
    // Только перенос в другую группу: { groupId } без name.
    if (req.body && 'groupId' in req.body && !('name' in req.body)) {
      const r = db.prepare('UPDATE displays SET group_id = ? WHERE id = ? AND paired = 1').run(checkGroup(req.body.groupId), id(req));
      if (r.changes === 0) throw notFound();
      return { ok: true };
    }
    const name = String(req.body?.name ?? '').trim();
    if (!name) throw bad('Укажите название');
    const groupId = checkGroup(req.body?.groupId);
    const playlistId = checkPlaylist(req.body?.playlistId);
    const r = db
      .prepare('UPDATE displays SET name = ?, group_id = ?, playlist_id = ? WHERE id = ? AND paired = 1')
      .run(name, groupId, playlistId, id(req));
    if (r.changes === 0) throw notFound();
    return { ok: true };
  });

  app.delete('/displays/:id', async (req) => {
    db.prepare('DELETE FROM displays WHERE id = ?').run(id(req));
    return { ok: true };
  });

  // ---------- Расписание ----------
  app.get('/schedules', async () =>
    db
      .prepare(
        `SELECT s.id, s.playlist_id AS playlistId, p.name AS playlistName, s.group_id AS groupId, g.name AS groupName,
                s.days, s.start_time AS start, s.end_time AS end, s.priority
         FROM schedules s
         JOIN playlists p ON p.id = s.playlist_id
         JOIN display_groups g ON g.id = s.group_id
         ORDER BY g.name, s.priority DESC, s.start_time`,
      )
      .all(),
  );

  /** Проверка правила расписания; exceptId — правило, которое сейчас редактируют. */
  const scheduleBody = (b = {}, exceptId = null) => {
    const days = [...new Set(String(b.days ?? '1234567').split(''))].filter((d) => /[1-7]/.test(d)).sort().join('');
    const start = String(b.start ?? '00:00');
    const end = String(b.end ?? '24:00');
    if (!days) throw bad('Выберите хотя бы один день');
    if (!TIME_RE.test(start) || !TIME_RE.test(end) || start === '24:00') throw bad('Время в формате ЧЧ:ММ');
    if (start === end) throw bad('Начало и конец совпадают');
    const priority = Number.parseInt(b.priority ?? 0, 10) || 0;
    if (!db.prepare('SELECT 1 FROM playlists WHERE id = ?').get(Number(b.playlistId))) throw bad('Выберите плейлист');
    if (!db.prepare('SELECT 1 FROM display_groups WHERE id = ?').get(Number(b.groupId))) throw bad('Выберите группу');
    const same = db
      .prepare(
        'SELECT 1 FROM schedules WHERE playlist_id = ? AND group_id = ? AND days = ? AND start_time = ? AND end_time = ? AND id IS NOT ?',
      )
      .get(Number(b.playlistId), Number(b.groupId), days, start, end, exceptId);
    if (same) throw new HttpError(409, 'Такое правило уже есть: тот же плейлист, группа, дни и время');
    return [Number(b.playlistId), Number(b.groupId), days, start, end, priority];
  };

  app.post('/schedules', async (req) => {
    const r = db
      .prepare('INSERT INTO schedules (playlist_id, group_id, days, start_time, end_time, priority) VALUES (?, ?, ?, ?, ?, ?)')
      .run(...scheduleBody(req.body));
    return { id: Number(r.lastInsertRowid) };
  });

  app.put('/schedules/:id', async (req) => {
    const sid = id(req);
    if (!db.prepare('SELECT 1 FROM schedules WHERE id = ?').get(sid)) throw notFound();
    db.prepare('UPDATE schedules SET playlist_id = ?, group_id = ?, days = ?, start_time = ?, end_time = ?, priority = ? WHERE id = ?')
      .run(...scheduleBody(req.body, sid), sid);
    return { ok: true };
  });

  app.delete('/schedules/:id', async (req) => {
    db.prepare('DELETE FROM schedules WHERE id = ?').run(id(req));
    return { ok: true };
  });
}
