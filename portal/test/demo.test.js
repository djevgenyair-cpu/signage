import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { buildPortal } from '../src/app.js';
import { mailboxOf, slug } from '../src/demos.js';

const DAY = 86_400_000;
const HELPER = 'aaaaaaaaaaaaaaaa';

async function start(t, { mailWorks = true } = {}) {
  let now = Date.now();
  const mail = [];
  const state = { mailWorks };
  const { app, store } = await buildPortal({
    dataDir: fs.mkdtempSync(path.join(os.tmpdir(), 'demo-')), adminLogin: 'owner', adminPassword: 'pw', publicUrl: 'https://portal.example.ru',
    clock: () => now,
    sendCode: async () => {},
    sendMail: async (to, subject, text) => {
      state.attempts = (state.attempts ?? 0) + 1;
      if (state.mailError) throw state.mailError;
      if (!state.mailWorks) return false;
      mail.push({ to, subject, text });
      return true;
    },
  });
  t.after(() => app.close());
  const call = async (method, url, body, headers = {}) => {
    const r = await app.inject({ method, url, payload: body, headers });
    let data = r.body;
    try { data = JSON.parse(r.body); } catch { /* страница */ }
    return { status: r.statusCode, data, headers: r.headers };
  };
  const { data: { token } } = await call('POST', '/api/admin/login', { login: 'owner', password: 'pw' });
  const admin = (method, url, body) => call(method, `/api/admin${url}`, body, { authorization: `Bearer ${token}` });
  const { data: { token: helperToken } } = await admin('POST', '/demo-helper');
  const sync = (servers = [], helperId = HELPER, tok = helperToken) => call('POST', '/api/helper/sync', { helperId, servers }, { authorization: `Bearer ${tok}` });
  const demo = async (name) => (await admin('GET', '/demos')).data.demos.find((d) => d.name === name);
  const want = async (name) => (await sync()).data.servers.find((d) => d.name === name)?.want;
  const post = (url, form) => call('POST', url, new URLSearchParams(form).toString(), { 'content-type': 'application/x-www-form-urlencoded' });
  /** Создаёт демо и «запускает» его от имени помощника. */
  const ready = async (company, email, serverId) => {
    const { data } = await admin('POST', '/demos', { company, email });
    await sync([{ id: data.id, state: 'running', url: `http://10.0.0.5:8201`, serverId }]);
    return data;
  };
  const license = async (serverId) => (await call('POST', '/api/license', { serverId, cloud: true })).data;
  const storage = async (serverId) => JSON.parse(Buffer.from(JSON.parse((await license(serverId)).licenseFile).license, 'base64url'));
  return { app, store, call, admin, sync, helperToken, demo, want, post, ready, license, storage, mail, state, pass: (ms) => (now += ms), tick: () => store.demos.tick(), now: () => now };
}

const openSignup = (p, extra = {}) => p.admin('PUT', '/demo-settings', { signup: true, legalOk: true, maxDemos: 10, operator: { name: 'ИП Тест', inn: '1234567890', address: 'Москва', email: 'op@example.ru' }, ...extra });

test('имена серверов и почтовые ящики', () => {
  assert.equal(slug('ООО «Ромашка»'), 'romashka');
  assert.equal(slug('Кофейня «Щегол & Ко»'), 'kofeynya-schegol-ko');
  assert.equal(slug('12 стульев'), 'stulev');
  assert.equal(slug('日本'), 'client');
  assert.match(slug('Очень длинное название компании'), /^[a-z][a-z0-9-]*[a-z0-9]$/);
  assert.equal(mailboxOf('A.b+x@gmail.com'), mailboxOf('ab@googlemail.com'));
  assert.equal(mailboxOf('a.b@ya.ru'), mailboxOf('a-b@yandex.ru'));
  assert.notEqual(mailboxOf('a@mail.ru'), mailboxOf('b@mail.ru'));
});

test('раздел «Демо» и помощник закрыты без входа', async (t) => {
  const p = await start(t);
  for (const [m, u] of [['GET', '/demos'], ['POST', '/demos'], ['POST', '/demo-helper'], ['PUT', '/demo-settings'], ['DELETE', '/demos/x'], ['POST', '/demos/x/extend']]) {
    assert.equal((await p.call(m, `/api/admin${u}`, m === 'GET' ? undefined : {})).status, 401, u);
  }
  assert.equal((await p.sync([], HELPER, 'TVH-нет')).status, 401);
  assert.equal((await p.sync()).status, 200);
  assert.equal((await p.sync([], 'bbbbbbbbbbbbbbbb')).status, 409, 'второй помощник с тем же кодом');
});

