import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { createChecks } from './checks.js';
import { isExampleEmail } from './email.js';

/** Сколько экранов и аккаунтов сервер даёт бесплатно; портал прибавляет к ним купленные. */
export const FREE_DISPLAYS = 1;
export const FREE_USERS = 1;

/**
 * Облачный тариф: плата за экран в месяц, ₽. Экраны после volumeFrom дешевле, дополнительное место — ключами.
 * yearDiscount — скидка при оплате за год, %.
 * Меняется только здесь (и на сайте).
 */
export const CLOUD = { price: 490, volumeFrom: 20, volumePrice: 390, minDisplays: 2, maxDisplays: 1000, gbPerDisplay: 2, minGb: 5, extraGb: 10, extraPrice: 500, yearDiscount: 20 };
/** Экран на своём сервере клиента: платится один раз, ₽. Меняется только здесь (и на сайте). maxDisplays — столько в одной покупке. */
export const OWN = { price: 2000, maxDisplays: 1000 };
/** Место, которое входит в тариф, ГБ. */
export const cloudGb = (displays) => Math.max(CLOUD.minGb, displays * CLOUD.gbPerDisplay);
/** Цена подписки за months месяцев (1 или 12), ₽. storageGb — место, добавленное ключами. */
export function cloudPrice(displays, storageGb, months = 1) {
  const n = Math.max(CLOUD.minDisplays, displays);
  const month = Math.min(n, CLOUD.volumeFrom) * CLOUD.price + Math.max(0, n - CLOUD.volumeFrom) * CLOUD.volumePrice + Math.ceil(storageGb / CLOUD.extraGb) * CLOUD.extraPrice;
  return months === 12 ? Math.round((month * 12 * (100 - CLOUD.yearDiscount)) / 100) : month * months;
}
/** Место на облачном сервере без оплаченного тарифа, ГБ (как FREE_STORAGE_GB на сервере). */
export const FREE_STORAGE_GB = 1;
/** Размеры ключей на расширение места, ГБ. */
export const STORAGE_KEYS = [1, 5, 10, 15, 30];
/** Сколько дней после конца оплаты тариф ещё действует. */
export const TARIFF_GRACE_DAYS = 3;

/** Сколько дней лицензия действует без сверки с порталом. */
export const CHECK_DAYS = 30;
/** Сколько дней действует файл лицензии для сервера без интернета. */
export const OFFLINE_DAYS = 365;

/** Страница активации не выдаёт файл повторно серверу, который сверялся сам за последние дни. */
const PAGE_BLOCK_DAYS = 14;

/** Номер аккаунта первого клиента: все номера шестизначные. */
export const FIRST_NUMBER = 100001;

const CODE_ALPHABET = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789'; // без 0/O, 1/I/L

export function newCode() {
  const bytes = crypto.randomBytes(16);
  let s = '';
  for (const b of bytes) s += CODE_ALPHABET[b % CODE_ALPHABET.length];
  return `TVE-${s.match(/.{4}/g).join('-')}`;
}

/** 16 символов ключа без начала (TVE-, у старых ключей TVZ- и SSG-) в виде XXXX-XXXX-XXXX-XXXX; null, если не похоже на код. */
export function codeBody(input) {
  const raw = String(input ?? '').toUpperCase().replace(/[^0-9A-Z]/g, '');
  const m = /^(?:TVE|TVZ|SSG)?([0-9A-Z]{16})$/.exec(raw);
  return m && m[1].match(/.{4}/g).join('-');
}
/** Что добавляет ключ, для журнала: «5 экр., 2 акк., 10 ГБ». */
export const keyContents = (c) =>
  [c.displays && `${c.displays} экр.`, c.users && `${c.users} акк.`, c.storage_gb && `${c.storage_gb} ГБ`].filter(Boolean).join(', ');
export const normalizeServerId = (s) => {
  const v = String(s ?? '').trim().toLowerCase();
  return /^[0-9a-f]{16}$/.test(v) ? v : null;
};

export const normalizeEmail = (s) => {
  const v = String(s ?? '').trim().toLowerCase();
  return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(v) && v.length <= 200 ? v : null;
};

