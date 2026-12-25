import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

const eq = (a, b) => {
  const ba = Buffer.from(String(a));
  const bb = Buffer.from(String(b));
  return ba.length === bb.length && crypto.timingSafeEqual(ba, bb);
};

/** Логин сравнивается без учёта регистра и пробелов по краям. */
const normLogin = (s) => String(s ?? '').trim().toLocaleLowerCase('ru');

const SCRYPT = { N: 16384, r: 8, p: 1, keylen: 32 };
const HASH_RE = /^scrypt\$16384\$[0-9a-f]{32}\$[0-9a-f]{64}$/;
function hashPassword(password) {
  const salt = crypto.randomBytes(16);
  const hash = crypto.scryptSync(String(password), salt, SCRYPT.keylen, SCRYPT);
  return `scrypt$${SCRYPT.N}$${salt.toString('hex')}$${hash.toString('hex')}`;
}
function verifyPassword(password, stored) {
  const [kind, n, salt, hash] = String(stored).split('$');
  if (kind !== 'scrypt' || !salt || !hash) return false;
  const got = crypto.scryptSync(String(password), Buffer.from(salt, 'hex'), hash.length / 2, { ...SCRYPT, N: Number(n) });
  return crypto.timingSafeEqual(got, Buffer.from(hash, 'hex'));
}

/** Проверка логина: 1–64 символа без управляющих. Возвращает текст ошибки или null. */
export function loginError(login) {
  const s = String(login ?? '').trim();
  if (!s) return 'Введите логин';
  if (s.length > 64) return 'Логин длиннее 64 символов';
  if (/[\u0000-\u001f\u007f]/.test(s)) return 'Недопустимые символы в логине';
  return null;
}
export function passwordError(password) {
  const s = String(password ?? '');
  if (s.length < 4) return 'Пароль должен быть не короче 4 символов';
  if (s.length > 128) return 'Пароль длиннее 128 символов';
  return null;
}

/**
 * Учётная запись администратора.
 *
 * Логин и хеш пароля хранятся в базе (таблица admin_account) и меняются в админ-панели.
 * Установщик передаёт логин и пароль через ADMIN_LOGIN / ADMIN_PASSWORD: при запуске
 * они записываются в базу, если отличаются от тех, что были применены в прошлый раз
 * (первая установка, новый пароль в установщике или в файле настроек — сброс забытого).
 * Если переменные не менялись, действует логин и пароль, заданные в админ-панели.
 * Вместо пароля можно передать его хеш в ADMIN_PASSWORD_HASH (scrypt$N$соль$хеш): так помощник облачных
 * серверов (cloud-helper.js) заводит клиента, не зная его пароля.
 */