test('демо от продавца: лицензия, сроки, письма, остановка и удаление', async (t) => {
  const p = await start(t);
  const made = await p.admin('POST', '/demos', { company: 'ООО «Ромашка»', email: 'r@example.ru' });
  assert.equal(made.data.name, 'romashka');
  assert.ok(made.data.password.length >= 8);
  const { data: { servers: [w] } } = await p.sync();
  assert.equal(w.want, 'running');
  assert.equal(w.fresh, true);
  assert.match(w.passHash, /^scrypt\$16384\$[0-9a-f]{32}\$[0-9a-f]{64}$/);
  assert.ok(!JSON.stringify(w).includes(made.data.password));

  const srv = '1111111111111111';
  p.pass(DAY); // пока сервер создавался, срок не шёл
  await p.sync([{ id: w.id, state: 'running', url: 'http://10.0.0.5:8201', serverId: srv }]);
  await p.tick();
  assert.equal((await p.sync()).data.servers[0].fresh, false);
  assert.deepEqual(p.mail.map((m) => m.subject), ['Ваш сервер TVEasy готов']);
  let l = await p.storage(srv);
  assert.deepEqual([l.maxDisplays, l.maxStorageGb], [3, 5]);
  assert.ok(l.demoUntil);

  const subjects = async () => { await p.tick(); await p.tick(); return p.mail.splice(0).map((m) => m.subject.replace(/ \d.*/, '')); };
  await subjects();
  p.pass(23 * DAY + 1000);
  assert.deepEqual(await subjects(), ['Демо TVEasy закончится']);
  p.pass(6 * DAY);
  assert.deepEqual(await subjects(), ['Демо TVEasy закончится']);
  p.pass(DAY);
  assert.deepEqual(await subjects(), ['Демо TVEasy закончилось']);
  l = await p.storage(srv);
  assert.deepEqual([l.maxDisplays, l.maxStorageGb], [3, 1], 'показ идёт, новое место закрыто');
  assert.equal(await p.want('romashka'), 'running');
  p.pass(7 * DAY);
  assert.equal(await p.want('romashka'), 'stopped');
  assert.equal((await p.storage(srv)).maxDisplays, 1);
  assert.deepEqual(await subjects(), ['Сервер TVEasy остановлен']);
  p.pass(23 * DAY);
  assert.deepEqual(await subjects(), ['Данные сервера TVEasy будут удалены']);
  p.pass(7 * DAY - 5000);
  await p.tick();
  assert.equal(await p.want('romashka'), 'stopped');
  p.pass(10_000);
  await p.tick();
  assert.equal(await p.want('romashka'), 'deleted');

  // Передумали: из корзины возвращается и сам больше не удаляется.
  await p.admin('POST', `/demos/${w.id}/restore`, {});
  p.pass(100 * DAY);
  await p.tick();
  assert.equal(await p.want('romashka'), 'stopped');
  await p.admin('POST', `/demos/${w.id}/extend`, { days: 10 });
  assert.equal(await p.want('romashka'), 'running');
  assert.equal((await p.storage(srv)).maxStorageGb, 5);

  // Удаление вручную — только с именем сервера; личные данные стираются, когда помощник закончил.
  assert.equal((await p.admin('DELETE', `/demos/${w.id}`, { confirm: 'другое' })).status, 400);
  await p.sync([{ id: w.id, state: 'gone' }]);
  assert.ok(await p.demo('romashka'), '«удалён» без команды не принимается');
  assert.equal((await p.admin('DELETE', `/demos/${w.id}`, { confirm: 'romashka' })).status, 200);
  await p.sync([{ id: w.id, state: 'gone' }]);
  assert.equal(await p.demo('romashka'), undefined);
  assert.equal(p.store.db.prepare('SELECT login, pass_hash FROM demos').get().login, '');
});