const SCRYPT = { N: 16384, r: 8, p: 1 };
export function hashPassword(password) {
  const salt = crypto.randomBytes(16);
  return `scrypt$${salt.toString('hex')}$${crypto.scryptSync(String(password), salt, 32, SCRYPT).toString('hex')}`;
}
export function verifyPassword(password, stored) {
  const [kind, salt, hash] = String(stored ?? '').split('$');
  // Без сохранённого пароля всё равно считаем хеш: время ответа не выдаёт, есть ли аккаунт.
  const got = crypto.scryptSync(String(password ?? ''), Buffer.from(salt || '00', 'hex'), 32, SCRYPT);
  return kind === 'scrypt' && !!hash && crypto.timingSafeEqual(got, Buffer.from(hash, 'hex'));
}

/** Пара ключей подписи: создаётся при первом запуске, закрытый ключ не покидает DATA_DIR. */
export function loadSigningKey(dataDir, log = console) {
  const file = path.join(dataDir, 'signing-key.pem');
  if (!fs.existsSync(file)) {
    const { privateKey } = crypto.generateKeyPairSync('ed25519');
    fs.writeFileSync(file, privateKey.export({ type: 'pkcs8', format: 'pem' }), { mode: 0o600 });
    log.warn?.(`Создан ключ подписи лицензий ${file}. Сделайте его резервную копию: без него нельзя выпускать лицензии`);
  }
  const privateKey = crypto.createPrivateKey(fs.readFileSync(file));
  const publicKey = crypto.createPublicKey(privateKey).export({ type: 'spki', format: 'der' }).toString('base64url');
  return { privateKey, publicKey };
}

