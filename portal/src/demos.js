import crypto from 'node:crypto';

/**
 * Демо облачного сервера: сроки, что должен делать помощник (server/src/cloud-helper.js) и что идёт в лицензию.
 *
 *   демо 30 дней → ещё 7 дней показ (новые файлы только в пределах бесплатного места) → сервер остановлен →
 *   через 30 дней данные удаляются.
 *
 * Сроки касаются только записей таблицы demos без paid_at. Клиентов, заведённых вручную, в ней нет вовсе, а
 * оплаченное однажды демо становится обычным клиентом навсегда (markPaid): его автоматика не останавливает и не удаляет.
 * Автоматическое удаление возможно, только если письмо-предупреждение действительно ушло не меньше WARN_DAYS назад.
 */
export const DEMO_DAYS = 30;
export const DEMO_GB = 5;
export const DEMO_DISPLAYS = 3;
/** Сколько дней после конца демо экраны ещё показывают. */
export const SHOW_DAYS = 7;
/** Сколько дней хранятся данные остановленного демо. */
export const KEEP_DAYS = 30;
/** За сколько дней до удаления уходит письмо. */
export const WARN_DAYS = 7;
/** Помощник хранит удалённое в корзине столько дней (TRASH_DAYS в cloud-helper.js). */
export const TRASH_DAYS = 7;

const DAY = 86_400_000;
const iso = (ms) => new Date(ms).toISOString();
const ruDate = (ms) => new Date(ms).toLocaleDateString('ru-RU', { timeZone: process.env.TZ || 'Europe/Moscow' });

/** Имена, которые заняты самим TVEasy или выглядят как служебные. */
const RESERVED = new Set(['portal', 'www', 'mail', 'smtp', 'imap', 'pop', 'ftp', 'ns', 'ns1', 'ns2', 'mx', 'admin', 'api', 'app', 'backup', 'helper', 'https',
  'demo', 'test', 'cloud', 'server', 'own', 'license', 'licenses', 'support', 'help', 'info', 'pay', 'billing', 'account', 'login', 'site', 'tveasy', 'tvizion', 'autoconfig', 'autodiscover']);
const TRANSLIT = { а: 'a', б: 'b', в: 'v', г: 'g', д: 'd', е: 'e', ё: 'e', ж: 'zh', з: 'z', и: 'i', й: 'y', к: 'k', л: 'l', м: 'm', н: 'n', о: 'o', п: 'p', р: 'r', с: 's', т: 't',
  у: 'u', ф: 'f', х: 'h', ц: 'ts', ч: 'ch', ш: 'sh', щ: 'sch', ъ: '', ы: 'y', ь: '', э: 'e', ю: 'yu', я: 'ya' };

/** «ООО „Ромашка“» → romashka. */
export function slug(company) {
  const s = String(company ?? '').toLowerCase()
    .replace(/(^|[^а-яё])(ооо|оао|зао|пао|ао|ип)(?=$|[^а-яё])/g, '$1 ')
    .replace(/[а-яё]/g, (c) => TRANSLIT[c])
    .replace(/[^a-z0-9]+/g, '-').replace(/^[-0-9]+/, '').slice(0, 20).replace(/-+$/, '');
  return s.length >= 2 ? s : 'client';
}

/** Один ящик — одно демо: «a.b+1@gmail.com» и «ab@gmail.com» — это один ящик. */
export function mailboxOf(email) {
  let [user, host] = email.toLowerCase().split('@');
  user = user.replace(/\+.*$/, '');
  if (host === 'googlemail.com') host = 'gmail.com';
  if (['ya.ru', 'yandex.com', 'yandex.by', 'yandex.kz'].includes(host)) host = 'yandex.ru';
  if (host === 'gmail.com') user = user.replaceAll('.', '');
  if (host === 'yandex.ru') user = user.replaceAll('.', '-');
  return `${user}@${host}`;
}