test('«Стереть сейчас»: только из корзины, с именем и с новым помощником', async (t) => {
  const p = await start(t);
  const { id } = await p.ready('Ромашка', 'r@example.ru', '3333333333333333');
  const purge = (confirm) => p.admin('POST', `/demos/${id}/purge`, { confirm });
  const wanted = async (canPurge) => (await p.call('POST', '/api/helper/sync', { helperId: HELPER, canPurge, servers: [] }, { authorization: `Bearer ${p.helperToken}` })).data.servers[0];
  await wanted(true);
  assert.match((await purge('romashka')).data.error, /Сначала удалите/);
  await p.admin('DELETE', `/demos/${id}`, { confirm: 'romashka' });
  assert.equal((await purge('другое')).status, 400);
  assert.equal((await wanted(false)).purge, undefined);
  assert.match((await purge('romashka')).data.error, /Обновите/);
  assert.equal((await wanted(true)).purge, undefined, 'без команды продавца данные лежат в корзине');
  assert.equal((await purge('romashka')).status, 200);
  assert.deepEqual([(await wanted(true)).want, (await wanted(true)).purge], ['deleted', true]);
  assert.equal((await p.admin('POST', `/demos/${id}/restore`, {})).status, 409);
  assert.equal((await p.admin('POST', `/demos/${id}/extend`, { days: 5 })).status, 409);
  await p.sync([{ id, state: 'gone' }]);
  assert.equal(await p.demo('romashka'), undefined);
  assert.equal((await p.admin('POST', '/demos', { company: 'Ромашка', email: 'r2@example.ru' })).data.name, 'romashka', 'имя свободно');
});

test('без ушедшего письма данные не удаляются', async (t) => {
  const p = await start(t, { mailWorks: false });
  await p.ready('Ромашка', 'r@example.ru', '2222222222222222');
  p.pass(400 * DAY);
  await p.tick();
  p.pass(400 * DAY);
  await p.tick();
  assert.equal(await p.want('romashka'), 'stopped');
  p.state.mailWorks = true;
  p.pass(3600_000);
  await p.tick();
  assert.equal(await p.want('romashka'), 'stopped', 'письмо ушло только что');
  p.pass(7 * DAY + 1000);
  await p.tick();
  assert.equal(await p.want('romashka'), 'deleted');
});

test('оплаченный сервер, сервер с купленными экранами и ручные клиенты автоматикой не удаляются', async (t) => {
  const p = await start(t);
  const paid = '3333333333333333';
  const keys = '4444444444444444';
  const manual = '5555555555555555';
  await p.ready('Платный', 'paid@example.ru', paid);
  await p.ready('Ключи', 'keys@example.ru', keys);
  await p.license(manual); // клиент, заведённый вручную: облачный сервер без записи в demos
  assert.equal((await p.admin('PUT', `/servers/${paid}/tariff`, { displays: 4, until: new Date(p.now() + 30 * DAY).toISOString().slice(0, 10) })).status, 200);
  const l = await p.storage(paid);
  assert.deepEqual([l.maxStorageGb, l.maxDisplays, l.demoUntil], [8, 4, null]);
  const { data: [k] } = await p.admin('POST', '/codes', { customerName: 'Ключи', displays: 1 });
  p.store.db.prepare("UPDATE codes SET status = 'active', server_id = ? WHERE id = ?").run(keys, k.id); // активирован до оплаты за экраны

  for (let i = 0; i < 20; i++) { p.pass(10 * DAY); await p.tick(); }
  assert.equal(await p.want('platnyy'), 'running');
  assert.equal((await p.demo('platnyy')).phase, 'paid');
  assert.equal(await p.want('klyuchi'), 'stopped');
  assert.deepEqual((await p.sync()).data.servers.map((s) => s.name).sort(), ['klyuchi', 'platnyy']);
  assert.ok(!p.mail.some((m) => /удалены/.test(m.subject)));

  // Оплата остановленного сервера снова его запускает.
  await p.admin('PUT', `/servers/${keys}/tariff`, { displays: 2, until: '2099-01-01' });
  assert.equal(await p.want('klyuchi'), 'running');
});

test('после оплаты льготы демо не действуют, даже если 30 дней ещё не прошли', async (t) => {
  const p = await start(t);
  const id = '8888888888888888';
  const day = (n) => new Date(Date.now() + n * DAY).toISOString().slice(0, 10);
  await p.ready('Ромашка', 'r@example.ru', id);
  const limits = async () => { const l = await p.storage(id); return [l.maxDisplays, l.maxStorageGb, l.storageUntil, l.demoUntil]; };
  const tariff = (displays, until) => p.admin('PUT', `/servers/${id}/tariff`, { displays, until });
  assert.deepEqual((await limits()).slice(0, 2), [3, 5]);

  await tariff(2, day(30));
  assert.deepEqual(await limits(), [2, 5, day(30), null], 'тариф меньше демо');
  await tariff(2, day(-3));
  assert.deepEqual((await limits()).slice(0, 2), [2, 5], 'отсрочка после конца оплаты');
  await tariff(2, day(-4));
  assert.deepEqual(await limits(), [1, 1, day(-4), null], 'тариф закончился');
  await tariff(2, day(30));
  assert.deepEqual((await limits()).slice(0, 2), [2, 5], 'продлили');
});