/** demos — см. demos.js; подключается после открытия базы: store.demos = openDemos(…). */
export function openStore(file, signingKey, clock = () => Date.now()) {
  const db = new DatabaseSync(file);
  db.exec(`
    PRAGMA journal_mode = WAL;
    PRAGMA foreign_keys = ON;
    CREATE TABLE IF NOT EXISTS customers (
      id         INTEGER PRIMARY KEY,
      name       TEXT NOT NULL,
      email      TEXT,
      note       TEXT,
      created_at TEXT NOT NULL DEFAULT (datetime('now'))
    );
    CREATE TABLE IF NOT EXISTS codes (
      id           INTEGER PRIMARY KEY,
      code         TEXT NOT NULL UNIQUE,
      customer_id  INTEGER REFERENCES customers(id) ON DELETE SET NULL,
      displays     INTEGER NOT NULL,
      users        INTEGER NOT NULL DEFAULT 0,
      basis        TEXT,                                  -- основание: счёт, оплата картой, подарок
      status       TEXT NOT NULL DEFAULT 'new' CHECK (status IN ('new', 'active', 'revoked')),
      server_id    TEXT,
      activated_at TEXT,
      created_at   TEXT NOT NULL DEFAULT (datetime('now'))
    );
    CREATE INDEX IF NOT EXISTS codes_server ON codes(server_id);
    CREATE TABLE IF NOT EXISTS servers (
      server_id  TEXT PRIMARY KEY,
      last_seen  TEXT NOT NULL,
      ip         TEXT
    );
    CREATE TABLE IF NOT EXISTS log (
      id      INTEGER PRIMARY KEY,
      at      TEXT NOT NULL DEFAULT (datetime('now')),
      actor   TEXT NOT NULL,          -- admin или server:<номер>
      action  TEXT NOT NULL,
      details TEXT
    );
  `);
  // Аккаунт клиента: e-mail (в нижнем регистре) — логин, пароль задаётся по ссылке-приглашению.
  const custCols = db.prepare('PRAGMA table_info(customers)').all().map((c) => c.name);
  // email_verified — почта подтверждена кодом из письма; verify_* — выданный код и пароль, который он подтвердит.
  for (const [col, type] of [['pass_hash', 'TEXT'], ['invite_token', 'TEXT'], ['invite_expires', 'TEXT'],
    ['email_verified', 'INTEGER NOT NULL DEFAULT 0'], ['verify_hash', 'TEXT'], ['verify_pass', 'TEXT'],
    ['verify_expires', 'TEXT'], ['verify_sent', 'TEXT'], ['verify_tries', 'INTEGER NOT NULL DEFAULT 0'], ['pending_email', 'TEXT']]) {
    if (!custCols.includes(col)) db.exec(`ALTER TABLE customers ADD COLUMN ${col} ${type}`);
  }
  db.exec('CREATE UNIQUE INDEX IF NOT EXISTS customers_email ON customers(email) WHERE email IS NOT NULL');
  // Номер аккаунта: по порядку с FIRST_NUMBER, после удаления клиента не повторяется. Его ставит триггер, поэтому номер
  // получает любой новый клиент: заведённый вручную, при выпуске ключа, с сервера или с сайта.
  if (!custCols.includes('number')) {
    db.exec(`
      BEGIN;
      ALTER TABLE customers ADD COLUMN number INTEGER;
      UPDATE customers SET number = ${FIRST_NUMBER - 1} + (SELECT count(*) FROM customers c WHERE c.id <= customers.id);
      CREATE UNIQUE INDEX customers_number ON customers(number);
      CREATE TABLE customer_counter (last INTEGER NOT NULL);
      INSERT INTO customer_counter SELECT coalesce(max(number), ${FIRST_NUMBER - 1}) FROM customers;
      CREATE TRIGGER customers_set_number AFTER INSERT ON customers WHEN NEW.number IS NULL BEGIN
        UPDATE customer_counter SET last = last + 1;
        UPDATE customers SET number = (SELECT last FROM customer_counter) WHERE id = NEW.id;
      END;
      COMMIT;
    `);
  }
  // Сервер, на котором клиент входил в админку, запоминается за его аккаунтом (даже без ключей).
  if (!db.prepare('PRAGMA table_info(servers)').all().some((c) => c.name === 'customer_id')) {
    db.exec('ALTER TABLE servers ADD COLUMN customer_id INTEGER REFERENCES customers(id) ON DELETE SET NULL');
  }
  // Ключи на расширение места для файлов (облачный сервер), ГБ.
  if (!db.prepare('PRAGMA table_info(codes)').all().some((c) => c.name === 'storage_gb')) {
    db.exec('ALTER TABLE codes ADD COLUMN storage_gb INTEGER NOT NULL DEFAULT 0');
  }
  // cloud — сервер сам сообщил, что он облачный; tariff_displays и tariff_until (день включительно) задаёт продавец,
  // tariff_gb считается по числу экранов. Тариф без tariff_displays задан до оплаты за экраны: в нём только место.
  const srvCols = db.prepare('PRAGMA table_info(servers)').all().map((c) => c.name);
  for (const [col, type] of [['cloud', 'INTEGER NOT NULL DEFAULT 0'], ['tariff_gb', 'INTEGER'], ['tariff_until', 'TEXT'], ['tariff_displays', 'INTEGER'],
    ['offline', 'INTEGER NOT NULL DEFAULT 0']]) { // offline — продавец разрешил серверу работать без интернета
    if (!srvCols.includes(col)) db.exec(`ALTER TABLE servers ADD COLUMN ${col} ${type}`);
  }
  const log = (actor, action, details) => db.prepare('INSERT INTO log (actor, action, details) VALUES (?, ?, ?)').run(actor, action, details ?? null);
  const checks = createChecks({ db, log, clock });
  const isOffline = (serverId) => !!db.prepare('SELECT offline FROM servers WHERE server_id = ?').get(serverId)?.offline;

  /** Облачный ли сервер и действует ли его тариф. */
  function cloudOf(serverId) {
    const s = db.prepare(`SELECT cloud, tariff_gb AS gb, tariff_displays AS displays, tariff_until AS until,
                          tariff_gb > 0 AND date(tariff_until, '+${TARIFF_GRACE_DAYS} days') >= date('now') AS paid
                          FROM servers WHERE server_id = ?`).get(serverId);
    return { cloud: !!s?.cloud, paid: !!(s?.cloud && s.paid), gb: s?.gb ?? 0, displays: s?.displays ?? 0, until: s?.until ?? null };
  }

  /** Облачный тариф для таблиц портала или null. overdue — день оплаты прошёл, paid — тариф ещё действует, до worksUntil включительно. */
  function tariffOf(serverId) {
    const c = cloudOf(serverId);
    if (!c.cloud || !c.gb) return null;
    const { overdue, worksUntil } = db.prepare(`SELECT date(tariff_until) < date('now') AS overdue, date(tariff_until, '+${TARIFF_GRACE_DAYS} days') AS worksUntil
                                                FROM servers WHERE server_id = ?`).get(serverId);
    return { displays: c.displays, gb: c.gb, until: c.until, paid: c.paid, overdue: !!overdue, worksUntil };
  }

  /** Почему ключ на место нельзя активировать на этом сервере; null — можно. */
  function storageRefusal(serverId) {
    const c = cloudOf(serverId);
    if (!c.cloud) return 'Это ключ на место в облаке. На своём сервере файлы хранятся на вашем диске, лимита нет, и ключ не нужен. Здесь он не активирован';
    if (!c.paid) return 'Ключ добавляет место к оплаченному облачному тарифу. Сначала оплатите тариф. Здесь он не активирован';
    return null;
  }

  /** Ключи на экраны — для своего сервера: в облаке экраны входят в месячный тариф. */
  const displayRefusal = (serverId) =>
    (cloudOf(serverId).cloud ? 'Ключ на экраны действует только на своём сервере. В облаке экраны оплачиваются помесячно. Здесь он не активирован' : null);

  /** Условие SQL: какие ключи могут переехать на этот сервер. Остальные остаются на прежнем или ждут подходящего. */
  const movableTo = (serverId) => `${displayRefusal(serverId) ? 'AND displays = 0' : ''} ${storageRefusal(serverId) ? 'AND storage_gb = 0' : ''}`;

  /** Подписанный файл лицензии сервера: сумма всех его активных кодов плюс бесплатные места. limited — без купленного: см. checks.js. */
  function licenseFor(serverId, { limited = false } = {}) {
    const rows = db
      .prepare(`SELECT c.code, c.displays, c.users, c.storage_gb, cu.name AS customer, cu.email FROM codes c LEFT JOIN customers cu ON cu.id = c.customer_id
                WHERE c.server_id = ? AND c.status = 'active' ORDER BY c.activated_at, c.id`)
      .all(serverId);
    const cl = cloudOf(serverId);
    const demo = store.demos?.bonus(serverId) ?? null;
    const lic = {
      licenseId: `L-${serverId}`,
      customer: rows.findLast((r) => r.customer)?.customer ?? '',
      account: rows.findLast((r) => r.email)?.email ?? '',
      accountNumber: serverOwner(serverId)?.number ?? null, // клиент видит его в настройках сервера и называет продавцу
      serverId,
      // Экраны облачного тарифа вместо бесплатного; ключи, активированные в облаке раньше, продолжают действовать.
      maxDisplays: Math.max((cl.paid && cl.displays ? cl.displays : FREE_DISPLAYS) + rows.reduce((a, r) => a + r.displays, 0), demo?.displays ?? 0),
      maxUsers: FREE_USERS + rows.reduce((a, r) => a + r.users, 0),
      // Место есть только у облачных серверов; ключи на место действуют, пока оплачен тариф.
      ...(cl.cloud && {
        maxStorageGb: Math.max(cl.paid ? cl.gb + rows.reduce((a, r) => a + r.storage_gb, 0) : FREE_STORAGE_GB, demo?.gb ?? 0),
        storageUntil: cl.gb ? cl.until : null,
        demoUntil: demo?.until ?? null,
      }),
      ...(limited && { maxDisplays: FREE_DISPLAYS, maxUsers: FREE_USERS }),
      codes: rows.map((r) => r.code),
      issuedAt: new Date(clock()).toISOString(),
      // Без сверки с порталом файл действует checkDays дней, у сервера без интернета — до offlineUntil.
      checkDays: CHECK_DAYS,
      ...(isOffline(serverId) && { offlineUntil: new Date(clock() + OFFLINE_DAYS * 86_400_000).toISOString() }),
    };
    const data = Buffer.from(JSON.stringify(lic));
    return {
      license: lic,
      file: JSON.stringify({ license: data.toString('base64url'), sig: crypto.sign(null, data, signingKey.privateKey).toString('base64url') }),
    };
  }

  /** Лицензия в ответ серверу: { license, file, check: { token } | null, copy }. Без check — страница активации и прежние версии сервера. */
  function answer(serverId, ip, check) {
    const r = checks.checkIn(serverId, check, ip);
    return { ...licenseFor(serverId, { limited: r ? r.limited : !!checks.copyOf(serverId)?.limited }), check: r && { token: r.token }, copy: r?.copy ?? null };
  }

  // cloud — true/false от сервера; undefined (страница активации, прежние версии сервера) ничего не меняет.
  // Запрос не подписан, поэтому false не снимает признак с сервера, которому продавец задал тариф.
  const touch = (serverId, ip, cloud) => {
    db.prepare(`INSERT INTO servers (server_id, last_seen, ip) VALUES (?, datetime('now'), ?)
                ON CONFLICT(server_id) DO UPDATE SET last_seen = excluded.last_seen, ip = excluded.ip`).run(serverId, ip ?? null);
    if (typeof cloud === 'boolean') db.prepare('UPDATE servers SET cloud = ? WHERE server_id = ? AND (? OR tariff_gb IS NULL)').run(cloud ? 1 : 0, serverId, cloud ? 1 : 0);
  };

  class PortalError extends Error {
    constructor(statusCode, message) {
      super(message);
      this.statusCode = statusCode;
    }
  }
  const CODE_TTL_MIN = 30;
  const CODE_RESEND_SEC = 60;
  const CODE_TRIES = 5;
  const codeHash = (id, code) => crypto.createHash('sha256').update(`${id}:${String(code).replace(/\D/g, '')}`).digest('hex');

  /**
   * Код подтверждения почты. Возвращает { needCode, email, sendCode } — sendCode есть, только если
   * письмо надо отправить (новый код не чаще раза в минуту). Код действует 30 минут и подтверждает
   * тот пароль, с которым его запросили.
   */
  function issueCode(c, password, to = c.email) {
    const recent = (to === c.email || c.pending_email === to) && c.verify_sent && Date.now() - Date.parse(`${c.verify_sent}Z`) < CODE_RESEND_SEC * 1000 && c.verify_pass && verifyPassword(password, c.verify_pass);
    if (recent) return { needCode: true, email: to };
    const code = String(crypto.randomInt(0, 1_000_000)).padStart(6, '0');
    db.prepare(`UPDATE customers SET verify_hash = ?, verify_pass = ?, verify_tries = 0, verify_sent = datetime('now'),
                verify_expires = datetime('now', '+${CODE_TTL_MIN} minutes') WHERE id = ?`).run(codeHash(c.id, code), hashPassword(password), c.id);
    log(`account:${c.email}`, 'code', to === c.email ? 'отправлен код подтверждения почты' : `отправлен код на новую почту ${to}`);
    return { needCode: true, email: to, sendCode: code };
  }

  function confirmCode(c, code, password) {
    if (!c.verify_hash || !c.verify_expires || Date.parse(`${c.verify_expires}Z`) < Date.now()) {
      throw new PortalError(400, 'Код устарел. Запросите новый');
    }
    if (c.verify_tries >= CODE_TRIES) throw new PortalError(429, 'Слишком много неверных кодов. Запросите новый');
    const ok = codeHash(c.id, code) === c.verify_hash && verifyPassword(password, c.verify_pass);
    if (!ok) {
      db.prepare('UPDATE customers SET verify_tries = verify_tries + 1 WHERE id = ?').run(c.id);
      throw new PortalError(400, 'Неверный код подтверждения');
    }
  }


  /** Аккаунт, за которым числится сервер: по последнему входу, иначе по его активным ключам. */
  function serverOwner(serverId) {
    return (
      db.prepare('SELECT cu.* FROM servers s JOIN customers cu ON cu.id = s.customer_id WHERE s.server_id = ?').get(serverId) ??
      db.prepare(`SELECT cu.* FROM codes c JOIN customers cu ON cu.id = c.customer_id
                  WHERE c.server_id = ? AND c.status = 'active' GROUP BY cu.id ORDER BY count(*) DESC LIMIT 1`).get(serverId)
    );
  }

  /**
   * Смена почты: сервер входит с новым e-mail, которого на портале нет, а сам сервер числится за
   * подтверждённым аккаунтом с тем же паролем. Тогда новая почта подтверждается кодом и меняется у этого
   * аккаунта — ключи и серверы остаются его. Возвращает { needCode… }, аккаунт после смены или null.
   */
  function emailChange(email, password, serverId, emailCode) {
    const o = serverOwner(serverId);
    if (!o || !o.email_verified || !o.pass_hash || o.email === email || !verifyPassword(password, o.pass_hash)) return null;
    if (!emailCode) {
      db.prepare('UPDATE customers SET pending_email = ? WHERE id = ?').run(email, o.id);
      return issueCode({ ...o, pending_email: email }, password, email);
    }
    if (o.pending_email !== email) throw new PortalError(400, 'Код устарел. Запросите новый');
    confirmCode(o, emailCode, password);
    db.prepare(`UPDATE customers SET email = ?, name = CASE WHEN name = email THEN ? ELSE name END, pending_email = NULL,
                verify_hash = NULL, verify_pass = NULL, verify_expires = NULL, verify_sent = NULL, verify_tries = 0 WHERE id = ?`).run(email, email, o.id);
    log(`account:${email}`, 'email', `почта сменена: ${o.email} → ${email}`);
    return db.prepare('SELECT * FROM customers WHERE id = ?').get(o.id);
  }

  const store = {
    demos: null,
    db,
    log,
    licenseFor,
    cloudOf, tariffOf,
    checks,
    isOffline,
    PortalError,
    serverOwner,

    /** Новый ключ. С serverId он сразу активен на этом сервере. → { id, code } */
    issueKey({ customerId = null, displays = 0, users = 0, storageGb = 0, basis = null, serverId = null }) {
      const ins = db.prepare(`INSERT INTO codes (code, customer_id, displays, users, storage_gb, basis, status, server_id, activated_at)
                              VALUES (?1, ?2, ?3, ?4, ?5, ?6, iif(?7 IS NULL, 'new', 'active'), ?7, iif(?7 IS NULL, NULL, datetime('now')))`);
      for (;;) {
        const code = newCode();
        try {
          return { id: Number(ins.run(code, customerId, displays, users, storageGb, basis, serverId).lastInsertRowid), code };
        } catch (e) {
          if (!/UNIQUE/.test(e.message)) throw e; // совпадение кода — пробуем ещё раз
        }
      }
    },

    /**
     * Активация кода сервером. Повтор на том же сервере — не ошибка. Возвращает { license, file }.
     * Если код уже активирован на другом сервере: без transfer — ошибка 409 с fromServer (сервер клиента
     * спросит, переносить ли); с transfer — все ключи старого сервера переходят на новый. Ограничений
     * на число переносов нет, кроме серверов без интернета: старый сервер теряет экраны при ближайшем обновлении лицензии.
     */
    activate(codeInput, serverInput, ip, { transfer = false, cloud, check, page = false } = {}) {
      const body = codeBody(codeInput);
      const serverId = normalizeServerId(serverInput);
      if (!body) throw new PortalError(400, 'Код должен быть вида TVE-XXXX-XXXX-XXXX-XXXX');
      if (!serverId) throw new PortalError(400, 'Номер сервера — 16 символов, он показан в админке сервера в разделе «Лицензия»');
      // Начало кода не сравниваем: серверы 0.5.1 и 0.6.0 дописывают своё (SSG- и TVZ-) и к новым ключам, введённым без начала.
      const row = db.prepare('SELECT * FROM codes WHERE code IN (?, ?, ?)').get(`TVE-${body}`, `TVZ-${body}`, `SSG-${body}`);
      if (!row) throw new PortalError(404, 'Код не найден. Проверьте, что он введён без ошибок');
      if (row.status === 'revoked') throw new PortalError(409, 'Код отозван. Обратитесь к продавцу');
      touch(serverId, ip, cloud);
      const refusal = (row.storage_gb && storageRefusal(serverId)) || (row.displays && displayRefusal(serverId));
      if (refusal && row.server_id !== serverId) throw new PortalError(409, refusal);
      const movable = movableTo(serverId);
      if (row.status === 'active' && row.server_id !== serverId) {
        const from = row.server_id;
        // Файл для работы без интернета портал отозвать не может, поэтому такие ключи переносит продавец.
        if (isOffline(from)) throw new PortalError(409, `Код активирован на сервере без интернета (${from}). Чтобы перенести лицензии, напишите на info@tveasy.ru`);
        if (!transfer) {
          const n = db.prepare(`SELECT count(*) AS n, sum(displays) AS d, sum(storage_gb) AS gb FROM codes WHERE server_id = ? AND status = 'active' ${movable}`).get(from);
          const e = new PortalError(409, `Код уже активирован на другом сервере (${from}). Можно перенести на этот сервер все его лицензии: ключей ${n.n}, экранов ${n.d}${n.gb ? `, места ${n.gb} ГБ` : ''}`);
          e.transfer = { fromServer: from, codes: n.n, displays: n.d, storageGb: n.gb };
          throw e;
        }
        const moved = db.prepare(`UPDATE codes SET server_id = ?, activated_at = datetime('now') WHERE server_id = ? AND status = 'active' ${movable}`).run(serverId, from);
        log(`server:${serverId}`, 'transfer', `${moved.changes} ключ(ей) с сервера ${from} по коду ${row.code}`);
      }
      if (page && row.status === 'active' && row.server_id === serverId && !isOffline(serverId)) {
        // Иначе файл со страницы можно раз в месяц загружать в копию, отключённую от интернета.
        const seen = checks.lastCheck(serverId);
        if (seen && clock() - Date.parse(seen) < PAGE_BLOCK_DAYS * 86_400_000) {
          throw new PortalError(409, 'Этот сервер недавно сам получил лицензию через интернет, файл ему не нужен. Если интернета у сервера больше не будет, напишите на info@tveasy.ru');
        }
      }
      if (row.status === 'new') {
        db.prepare("UPDATE codes SET status = 'active', server_id = ?, activated_at = datetime('now') WHERE id = ?").run(serverId, row.id);
        log(`server:${serverId}`, 'activate', `${row.code} (${keyContents(row)})`);
      }
      return answer(serverId, ip, check);
    },

    /** Ссылка-приглашение: клиент задаёт по ней пароль. Действует 7 дней, новая отменяет прежнюю. */
    invite(customerId) {
      const c = db.prepare('SELECT * FROM customers WHERE id = ?').get(customerId);
      if (!c) throw new PortalError(404, 'Клиент не найден');
      if (!c.email) throw new PortalError(400, 'Сначала укажите e-mail клиента');
      const token = crypto.randomBytes(24).toString('base64url');
      db.prepare("UPDATE customers SET invite_token = ?, invite_expires = datetime('now', '+7 days') WHERE id = ?").run(token, c.id);
      log('admin', 'invite', c.email);
      return token;
    },
    /** Ссылка для письма от портала. Действующую не заменяем: её мог уже отправить продавец. Срок — снова 7 дней. */
    inviteForMail(customerId) {
      const c = db.prepare("SELECT email, CASE WHEN invite_expires > datetime('now') THEN invite_token END AS token FROM customers WHERE id = ?").get(customerId);
      if (!c?.email) return null;
      const token = c.token ?? crypto.randomBytes(24).toString('base64url');
      db.prepare("UPDATE customers SET invite_token = ?, invite_expires = datetime('now', '+7 days') WHERE id = ?").run(token, customerId);
      return token;
    },
    inviteCustomer(token) {
      return db.prepare("SELECT id, name, email FROM customers WHERE invite_token = ? AND invite_expires > datetime('now')").get(String(token ?? '')) ?? null;
    },
    setPassword(token, password) {
      const c = this.inviteCustomer(token);
      if (!c) throw new PortalError(410, 'Ссылка устарела. Попросите продавца прислать новую');
      if (String(password ?? '').length < 4) throw new PortalError(400, 'Пароль должен быть не короче 4 символов');
      const hash = hashPassword(password);
      db.prepare('UPDATE customers SET pass_hash = ?, invite_token = NULL, invite_expires = NULL WHERE id = ?').run(hash, c.id);
      store.demos?.resetPassword(c.id, c.email, hash);
      log(`account:${c.email}`, 'password', c.email);
      return c;
    },

    /**
     * Вход клиента с сервера. E-mail и пароль — те же, что логин и пароль админки сервера, заданные при
     * установке. Нет такого аккаунта — он создаётся; клиент, заведённый продавцом без пароля, получает
     * этот пароль. Привязывает к серверу все ещё не активированные ключи аккаунта, а с fromServer —
     * переносит сюда все ключи того сервера (он должен быть этого аккаунта).
     * Возвращает { license, file, servers, account, created } — servers: другие серверы аккаунта с лицензиями.
     */
    attach(emailInput, password, serverInput, ip, { fromServer, emailCode, cloud, check } = {}) {
      const email = normalizeEmail(emailInput);
      const serverId = normalizeServerId(serverInput);
      if (!email) throw new PortalError(400, 'Логин админки должен быть e-mail, чтобы привязать сервер к аккаунту лицензий');
      if (!serverId) throw new PortalError(400, 'Неверный номер сервера');
      if (String(password ?? '').length < 4) throw new PortalError(400, 'Пароль должен быть не короче 4 символов');
      let c = db.prepare('SELECT * FROM customers WHERE email = ?').get(email);
      let created = false;
      // Сервер работает и без аккаунта, а этот текст его владелец видит в «Настройки → Лицензия».
      if (!c?.email_verified && isExampleEmail(email)) throw new PortalError(400, 'Это адрес из примера, аккаунт лицензий на него не создаётся. Сделайте логином админки свою настоящую почту и смените пароль из примера');
      if (c?.email_verified && c.pass_hash) {
        if (!verifyPassword(password, c.pass_hash)) throw new PortalError(401, 'Пароль не совпадает с паролем аккаунта лицензий для этого e-mail');
      } else if (!c && (c = emailChange(email, password, serverId, emailCode))?.needCode) {
        return c;
      } else if (!c?.email_verified) {
        // Почта ещё не подтверждена: без кода из письма — выдаём код, с кодом — проверяем.
        if (!c) {
          const id = Number(db.prepare('INSERT INTO customers (name, email) VALUES (?, ?)').run(email, email).lastInsertRowid);
          c = db.prepare('SELECT * FROM customers WHERE id = ?').get(id);
          log(`account:${email}`, 'register', `сервер ${serverId}`);
        }
        if (!emailCode) return issueCode(c, password);
        confirmCode(c, emailCode, password);
        created = !c.pass_hash;
        db.prepare('UPDATE customers SET pass_hash = verify_pass, email_verified = 1, verify_hash = NULL, verify_pass = NULL, verify_expires = NULL, verify_sent = NULL, verify_tries = 0 WHERE id = ?').run(c.id);
        log(`account:${email}`, 'verify', 'почта подтверждена кодом');
      }
      touch(serverId, ip, cloud);
      // Ключи на экраны ждут своего сервера, ключи на место — облачного с оплаченным тарифом.
      const movable = movableTo(serverId);
      const fresh = db.prepare(`UPDATE codes SET status = 'active', server_id = ?, activated_at = datetime('now') WHERE customer_id = ? AND status = 'new' ${movable}`).run(serverId, c.id);
      if (fresh.changes) log(`account:${email}`, 'activate', `${fresh.changes} ключ(ей) на сервер ${serverId}`);
      if (fromServer) {
        const from = normalizeServerId(fromServer);
        if (from && isOffline(from)) throw new PortalError(409, 'Тот сервер работает без интернета. Чтобы перенести его лицензии, напишите на info@tveasy.ru');
        const moved = db.prepare(`UPDATE codes SET server_id = ?, activated_at = datetime('now') WHERE customer_id = ? AND server_id = ? AND status = 'active' ${movable}`).run(serverId, c.id, from);
        if (!moved.changes) throw new PortalError(404, 'На том сервере нет ваших лицензий');
        log(`account:${email}`, 'transfer', `${moved.changes} ключ(ей) с сервера ${from} на ${serverId}`);
      }
      db.prepare('UPDATE servers SET customer_id = ? WHERE server_id = ?').run(c.id, serverId);
      const servers = db
        .prepare(`SELECT c.server_id AS serverId, sum(c.displays) AS displays, sum(c.users) AS users, sum(c.storage_gb) AS storageGb, s.last_seen AS lastSeen
                  FROM codes c LEFT JOIN servers s ON s.server_id = c.server_id
                  WHERE c.customer_id = ? AND c.status = 'active' AND c.server_id != ? AND NOT coalesce(s.offline, 0) ${movable} GROUP BY c.server_id ORDER BY s.last_seen DESC`)
        .all(c.id, serverId);
      return { ...answer(serverId, ip, check), servers, account: email, created };
    },

    /** Смена пароля аккаунта вместе с паролем админки сервера. Только для подтверждённой почты. */
    changePassword(emailInput, oldPassword, newPassword) {
      const email = normalizeEmail(emailInput);
      const c = email ? db.prepare('SELECT * FROM customers WHERE email = ?').get(email) : null;
      if (!c || !c.email_verified || !c.pass_hash || !verifyPassword(oldPassword, c.pass_hash)) throw new PortalError(401, 'Неверный e-mail или пароль аккаунта лицензий');
      if (String(newPassword ?? '').length < 4) throw new PortalError(400, 'Пароль должен быть не короче 4 символов');
      db.prepare('UPDATE customers SET pass_hash = ? WHERE id = ?').run(hashPassword(newPassword), c.id);
      log(`account:${email}`, 'password', 'смена пароля с сервера');
    },

    /** Текущая лицензия сервера для регулярной сверки: перенос и отзыв ключей доходят до серверов. check — см. checks.js. */
    refresh(serverInput, ip, cloud, check) {
      const serverId = normalizeServerId(serverInput);
      if (!serverId) throw new PortalError(400, 'Неверный номер сервера');
      touch(serverId, ip, cloud);
      return answer(serverId, ip, check);
    },
  };
  return store;
}
