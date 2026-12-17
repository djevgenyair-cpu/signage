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
  const log = (actor, action, details) => db.prepare('INSERT INTO log (actor, action, details) VALUES (?, ?, ?)').run(actor, action, details ?? null);

  /** Подписанный файл лицензии сервера: сумма всех его активных кодов плюс бесплатные места. */
  function licenseFor(serverId) {
    const rows = db
      .prepare(`SELECT c.code, c.displays, c.users, cu.name AS customer FROM codes c LEFT JOIN customers cu ON cu.id = c.customer_id
                WHERE c.server_id = ? AND c.status = 'active' ORDER BY c.activated_at, c.id`)
      .all(serverId);
    const lic = {
      licenseId: `L-${serverId}`,
      customer: rows.findLast((r) => r.customer)?.customer ?? '',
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

    /** Текущая лицензия сервера для ежедневного обновления: перенос и отзыв ключей доходят до серверов. */
    refresh(serverInput, ip) {
      const serverId = normalizeServerId(serverInput);
      if (!serverId) throw new PortalError(400, 'Неверный номер сервера');
      touch(serverId, ip);
      return licenseFor(serverId);
    },
  };
}