export function createAuth(dataDir, db, log = console) {
  const secretFile = path.join(dataDir, 'secret');
  let secret = process.env.SECRET;
  if (!secret) {
    if (fs.existsSync(secretFile)) {
      secret = fs.readFileSync(secretFile, 'utf8').trim();
    } else {
      secret = crypto.randomBytes(32).toString('hex');
      fs.writeFileSync(secretFile, secret, { mode: 0o600 });
    }
  }

  db.exec(`
    CREATE TABLE IF NOT EXISTS admin_account (
      id         INTEGER PRIMARY KEY CHECK (id = 1),
      login      TEXT NOT NULL,
      pass_hash  TEXT NOT NULL,
      env_fp     TEXT,            -- отпечаток ADMIN_LOGIN/ADMIN_PASSWORD, применённых последними
      updated_at TEXT NOT NULL DEFAULT (datetime('now'))
    )`);
  const load = () => db.prepare('SELECT login, pass_hash AS passHash, env_fp AS envFp FROM admin_account WHERE id = 1').get();
  const save = (login, passHash, envFp) =>
    db.prepare(`INSERT INTO admin_account(id, login, pass_hash, env_fp, updated_at) VALUES (1, ?, ?, ?, datetime('now'))
                ON CONFLICT(id) DO UPDATE SET login = excluded.login, pass_hash = excluded.pass_hash,
                  env_fp = excluded.env_fp, updated_at = excluded.updated_at`).run(login, passHash, envFp);

  let account = load();
  const envHash = process.env.ADMIN_PASSWORD ? '' : String(process.env.ADMIN_PASSWORD_HASH ?? '').trim();
  if (envHash && !HASH_RE.test(envHash)) throw new Error('ADMIN_PASSWORD_HASH: ожидается scrypt$16384$<соль>$<хеш>');
  const envPassword = process.env.ADMIN_PASSWORD || envHash;
  const envLogin = String(process.env.ADMIN_LOGIN ?? '').trim() || 'admin';
  if (envPassword) {
    const fp = crypto.createHmac('sha256', secret).update(`env:${envLogin}\u0000${envPassword}`).digest('hex');
    if (!account || account.envFp !== fp) {
      save(envLogin, envHash || hashPassword(envPassword), fp);
      log.info?.(`Вход в админ-панель: логин «${envLogin}» и пароль заданы при установке (ADMIN_LOGIN/ADMIN_PASSWORD)`);
    }
  } else if (!account) {
    save(envLogin, hashPassword('admin'), null);
    log.warn?.(`ВНИМАНИЕ: ADMIN_PASSWORD не задан, вход: логин «${envLogin}», пароль «admin». Смените его в Настройках`);
  }
  account = load();

  // Дополнительные администраторы (их число ограничено лицензией). Главный — admin_account выше:
  // его почта и пароль заданы при установке, он же — аккаунт лицензий.
  db.exec(`
    CREATE TABLE IF NOT EXISTS admin_users (
      id         INTEGER PRIMARY KEY,
      login      TEXT NOT NULL,
      login_norm TEXT NOT NULL UNIQUE,
      pass_hash  TEXT NOT NULL,
      created_at TEXT NOT NULL DEFAULT (datetime('now'))
    )`);
  const loadUsers = () => db.prepare('SELECT id, login, login_norm AS loginNorm, pass_hash AS passHash, created_at AS createdAt FROM admin_users ORDER BY id').all();

  // Постоянный идентификатор сервера: по нему плеер узнаёт свой сервер при смене IP-адреса.
  const serverId = crypto.createHmac('sha256', secret).update('server-id').digest('hex').slice(0, 16);
  // Доказывает порталу, что сверку делает этот сервер: сам номер сервера не секрет.
  const licenseProof = crypto.createHmac('sha256', secret).update('license-check').digest('hex');

  // Токен зависит от логина и пароля: их смена разлогинивает все остальные сеансы этой учётной записи.
  const tokenFor = (a) => crypto.createHmac('sha256', secret).update(`admin:${a.login}:${a.passHash}`).digest('hex');
  const userTokenFor = (u) => crypto.createHmac('sha256', secret).update(`user:${u.id}:${u.login}:${u.passHash}`).digest('hex');
  let adminToken = tokenFor(account);
  let users = [];
  let userTokens = new Map(); // токен → администратор
  const reloadUsers = () => {
    users = loadUsers();
    userTokens = new Map(users.map((u) => [userTokenFor(u), u]));
  };
  reloadUsers();
  const owner = () => ({ owner: true, id: 0, login: account.login });
  const pub = (u) => ({ owner: false, id: u.id, login: u.login });

  // Защита от перебора: после 5 неудачных попыток с одного адреса — пауза 1 минута.
  const failures = new Map();
  const LIMIT = 5;
  const WINDOW_MS = 60_000;
  const blockedFor = (ip) => {
    const f = failures.get(ip);
    if (!f || f.count < LIMIT) return 0;
    const left = f.at + WINDOW_MS - Date.now();
    if (left <= 0) {
      failures.delete(ip);
      return 0;
    }
    return Math.ceil(left / 1000);
  };
  const fail = (ip) => {
    const f = failures.get(ip);
    if (f && Date.now() - f.at < WINDOW_MS) {
      f.count += 1;
      f.at = Date.now();
    } else {
      failures.set(ip, { count: 1, at: Date.now() });
    }
    if (failures.size > 10_000) failures.clear();
  };

  return {
    serverId,
    licenseProof,
    get login() {
      return account.login;
    },
    /** { token, admin } при успехе, { error, status } при ошибке. */
    tryLogin(login, password, ip) {
      const wait = blockedFor(ip);
      if (wait) return { status: 429, error: `Слишком много попыток. Повторите через ${wait} с` };
      const l = normLogin(login);
      const user = users.find((u) => u.loginNorm === l);
      // Пароль проверяем всегда — одинаковое время ответа.
      const passOk = verifyPassword(password ?? '', user ? user.passHash : account.passHash);
      if (passOk && user) {
        failures.delete(ip);
        return { token: userTokenFor(user), admin: pub(user) };
      }
      if (passOk && l === normLogin(account.login)) {
        failures.delete(ip);
        return { token: adminToken, admin: owner() };
      }
      fail(ip);
      return { status: 401, error: 'Неверный логин или пароль' };
    },
    /** Пароль главного администратора или (с id) дополнительного. */
    checkPassword(password, id = 0) {
      if (!id) return verifyPassword(password ?? '', account.passHash);
      const u = users.find((x) => x.id === id);
      return !!u && verifyPassword(password ?? '', u.passHash);
    },
    /** Меняет логин и (если задан) пароль главного администратора. Возвращает новый токен. */
    setAccount(login, newPassword) {
      const l = String(login).trim();
      if (users.some((u) => u.loginNorm === normLogin(l))) throw new Error('Этот логин уже занят другим администратором');
      save(l, newPassword ? hashPassword(newPassword) : account.passHash, account.envFp);
      account = load();
      adminToken = tokenFor(account);
      return adminToken;
    },
    /** Администратор по токену: { owner, id, login } или null. */
    adminFor(t) {
      if (!t) return null;
      if (eq(t, adminToken)) return owner();
      const u = userTokens.get(String(t));
      return u ? pub(u) : null;
    },
    isAdmin(t) {
      return !!this.adminFor(t);
    },
    /** Дополнительные администраторы (без хешей). */
    listUsers: () => users.map((u) => ({ id: u.id, login: u.login, createdAt: u.createdAt })),
    get userCount() {
      return users.length;
    },
    addUser(login, password) {
      const l = String(login).trim();
      const n = normLogin(l);
      if (n === normLogin(account.login) || users.some((u) => u.loginNorm === n)) throw new Error('Такой логин уже есть');
      const id = Number(db.prepare('INSERT INTO admin_users (login, login_norm, pass_hash) VALUES (?, ?, ?)').run(l, n, hashPassword(password)).lastInsertRowid);
      reloadUsers();
      return pub(users.find((u) => u.id === id));
    },
    /** Смена логина и/или пароля дополнительного администратора. Возвращает его новый токен. */
    updateUser(id, { login, password } = {}) {
      const u = users.find((x) => x.id === id);
      if (!u) throw new Error('Администратор не найден');
      const l = login ? String(login).trim() : u.login;
      const n = normLogin(l);
      if (n === normLogin(account.login) || users.some((x) => x.id !== id && x.loginNorm === n)) throw new Error('Такой логин уже есть');
      db.prepare('UPDATE admin_users SET login = ?, login_norm = ?, pass_hash = ? WHERE id = ?').run(l, n, password ? hashPassword(password) : u.passHash, id);
      reloadUsers();
      return userTokenFor(users.find((x) => x.id === id));
    },
    removeUser(id) {
      const r = db.prepare('DELETE FROM admin_users WHERE id = ?').run(id);
      reloadUsers();
      return r.changes > 0;
    },
    newDeviceToken: () => crypto.randomBytes(24).toString('hex'),
  };
}

/** Токен из заголовка Authorization: Bearer … или из ?t= (для <img src>). */
export function bearer(req) {
  const h = req.headers.authorization || '';
  if (h.startsWith('Bearer ')) return h.slice(7);
  return req.query?.t ?? null;
}
