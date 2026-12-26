import crypto from 'node:crypto';
import { invoicePdf, validAccount, validInn } from './invoice.js';
import { rateLimiter } from './net.js';
import { exampleEmailError, isExampleEmail } from './email.js';
import { CLOUD, OWN, cloudGb, cloudPrice, normalizeEmail, normalizeServerId } from './store.js';

/**
 * Оплата облачной подписки и экранов для своего сервера: картой или по СБП через интернет-эквайринг Т-Банка и по счёту.
 *
 * Админка облачного сервера просит счёт (/api/pay/start), клиент платит на странице банка, банк присылает
 * уведомление (/api/pay/notify), и срок тарифа продлевается сам. Если уведомление не дошло, портал спрашивает банк
 * (GetState) со страницы /pay/<номер> и раз в несколько минут. Данные карт на портал не попадают.
 *
 * Карта и СБП выключены, пока не заданы TBANK_TERMINAL_KEY, TBANK_PASSWORD и PORTAL_URL.
 *
 * Организации и ИП могут взять счёт (/api/pay/invoice) и оплатить его со своего расчётного счёта. Когда деньги придут, продавец
 * отмечает счёт оплаченным, и срок продлевается так же. Счета выключены, пока на портале не заполнены реквизиты продавца.
 *
 * Пока подписка оплачена, к ней можно добавить экраны (add в запросах): доплата только за оставшиеся дни, срок не меняется.
 *
 * Свой сервер клиента (cloud: false в запросах) покупает экраны навсегда, add — сколько. Когда деньги пришли, портал сам выпускает ключ и
 * активирует его на этом сервере: дальше это обычный ключ, его можно перенести, отвязать и отозвать.
 */
const API_URL = 'https://securepay.tinkoff.ru/v2';
const DAY = 86_400_000;
const CHECK_EVERY = 5 * 60_000;
/** Столько ждём оплату: ссылка банка живёт сутки, платёж по СБП может дойти позже. */
const CHECK_DAYS = 3;
const FAILED = ['CANCELED', 'DEADLINE_EXPIRED'];
/** Реквизиты продавца для счёта. */
const SELLER = ['name', 'inn', 'ogrnip', 'address', 'bank', 'bik', 'account', 'corr', 'contacts'];
/** Неоплаченных счетов на один сервер: номера счетов не должны расходоваться впустую. */
const MAX_OPEN_INVOICES = 10;
const REFUNDED = ['REFUNDED', 'PARTIAL_REFUNDED', 'REVERSED', 'PARTIAL_REVERSED'];

export const paySettings = (env = process.env) => ({
  terminalKey: String(env.TBANK_TERMINAL_KEY ?? '').trim(),
  password: String(env.TBANK_PASSWORD ?? '').trim(),
  receipt: !/^(0|off|false)$/i.test(env.TBANK_RECEIPT ?? ''),
  taxation: env.TBANK_TAXATION || 'usn_income',
  tax: env.TBANK_TAX || 'none',
});

/** Подпись Т-Банка: значения простых полей верхнего уровня и пароль по алфавиту имён, SHA-256. */
export function sign(params, password) {
  const values = { ...params, Password: password };
  const text = Object.keys(values).filter((k) => k !== 'Token' && values[k] != null && typeof values[k] !== 'object').sort().map((k) => String(values[k])).join('');
  return crypto.createHash('sha256').update(text).digest('hex');
}

/** День через months месяцев. Последний день месяца остаётся последним, чтобы при продлениях дни не терялись. */
export function addMonths(day, months) {
  const [y, m, d] = day.split('-').map(Number);
  const lastDay = (month) => new Date(Date.UTC(y, month, 0)).getUTCDate();
  const last = lastDay(m + months);
  return new Date(Date.UTC(y, m - 1 + months, d === lastDay(m) ? last : Math.min(d, last))).toISOString().slice(0, 10);
}

const daysBetween = (from, to) => Math.round((Date.parse(to) - Date.parse(from)) / DAY);
const addDays = (day, n) => new Date(Date.parse(day) + n * DAY).toISOString().slice(0, 10);

