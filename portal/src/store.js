import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';

/** Сколько экранов и аккаунтов сервер даёт бесплатно; портал прибавляет к ним купленные. */
export const FREE_DISPLAYS = 1;
export const FREE_USERS = 1;

const CODE_ALPHABET = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789'; // без 0/O, 1/I/L

export function newCode() {
  const bytes = crypto.randomBytes(16);
  let s = '';
  for (const b of bytes) s += CODE_ALPHABET[b % CODE_ALPHABET.length];
  return `SSG-${s.match(/.{4}/g).join('-')}`;
}

/** Приводит ввод к SSG-XXXX-XXXX-XXXX-XXXX; null, если не похоже на код. */
export function normalizeCode(input) {
  const raw = String(input ?? '').toUpperCase().replace(/[^0-9A-Z]/g, '');
  const body = raw.startsWith('SSG') ? raw.slice(3) : raw;
  return body.length === 16 ? `SSG-${body.match(/.{4}/g).join('-')}` : null;
}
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

export function openStore(file, signingKey) {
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
  for (const [col, type] of [['pass_hash', 'TEXT'], ['invite_token', 'TEXT'], ['invite_expires', 'TEXT']]) {
    if (!custCols.includes(col)) db.exec(`ALTER TABLE customers ADD COLUMN ${col} ${type}`);
  }
  db.exec('CREATE UNIQUE INDEX IF NOT EXISTS customers_email ON customers(email) WHERE email IS NOT NULL');
  const log = (actor, action, details) => db.prepare('INSERT INTO log (actor, action, details) VALUES (?, ?, ?)').run(actor, action, details ?? null);

  /** Подписанный файл лицензии сервера: сумма всех его активных кодов плюс бесплатные места. */
  function licenseFor(serverId) {
    const rows = db
      .prepare(`SELECT c.code, c.displays, c.users, cu.name AS customer, cu.email FROM codes c LEFT JOIN customers cu ON cu.id = c.customer_id
                WHERE c.server_id = ? AND c.status = 'active' ORDER BY c.activated_at, c.id`)
      .all(serverId);
    const lic = {
      licenseId: `L-${serverId}`,
      customer: rows.findLast((r) => r.customer)?.customer ?? '',
      account: rows.findLast((r) => r.email)?.email ?? '',
      serverId,
      maxDisplays: FREE_DISPLAYS + rows.reduce((a, r) => a + r.displays, 0),
      maxUsers: FREE_USERS + rows.reduce((a, r) => a + r.users, 0),
      codes: rows.map((r) => r.code),
      issuedAt: new Date().toISOString(),
    };
    const data = Buffer.from(JSON.stringify(lic));
    return {
      license: lic,
      file: JSON.stringify({ license: data.toString('base64url'), sig: crypto.sign(null, data, signingKey.privateKey).toString('base64url') }),
    };
  }

  const touch = (serverId, ip) =>
    db.prepare(`INSERT INTO servers (server_id, last_seen, ip) VALUES (?, datetime('now'), ?)
                ON CONFLICT(server_id) DO UPDATE SET last_seen = excluded.last_seen, ip = excluded.ip`).run(serverId, ip ?? null);

  class PortalError extends Error {
    constructor(statusCode, message) {
      super(message);
      this.statusCode = statusCode;
    }
  }

  return {
    db,
    log,
    licenseFor,
    PortalError,

    /**
     * Активация кода сервером. Повтор на том же сервере — не ошибка. Возвращает { license, file }.
     * Если код уже активирован на другом сервере: без transfer — ошибка 409 с fromServer (сервер клиента
     * спросит, переносить ли); с transfer — все ключи старого сервера переходят на новый. Ограничений
     * на число переносов нет: старый сервер теряет экраны при ближайшем обновлении лицензии.
     */
    activate(codeInput, serverInput, ip, { transfer = false } = {}) {
      const code = normalizeCode(codeInput);
      const serverId = normalizeServerId(serverInput);
      if (!code) throw new PortalError(400, 'Код должен быть вида SSG-XXXX-XXXX-XXXX-XXXX');
      if (!serverId) throw new PortalError(400, 'Номер сервера — 16 символов, он показан в админке сервера в разделе «Лицензия»');
      const row = db.prepare('SELECT * FROM codes WHERE code = ?').get(code);
      if (!row) throw new PortalError(404, 'Код не найден. Проверьте, что он введён без ошибок');
      if (row.status === 'revoked') throw new PortalError(409, 'Код отозван. Обратитесь к продавцу');
      if (row.status === 'active' && row.server_id !== serverId) {
        const from = row.server_id;
        if (!transfer) {
          const n = db.prepare("SELECT count(*) AS n, sum(displays) AS d FROM codes WHERE server_id = ? AND status = 'active'").get(from);
          const e = new PortalError(409, `Код уже активирован на другом сервере (${from}). Можно перенести на этот сервер все его лицензии: ключей ${n.n}, экранов ${n.d}`);
          e.transfer = { fromServer: from, codes: n.n, displays: n.d };
          throw e;
        }
        const moved = db.prepare("UPDATE codes SET server_id = ?, activated_at = datetime('now') WHERE server_id = ? AND status = 'active'").run(serverId, from);
        log(`server:${serverId}`, 'transfer', `${moved.changes} ключ(ей) с сервера ${from} по коду ${code}`);
      }
      if (row.status === 'new') {
        db.prepare("UPDATE codes SET status = 'active', server_id = ?, activated_at = datetime('now') WHERE id = ?").run(serverId, row.id);
        log(`server:${serverId}`, 'activate', `${code} (+${row.displays} экр., +${row.users} акк.)`);
      }
      touch(serverId, ip);
      return licenseFor(serverId);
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
    inviteCustomer(token) {
      return db.prepare("SELECT id, name, email FROM customers WHERE invite_token = ? AND invite_expires > datetime('now')").get(String(token ?? '')) ?? null;
    },
    setPassword(token, password) {
      const c = this.inviteCustomer(token);
      if (!c) throw new PortalError(410, 'Ссылка устарела. Попросите продавца прислать новую');
      if (String(password ?? '').length < 8) throw new PortalError(400, 'Пароль должен быть не короче 8 символов');
      db.prepare('UPDATE customers SET pass_hash = ?, invite_token = NULL, invite_expires = NULL WHERE id = ?').run(hashPassword(password), c.id);
      log(`account:${c.email}`, 'password', c.email);
      return c;
    },

    /**
     * Вход клиента с сервера по e-mail и паролю. Привязывает к этому серверу все ещё не активированные
     * ключи аккаунта, а с fromServer — переносит сюда все ключи того сервера (он должен быть этого
     * аккаунта). Возвращает { license, file, servers } — servers: другие серверы аккаунта с их экранами.
     */
    attach(emailInput, password, serverInput, ip, { fromServer } = {}) {
      const email = normalizeEmail(emailInput);
      const serverId = normalizeServerId(serverInput);
      if (!serverId) throw new PortalError(400, 'Неверный номер сервера');
      const c = email ? db.prepare('SELECT * FROM customers WHERE email = ?').get(email) : null;
      if (!verifyPassword(password, c?.pass_hash) || !c) throw new PortalError(401, 'Неверный e-mail или пароль');
      const fresh = db.prepare("UPDATE codes SET status = 'active', server_id = ?, activated_at = datetime('now') WHERE customer_id = ? AND status = 'new'").run(serverId, c.id);
      if (fresh.changes) log(`account:${email}`, 'activate', `${fresh.changes} ключ(ей) на сервер ${serverId}`);
      if (fromServer) {
        const from = normalizeServerId(fromServer);
        const moved = db.prepare("UPDATE codes SET server_id = ?, activated_at = datetime('now') WHERE customer_id = ? AND server_id = ? AND status = 'active'").run(serverId, c.id, from);
        if (!moved.changes) throw new PortalError(404, 'На том сервере нет ваших лицензий');
        log(`account:${email}`, 'transfer', `${moved.changes} ключ(ей) с сервера ${from} на ${serverId}`);
      }
      touch(serverId, ip);
      const servers = db
        .prepare(`SELECT c.server_id AS serverId, sum(c.displays) AS displays, sum(c.users) AS users, s.last_seen AS lastSeen
                  FROM codes c LEFT JOIN servers s ON s.server_id = c.server_id
                  WHERE c.customer_id = ? AND c.status = 'active' AND c.server_id != ? GROUP BY c.server_id ORDER BY s.last_seen DESC`)
        .all(c.id, serverId);
      return { ...licenseFor(serverId), servers, account: email };
    },

    /** Текущая лицензия сервера для ежедневного обновления: перенос и отзыв ключей доходят до серверов. */
    refresh(serverInput, ip) {
      const serverId = normalizeServerId(serverInput);
      if (!serverId) throw new PortalError(400, 'Неверный номер сервера');
      touch(serverId, ip);
      return licenseFor(serverId);
    },
  };
}