export function openDemos({ db, log, PortalError, secret, notify, clock, passwordLink = () => null }) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS settings (key TEXT PRIMARY KEY, value TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS demos (
      id          TEXT PRIMARY KEY,
      name        TEXT NOT NULL,              -- имя сервера: <name>.tveasy.ru
      customer_id INTEGER REFERENCES customers(id) ON DELETE SET NULL,
      login       TEXT NOT NULL,              -- вход в админку сервера; стирается вместе с данными
      pass_hash   TEXT NOT NULL,
      mailbox     TEXT NOT NULL,              -- отпечаток почты: одно демо на ящик
      source      TEXT NOT NULL CHECK (source IN ('site', 'admin')),
      consent     TEXT,                       -- JSON: когда, с какого адреса и с какой редакцией текстов согласились
      created_at  TEXT NOT NULL,
      expires_at  TEXT,                       -- отсчёт идёт с момента, когда сервер заработал
      paid_at     TEXT,                       -- стал обычным клиентом
      stopped_at  TEXT,                       -- остановил продавец
      keep        INTEGER NOT NULL DEFAULT 0, -- продавец запретил автоматическое удаление
      deleted_at  TEXT,                       -- дана команда удалить
      gone_at     TEXT,                       -- помощник стёр данные
      notices     TEXT NOT NULL DEFAULT '{}', -- какие письма ушли и когда
      server_id   TEXT,
      url         TEXT,
      state       TEXT,                       -- последнее, что сообщил помощник
      error       TEXT
    );
    CREATE UNIQUE INDEX IF NOT EXISTS demos_name ON demos(name) WHERE gone_at IS NULL;
    CREATE INDEX IF NOT EXISTS demos_server ON demos(server_id);
  `);

  // purge_at — продавец велел стереть данные из корзины, не дожидаясь TRASH_DAYS.
  if (!db.prepare('PRAGMA table_info(demos)').all().some((c) => c.name === 'purge_at')) db.exec('ALTER TABLE demos ADD COLUMN purge_at TEXT');

  const get = (key, def = '') => db.prepare('SELECT value FROM settings WHERE key = ?').get(key)?.value ?? def;
  const set = (key, value) => db.prepare('INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value').run(key, String(value));
  const byId = (id) => {
    const d = db.prepare('SELECT * FROM demos WHERE id = ? AND gone_at IS NULL').get(String(id));
    if (!d) throw new PortalError(404, 'Сервер не найден');
    return d;
  };
  const live = () => db.prepare('SELECT * FROM demos WHERE gone_at IS NULL ORDER BY created_at DESC').all();
  const mailboxKey = (email) => crypto.createHmac('sha256', secret).update(`mailbox:${mailboxOf(email)}`).digest('hex');
  const hasKeys = (d) => !!d.server_id && !!db.prepare("SELECT 1 FROM codes WHERE server_id = ? AND status = 'active'").get(d.server_id);

  /** Сроки и текущее состояние. phase: new, demo, grace (демо кончилось, показ идёт), over (остановлен), paid, stopped, deleting. */
  function plan(d, now = clock()) {
    const expires = d.expires_at ? Date.parse(d.expires_at) : null;
    const stopsAt = expires && !d.paid_at ? expires + SHOW_DAYS * DAY : null;
    let deletesAt = null;
    if (stopsAt && !d.keep && !hasKeys(d)) {
      const warned = JSON.parse(d.notices).delete;
      deletesAt = Math.max(stopsAt + KEEP_DAYS * DAY, (warned ? Date.parse(warned) : now) + WARN_DAYS * DAY);
    }
    const over = stopsAt !== null && now >= stopsAt;
    const want = d.deleted_at ? 'deleted' : d.stopped_at || over ? 'stopped' : 'running';
    const phase = d.deleted_at ? 'deleting' : over ? 'over' : d.stopped_at ? 'stopped' : d.paid_at ? 'paid' : !expires ? 'new' : now >= expires ? 'grace' : 'demo';
    return { expires, stopsAt, deletesAt, want, phase };
  }

  const running = () => live().filter((d) => !d.paid_at && plan(d).want === 'running').length;
  const maxDemos = () => Number(get('max_demos', '10'));

  function freeName(company) {
    const base = slug(company);
    const reserved = new Set([...RESERVED, ...get('reserved_names').split(/[\s,;]+/)]);
    const busy = db.prepare('SELECT 1 FROM demos WHERE name = ? AND gone_at IS NULL');
    for (let i = 1; ; i++) {
      const name = i === 1 ? base : `${base}-${i}`;
      if (!reserved.has(name) && !busy.get(name)) return name;
    }
  }

  function create({ customerId, company, email, passHash, source, consent = null }) {
    const id = crypto.randomBytes(8).toString('hex');
    const name = freeName(company);
    db.prepare('INSERT INTO demos (id, name, customer_id, login, pass_hash, mailbox, source, consent, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)')
      .run(id, name, customerId, email, passHash, mailboxKey(email), source, consent && JSON.stringify(consent), iso(clock()));
    log(source === 'admin' ? 'admin' : `account:${email}`, 'demo', `новый сервер ${name}`);
    return { id, name };
  }

  /** Как клиенту войти. Демо от продавца клиент не регистрировал: пароль он задаёт по ссылке, если у его аккаунта ещё нет этого же пароля. */
  function passwordText(d) {
    if (d.source === 'site') return 'Пароль — тот, что вы задали при регистрации.';
    if (db.prepare('SELECT pass_hash FROM customers WHERE id = ?').get(d.customer_id)?.pass_hash === d.pass_hash) return 'Пароль — тот же, что у вашего аккаунта TVEasy.';
    const link = passwordLink(d.customer_id);
    return link ? `Задайте пароль по ссылке, она действует 7 дней: ${link}` : 'Пароль вам сообщит тот, кто создал сервер.';
  }
  const text = {
    ready: (d) => ['Ваш сервер TVEasy готов', `Сервер работает: ${d.url}\nЛогин: ${d.login}\n${passwordText(d)}\n\n` +
      `Демо действует до ${ruDate(plan(d).expires)}: ${DEMO_GB} ГБ для файлов и ${DEMO_DISPLAYS} экрана.`],
    soon: (d, p) => [`Демо TVEasy закончится ${ruDate(p.expires)}`, `Бесплатный период сервера ${d.url} закончится ${ruDate(p.expires)}.\n` +
      `Чтобы сервер работал дальше, оплатите тариф: напишите в ответ на это письмо или на info@tveasy.ru. Файлы, плейлисты и экраны сохранятся.`],
    ended: (d, p) => ['Демо TVEasy закончилось', `Бесплатный период сервера ${d.url} закончился. Экраны продолжат показ до ${ruDate(p.stopsAt)}, затем сервер остановится.\n` +
      'Чтобы этого не случилось, оплатите тариф: напишите на info@tveasy.ru.'],
    stopped: (d, p) => ['Сервер TVEasy остановлен', `Сервер ${d.url} остановлен: демо закончилось. ${p.deletesAt ? `Файлы и настройки хранятся до ${ruDate(p.deletesAt)}. ` : ''}` +
      'Оплатите тариф, и он снова заработает: напишите на info@tveasy.ru.'],
    delete: (d) => [`Данные сервера TVEasy будут удалены`, `Не раньше чем через ${WARN_DAYS} дней, после ${ruDate(Math.max(plan(d).stopsAt + KEEP_DAYS * DAY, clock() + WARN_DAYS * DAY))}, мы удалим файлы, плейлисты и настройки сервера ${d.url}.\n` +
      'Если они вам нужны, напишите до этого дня на info@tveasy.ru.'],
  };
  /**
   * Письма, которые не ушли: id → { error, tries, next }. Помощник сверяется каждые 10 секунд; если с той же частотой
   * повторять неверный пароль, почтовый сервер заблокирует ящик. Поэтому паузы: минута, две, четыре… до часа.
   */
  const failed = new Map();
  function mailFailed(d, subject, to, error) {
    const f = failed.get(d.id);
    const tries = (f?.tries ?? 0) + 1;
    failed.set(d.id, { error, tries, next: clock() + Math.min(60, 2 ** (tries - 1)) * 60_000 });
    if (f?.error !== error) log('system', 'mail-fail', `${d.name}: «${subject}» → ${to}. ${error}`);
  }
  /** Отправляет письмо один раз. Запоминается, только если оно действительно ушло. */
  async function send(d, key, kind = key) {
    if (JSON.parse(d.notices)[key] || clock() < (failed.get(d.id)?.next ?? 0)) return;
    const to = db.prepare('SELECT email FROM customers WHERE id = ?').get(d.customer_id)?.email ?? d.login;
    const [subject, body] = text[kind](d, plan(d));
    try {
      if (!(await notify(to, subject, `${body}\n\nTVEasy`))) return mailFailed(d, subject, to, 'Почта портала не настроена');
    } catch (e) {
      return mailFailed(d, subject, to, e.message);
    }
    failed.delete(d.id);
    // Пока письмо уходило, запись могли изменить (продлить): перечитываем.
    const fresh = db.prepare('SELECT notices, expires_at FROM demos WHERE id = ?').get(d.id);
    if (fresh.expires_at !== d.expires_at) return;
    db.prepare('UPDATE demos SET notices = ? WHERE id = ?').run(JSON.stringify({ ...JSON.parse(fresh.notices), [key]: iso(clock()) }), d.id);
    log('system', 'demo-mail', `${d.name}: «${subject}» → ${to}`);
  }

  let ticking = false;
  /** Письма и удаление по срокам. Остановку отдельно запускать не нужно: её помощник узнаёт из plan(). */
  async function tick() {
    if (ticking) return;
    ticking = true;
    try {
      for (const d of live()) {
        if (d.paid_at || d.deleted_at || !d.expires_at) continue;
        const now = clock();
        const p = plan(d, now);
        if (!JSON.parse(d.notices).ready && d.url && p.phase === 'demo') await send(d, 'ready');
        if (now < p.expires) {
          if (now >= p.expires - DAY) await send(d, 'soon1', 'soon');
          else if (now >= p.expires - 7 * DAY) await send(d, 'soon7', 'soon');
        } else if (now < p.stopsAt) {
          if (p.phase === 'grace') await send(d, 'ended');
        } else {
          if (p.deletesAt !== null && now >= p.stopsAt + (KEEP_DAYS - WARN_DAYS) * DAY) await send(d, 'delete');
          else await send(d, 'stopped');
          // Решение — по свежей записи: пока уходило письмо, её могли оплатить или продлить.
          const f = db.prepare('SELECT * FROM demos WHERE id = ?').get(d.id);
          const fp = plan(f, clock());
          if (!f.paid_at && !f.deleted_at && JSON.parse(f.notices).delete && fp.deletesAt !== null && clock() >= fp.deletesAt) {
            db.prepare('UPDATE demos SET deleted_at = ? WHERE id = ? AND paid_at IS NULL').run(iso(clock()), d.id);
            log('system', 'demo-delete', `${d.name}: срок хранения данных вышел`);
          }
        }
      }
    } finally {
      ticking = false;
    }
  }

  return {
    get, set, plan, running, maxDemos, create, tick, byId, live,
    /** Письмо с адресом сервера: когда ушло и почему не уходит последнее из писем. */
    mailOf: (d) => ({ readyAt: JSON.parse(d.notices).ready ?? null, error: d.paid_at || d.deleted_at ? null : failed.get(d.id)?.error ?? null }),
    /** Почта заработала: не ждать конца пауз. */
    retryMail() {
      failed.clear();
      setImmediate(() => tick().catch(() => {}));
    },
    /** Адрес работающего облачного сервера клиента. */
    urlFor: (customerId) => db.prepare('SELECT url FROM demos WHERE customer_id = ? AND gone_at IS NULL AND deleted_at IS NULL AND url IS NOT NULL ORDER BY created_at DESC').get(customerId)?.url ?? null,
    hadDemo: (email) => !!db.prepare("SELECT 1 FROM demos WHERE mailbox = ? AND source = 'site'").get(mailboxKey(email)),

    /**
     * Что демо прибавляет к лицензии сервера: { displays, gb, until } или null. После оплаты — ничего, даже если дни демо
     * ещё не вышли: действует только тариф, а когда он закончится, остаются бесплатные экран и место.
     */
    bonus(serverId) {
      const d = db.prepare('SELECT * FROM demos WHERE server_id = ? AND gone_at IS NULL').get(serverId);
      if (!d?.expires_at || d.paid_at) return null;
      const { expires, stopsAt } = plan(d);
      const now = clock();
      return { displays: now < stopsAt ? DEMO_DISPLAYS : 0, gb: now < expires ? DEMO_GB : 0, until: d.expires_at };
    },

    /** Продавец задал оплаченный тариф: сервер больше не демо, и сроки демо на него не действуют. */
    markPaid(serverId) {
      const d = db.prepare('SELECT * FROM demos WHERE server_id = ? AND gone_at IS NULL').get(serverId);
      if (!d || (d.paid_at && !d.deleted_at)) return;
      db.prepare('UPDATE demos SET paid_at = coalesce(paid_at, ?), deleted_at = NULL, purge_at = NULL WHERE id = ?').run(iso(clock()), d.id);
      log('admin', 'demo-paid', d.name);
    },

    /** Клиент задал новый пароль по ссылке: он же становится паролем админки его облачного сервера. */
    resetPassword(customerId, email, passHash) {
      db.prepare('UPDATE demos SET login = ?, pass_hash = ? WHERE customer_id = ? AND gone_at IS NULL').run(email, passHash, customerId);
    },

    extend(id, days) {
      const d = byId(id);
      if (d.paid_at) throw new PortalError(409, 'Это уже не демо: срок задаётся тарифом в карточке клиента');
      if (d.purge_at) throw new PortalError(409, 'Данные сервера уже стираются');
      if (!d.expires_at) throw new PortalError(409, 'Сервер ещё создаётся');
      const until = iso(Math.max(clock(), Date.parse(d.expires_at)) + days * DAY);
      // Письма о сроках уйдут заново. «Сервер готов» — только если оно ещё не уходило.
      const { ready } = JSON.parse(d.notices);
      db.prepare('UPDATE demos SET expires_at = ?, notices = ?, keep = 0, stopped_at = NULL, deleted_at = NULL WHERE id = ?').run(until, JSON.stringify({ ready }), d.id);
      log('admin', 'demo-extend', `${d.name}: до ${ruDate(Date.parse(until))}`);
    },
    stop(id) {
      const d = byId(id);
      db.prepare('UPDATE demos SET stopped_at = ? WHERE id = ?').run(iso(clock()), d.id);
      log('admin', 'demo-stop', d.name);
    },
    start(id) {
      const d = byId(id);
      if (plan(d).phase === 'over') throw new PortalError(409, 'Демо закончилось. Продлите его или задайте тариф в карточке клиента');
      db.prepare('UPDATE demos SET stopped_at = NULL WHERE id = ?').run(d.id);
      log('admin', 'demo-start', d.name);
    },
    keep(id, on) {
      const d = byId(id);
      db.prepare('UPDATE demos SET keep = ? WHERE id = ?').run(on ? 1 : 0, d.id);
      log('admin', 'demo-keep', `${d.name}: ${on ? 'не удалять' : 'удалить по сроку'}`);
    },
    remove(id, confirm) {
      const d = byId(id);
      if (confirm !== d.name) throw new PortalError(400, 'Для удаления введите имя сервера');
      db.prepare('UPDATE demos SET deleted_at = ? WHERE id = ?').run(iso(clock()), d.id);
      log('admin', 'demo-delete', d.name);
    },
    /** Стереть из корзины сейчас, вместе с копиями. Отменить нельзя: помощник мог уже начать. */
    purge(id, confirm) {
      const d = byId(id);
      if (!d.deleted_at) throw new PortalError(409, 'Сначала удалите сервер: стереть можно только то, что в корзине');
      if (confirm !== d.name) throw new PortalError(400, 'Чтобы стереть данные, введите имя сервера');
      if (get('helper_purge') !== '1') throw new PortalError(409, 'Помощник старой версии не умеет стирать сразу. Обновите его и повторите');
      if (d.purge_at) return;
      db.prepare('UPDATE demos SET purge_at = ? WHERE id = ?').run(iso(clock()), d.id);
      log('admin', 'demo-purge', d.name);
    },
    /** Вернуть из корзины. keep: иначе автоматика тут же удалила бы его снова. */
    restore(id) {
      const d = byId(id);
      if (!d.deleted_at) throw new PortalError(409, 'Сервер не удалён');
      if (d.purge_at) throw new PortalError(409, 'Данные сервера уже стираются, вернуть его нельзя');
      db.prepare('UPDATE demos SET deleted_at = NULL, keep = 1 WHERE id = ?').run(d.id);
      log('admin', 'demo-restore', d.name);
    },

    /** Список для помощника. fresh — сервер ещё ни разу не работал: только такой можно создать с пустой папкой. */
    wanted: () =>
      live().map((d) => ({ id: d.id, name: d.name, want: plan(d).want, login: d.login, passHash: d.pass_hash.replace(/^scrypt\$(?=[0-9a-f]{32}\$)/, 'scrypt$16384$'), fresh: !d.server_id,
        ...(d.deleted_at && d.purge_at && { purge: true }) })),

    /** Отчёт помощника об одном сервере (поля уже проверены). */
    report(r) {
      const d = db.prepare('SELECT * FROM demos WHERE id = ? AND gone_at IS NULL').get(r.id);
      if (!d) return;
      if (r.state === 'gone') {
        if (!d.deleted_at) return;
        db.prepare("UPDATE demos SET gone_at = ?, state = 'gone', error = NULL, login = '', pass_hash = '', consent = NULL, url = NULL WHERE id = ?").run(iso(clock()), d.id);
        log('system', 'demo-gone', d.name);
        return;
      }
      db.prepare('UPDATE demos SET state = ?, error = ?, url = coalesce(?, url) WHERE id = ?').run(r.state, r.error, r.url, d.id);
      if (r.state !== 'running' || !r.serverId || r.serverId === d.server_id) return;
      if (d.server_id) {
        db.prepare("UPDATE demos SET state = 'error', error = 'У сервера сменился номер: проверьте его данные' WHERE id = ?").run(d.id);
        return;
      }
      const now = clock();
      db.prepare(`INSERT INTO servers (server_id, last_seen, cloud, customer_id) VALUES (?, datetime('now'), 1, ?)
                  ON CONFLICT(server_id) DO UPDATE SET cloud = 1, customer_id = coalesce(customer_id, excluded.customer_id)`).run(r.serverId, d.customer_id);
      db.prepare('UPDATE demos SET server_id = ?, expires_at = ? WHERE id = ?').run(r.serverId, iso(now + DEMO_DAYS * DAY), d.id);
      log('system', 'demo-ready', `${d.name}: ${r.url}`);
    },
  };
}