/** Сколько месяцев от from до until, с долей неполного: ровно год — это 12, поэтому доплата за целый год равна годовой цене. */
export function monthsBetween(from, until) {
  let n = 0;
  while (addMonths(from, n + 1) <= until) n++;
  const start = addMonths(from, n);
  return n + daysBetween(start, until) / daysBetween(start, addMonths(from, n + 1));
}

const screens = (n) => `${n} ${{ one: 'экран', few: 'экрана' }[new Intl.PluralRules('ru').select(n)] ?? 'экранов'}`;
const period = (months) => (months === 12 ? '1 год' : '1 месяц');
const rub = (kopecks) => `${(kopecks / 100).toLocaleString('ru-RU')} ₽`;
const ruDay = (day) => day.split('-').reverse().join('.');
const clean = (v, max) => String(v ?? '').replace(/[\u0000-\u001f\u007f]/g, ' ').replace(/ +/g, ' ').trim().slice(0, max);

export function registerPayments(app, store, { page, esc, clock, publicUrl, settings = paySettings(), fetchImpl = globalThis.fetch }) {
  const { db, log, PortalError } = store;
  db.exec(`
    CREATE TABLE IF NOT EXISTS payments (
      id          TEXT PRIMARY KEY,           -- номер заказа в банке и адрес страницы /pay/<id>
      server_id   TEXT NOT NULL,
      displays    INTEGER NOT NULL,
      months      INTEGER NOT NULL,           -- 0 — экраны для своего сервера: куплены навсегда
      amount      INTEGER NOT NULL,           -- копейки
      email       TEXT NOT NULL,              -- куда отправить чек
      return_url  TEXT,                       -- адрес админки, откуда пришёл клиент
      payment_id  TEXT,                       -- номер платежа в банке
      status      TEXT NOT NULL DEFAULT 'new' CHECK (status IN ('new', 'paid', 'failed', 'refunded')),
      until       TEXT,                       -- до какого дня продлён тариф
      created_at  TEXT NOT NULL,
      paid_at     TEXT
    );
    CREATE INDEX IF NOT EXISTS payments_server ON payments(server_id);
  `);
  // У счёта есть номер и покупатель, у платежа картой они пустые. added — сколько экранов добавляется к действующей подписке
  // (displays тогда — сколько станет всего, add_until — до какого дня за них доплачено); у продления оба поля пустые.
  const cols = db.prepare('PRAGMA table_info(payments)').all().map((c) => c.name);
  for (const [col, type] of [['number', 'INTEGER'], ['buyer', 'TEXT'], ['inn', 'TEXT'], ['kpp', 'TEXT'], ['added', 'INTEGER'], ['add_until', 'TEXT']]) {
    if (!cols.includes(col)) db.exec(`ALTER TABLE payments ADD COLUMN ${col} ${type}`);
  }
  const seller = () => Object.fromEntries(SELLER.map((k) => [k, db.prepare('SELECT value FROM settings WHERE key = ?').get(`seller_${k}`)?.value ?? '']));
  const invoices = () => !!seller().account; // реквизиты сохраняются только целиком
  const base = publicUrl.replace(/\/+$/, '');
  const enabled = !!(settings.terminalKey && settings.password && /^https?:/.test(base));
  const test = settings.terminalKey.endsWith('DEMO');
  if (settings.terminalKey && !enabled) app.log.warn('Оплата через Т-Банк выключена: нужны TBANK_TERMINAL_KEY, TBANK_PASSWORD и PORTAL_URL');
  store.payments = { enabled, test, receipt: settings.receipt, taxation: settings.taxation, tax: settings.tax };

  const byId = (id) => db.prepare('SELECT * FROM payments WHERE id = ?').get(String(id));
  const today = () => new Date(clock()).toISOString().slice(0, 10);

  async function bank(method, params) {
    const body = { TerminalKey: settings.terminalKey, ...params };
    const r = await fetchImpl(`${settings.apiUrl ?? API_URL}/${method}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ ...body, Token: sign(body, settings.password) }),
      signal: AbortSignal.timeout(15_000),
    });
    const data = await r.json();
    if (!data.Success) throw new Error(`Т-Банк ${method}: ${data.ErrorCode ?? r.status} ${data.Message ?? ''} ${data.Details ?? ''}`.trim());
    return data;
  }

  const storageKeys = (serverId) => db.prepare("SELECT coalesce(sum(storage_gb), 0) AS gb FROM codes WHERE server_id = ? AND status = 'active'").get(serverId).gb;
  const price = (serverId, displays, months) => cloudPrice(displays, storageKeys(serverId), months);

  const termOf = (v) => {
    const months = Number(v);
    if (months !== 1 && months !== 12) throw new PortalError(400, 'Срок: месяц или год');
    return months;
  };

  /** Число экранов в счёте: пока тариф действует, продлевается он же, иначе — сколько выбрал клиент. */
  function displaysFor(serverId, wanted) {
    const c = store.cloudOf(serverId);
    if (!c.cloud) throw new PortalError(404, 'Портал не знает этот облачный сервер. Нажмите «Проверить сейчас» в карточке «Лицензия» и повторите');
    if (c.paid && c.displays) return { displays: c.displays, fixed: true };
    const n = Number(wanted);
    if (!Number.isInteger(n) || n < CLOUD.minDisplays || n > CLOUD.maxDisplays) throw new PortalError(400, `Экранов: от ${CLOUD.minDisplays} до ${CLOUD.maxDisplays}`);
    return { displays: n, fixed: false };
  }

  /** По годовой ли цене добавлять экраны: да, пока идёт оплаченный год. Если срок задал продавец вручную — когда осталось больше месяца. */
  function yearly(serverId, left) {
    const paid = db.prepare("SELECT months FROM payments WHERE server_id = ? AND status = 'paid' AND until >= ?").all(serverId, today());
    return paid.length ? paid.some((p) => p.months === 12) : left > 31;
  }

  /** Доплата за added экранов до конца оплаченного срока или null, если добавлять не к чему: подписка не оплачена или идёт последний день. */
  function addition(serverId, wanted) {
    const c = store.cloudOf(serverId);
    const max = CLOUD.maxDisplays - c.displays;
    if (!c.paid || !c.displays || c.until <= today() || max < 1) return null;
    const added = Number(wanted);
    if (!Number.isInteger(added) || added < 1 || added > max) throw new PortalError(400, `Добавить можно от 1 до ${max} экранов`);
    const displays = c.displays + added;
    const days = daysBetween(today(), c.until);
    const months = yearly(serverId, days) ? 12 : 1;
    const month = (cloudPrice(displays, 0, months) - cloudPrice(c.displays, 0, months)) / months;
    return { added, displays, months, until: c.until, max, price: Math.max(1, Math.round(month * monthsBetween(today(), c.until))), storageGb: cloudGb(displays) + storageKeys(serverId) };
  }

  /** Экраны для своего сервера: { added, displays: станет всего, max, unit, price }. */
  function purchase(serverId, wanted) {
    // Иначе облачный сервер мог бы вместо подписки купить экраны навсегда.
    if (store.cloudOf(serverId).cloud) throw new PortalError(409, 'На портале этот сервер отмечен как облачный. Напишите на info@tveasy.ru');
    const added = Number(wanted);
    if (!Number.isInteger(added) || added < 1 || added > OWN.maxDisplays) throw new PortalError(400, `Купить можно от 1 до ${OWN.maxDisplays} экранов`);
    return { added, displays: store.licenseFor(serverId).license.maxDisplays + added, max: OWN.maxDisplays, unit: OWN.price, price: added * OWN.price };
  }

  /** Что оплачивает клиент: { displays, months, amount, added, until }. added и until — только у экранов, добавленных к подписке. */
  function order(serverId, b) {
    if (b.cloud === false) {
      const { added, price: rubles } = purchase(serverId, b.add);
      return { displays: added, months: 0, amount: rubles * 100, added: null, until: null };
    }
    if (b.add != null) {
      const a = addition(serverId, b.add);
      if (!a) throw new PortalError(409, 'Добавить экраны можно только к действующей подписке. Сначала продлите её');
      return { displays: a.displays, months: a.months, amount: a.price * 100, added: a.added, until: a.until };
    }
    const months = termOf(b.months);
    const { displays } = displaysFor(serverId, b.displays);
    return { displays, months, amount: price(serverId, displays, months) * 100, added: null, until: null };
  }

  /** За что платёж: в счёте, чеке и журнале. */
  const what = (p) => (p.added ? `+${screens(p.added)} (всего ${p.displays}) до ${ruDay(p.add_until ?? p.until)}` : !p.months ? `${screens(p.displays)}, бессрочно` : `${screens(p.displays)}, ${period(p.months)}`);

  /**
   * Экраны добавлены: число экранов растёт, срок прежний. Если пока шли деньги, подписку продлили или она кончилась, доплата
   * не пропадает, а пересчитывается в дни по новой цене.
   */
  function addedTerm(p, c, now) {
    const had = c.paid ? c.displays || p.displays - p.added : 0;
    const displays = c.paid ? Math.min(CLOUD.maxDisplays, had + p.added) : p.displays;
    const left = c.paid ? Math.max(0, daysBetween(now, c.until)) : 0;
    const covered = daysBetween(now < p.add_until ? now : p.created_at.slice(0, 10), p.add_until);
    const value = left * cloudPrice(had, 0) + covered * (cloudPrice(displays, 0) - cloudPrice(displays - p.added, 0));
    return { displays, until: addDays(now, Math.floor(value / cloudPrice(displays, 0))) };
  }

  /** Сколько экранов и до какого дня будет оплачено: оплаченные дни и дни демо не сгорают. */
  function termFor(p) {
    const c = store.cloudOf(p.server_id);
    const now = today();
    if (p.added) return addedTerm(p, c, now);
    if (c.paid && c.displays > p.displays) {
      // Счёт на продление выписан до того, как добавили экраны: они остаются, а оплаченный период пересчитывается по цене.
      const days = daysBetween(c.until, addMonths(c.until, p.months));
      return { displays: c.displays, until: addDays(c.until, Math.floor((days * cloudPrice(p.displays, 0)) / cloudPrice(c.displays, 0))) };
    }
    let from = now;
    if (c.paid) {
      from = c.until;
      if (c.displays && c.displays !== p.displays && from > now) {
        // Счёт выписан до смены числа экранов: остаток пересчитывается по цене, иначе лишние экраны достались бы даром.
        from = addDays(now, Math.floor((daysBetween(now, from) * cloudPrice(c.displays, 0)) / cloudPrice(p.displays, 0)));
      }
    } else {
      const demo = store.demos?.bonus(p.server_id)?.until?.slice(0, 10);
      if (demo > now) from = demo;
    }
    return { displays: p.displays, until: addMonths(from, p.months) };
  }

  /** Название товара в счёте и чеке. */
  const title = (p) => `${p.months ? 'Подписка на облачный сервер TVEasy' : 'Лицензия TVEasy для своего сервера'}: ${what(p)}`;

  /** Свой сервер: оплаченные экраны добавляет ключ. Если сервер за это время стал облачным, ключ ждёт своего сервера. */
  function addKey(p) {
    db.prepare("INSERT INTO servers (server_id, last_seen) VALUES (?, datetime('now')) ON CONFLICT(server_id) DO NOTHING").run(p.server_id);
    const { code } = store.issueKey({
      customerId: store.serverOwner(p.server_id)?.id, displays: p.displays, basis: p.number ? `Счёт № ${p.number}, ${p.buyer}` : `Оплата картой или СБП, ${p.email}${test ? ' (тестовый платёж)' : ''}`,
      serverId: store.cloudOf(p.server_id).cloud ? null : p.server_id,
    });
    db.prepare("UPDATE payments SET status = 'paid', paid_at = ? WHERE id = ?").run(new Date(clock()).toISOString(), p.id);
    log(`server:${p.server_id}`, 'payment', `${rub(p.amount)}, ${what(p)}: ключ ${code}`);
  }

  /** Деньги пришли: продлевает тариф или добавляет экраны. Повторные уведомления о том же платеже ничего не меняют. */
  function settle(id) {
    db.exec('BEGIN IMMEDIATE');
    try {
      const p = byId(id);
      if (p.status !== 'paid' && p.status !== 'refunded' && !p.months) addKey(p);
      else if (p.status !== 'paid' && p.status !== 'refunded') {
        const { displays, until } = termFor(p);
        // Продавец мог удалить сервер из списка, пока шёл платёж: оплаченный тариф не должен пропасть.
        db.prepare("INSERT INTO servers (server_id, last_seen, cloud) VALUES (?, datetime('now'), 1) ON CONFLICT(server_id) DO NOTHING").run(p.server_id);
        db.prepare('UPDATE servers SET tariff_displays = ?, tariff_gb = ?, tariff_until = ? WHERE server_id = ?').run(displays, cloudGb(displays), until, p.server_id);
        db.prepare("UPDATE payments SET status = 'paid', until = ?, paid_at = ? WHERE id = ?").run(until, new Date(clock()).toISOString(), id);
        store.demos?.markPaid(p.server_id);
        log(`server:${p.server_id}`, 'payment', `${rub(p.amount)}, ${what(p)}: оплачено ${screens(displays)} до ${ruDay(until)}`);
      }
      db.exec('COMMIT');
    } catch (e) {
      db.exec('ROLLBACK');
      throw e;
    }
  }

  /** Состояние платежа от банка — из уведомления или GetState. */
  function apply(p, { Status, Amount }) {
    if (Status === 'CONFIRMED') {
      if (Number(Amount) !== p.amount) {
        app.log.error(`Платёж ${p.id}: банк назвал сумму ${Amount}, ожидалось ${p.amount}. Тариф не изменён`);
        return;
      }
      settle(p.id);
    } else if (REFUNDED.includes(Status)) {
      // Срок сам не сокращается, ключ не отзывается: что делать после возврата, решает продавец.
      if (db.prepare("UPDATE payments SET status = 'refunded' WHERE id = ? AND status = 'paid'").run(p.id).changes) {
        log(`server:${p.server_id}`, 'payment-refund', `возврат по платежу ${rub(p.amount)}. ${p.months ? 'Тариф не изменён' : 'Ключ не отозван'}`);
      }
    } else if (FAILED.includes(Status)) {
      db.prepare("UPDATE payments SET status = 'failed' WHERE id = ? AND status = 'new'").run(p.id);
    }
  }

  async function check(p) {
    if (enabled && p.payment_id && p.status === 'new') apply(p, await bank('GetState', { PaymentId: p.payment_id }));
  }

  const limit = rateLimiter(30, 60_000);
  const limited = (req) => {
    if (!limit(req.ip)) throw new PortalError(429, 'Слишком много запросов. Повторите через минуту');
  };

  // { serverId, displays, add } → цены для карточки «Подписка». add — доплата за столько новых экранов или null.
  // Своему серверу ({ serverId, add, cloud: false }) — own: true и цена экранов в add. enabled — карта и СБП, invoice — счёт для организаций и ИП.
  app.post('/api/pay/offer', async (req) => {
    limited(req);
    const invoice = invoices();
    if (!enabled && !invoice) return { ok: true, enabled, invoice };
    const serverId = normalizeServerId(req.body?.serverId);
    if (!serverId) throw new PortalError(400, 'Неверный номер сервера');
    if (req.body?.cloud === false) return { ok: true, enabled, invoice, test: enabled && test, own: true, add: purchase(serverId, req.body.add ?? 1) };
    const { displays, fixed } = displaysFor(serverId, req.body?.displays);
    return {
      ok: true, enabled, invoice, test: enabled && test, displays, fixed, minDisplays: CLOUD.minDisplays, maxDisplays: CLOUD.maxDisplays, yearDiscount: CLOUD.yearDiscount,
      storageGb: cloudGb(displays) + storageKeys(serverId), month: price(serverId, displays, 1), year: price(serverId, displays, 12),
      add: addition(serverId, req.body?.add ?? 1),
    };
  });

  // { serverId, displays, months: 1 | 12, email, returnUrl } или add вместо displays и months → { url } — страница оплаты банка.
  app.post('/api/pay/start', async (req) => {
    limited(req);
    if (!enabled) throw new PortalError(409, 'Оплата на сайте пока не подключена. Напишите на info@tveasy.ru');
    const b = req.body || {};
    const serverId = normalizeServerId(b.serverId);
    if (!serverId) throw new PortalError(400, 'Неверный номер сервера');
    const email = normalizeEmail(b.email);
    if (!email) throw new PortalError(400, 'Укажите почту для чека');
    if (isExampleEmail(email)) throw new PortalError(400, exampleEmailError(email));
    const { displays, months, amount, added, until } = order(serverId, b);
    const id = crypto.randomBytes(16).toString('hex');
    // На странице после оплаты даём ссылку только на свои облачные серверы.
    const returnUrl = /^https:\/\/[a-z0-9-]+\.tveasy\.ru\/?$/.test(b.returnUrl ?? '') ? b.returnUrl : null;
    const name = months ? `Подписка TVEasy: ${what({ displays, months, added, until })}` : title({ displays, months });
    db.prepare('INSERT INTO payments (id, server_id, displays, months, amount, email, return_url, created_at, added, add_until) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)')
      .run(id, serverId, displays, months, amount, email, returnUrl, new Date(clock()).toISOString(), added, until);
    try {
      const r = await bank('Init', {
        OrderId: id, Amount: amount, Description: name, PayType: 'O',
        NotificationURL: `${base}/api/pay/notify`, SuccessURL: `${base}/pay/${id}`, FailURL: `${base}/pay/${id}`,
        ...(settings.receipt && { Receipt: { Email: email, Taxation: settings.taxation,
          Items: [{ Name: name, Quantity: 1, Price: amount, Amount: amount, Tax: settings.tax, PaymentMethod: 'full_payment', PaymentObject: 'service' }] } }),
      });
      db.prepare('UPDATE payments SET payment_id = ? WHERE id = ?').run(String(r.PaymentId), id);
      return { ok: true, url: r.PaymentURL };
    } catch (e) {
      req.log.error(e, 'счёт в банке не создан');
      db.prepare("UPDATE payments SET status = 'failed' WHERE id = ?").run(id);
      throw new PortalError(424, 'Банк не принял запрос на оплату. Повторите позже или напишите на info@tveasy.ru');
    }
  });

  // { serverId, displays, months, buyer, inn, kpp, email } или add вместо displays и months → { number, url } — счёт в PDF.
  app.post('/api/pay/invoice', async (req) => {
    limited(req);
    if (!invoices()) throw new PortalError(409, 'Счета пока не подключены. Напишите на info@tveasy.ru');
    const b = req.body || {};
    const serverId = normalizeServerId(b.serverId);
    if (!serverId) throw new PortalError(400, 'Неверный номер сервера');
    const buyer = clean(b.buyer, 200);
    const inn = clean(b.inn, 20);
    const kpp = clean(b.kpp, 20);
    const email = normalizeEmail(b.email);
    if (buyer.length < 3) throw new PortalError(400, 'Укажите название организации или ИП');
    if (!validInn(inn)) throw new PortalError(400, 'Проверьте ИНН: 10 цифр у организации, 12 у ИП');
    if (kpp && (inn.length === 12 || !/^\d{4}[\dA-Z]{2}\d{3}$/.test(kpp))) throw new PortalError(400, 'Проверьте КПП: 9 знаков, у ИП его нет');
    if (!email) throw new PortalError(400, 'Укажите почту');
    if (isExampleEmail(email)) throw new PortalError(400, exampleEmailError(email));
    const { displays, months, amount, added, until } = order(serverId, b);
    const open = db.prepare("SELECT * FROM payments WHERE server_id = ? AND number IS NOT NULL AND status = 'new'").all(serverId);
    // Повторный запрос с теми же данными отдаёт тот же счёт.
    let p = open.find((o) => o.displays === displays && o.months === months && o.amount === amount && o.added === added && o.add_until === until && o.buyer === buyer && o.inn === inn && o.kpp === kpp);
    if (!p) {
      if (open.length >= MAX_OPEN_INVOICES) throw new PortalError(429, 'Слишком много неоплаченных счетов. Напишите на info@tveasy.ru');
      const id = crypto.randomBytes(16).toString('hex');
      db.prepare(`INSERT INTO payments (id, server_id, displays, months, amount, email, created_at, buyer, inn, kpp, added, add_until, number)
                  VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, (SELECT coalesce(max(number), 0) + 1 FROM payments))`)
        .run(id, serverId, displays, months, amount, email, new Date(clock()).toISOString(), buyer, inn, kpp, added, until);
      p = byId(id);
      log(`server:${serverId}`, 'invoice', `счёт № ${p.number}, ${buyer}, ${rub(amount)}, ${what(p)}`);
    }
    return { ok: true, number: p.number, amount: p.amount / 100, url: `${base || `${req.protocol}://${req.host}`}/pay/${p.id}/invoice.pdf` };
  });

  app.get('/pay/:id/invoice.pdf', async (req, reply) => {
    limited(req);
    const p = byId(req.params.id);
    if (!p?.number || !invoices()) throw new PortalError(404, 'Счёт не найден');
    const pdf = await invoicePdf({
      seller: seller(), buyer: { name: p.buyer, inn: p.inn, kpp: p.kpp },
      invoice: { number: p.number, date: new Date(p.created_at), title: title(p), added: !!p.added || !p.months, amount: p.amount / 100 },
    });
    return reply.type('application/pdf').header('Cache-Control', 'no-store').header('Content-Disposition', `inline; filename="tveasy-invoice-${p.number}.pdf"`).send(pdf);
  });

  // Уведомление банка. Любой ответ, кроме OK, банк считает ошибкой и присылает уведомление снова.
  app.post('/api/pay/notify', async (req, reply) => {
    const b = req.body || {};
    const token = Buffer.from(String(b.Token ?? ''));
    const expected = Buffer.from(enabled ? sign(b, settings.password) : '');
    if (!enabled || b.TerminalKey !== settings.terminalKey || token.length !== expected.length || !crypto.timingSafeEqual(token, expected)) {
      throw new PortalError(403, 'Подпись не сходится');
    }
    const p = byId(b.OrderId ?? '');
    if (p && (!p.payment_id || p.payment_id === String(b.PaymentId))) apply(p, b);
    else req.log.warn(`Уведомление банка о неизвестном платеже ${b.OrderId}`);
    return reply.type('text/plain').send('OK');
  });

  // Сюда банк возвращает клиента после оплаты.
  app.get('/pay/:id', async (req, reply) => {
    limited(req);
    let p = byId(req.params.id);
    if (!p || p.number) throw new PortalError(404, 'Платёж не найден');
    await check(p).catch((e) => req.log.warn(e.message));
    p = byId(p.id);
    const back = p.return_url ? `<p><a href="${esc(p.return_url)}">Вернуться в админку</a></p>` : '<p class="muted">Вернитесь в админку своего сервера.</p>';
    const [heading, body] = {
      paid: ['Оплата прошла', !p.months ? `<p>Куплено: ${screens(p.displays)}, бессрочно. Сервер добавит их сам в течение нескольких минут, если он подключён к интернету. Код вводить не нужно.</p>` : `<p>${p.added ? `Добавлено: ${screens(p.added)}. ` : ''}Подписка оплачена до ${esc(ruDay(p.until ?? today()))}. ${p.added ? 'Сервер' : 'Экраны'} ${p.added ? 'получит' : 'получат'} обновление в течение нескольких минут.</p>`],
      refunded: ['Платёж возвращён', '<p>Деньги возвращены. Если у вас есть вопросы, напишите на <a href="mailto:info@tveasy.ru">info@tveasy.ru</a>.</p>'],
      failed: ['Оплата не прошла', '<p>Деньги не списаны. Попробуйте ещё раз из раздела «Настройки».</p>'],
      new: ['Проверяем оплату', '<p>Банк ещё не подтвердил платёж. Страница обновится сама. Если вы не платили, просто вернитесь назад.</p>'],
    }[p.status];
    const html = page(heading, `<h1>${heading}</h1>${body}${back}`);
    return reply.type('text/html').header('Cache-Control', 'no-store').header('Referrer-Policy', 'no-referrer')
      .send(p.status === 'new' ? html.replace('</head>', '<meta http-equiv="refresh" content="7"></head>') : html);
  });

  const openInvoice = (id) => {
    const p = byId(id);
    if (!p?.number) throw new PortalError(404, 'Счёт не найден');
    if (p.status !== 'new') throw new PortalError(409, 'Счёт уже оплачен или отменён');
    return p;
  };
  // Деньги по счёту пришли: срок продлевается или добавляются экраны.
  app.post('/api/admin/payments/:id/paid', async (req) => {
    const p = openInvoice(req.params.id);
    settle(p.id);
    return { until: byId(p.id).until, displays: p.months ? store.cloudOf(p.server_id).displays : store.licenseFor(p.server_id).license.maxDisplays };
  });
  app.post('/api/admin/payments/:id/cancel', async (req) => {
    const p = openInvoice(req.params.id);
    db.prepare("UPDATE payments SET status = 'failed' WHERE id = ?").run(p.id);
    log('admin', 'invoice-cancel', `счёт № ${p.number}, ${p.buyer}`);
    return { ok: true };
  });

  app.get('/api/admin/seller', async () => seller());
  // Реквизиты для счетов; все поля пустые — счета выключены.
  app.put('/api/admin/seller', async (req) => {
    const s = Object.fromEntries(SELLER.map((k) => [k, clean(req.body?.[k], 300)]));
    for (const k of ['inn', 'ogrnip', 'bik', 'account', 'corr']) s[k] = s[k].replace(/\s/g, '');
    if (Object.values(s).some(Boolean)) {
      const need = (ok, message) => {
        if (!ok) throw new PortalError(400, message);
      };
      need(s.name && s.address && s.bank, 'Укажите ИП, адрес и банк');
      need(validInn(s.inn), 'Проверьте ИНН: в нём опечатка');
      need(!s.ogrnip || /^(\d{13}|\d{15})$/.test(s.ogrnip), 'ОГРНИП: 15 цифр');
      need(/^\d{9}$/.test(s.bik), 'БИК: 9 цифр');
      need(validAccount(s.corr, s.bik, true), 'Проверьте корреспондентский счёт и БИК: они не подходят друг к другу');
      need(validAccount(s.account, s.bik), 'Проверьте расчётный счёт и БИК: они не подходят друг к другу');
    }
    for (const [k, v] of Object.entries(s)) {
      db.prepare('INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value').run(`seller_${k}`, v);
    }
    log('admin', 'seller', s.account ? `реквизиты для счетов: ${s.name}` : 'счета выключены');
    return { ok: true };
  });

  app.get('/api/admin/payments', async () =>
    db.prepare(`SELECT p.id, p.server_id AS serverId, p.displays, p.months, p.amount, p.email, p.status, p.until, p.created_at AS createdAt, p.paid_at AS paidAt, p.number, p.buyer, p.inn, p.added, p.add_until AS addUntil,
                       s.customer_id AS customerId, cu.name AS customer, cu.number AS customerNumber
                FROM payments p LEFT JOIN servers s ON s.server_id = p.server_id LEFT JOIN customers cu ON cu.id = s.customer_id
                WHERE p.status IN ('paid', 'refunded') OR (p.number IS NOT NULL AND p.status = 'new')
                ORDER BY p.status = 'new' DESC, coalesce(p.paid_at, p.created_at) DESC LIMIT 300`).all());

  async function checkAll() {
    const since = new Date(clock() - CHECK_DAYS * DAY).toISOString();
    for (const p of db.prepare("SELECT * FROM payments WHERE status = 'new' AND payment_id IS NOT NULL AND created_at > ?").all(since)) {
      await check(p).catch((e) => app.log.warn(`Платёж ${p.id} не проверен: ${e.message}`));
    }
  }
  if (enabled) {
    const timer = setInterval(checkAll, CHECK_EVERY);
    timer.unref();
    app.addHook('onClose', async () => clearInterval(timer));
  }
  return { checkAll };
}
