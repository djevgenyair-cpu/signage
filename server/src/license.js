import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { DEFAULT_LICENSE_PORTAL_URL, TRUSTED_LICENSE_KEYS } from './license-keys.js';

/**
 * Лицензия экранов.
 *
 * Без лицензии сервер работает в бесплатном режиме: FREE_DISPLAYS экран и FREE_USERS аккаунт.
 * Лицензия — файл DATA_DIR/license.lic, который выдаёт портал лицензий:
 *
 *   { "license": "<base64url JSON>", "sig": "<base64url подпись Ed25519>" }
 *
 * JSON внутри: { licenseId, customer, account, serverId, maxDisplays, maxUsers, maxStorageGb, storageUntil, demoUntil, codes, issuedAt }
 * (account — e-mail аккаунта клиента на портале, maxStorageGb — место на облачном
 * сервере, storageUntil — до какого дня оплачен его тариф, demoUntil — конец
 * бесплатного демо: см. storage.js).
 * Подпись проверяется открытыми ключами из license-keys.js.
 * Файл действует только на сервере с тем же serverId. Лицензия бессрочная: срока у неё нет.
 *
 * Код активации (TVE-XXXX-XXXX-XXXX-XXXX, у ключей до переименования — SSG-…) сервер отправляет на портал (LICENSE_PORTAL_URL)
 * вместе со своим serverId, портал возвращает новый файл лицензии с суммой всех кодов этого сервера.
 */

export const FREE_DISPLAYS = 1;
export const FREE_USERS = 1;
/** Место на облачном сервере без оплаченного тарифа, ГБ. */
export const FREE_STORAGE_GB = 1;

const b64u = (s) => Buffer.from(s, 'base64url');

/**
 * Приводит введённый код к виду TVE-XXXX-XXXX-XXXX-XXXX или возвращает null.
 * Начало SSG- старых ключей сохраняется; код без начала считается новым, портал найдёт и старый.
 */
export function normalizeCode(input) {
  const raw = String(input ?? '').toUpperCase().replace(/[^0-9A-Z]/g, '');
  const m = /^(TVE|TVZ|SSG)?([0-9A-Z]{16})$/.exec(raw);
  return m && `${m[1] ?? 'TVE'}-${m[2].match(/.{4}/g).join('-')}`;
}

function publicKeys() {
  return TRUSTED_LICENSE_KEYS.map((k) => crypto.createPublicKey({ key: b64u(k.trim()), format: 'der', type: 'spki' }));
}

/**
 * Разбирает и проверяет файл лицензии. Возвращает { ok: true, license } или { ok: false, error }.
 * keys — открытые ключи (KeyObject); по умолчанию встроенные.
 */
export function verifyLicense(text, serverId, keys = publicKeys()) {
  let file;
  try {
    file = typeof text === 'string' ? JSON.parse(text) : text;
  } catch {
    return { ok: false, error: 'Файл лицензии повреждён' };
  }
  if (!file || typeof file.license !== 'string' || typeof file.sig !== 'string') {
    return { ok: false, error: 'Это не файл лицензии' };
  }
  if (!keys.length) return { ok: false, error: 'В этой сборке сервера не задан ключ проверки лицензий' };
  const data = b64u(file.license);
  const sig = b64u(file.sig);
  if (!keys.some((k) => crypto.verify(null, data, k, sig))) {
    return { ok: false, error: 'Подпись лицензии не сходится' };
  }
  let lic;
  try {
    lic = JSON.parse(data.toString('utf8'));
  } catch {
    return { ok: false, error: 'Файл лицензии повреждён' };
  }
  if (lic.serverId !== serverId) {
    return { ok: false, error: `Лицензия выдана для другого сервера (${lic.serverId}), у этого сервера номер ${serverId}` };
  }
  const n = (v) => (Number.isInteger(v) && v >= 0 ? v : 0);
  return {
    ok: true,
    license: {
      licenseId: String(lic.licenseId ?? ''),
      customer: String(lic.customer ?? ''),
      account: String(lic.account ?? ''),
      serverId: lic.serverId,
      maxDisplays: n(lic.maxDisplays),
      maxUsers: n(lic.maxUsers),
      maxStorageGb: n(lic.maxStorageGb),
      storageUntil: lic.storageUntil ? String(lic.storageUntil) : null,
      demoUntil: lic.demoUntil ? String(lic.demoUntil) : null,
      codes: Array.isArray(lic.codes) ? lic.codes.map(String) : [],
      issuedAt: String(lic.issuedAt ?? ''),
    },
  };
}

