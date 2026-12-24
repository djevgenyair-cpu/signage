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
  return `TVZ-${s.match(/.{4}/g).join('-')}`;
}

/** 16 символов ключа без начала (TVZ-, у старых ключей SSG-) в виде XXXX-XXXX-XXXX-XXXX; null, если не похоже на код. */
export function codeBody(input) {
  const raw = String(input ?? '').toUpperCase().replace(/[^0-9A-Z]/g, '');
  const m = /^(?:TVZ|SSG)?([0-9A-Z]{16})$/.exec(raw);
  return m && m[1].match(/.{4}/g).join('-');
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
  // email_verified — почта подтверждена кодом из письма; verify_* — выданный код и пароль, который он подтвердит.
  for (const [col, type] of [['pass_hash', 'TEXT'], ['invite_token', 'TEXT'], ['invite_expires', 'TEXT'],
    ['email_verified', 'INTEGER NOT NULL DEFAULT 0'], ['verify_hash', 'TEXT'], ['verify_pass', 'TEXT'],
    ['verify_expires', 'TEXT'], ['verify_sent', 'TEXT'], ['verify_tries', 'INTEGER NOT NULL DEFAULT 0'], ['pending_email', 'TEXT']]) {
    if (!custCols.includes(col)) db.exec(`ALTER TABLE customers ADD COLUMN ${col} ${type}`);
  }
  db.exec('CREATE UNIQUE INDEX IF NOT EXISTS customers_email ON customers(email) WHERE email IS NOT NULL');
  // Сервер, на котором клиент входил в админку, запоминается за его аккаунтом (даже без ключей).
  if (!db.prepare('PRAGMA table_info(servers)').all().some((c) => c.name === 'customer_id')) {
    db.exec('ALTER TABLE servers ADD COLUMN customer_id INTEGER REFERENCES customers(id) ON DELETE SET NULL');
  }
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
      const body = codeBody(codeInput);
      const serverId = normalizeServerId(serverInput);
      if (!body) throw new PortalError(400, 'Код должен быть вида TVZ-XXXX-XXXX-XXXX-XXXX');
      if (!serverId) throw new PortalError(400, 'Номер сервера — 16 символов, он показан в админке сервера в разделе «Лицензия»');
      // Начало кода не сравниваем: серверы 0.5.1 дописывают SSG- и к новым ключам, введённым без начала.
      const row = db.prepare('SELECT * FROM codes WHERE code IN (?, ?)').get(`TVZ-${body}`, `SSG-${body}`);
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
        log(`server:${serverId}`, 'transfer', `${moved.changes} ключ(ей) с сервера ${from} по коду ${row.code}`);
      }
      if (row.status === 'new') {
        db.prepare("UPDATE codes SET status = 'active', server_id = ?, activated_at = datetime('now') WHERE id = ?").run(serverId, row.id);
        log(`server:${serverId}`, 'activate', `${row.code} (+${row.displays} экр., +${row.users} акк.)`);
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
      if (String(password ?? '').length < 4) throw new PortalError(400, 'Пароль должен быть не короче 4 символов');
      db.prepare('UPDATE customers SET pass_hash = ?, invite_token = NULL, invite_expires = NULL WHERE id = ?').run(hashPassword(password), c.id);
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
    attach(emailInput, password, serverInput, ip, { fromServer, emailCode } = {}) {
      const email = normalizeEmail(emailInput);
      const serverId = normalizeServerId(serverInput);
      if (!email) throw new PortalError(400, 'Логин админки должен быть e-mail, чтобы привязать сервер к аккаунту лицензий');
      if (!serverId) throw new PortalError(400, 'Неверный номер сервера');
      if (String(password ?? '').length < 4) throw new PortalError(400, 'Пароль должен быть не короче 4 символов');
      let c = db.prepare('SELECT * FROM customers WHERE email = ?').get(email);
      let created = false;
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
      const fresh = db.prepare("UPDATE codes SET status = 'active', server_id = ?, activated_at = datetime('now') WHERE customer_id = ? AND status = 'new'").run(serverId, c.id);
      if (fresh.changes) log(`account:${email}`, 'activate', `${fresh.changes} ключ(ей) на сервер ${serverId}`);
      if (fromServer) {
        const from = normalizeServerId(fromServer);
        const moved = db.prepare("UPDATE codes SET server_id = ?, activated_at = datetime('now') WHERE customer_id = ? AND server_id = ? AND status = 'active'").run(serverId, c.id, from);
        if (!moved.changes) throw new PortalError(404, 'На том сервере нет ваших лицензий');
        log(`account:${email}`, 'transfer', `${moved.changes} ключ(ей) с сервера ${from} на ${serverId}`);
      }
      touch(serverId, ip);
      db.prepare('UPDATE servers SET customer_id = ? WHERE server_id = ?').run(c.id, serverId);
      const servers = db
        .prepare(`SELECT c.server_id AS serverId, sum(c.displays) AS displays, sum(c.users) AS users, s.last_seen AS lastSeen
                  FROM codes c LEFT JOIN servers s ON s.server_id = c.server_id
                  WHERE c.customer_id = ? AND c.status = 'active' AND c.server_id != ? GROUP BY c.server_id ORDER BY s.last_seen DESC`)
        .all(c.id, serverId);
      return { ...licenseFor(serverId), servers, account: email, created };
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

    /** Текущая лицензия сервера для ежедневного обновления: перенос и отзыв ключей доходят до серверов. */
    refresh(serverInput, ip) {
      const serverId = normalizeServerId(serverInput);
      if (!serverId) throw new PortalError(400, 'Неверный номер сервера');
      touch(serverId, ip);
      return licenseFor(serverId);
    },
  };
}
