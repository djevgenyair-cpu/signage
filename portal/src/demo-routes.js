import crypto from 'node:crypto';
import { LEGAL_TITLES, legalText, legalVersion } from './legal.js';
import { exampleEmailError, isExampleEmail } from './email.js';
import { rateLimiter } from './net.js';
import { DEMO_DAYS, DEMO_DISPLAYS, DEMO_GB, KEEP_DAYS, SHOW_DAYS, TRASH_DAYS, openDemos } from './demos.js';
import { normalizeServerUrl } from './pairing.js';
import { hashPassword, normalizeEmail, normalizeServerId, verifyPassword } from './store.js';

/**
 * Регистрация демо с сайта (/demo), документы (/legal/…), обмен с помощником (/api/helper/sync) и раздел «Облако».
 *
 * Регистрация закрыта, пока продавец не включит её сам, а включить её нельзя без почты, данных оператора и
 * отметки, что тексты проверил юрист. Демо из раздела «Облако» продавец может создавать и при закрытой регистрации.
 */
const CODE_TTL_MIN = 30;
const CODE_TRIES = 5;
const REQUEST_TTL_HOURS = 24;
/** Писем с кодом в сутки на все заявки: чтобы портал не использовали для рассылки. */
const MAX_CODES_PER_DAY = 200;
const PASSWORD_MIN = 8;

const sha = (s) => crypto.createHash('sha256').update(String(s)).digest('hex');
const same = (a, b) => a.length === b.length && crypto.timingSafeEqual(Buffer.from(a), Buffer.from(b));
const clean = (v, max) => String(v ?? '').replace(/[\u0000-\u001f\u007f]/g, ' ').trim().slice(0, max);