/**
 * Лицензия этого сервера: чтение файла, лимиты, активация кодом.
 * fetchImpl подменяется в тестах.
 */
export function createLicense({ dataDir, serverId, cloud = false, log = console, fetchImpl = globalThis.fetch, keys }) {
  const file = path.join(dataDir, 'license.lic');
  const portalUrl = () => String(process.env.LICENSE_PORTAL_URL ?? DEFAULT_LICENSE_PORTAL_URL).replace(/\/+$/, '');
  let current = null; // проверенная лицензия или null
  let problem = null; // почему файл лицензии не принят

  const check = (text) => (keys ? verifyLicense(text, serverId, keys) : verifyLicense(text, serverId));

  function load() {
    current = null;
    problem = null;
    if (!fs.existsSync(file)) return;
    const r = check(fs.readFileSync(file, 'utf8'));
    if (r.ok) current = r.license;
    else {
      problem = r.error;
      log.warn?.(`Файл лицензии ${file} не принят: ${r.error}. Сервер работает в бесплатном режиме`);
    }
  }
  load();

  /** Проверяет и сохраняет файл лицензии. Бросает Error с понятным текстом. */
  function install(text) {
    const r = check(text);
    if (!r.ok) throw new Error(r.error);
    if (current && r.license.maxDisplays < current.maxDisplays) {
      // Портал всегда отдаёт сумму всех кодов, поэтому уменьшение означает перенос кодов на другой сервер.
      log.info?.(`Лицензия уменьшена: экранов ${current.maxDisplays} → ${r.license.maxDisplays}`);
    }
    const tmp = `${file}.tmp`;
    fs.writeFileSync(tmp, typeof text === 'string' ? text : JSON.stringify(text));
    fs.renameSync(tmp, file);
    current = r.license;
    problem = null;
    return current;
  }

  async function post(p, body) {
    let res;
    try {
      res = await fetchImpl(`${portalUrl()}${p}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
        signal: AbortSignal.timeout(15_000),
      });
    } catch (e) {
      throw new Error(`Нет связи с порталом лицензий (${e.cause?.code || e.message})`);
    }
    let data = null;
    try {
      data = await res.json();
    } catch {
      /* ответ не JSON */
    }
    if (!res.ok) {
      const err = new Error(data?.error || `Портал лицензий ответил ошибкой ${res.status}`);
      err.status = res.status;
      if (data?.transfer) err.transfer = data.transfer;
      if (data?.needCode) err.needCode = true;
      throw err;
    }
    if (!data?.licenseFile && !data?.ok) throw new Error('Портал лицензий вернул пустой ответ');
    return data;
  }

  // Состояние аккаунта лицензий в памяти: { email, ok, needCode, error, servers, at }. Пароль на диск не пишется:
  // только пока почта ждёт подтверждения, он держится в памяти (30 минут), чтобы для подтверждения хватило кода.
  let account = null;
  let pending = null; // { email, password, until }
  let lastCheck = null; // последняя сверка лицензии с порталом
  let payment = null; // клиент ушёл платить: { until: срок до оплаты, deadline, timer }
  const donePaying = () => {
    clearInterval(payment?.timer);
    payment = null;
  };

  return {
    get maxDisplays() {
      return Math.max(FREE_DISPLAYS, current?.maxDisplays ?? 0);
    },
    get maxUsers() {
      return Math.max(FREE_USERS, current?.maxUsers ?? 0);
    },
    /** Облачный сервер (TVEASY_CLOUD=on). Портал узнаёт об этом из запросов: ключи на место действуют только в облаке. */
    cloud,
    get maxStorageGb() {
      return Math.max(FREE_STORAGE_GB, current?.maxStorageGb ?? 0);
    },
    get storageUntil() {
      return current?.storageUntil ?? null;
    },
    /** До какого времени действует бесплатное демо облачного сервера (ISO) или null. */
    get demoUntil() {
      return current?.demoUntil ?? null;
    },
    get license() {
      return current;
    },
    get problem() {
      return problem;
    },
    get portalUrl() {
      return portalUrl();
    },
    install,

    /**
     * Активация кода через портал. Возвращает новую лицензию или бросает Error.
     * Если код активирован на другом сервере, у ошибки есть .transfer ({ fromServer, codes, displays }):
     * повтор с transfer: true переносит на этот сервер все лицензии старого.
     */
    async activate(input, { transfer = false } = {}) {
      const code = normalizeCode(input);
      if (!code) throw new Error('Код должен быть вида TVE-XXXX-XXXX-XXXX-XXXX');
      if (!portalUrl()) throw new Error('Адрес портала лицензий не задан (LICENSE_PORTAL_URL). Активируйте код без интернета');
      const data = await post('/api/activate', { code, serverId, cloud, ...(transfer ? { transfer: true } : {}) });
      return install(data.licenseFile);
    },

    /**
     * Вход по e-mail и паролю аккаунта клиента на портале. Портал привязывает к серверу все новые ключи
     * аккаунта, а с fromServer переносит сюда лицензии того сервера. Пароль нигде не сохраняется.
     * Возвращает { servers } — другие серверы аккаунта, с которых можно перенести лицензии.
     */
    async login(email, password, { fromServer, emailCode } = {}) {
      if (!portalUrl()) throw new Error('Адрес портала лицензий не задан (LICENSE_PORTAL_URL)');
      if (!String(email ?? '').trim() || !password) throw new Error('Введите e-mail и пароль');
      const e = String(email).trim().toLowerCase();
      const at = new Date().toISOString();
      try {
        const data = await post('/api/account/attach', {
          email: e, password: String(password), serverId, cloud, ...(fromServer ? { fromServer } : {}), ...(emailCode ? { emailCode: String(emailCode).trim() } : {}),
        });
        install(data.licenseFile);
        pending = null;
        const servers = Array.isArray(data.servers) ? data.servers : [];
        account = { email: e, ok: true, needCode: false, error: null, servers, at };
        return { servers, created: !!data.created };
      } catch (err) {
        if (err.needCode) {
          pending = { email: e, password: String(password), until: Date.now() + 30 * 60_000 };
          account = { email: e, ok: false, needCode: true, error: err.message, servers: [], at };
        } else if (!fromServer && !emailCode) {
          account = { email: e, ok: false, needCode: false, error: err.message, servers: [], at };
        }
        throw err;
      }
    },

    /** Подтверждение почты кодом из письма (пароль — тот, с которым код запрошен). */
    async confirmEmail(code) {
      if (!pending || pending.until < Date.now()) {
        pending = null;
        throw new Error('Код устарел. Нажмите «Отправить код ещё раз»');
      }
      return this.login(pending.email, pending.password, { emailCode: code });
    },

    /** Повторная отправка кода (тем же паролем). */
    async resendCode() {
      if (!pending) throw new Error('Войдите в админку заново, чтобы получить код');
      return this.login(pending.email, pending.password).catch((e) => {
        if (!e.needCode) throw e;
      });
    },

    /** Смена пароля аккаунта на портале вместе с паролем админки. */
    async changePassword(email, oldPassword, newPassword) {
      if (!portalUrl()) return false;
      await post('/api/account/password', { email: String(email).trim().toLowerCase(), oldPassword: String(oldPassword), newPassword: String(newPassword) });
      return true;
    },

    /** Последний результат входа в аккаунт лицензий (без пароля) или null. */
    get account() {
      return account;
    },

    /**
     * Обновление лицензии с портала (раз в час): так до сервера доходят перенос ключей на другой
     * сервер и отзыв. Без адреса портала ничего не делает, без лицензии — только на своём сервере
     * клиента: облачный забирает и первую, чтобы демо действовало до первого входа. Ошибки связи не меняют файл.
     */
    async refresh() {
      if ((!current && !cloud) || !portalUrl()) return false;
      const before = this.maxDisplays;
      try {
        const data = await post('/api/license', { serverId, cloud });
        install(data.licenseFile);
      } catch (e) {
        // Портал недоступен или ответил ошибкой: действует последний файл, экраны работают дальше.
        lastCheck = { at: new Date().toISOString(), ok: false, error: e.message, okAt: lastCheck?.okAt ?? null };
        throw e;
      }
      const at = new Date().toISOString();
      lastCheck = { at, ok: true, error: null, okAt: at };
      if (current.maxDisplays !== before) log.info?.(`Лицензия обновлена с портала: экранов ${before} → ${current.maxDisplays}`);
      return true;
    },

    /** Цена продления облачной подписки: { enabled, displays, fixed, month, year, … }. */
    async payOffer(displays) {
      if (!cloud || !portalUrl()) return { enabled: false };
      return post('/api/pay/offer', { serverId, displays });
    },

    /**
     * Счёт на продление: { url } — страница оплаты банка. Дальше сервер раз в минуту, а при открытии админки сразу
     * сверяется с порталом, пока не увидит новый срок, но не дольше двух часов.
     */
    async payStart({ displays, months, email, returnUrl }) {
      if (!cloud || !portalUrl()) throw new Error('Продлить подписку можно только на облачном сервере');
      const { url } = await post('/api/pay/start', { serverId, displays, months, email, returnUrl });
      if (!/^https:\/\//.test(url ?? '')) throw new Error('Портал не вернул страницу оплаты');
      donePaying();
      payment = { until: current?.storageUntil ?? null, deadline: Date.now() + 2 * 3600_000, timer: setInterval(() => this.checkPayment(), 60_000) };
      payment.timer.unref();
      return { url };
    },

    /** Счёт для организации или ИП: { number, amount, url } — ссылка на PDF. */
    async payInvoice({ displays, months, email, buyer, inn, kpp }) {
      if (!cloud || !portalUrl()) throw new Error('Счёт можно получить только на облачном сервере');
      const { number, amount, url } = await post('/api/pay/invoice', { serverId, displays, months, email, buyer, inn, kpp });
      if (!/^https?:\/\//.test(url ?? '')) throw new Error('Портал не вернул счёт');
      return { number, amount, url };
    },

    /** Проверяет, дошла ли начатая оплата. Без неё ничего не делает. */
    async checkPayment() {
      if (!payment) return;
      if (Date.now() > payment.deadline) return donePaying();
      if (Date.now() - Date.parse(lastCheck?.at ?? 0) < 5000) return;
      await this.refresh().catch(() => {});
      if (payment && (current?.storageUntil ?? null) !== payment.until) donePaying();
    },

    /** Последняя сверка с порталом: { at, ok, error, okAt } или null, если её ещё не было. */
    get check() {
      return lastCheck;
    },

    /**
     * Код с экрана плеера из другой сети: портал передаст плееру адрес этого сервера и ticket.
     * У ошибки есть .rejected, если портал точно не принял код (а не просто пропала связь).
     */
    async claimPlayer({ code, url, ticket }) {
      if (!portalUrl()) throw Object.assign(new Error('Связь с порталом отключена (LICENSE_PORTAL_URL)'), { rejected: true });
      try {
        await post('/api/pair/claim', { code, url, serverId, ticket });
      } catch (e) {
        e.rejected = e.status >= 400 && e.status < 500;
        if (e.message === 'Not Found') e.message = 'Портал ещё не умеет подключать экраны по коду: его нужно обновить';
        throw e;
      }
    },

    /** Ссылка для активации с другого устройства, когда у сервера нет интернета. */
    offlineUrl(input) {
      const code = normalizeCode(input);
      const base = portalUrl();
      if (!code || !base) return null;
      return `${base}/activate?code=${encodeURIComponent(code)}&server=${encodeURIComponent(serverId)}`;
    },
  };
}