test('новый пароль по ссылке доходит до облачного сервера', async (t) => {
  const p = await start(t);
  await p.ready('Ромашка', 'r@example.ru', '6666666666666666');
  const before = (await p.sync()).data.servers[0].passHash;
  const { customerId } = await p.demo('romashka');
  const { data: { url } } = await p.admin('POST', `/customers/${customerId}/invite`, {});
  await p.post(new URL(url).pathname, { password: 'novyi-parol', password2: 'novyi-parol' });
  assert.notEqual((await p.sync()).data.servers[0].passHash, before);
  assert.equal((await p.admin('DELETE', `/customers/${customerId}`, {})).status, 409, 'у клиента есть сервер');
});

test('письмо не ушло: причина на портале и в журнале, повтор с паузами и сразу после пробного письма', async (t) => {
  const p = await start(t);
  p.state.mailError = Object.assign(new Error('Invalid login'), { code: 'EAUTH', response: '535 5.7.8 Error: authentication failed' });
  await p.ready('Ромашка', 'r@example.ru', '8888888888888888');
  for (let i = 0; i < 10; i++) await p.tick();
  assert.equal(p.state.attempts, 1, 'неверный пароль не повторяется каждые 10 секунд');
  p.pass(61_000);
  await p.tick();
  await p.tick();
  assert.equal(p.state.attempts, 2);
  assert.match((await p.demo('romashka')).mail.error, /логин или пароль.*535 5\.7\.8/);
  assert.equal((await p.admin('GET', '/log')).data.filter((r) => r.action === 'mail-fail').length, 1, 'одинаковая ошибка пишется один раз');

  let r = await p.admin('POST', '/mail-test', { to: 'owner@example.ru' });
  assert.equal(r.status, 502);
  assert.match(r.data.error, /логин или пароль/);
  assert.match((await p.admin('GET', '/settings')).data.mail.error, /логин или пароль/);
  assert.equal((await p.admin('POST', '/mail-test', { to: 'нет' })).status, 400);
  assert.equal((await p.call('POST', '/api/admin/mail-test', { to: 'owner@example.ru' })).status, 401);

  p.state.mailError = null;
  r = await p.admin('POST', '/mail-test', { to: 'owner@example.ru' });
  assert.equal(r.status, 200);
  await new Promise((ok) => setTimeout(ok, 50));
  assert.deepEqual(p.mail.map((m) => m.subject), ['Пробное письмо TVEasy', 'Ваш сервер TVEasy готов']);
  const { mail } = await p.demo('romashka');
  assert.equal(mail.error, null);
  assert.ok(mail.readyAt);
  assert.equal((await p.admin('GET', '/settings')).data.mail.error, null);
});

test('демо от продавца: в письме ссылка для пароля, прежняя ссылка продавца действует', async (t) => {
  const p = await start(t);
  const { data: { id } } = await p.admin('POST', '/demos', { company: 'Ромашка', email: 'r@example.ru' });
  const { customerId } = await p.demo('romashka');
  const { data: { url } } = await p.admin('POST', `/customers/${customerId}/invite`, {});
  await p.sync([{ id, state: 'running', url: 'http://10.0.0.5:8201', serverId: '9999999999999999' }]);
  await p.tick();
  assert.ok(p.mail[0].text.includes(url));
  assert.ok(!p.mail[0].text.includes('при регистрации'));
  const page = new URL(url).pathname;
  assert.match((await p.call('GET', page)).data, /10\.0\.0\.5:8201/);
  assert.match((await p.post(page, { password: 'novyi-parol', password2: 'novyi-parol' })).data, /Открыть сервер/);

  // Пароль уже задан: второе демо этого клиента открывается им же, ссылка не нужна.
  p.store.db.prepare('UPDATE customers SET email_verified = 1').run();
  await p.ready('Ромашка 2', 'r@example.ru', 'abababababababab');
  await p.tick();
  assert.match(p.mail[1].text, /тот же, что у вашего аккаунта/);
});