export function registerDemo(app, store, { page, esc, secret, clock, publicUrl, notify, mailReady }) {
  const { db, log, PortalError } = store;
  const passwordLink = (customerId) => {
    const token = publicUrl && store.inviteForMail(customerId);
    return token ? `${publicUrl.replace(/\/+$/, '')}/invite/${token}` : null;
  };
  const demos = openDemos({ db, log, PortalError, secret, notify, clock, passwordLink });
  store.demos = demos;
  db.exec(`
    CREATE TABLE IF NOT EXISTS demo_requests (
      token_hash TEXT PRIMARY KEY,
      email      TEXT NOT NULL,
      company    TEXT NOT NULL,
      pass_hash  TEXT NOT NULL,
      mismatch   INTEGER NOT NULL,            -- аккаунт с этой почтой есть, но пароль другой: скажем об этом после кода
      code_hash  TEXT NOT NULL,
      tries      INTEGER NOT NULL DEFAULT 0,
      sends      INTEGER NOT NULL DEFAULT 1,
      sent_at    INTEGER NOT NULL,
      created_at INTEGER NOT NULL,
      consent    TEXT NOT NULL,
      demo_id    TEXT
    );
  `);
  const { get, set } = demos;
  const bad = (m) => new PortalError(400, m);

  // ---------- Доступность регистрации ----------
  const operator = () => ({ name: get('op_name'), inn: get('op_inn'), address: get('op_address'), email: get('op_email') });
  const operatorHtml = () => Object.fromEntries(Object.entries(operator()).map(([k, v]) => [k, esc(v)]));
  /** Почему регистрацию нельзя включить; пустой список — можно. */
  const blockers = () => [
    !mailReady && 'почта портала не настроена (SMTP_URL)',
    !/^https:\/\//.test(publicUrl) && 'не задан адрес портала с https:// (PORTAL_URL)',
    Object.values(operator()).some((v) => !v) && 'не заполнены данные оператора',
    get('legal_ok') !== '1' && 'нет отметки, что тексты проверил юрист',
    !get('helper_hash') && 'не подключён помощник',
  ].filter(Boolean);
  const enabled = () => get('signup') === '1' && !blockers().length;
  const codesToday = () => db.prepare('SELECT coalesce(sum(sends), 0) AS n FROM demo_requests WHERE created_at > ?').get(clock() - 86_400_000).n;
  const open = () => enabled() && demos.running() < demos.maxDemos() && codesToday() < MAX_CODES_PER_DAY;

  // Сайт показывает кнопку «Попробовать», только когда регистрация открыта.
  app.get('/api/demo/status', async (req, reply) => reply.header('Access-Control-Allow-Origin', '*').header('Cache-Control', 'no-store').send({ open: open() }));

  // ---------- Страницы регистрации ----------
  const html = (reply, title, body, { status = 200, head = '', wide = false } = {}) =>
    reply.code(status).type('text/html').header('Cache-Control', 'no-store').header('Referrer-Policy', 'no-referrer').header('X-Frame-Options', 'DENY')
      .send(page(title, body).replace('</head>', () => `${head}</head>`).replace('card narrow', wide ? 'card doc' : 'card narrow'));
  const closed = (reply) => html(reply, 'Демо TVEasy', `<h1>Регистрация сейчас закрыта</h1>
    <p class="muted">Напишите на <a href="mailto:info@tveasy.ru">info@tveasy.ru</a>, и мы сообщим, когда можно подключиться.</p>`, { status: 403 });
  const form = (reply, b = {}, error = '') => html(reply, 'Демо TVEasy', `
    <h1>${DEMO_DAYS} дней бесплатно</h1>
    <p class="muted">Свой облачный сервер TVEasy: ${DEMO_GB} ГБ для картинок и видео, ${DEMO_DISPLAYS} экрана. Карта не нужна.</p>
    <form method="post" action="/demo" class="grid">
      <label>Название компании<input name="company" value="${esc(b.company)}" maxlength="80" autocomplete="organization" required></label>
      <label>Почта<input name="email" type="email" value="${esc(b.email)}" maxlength="200" autocomplete="email" required></label>
      <label>Пароль, не короче ${PASSWORD_MIN} символов<input name="password" type="password" minlength="${PASSWORD_MIN}" maxlength="128" autocomplete="new-password" required></label>
      <label class="trap" aria-hidden="true">Не заполняйте это поле<input name="website" tabindex="-1" autocomplete="off"></label>
      <input type="hidden" name="at" value="${stamp()}">
      <label class="check"><input type="checkbox" name="consent" value="1" required><span>Даю <a href="/legal/consent" target="_blank">согласие на обработку персональных данных</a></span></label>
      <label class="check"><input type="checkbox" name="terms" value="1" required><span>Принимаю <a href="/legal/terms" target="_blank">условия демо</a></span></label>
      ${error ? `<p class="error">${esc(error)}</p>` : ''}
      <button>Получить код на почту</button>
      <p class="muted small"><a href="/legal/privacy" target="_blank">Политика обработки персональных данных</a></p>
    </form>`, { status: error ? 400 : 200 });
  // Подписанное время открытия формы: программа, которая шлёт её сразу или без открытия страницы, не пройдёт.
  const sign = (t) => crypto.createHmac('sha256', secret).update(`form:${t}`).digest('hex').slice(0, 32);
  const stamp = () => `${clock()}.${sign(clock())}`;
  const stampOk = (v) => {
    const [t, s] = String(v ?? '').split('.');
    const age = clock() - Number(t);
    return !!s && same(s, sign(t)) && age >= 2000 && age < 6 * 3600_000;
  };

  const newCode = () => String(crypto.randomInt(0, 1_000_000)).padStart(6, '0');
  const mailCode = (email, code) => notify(email, `Код подтверждения: ${code}`, `Код для регистрации демо TVEasy: ${code}\n\n` +
    `Он действует ${CODE_TTL_MIN} минут. Если вы не регистрировались, просто удалите это письмо.`);

  app.get('/demo', async (req, reply) => (open() ? form(reply) : closed(reply)));

  const formLimit = rateLimiter(10, 3600_000);
  const sending = new Set(); // почта → письмо отправляется
  app.post('/demo', async (req, reply) => {
    if (!open()) return closed(reply);
    const b = req.body || {};
    if (b.website || !stampOk(b.at)) return form(reply, b, 'Не получилось отправить форму. Попробуйте ещё раз');
    const email = normalizeEmail(b.email);
    const company = clean(b.company, 80);
    if (company.length < 2) return form(reply, b, 'Укажите название компании');
    if (!email) return form(reply, b, 'Проверьте адрес почты');
    if (isExampleEmail(email)) return form(reply, b, exampleEmailError(email));
    if (String(b.password ?? '').length < PASSWORD_MIN || String(b.password).length > 128) return form(reply, b, `Пароль должен быть от ${PASSWORD_MIN} до 128 символов`);
    if (b.consent !== '1' || b.terms !== '1') return form(reply, b, 'Нужно согласие и принятие условий');
    if (!formLimit(req.ip)) return form(reply, b, 'Слишком много попыток. Повторите через час');
    const now = clock();
    db.prepare('DELETE FROM demo_requests WHERE created_at < ?').run(now - REQUEST_TTL_HOURS * 3600_000);
    const mine = db.prepare('SELECT count(*) AS n, max(sent_at) AS last FROM demo_requests WHERE email = ?').get(email);
    if (sending.has(email) || (mine.last && now - mine.last < 60_000)) return form(reply, b, 'Код уже отправлен. Новый можно запросить через минуту');
    if (mine.n >= 5) return form(reply, b, 'Слишком много попыток с этой почтой. Повторите завтра');

    const c = db.prepare('SELECT pass_hash, email_verified FROM customers WHERE email = ?').get(email);
    const mismatch = c?.email_verified && c.pass_hash && !verifyPassword(b.password, c.pass_hash) ? 1 : 0;
    const token = crypto.randomBytes(24).toString('base64url');
    const code = newCode();
    sending.add(email);
    try {
      await mailCode(email, code);
    } catch (e) {
      req.log.error(e, 'письмо с кодом не отправлено');
      return form(reply, b, 'Не удалось отправить письмо. Проверьте адрес или повторите позже');
    } finally {
      sending.delete(email);
    }
    db.prepare('INSERT INTO demo_requests (token_hash, email, company, pass_hash, mismatch, code_hash, sent_at, created_at, consent) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)')
      .run(sha(token), email, company, hashPassword(b.password), mismatch, sha(`${token}:${code}`), now, now,
        JSON.stringify({ at: new Date(now).toISOString(), ip: req.ip ?? null, version: legalVersion(operatorHtml()) }));
    return reply.redirect(`/demo/${token}`, 303);
  });

  const requestOf = (token) => db.prepare('SELECT * FROM demo_requests WHERE token_hash = ? AND created_at > ?').get(sha(token), clock() - REQUEST_TTL_HOURS * 3600_000);
  const stale = (reply) => html(reply, 'Демо TVEasy', '<h1>Ссылка устарела</h1><p><a href="/demo">Начать заново</a></p>', { status: 410 });
  const codeForm = (reply, token, r, error = '') => html(reply, 'Код из письма', `
    <h1>Код из письма</h1>
    <p class="muted">Мы отправили код на <b>${esc(r.email)}</b>. Если письма нет, проверьте папку «Спам».</p>
    <form method="post" action="/demo/${esc(token)}" class="grid">
      <label>Код<input name="code" inputmode="numeric" autocomplete="one-time-code" maxlength="10" autofocus required></label>
      ${error ? `<p class="error">${esc(error)}</p>` : ''}
      <button>Создать сервер</button>
    </form>
    <form method="post" action="/demo/${esc(token)}/resend" style="margin-top:12px"><button class="secondary">Отправить код ещё раз</button></form>`, { status: error ? 400 : 200 });

  app.get('/demo/:token', async (req, reply) => {
    const r = requestOf(req.params.token);
    if (!r) return stale(reply);
    if (!r.demo_id) return codeForm(reply, req.params.token, r);
    const d = db.prepare('SELECT * FROM demos WHERE id = ?').get(r.demo_id);
    if (d?.server_id && d.url) {
      return html(reply, 'Сервер готов', `<h1>Сервер готов</h1>
        <p>Адрес: <a href="${esc(d.url)}">${esc(d.url)}</a></p>
        <p class="muted">Войдите с почтой ${esc(d.login)} и паролем, который вы только что задали. Адрес мы отправили и письмом.</p>
        <p><a class="button" href="${esc(d.url)}">Открыть сервер</a></p>`);
    }
    return html(reply, 'Создаём сервер', `<h1>Создаём сервер</h1>
      <p class="muted">${clock() - r.sent_at > 10 * 60_000 ? 'Это занимает больше времени, чем обычно. Страницу можно закрыть: когда сервер заработает, мы пришлём письмо с адресом.'
        : 'Обычно это занимает минуту или две. Страница обновится сама.'}</p>`, { head: '<meta http-equiv="refresh" content="5">' });
  });

  const codeLimit = rateLimiter(30, 600_000);
  app.post('/demo/:token/resend', async (req, reply) => {
    const { token } = req.params;
    const r = requestOf(token);
    if (!r || !enabled()) return stale(reply);
    if (r.demo_id) return reply.redirect(`/demo/${token}`, 303);
    if (!codeLimit(req.ip) || r.sends >= 5 || clock() - r.sent_at < 60_000 || codesToday() >= MAX_CODES_PER_DAY) return codeForm(reply, token, r, 'Новый код можно запросить через минуту, не больше пяти раз');
    const code = newCode();
    db.prepare('UPDATE demo_requests SET code_hash = ?, tries = 0, sends = sends + 1, sent_at = ? WHERE token_hash = ?').run(sha(`${token}:${code}`), clock(), r.token_hash);
    try {
      await mailCode(r.email, code);
    } catch (e) {
      req.log.error(e, 'письмо с кодом не отправлено');
      return codeForm(reply, token, r, 'Не удалось отправить письмо. Повторите через минуту');
    }
    return reply.redirect(`/demo/${token}`, 303);
  });

  app.post('/demo/:token', async (req, reply) => {
    const { token } = req.params;
    const r = requestOf(token);
    if (!r) return stale(reply);
    if (r.demo_id) return reply.redirect(`/demo/${token}`, 303);
    if (!codeLimit(req.ip)) return codeForm(reply, token, r, 'Слишком много попыток. Повторите через 10 минут');
    if (clock() - r.sent_at > CODE_TTL_MIN * 60_000) return codeForm(reply, token, r, 'Код устарел. Запросите новый');
    if (r.tries >= CODE_TRIES) return codeForm(reply, token, r, 'Слишком много неверных кодов. Запросите новый');
    if (!same(sha(`${token}:${String(req.body?.code ?? '').replace(/\D/g, '')}`), r.code_hash)) {
      db.prepare('UPDATE demo_requests SET tries = tries + 1 WHERE token_hash = ?').run(r.token_hash);
      return codeForm(reply, token, r, 'Неверный код');
    }
    // Почта подтверждена, поэтому теперь можно сказать, что с ней уже есть аккаунт или демо.
    const refuse = (text) => html(reply, 'Демо TVEasy', `<h1>Демо не создано</h1><p>${text}</p>`, { status: 409 });
    if (demos.hadDemo(r.email)) return refuse('На эту почту демо уже выдавалось. Чтобы подключить тариф, напишите на <a href="mailto:info@tveasy.ru">info@tveasy.ru</a>.');
    if (r.mismatch) return refuse('На эту почту уже есть аккаунт TVEasy с другим паролем. <a href="/demo">Начните заново</a> и введите пароль этого аккаунта. Если вы его забыли, напишите на <a href="mailto:info@tveasy.ru">info@tveasy.ru</a>.');
    if (!open()) return closed(reply);
    db.exec('BEGIN');
    try {
      const customerId = customerFor(r.email, r.company, r.pass_hash);
      const d = demos.create({ customerId, company: r.company, email: r.email, passHash: r.pass_hash, source: 'site', consent: JSON.parse(r.consent) });
      // Заявка нужна только странице ожидания: хеш пароля в ней больше не хранится.
      db.prepare("UPDATE demo_requests SET demo_id = ?, pass_hash = '' WHERE token_hash = ?").run(d.id, r.token_hash);
      db.exec('COMMIT');
    } catch (e) {
      db.exec('ROLLBACK');
      throw e;
    }
    return reply.redirect(`/demo/${token}`, 303);
  });

  const nameFor = (company, email) => (db.prepare('SELECT 1 FROM customers WHERE lower(name) = lower(?)').get(company) ? `${company} (${email})` : company);
  /** Клиент с подтверждённой почтой: свой, заведённый продавцом или новый. */
  function customerFor(email, company, passHash) {
    const c = db.prepare('SELECT * FROM customers WHERE email = ?').get(email);
    const id = c?.id ?? Number(db.prepare('INSERT INTO customers (name, email) VALUES (?, ?)').run(nameFor(company, email), email).lastInsertRowid);
    if (!c?.email_verified || !c.pass_hash) {
      db.prepare('UPDATE customers SET pass_hash = ?, email_verified = 1, verify_hash = NULL, verify_pass = NULL, verify_expires = NULL, verify_sent = NULL, verify_tries = 0 WHERE id = ?').run(passHash, id);
      log(`account:${email}`, 'verify', 'почта подтверждена кодом');
    }
    return id;
  }

  // ---------- Документы ----------
  app.get('/legal/:kind', async (req, reply) => {
    const { kind } = req.params;
    if (!Object.hasOwn(LEGAL_TITLES, kind) || !get('op_name')) return html(reply, 'Не найдено', '<h1>Страница не найдена</h1>', { status: 404 });
    const draft = get('legal_ok') === '1' ? '' : '<p class="error">Черновик. Текст ещё не проверен юристом.</p>';
    return html(reply, LEGAL_TITLES[kind], `${draft}<h1>${LEGAL_TITLES[kind]}</h1>${legalText(kind, operatorHtml())}`, { wide: true });
  });

  // ---------- Помощник ----------
  // Помощник сам приходит за списком; портал к нему и к Docker не подключается. Отсутствие сервера в списке
  // помощник не считает командой удалить.
  const helperFails = rateLimiter(20, 60_000);
  app.post('/api/helper/sync', { logLevel: 'warn' }, async (req, reply) => {
    if (helperFails.blocked(req.ip)) return reply.code(429).send({ error: 'Слишком много попыток' });
    const token = String(req.headers.authorization ?? '').replace(/^Bearer /, '');
    if (!get('helper_hash') || !same(sha(token), get('helper_hash'))) {
      helperFails(req.ip);
      return reply.code(401).send({ error: 'Код помощника не подходит. Возьмите новый на портале, в разделе «Облако»' });
    }
    const helperId = normalizeServerId(req.body?.helperId);
    if (!helperId) throw bad('Неверный номер помощника');
    if (!get('helper_id')) {
      set('helper_id', helperId);
      log('system', 'demo-helper', `подключён помощник ${helperId}`);
    } else if (get('helper_id') !== helperId) {
      throw new PortalError(409, 'К порталу уже подключён другой помощник. Чтобы заменить его, создайте новый код в разделе «Облако»');
    }
    set('helper_seen', clock());
    set('helper_purge', req.body?.canPurge === true ? 1 : 0); // прежние версии помощника стирают только по сроку
    const states = ['starting', 'running', 'stopped', 'trash', 'gone', 'error'];
    for (const r of Array.isArray(req.body?.servers) ? req.body.servers.slice(0, 1000) : []) {
      if (!normalizeServerId(r?.id) || !states.includes(r.state)) continue;
      demos.report({ id: r.id, state: r.state, error: r.error ? clean(r.error, 300) : null, url: r.url ? normalizeServerUrl(r.url) : null, serverId: normalizeServerId(r.serverId) });
    }
    setImmediate(() => demos.tick().catch((e) => app.log.error(e))); // письмо «сервер готов» — сразу
    return { servers: demos.wanted() };
  });

  // ---------- Раздел «Облако» ----------
  app.get('/api/admin/demos', async () => ({
    demos: demos.live().map((d) => {
      const p = demos.plan(d);
      const at = (ms) => (ms ? new Date(ms).toISOString() : null);
      const c = db.prepare('SELECT id, number, name, email FROM customers WHERE id = ?').get(d.customer_id);
      return { id: d.id, name: d.name, url: d.url, source: d.source, customerId: c?.id ?? null, customer: c?.name ?? null, customerNumber: c?.number ?? null, login: c?.email ?? d.login, createdAt: d.created_at, paidAt: d.paid_at, tariff: d.server_id ? store.tariffOf(d.server_id) : null,
        keep: !!d.keep, serverId: d.server_id, state: d.state, error: d.error, phase: p.phase, expiresAt: at(p.expires), stopsAt: at(p.stopsAt), deletesAt: at(p.deletesAt), deletedAt: d.deleted_at, purgeAt: d.purge_at, mail: demos.mailOf(d) };
    }),
    running: demos.running(),
    settings: { signup: get('signup') === '1', legalOk: get('legal_ok') === '1', maxDemos: demos.maxDemos(), reservedNames: get('reserved_names'), operator: operator() },
    open: open(),
    blockers: blockers(),
    mailReady,
    helper: { token: !!get('helper_hash'), id: get('helper_id') || null, seenAt: get('helper_seen') ? new Date(Number(get('helper_seen'))).toISOString() : null, online: clock() - Number(get('helper_seen', '0')) < 3 * 60_000 },
    rules: { days: DEMO_DAYS, gb: DEMO_GB, displays: DEMO_DISPLAYS, showDays: SHOW_DAYS, keepDays: KEEP_DAYS, trashDays: TRASH_DAYS },
  }));

  // { company, email, password? } — демо от продавца: работает и при закрытой регистрации, и в своей сети.
  app.post('/api/admin/demos', async (req) => {
    const company = clean(req.body?.company, 80);
    const email = normalizeEmail(req.body?.email);
    if (company.length < 2) throw bad('Укажите название клиента');
    if (!email) throw bad('Укажите e-mail клиента');
    if (isExampleEmail(email)) throw bad(exampleEmailError(email));
    if (!get('helper_hash')) throw new PortalError(409, 'Сначала подключите помощника');
    const c = db.prepare('SELECT * FROM customers WHERE email = ?').get(email);
    // У подтверждённого аккаунта пароль уже есть: админка сервера и аккаунт должны открываться одним паролем.
    const own = !!(c?.email_verified && c.pass_hash);
    const password = own ? null : String(req.body?.password ?? '') || crypto.randomBytes(9).toString('base64url');
    if (password !== null && password.length < PASSWORD_MIN) throw bad(`Пароль должен быть не короче ${PASSWORD_MIN} символов`);
    const customerId = c?.id ?? Number(db.prepare('INSERT INTO customers (name, email) VALUES (?, ?)').run(nameFor(company, email), email).lastInsertRowid);
    const d = demos.create({ customerId, company, email, passHash: own ? c.pass_hash : hashPassword(password), source: 'admin' });
    return { ...d, login: email, password };
  });

  const act = (path, method, fn) => app.route({ method, url: `/api/admin/demos/:id${path}`, handler: async (req) => (fn(req.params.id, req.body || {}), { ok: true }) });
  act('/extend', 'POST', (id, b) => {
    const days = Number(b.days);
    if (!Number.isInteger(days) || days < 1 || days > 365) throw bad('На сколько дней продлить: от 1 до 365');
    demos.extend(id, days);
  });
  act('/stop', 'POST', (id) => demos.stop(id));
  act('/start', 'POST', (id) => demos.start(id));
  act('/keep', 'POST', (id, b) => demos.keep(id, b.keep === true));
  act('/restore', 'POST', (id) => demos.restore(id));
  act('/purge', 'POST', (id, b) => demos.purge(id, b.confirm));
  act('', 'DELETE', (id, b) => demos.remove(id, b.confirm));

  // Новый код отключает прежнего помощника. Показывается один раз: в базе только его отпечаток.
  app.post('/api/admin/demo-helper', async () => {
    const token = `TVH-${crypto.randomBytes(24).toString('hex')}`;
    set('helper_hash', sha(token));
    set('helper_id', '');
    set('helper_seen', '0');
    log('admin', 'demo-helper', 'новый код помощника');
    return { token };
  });

  app.put('/api/admin/demo-settings', async (req) => {
    const b = req.body || {};
    const max = Number(b.maxDemos);
    if (!Number.isInteger(max) || max < 0 || max > 500) throw bad('Предел одновременных демо: от 0 до 500');
    const op = Object.fromEntries(['name', 'inn', 'address', 'email'].map((k) => [k, clean(b.operator?.[k], 300)]));
    if (op.email && !normalizeEmail(op.email)) throw bad('Неверная почта оператора');
    if (op.inn && !/^(\d{10}|\d{12})$/.test(op.inn)) throw bad('ИНН: 10 или 12 цифр');
    const names = String(b.reservedNames ?? '').toLowerCase().split(/[\s,;]+/).filter(Boolean);
    if (names.some((n) => !/^[a-z0-9-]{1,30}$/.test(n))) throw bad('Занятые имена: латинские буквы, цифры и дефис, через запятую');
    db.exec('BEGIN');
    try {
      set('max_demos', max);
      set('reserved_names', names.join(', '));
      for (const [k, v] of Object.entries(op)) set(`op_${k}`, v);
      set('legal_ok', b.legalOk === true ? 1 : 0);
      if (b.signup === true && blockers().length) throw new PortalError(409, `Регистрацию пока не включить: ${blockers().join('; ')}`);
      set('signup', b.signup === true ? 1 : 0);
      db.exec('COMMIT');
    } catch (e) {
      db.exec('ROLLBACK');
      throw e;
    }
    log('admin', 'demo-settings', b.signup === true ? 'регистрация открыта' : 'регистрация закрыта');
    return { ok: true };
  });

  const dropOldRequests = () => db.prepare('DELETE FROM demo_requests WHERE created_at < ?').run(clock() - REQUEST_TTL_HOURS * 3600_000);
  const timer = setInterval(() => {
    dropOldRequests();
    demos.tick().catch((e) => app.log.error(e));
  }, 10 * 60_000);
  timer.unref();
  app.addHook('onClose', async () => clearInterval(timer));
}