test('продление до первого письма не отменяет письмо с адресом', async (t) => {
  const p = await start(t, { mailWorks: false });
  const { id } = await p.ready('Ромашка', 'r@example.ru', 'cdcdcdcdcdcdcdcd');
  await p.tick();
  await p.admin('POST', `/demos/${id}/extend`, { days: 30 });
  p.state.mailWorks = true;
  p.pass(3600_000);
  await p.tick();
  assert.deepEqual(p.mail.map((m) => m.subject), ['Ваш сервер TVEasy готов']);
  await p.admin('POST', `/demos/${id}/extend`, { days: 30 });
  await p.tick();
  assert.equal(p.mail.length, 1);
});

test('регистрация: закрыта по умолчанию и не включается без условий', async (t) => {
  const p = await start(t);
  assert.deepEqual((await p.call('GET', '/api/demo/status')).data, { open: false });
  assert.equal((await p.call('GET', '/demo')).status, 403);
  assert.equal((await p.post('/demo', { email: 'a@b.ru' })).status, 403);
  assert.equal((await p.call('GET', '/legal/consent')).status, 404);
  assert.equal((await openSignup(p, { legalOk: false })).status, 409);
  assert.equal((await openSignup(p, { operator: {} })).status, 409);
  assert.deepEqual((await p.call('GET', '/api/demo/status')).data, { open: false });
  assert.equal((await openSignup(p)).status, 200);
  assert.deepEqual((await p.call('GET', '/api/demo/status')).data, { open: true });
  assert.match((await p.call('GET', '/legal/consent')).data, /ИП Тест/);
});

test('регистрация: форма, код из письма, сервер, одно демо на почту', async (t) => {
  const p = await start(t);
  await openSignup(p);
  const fill = async (over = {}) => {
    const at = /name="at" value="([^"]+)"/.exec((await p.call('GET', '/demo')).data)?.[1];
    p.pass(61_000);
    return p.post('/demo', { company: 'Кафе <b>Уют</b>', email: 'Uyut@Example.ru', password: 'parol-123', website: '', at, consent: '1', terms: '1', ...over });
  };
  assert.equal((await fill({ consent: '' })).status, 400);
  assert.equal((await fill({ website: 'http://spam' })).status, 400);
  assert.equal((await fill({ at: '1.x' })).status, 400);
  assert.equal((await fill({ password: 'корот' })).status, 400);
  assert.equal(p.mail.length, 0);

  let r = await fill();
  assert.equal(r.status, 303);
  const page = r.headers.location;
  const code = /\d{6}/.exec(p.mail.at(-1).text)[0];
  assert.ok(!p.mail.at(-1).text.includes('Уют'), 'чужой текст в письме не рассылаем');
  assert.equal((await p.admin('GET', '/customers')).data.length, 0, 'до подтверждения клиента нет');
  assert.equal((await p.post(page, { code: code === '000000' ? '111111' : '000000' })).status, 400);
  assert.equal((await p.post(page, { code })).status, 303);
  assert.equal((await p.post(page, { code })).status, 303, 'повтор второго сервера не создаёт');
  assert.match((await p.call('GET', page)).data, /Создаём сервер/);
  const { data: { servers } } = await p.sync();
  assert.equal(servers.length, 1);
  assert.equal(servers[0].login, 'uyut@example.ru');
  await p.sync([{ id: servers[0].id, state: 'running', url: 'https://kafe-b-uyut-b.tveasy.ru', serverId: '7777777777777777' }]);
  assert.match((await p.call('GET', page)).data, /Сервер готов/);
  assert.ok(JSON.parse(p.store.db.prepare('SELECT consent FROM demos').get().consent).version);
  // Клиент входит в админку: аккаунт уже подтверждён, код второй раз не нужен.
  assert.equal((await p.call('POST', '/api/account/attach', { email: 'uyut@example.ru', password: 'parol-123', serverId: '7777777777777777', cloud: true })).status, 200);

  // Второе демо на тот же ящик и чужой пароль аккаунта: отказ, но только после кода из письма.
  r = await fill({ password: 'drugoy-parol' });
  assert.equal(r.status, 303);
  r = await p.post(r.headers.location, { code: /\d{6}/.exec(p.mail.at(-1).text)[0] });
  assert.equal(r.status, 409);
  assert.equal((await p.sync()).data.servers.length, 1);

  // Предел одновременных демо закрывает регистрацию.
  await openSignup(p, { maxDemos: 1 });
  assert.deepEqual((await p.call('GET', '/api/demo/status')).data, { open: false });
});

test('код из письма нельзя подобрать', async (t) => {
  const p = await start(t);
  await openSignup(p);
  const at = /name="at" value="([^"]+)"/.exec((await p.call('GET', '/demo')).data)[1];
  p.pass(5000);
  const { headers: { location } } = await p.post('/demo', { company: 'Уют', email: 'a@example.ru', password: 'parol-123', at, consent: '1', terms: '1' });
  const code = /\d{6}/.exec(p.mail.at(-1).text)[0];
  for (let i = 0; i < 5; i++) await p.post(location, { code: String((Number(code) + 1 + i) % 1_000_000).padStart(6, '0') });
  assert.equal((await p.post(location, { code })).status, 400);
  assert.equal((await p.sync()).data.servers.length, 0);
});

test('списки портала: облачный тариф у клиента, срок оплаты и удаление сервера', async (t) => {
  const p = await start(t);
  const id = '7777777777777777';
  const day = (n) => new Date(Date.now() + n * DAY).toISOString().slice(0, 10);
  const { id: demoId } = await p.ready('Ромашка', 'r@example.ru', id);
  const row = async () => (await p.admin('GET', '/customers')).data[0];
  const tariff = (displays, until) => p.admin('PUT', `/servers/${id}/tariff`, { displays, until });
  const remove = () => p.admin('DELETE', `/servers/${id}`);
  assert.deepEqual([(await row()).displays, (await row()).tariffs], [3, []], 'экраны демо');

  await tariff(20, day(30));
  await p.admin('POST', '/codes', { customerName: 'Ромашка', displays: 5 });
  const c = await row();
  assert.deepEqual([c.displays, c.users, c.newDisplays, c.codes], [20, 1, 5, 1]);
  assert.deepEqual(c.tariffs, [{ displays: 20, gb: 40, until: day(30), paid: true, overdue: false, worksUntil: day(33) }]);
  assert.equal((await p.demo('romashka')).tariff.until, day(30));
  assert.equal((await p.admin('GET', '/servers')).data[0].tariff.until, day(30));
  assert.deepEqual((await p.admin('GET', '/summary')).data.cloud, { servers: 1, displays: 20 });

  await tariff(20, day(0));
  assert.equal((await p.demo('romashka')).tariff.overdue, false, 'последний день оплачен');
  await tariff(20, day(-1));
  assert.deepEqual([(await p.demo('romashka')).tariff.overdue, (await p.demo('romashka')).tariff.paid], [true, true]);
  await tariff(20, day(-4));
  assert.equal((await p.demo('romashka')).tariff.paid, false);

  assert.match((await remove()).data.error, /romashka ещё существует/);
  await p.admin('DELETE', `/demos/${demoId}`, { confirm: 'romashka' });
  await p.sync([{ id: demoId, state: 'gone' }]);
  assert.equal((await p.admin('GET', '/demos')).data.demos.length, 0);
  p.store.db.prepare("INSERT INTO payments (id, server_id, displays, months, amount, email, status, number, created_at) VALUES ('inv', ?, 5, 1, 1, 'r@example.ru', 'new', 9, ?)").run(id, day(0));
  assert.match((await remove()).data.error, /счёт № 9/);
  p.store.db.prepare('DELETE FROM payments').run();
  assert.equal((await remove()).status, 200);
  assert.equal((await remove()).status, 404);
  assert.equal((await row()).displays, 0);

  // Работающий сервер появляется снова, но без купленного; с тарифом и ключами его не удалить.
  assert.equal((await p.storage(id)).maxDisplays, 1);
  assert.equal((await p.admin('GET', '/servers')).data[0].customerId, null);
  const other = '8888888888888888';
  await p.license(other);
  await p.admin('PUT', `/servers/${other}/tariff`, { displays: 2, until: day(30) });
  assert.match((await p.admin('DELETE', `/servers/${other}`)).data.error, /действует облачный тариф/);
  await p.admin('PUT', `/servers/${other}/tariff`, { displays: 0 });
  p.store.db.prepare("UPDATE codes SET status = 'active', server_id = ?").run(other);
  assert.match((await p.admin('DELETE', `/servers/${other}`)).data.error, /активированных ключей: 1/);
});
