import { test } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { buildPortal } from '../src/app.js';
import { rublesInWords, validAccount, validInn } from '../src/invoice.js';
import { addMonths, monthsBetween, sign } from '../src/payments.js';
import { cloudPrice } from '../src/store.js';

const PASSWORD = 'bank-password';
const TERMINAL = '1700000000000DEMO';
const SERVER = 'a1b2c3d4e5f60718';
const day = (n) => new Date(Date.now() + n * 86_400_000).toISOString().slice(0, 10);

async function start(t, settings = {}) {
  const sent = [];
  const states = {};
  let n = 100;
  let broken = false;
  const fetchImpl = async (url, { body }) => {
    const b = JSON.parse(body);
    if (broken) throw new Error('нет связи');
    assert.equal(b.Token, sign(b, PASSWORD), 'запрос к банку подписан');
    sent.push({ method: url.split('/').at(-1), ...b });
    if (url.endsWith('/Init')) return Response.json({ Success: true, PaymentId: String(++n), PaymentURL: `https://pay.example/${n}` });
    return Response.json({ Success: true, ErrorCode: '0', ...(states[b.PaymentId] ?? { Status: 'FORM_SHOWED', Amount: 1 }) });
  };
  const { app, store, signingKey, checkPayments } = await buildPortal({
    dataDir: fs.mkdtempSync(path.join(os.tmpdir(), 'pay-')), adminLogin: 'owner', adminPassword: 'pw', publicUrl: 'https://portal.example.ru/',
    payments: { settings: { terminalKey: TERMINAL, password: PASSWORD, receipt: true, taxation: 'usn_income', tax: 'none', ...settings }, fetchImpl },
  });
  t.after(() => app.close());
  const post = async (url, payload) => {
    const r = await app.inject({ method: 'POST', url, payload });
    return { status: r.statusCode, text: r.body, data: r.headers['content-type']?.includes('json') ? r.json() : null };
  };
  await post('/api/license', { serverId: SERVER, cloud: true });
  const pay = async (body) => {
    const r = await post('/api/pay/start', { serverId: SERVER, displays: 5, months: 1, email: 'a@b.ru', ...body });
    return { ...r, init: sent.at(-1) };
  };
  const notify = (init, extra = {}) => {
    const b = { TerminalKey: TERMINAL, OrderId: init.OrderId, Success: true, Status: 'CONFIRMED', PaymentId: n, ErrorCode: '0', Amount: init.Amount, Pan: '430000******0777', ...extra };
    return post('/api/pay/notify', { ...b, Token: sign(b, PASSWORD) });
  };
  const tariff = () => { const c = store.cloudOf(SERVER); return [c.displays, c.until]; };
  const setTariff = (displays, until) => store.db.prepare('UPDATE servers SET tariff_displays = ?, tariff_gb = 10, tariff_until = ? WHERE server_id = ?').run(displays, until, SERVER);
  return { app, store, signingKey, post, pay, notify, tariff, setTariff, sent, states, checkPayments, break: (v) => (broken = v) };
}

test('подпись совпадает с настоящим уведомлением Т-Банка', () => {
  // Пример из открытой библиотеки github.com/rentifly/tinkoff (notification_test.go).
  assert.equal(sign({ TerminalKey: '1726675329428DEMO', OrderId: '9863471b-8d42-4617-9073-11339159aba9', Success: true, Status: 'AUTHORIZED', PaymentId: 5974256058, ErrorCode: '0',
    Amount: 19900, CardId: 475738102, Pan: '430000******0777', ExpDate: '1230', RebillId: 1741204285536, Token: 'не участвует' }, 'xxxxxxxxxxxxxxxx'),
  '16cfc8cd6e8f8fc1d404e3f9984c8058ecdf6eab622a9cc73c2e3824e47124ac');
});

test('цены и сроки', () => {
  assert.equal(cloudPrice(1, 0), 980);
  assert.equal(cloudPrice(5, 0, 12), 23_520);
  assert.equal(cloudPrice(25, 0), 11_750);
  assert.equal(cloudPrice(2, 15, 12), (980 + 1000) * 12 * 0.8);
  assert.equal(addMonths('2027-01-15', 1), '2027-02-15');
  assert.equal(addMonths('2027-01-31', 1), '2027-02-28');
  assert.equal(addMonths('2027-02-28', 1), '2027-03-31', 'дни в конце месяца не теряются');
  assert.equal(addMonths('2027-01-30', 1), '2027-02-28');
  assert.equal(addMonths('2027-12-10', 1), '2028-01-10');
  assert.equal(addMonths('2028-02-29', 12), '2029-02-28');
});

test('оплата: счёт с чеком, продление, повтор уведомления и возврат', async (t) => {
  const p = await start(t);
  const offer = (await p.post('/api/pay/offer', { serverId: SERVER, displays: 5 })).data;
  assert.deepEqual([offer.enabled, offer.test, offer.fixed, offer.month, offer.year], [true, true, false, 2450, 23_520]);

  const { data, init } = await p.pay({ months: 12, returnUrl: 'https://romashka.tveasy.ru' });
  assert.match(data.url, /^https:\/\/pay\.example/);
  assert.equal(init.Amount, 2_352_000, 'копейки');
  assert.ok(init.OrderId.length <= 36 && init.Description.length <= 140);
  assert.equal(init.NotificationURL, 'https://portal.example.ru/api/pay/notify');
  assert.deepEqual([init.Receipt.Email, init.Receipt.Taxation, init.Receipt.Items[0].Tax, init.Receipt.Items[0].Amount], ['a@b.ru', 'usn_income', 'none', init.Amount]);
  assert.deepEqual(p.tariff(), [0, null], 'до оплаты ничего не меняется');

  await p.notify(init, { Status: 'AUTHORIZED' });
  assert.deepEqual(p.tariff(), [0, null]);
  p.store.db.prepare('DELETE FROM servers WHERE server_id = ?').run(SERVER); // продавец убрал сервер из списка, пока шёл платёж
  const r = await p.notify(init);
  assert.deepEqual([r.status, r.text], [200, 'OK']);
  const until = addMonths(day(0), 12);
  assert.deepEqual(p.tariff(), [5, until]);
  await p.notify(init);
  assert.deepEqual(p.tariff(), [5, until], 'повтор не продлевает второй раз');
  const page = await p.app.inject(`/pay/${init.OrderId}`);
  assert.match(page.body, /Оплата прошла/);
  assert.match(page.body, /href="https:\/\/romashka\.tveasy\.ru"/);

  await p.notify(init, { Status: 'REFUNDED' });
  await p.notify(init);
  assert.deepEqual(p.tariff(), [5, until], 'после возврата старое уведомление не продлевает');
  assert.equal(p.store.db.prepare('SELECT status FROM payments').get().status, 'refunded');
});

test('поддельное уведомление и чужая сумма тариф не продлевают', async (t) => {
  const p = await start(t);
  const { init } = await p.pay();
  assert.equal((await p.post('/api/pay/notify', { TerminalKey: TERMINAL, OrderId: init.OrderId, Status: 'CONFIRMED', Amount: init.Amount, Token: '0'.repeat(64) })).status, 403);
  assert.equal((await p.post('/api/pay/notify', { TerminalKey: TERMINAL, OrderId: init.OrderId, Status: 'CONFIRMED' })).status, 403);
  await p.notify(init, { Amount: 100 });
  assert.deepEqual(p.tariff(), [0, null]);
});

test('продление идёт от конца оплаченного срока, после перерыва — от сегодня', async (t) => {
  const p = await start(t);
  p.setTariff(7, day(10));
  assert.equal((await p.post('/api/pay/offer', { serverId: SERVER, displays: 2 })).data.displays, 7, 'пока тариф действует, число экранов прежнее');
  await p.notify((await p.pay({ displays: 2 })).init);
  assert.deepEqual(p.tariff(), [7, addMonths(day(10), 1)]);

  p.setTariff(7, day(-2)); // отсрочка: тариф ещё действует
  await p.notify((await p.pay()).init);
  assert.deepEqual(p.tariff(), [7, addMonths(day(-2), 1)]);

  p.setTariff(7, day(-20));
  await p.notify((await p.pay({ displays: 3 })).init);
  assert.deepEqual(p.tariff(), [3, addMonths(day(0), 1)]);
});

test('два счёта с разным числом экранов: лишнее не достаётся даром', async (t) => {
  const p = await start(t);
  const small = (await p.pay({ displays: 2, months: 12 })).init;
  const big = (await p.pay({ displays: 100, months: 1 })).init;
  await p.notify(small, { PaymentId: 101 });
  await p.notify(big, { PaymentId: 102 });
  const [displays, until] = p.tariff();
  assert.equal(displays, 100);
  assert.ok(until < day(45), `год за 2 экрана не стал годом за 100: ${until}`);
});

test('доля месяца и года', () => {
  assert.equal(monthsBetween('2027-01-15', '2028-01-15'), 12);
  assert.equal(monthsBetween('2027-01-15', '2027-02-15'), 1);
  assert.equal(monthsBetween('2027-04-10', '2027-04-25'), 0.5);
  assert.equal(monthsBetween('2027-01-31', '2027-02-28'), 1);
});

test('экраны добавляются к оплаченному году: доплата за остаток, срок прежний', async (t) => {
  const p = await start(t);
  const offer = async (add) => (await p.post('/api/pay/offer', { serverId: SERVER, displays: 5, add })).data;
  assert.equal((await offer()).add, null, 'подписки ещё нет');
  assert.equal((await p.pay({ add: 2 })).status, 409);

  await p.notify((await p.pay({ months: 12 })).init);
  const until = addMonths(day(0), 12);
  const { add } = await offer(2);
  assert.deepEqual([add.displays, add.until, add.price, add.storageGb], [7, until, cloudPrice(7, 0, 12) - cloudPrice(5, 0, 12), 14], 'за целый год — годовая цена со скидкой');

  const { init } = await p.pay({ add: 2, months: undefined });
  assert.equal(init.Amount, add.price * 100);
  assert.match(init.Description, /\+2 экрана \(всего 7\) до \d\d\.\d\d\.\d{4}/);
  assert.deepEqual(p.tariff(), [5, until]);
  await p.notify(init);
  await p.notify(init);
  assert.deepEqual(p.tariff(), [7, until]);
  assert.equal(p.store.cloudOf(SERVER).gb, 14);
  assert.match((await p.app.inject(`/pay/${init.OrderId}`)).body, /Добавлено: 2 экрана/);

  // Два неоплаченных запроса складываются.
  const a = (await p.pay({ add: 1 })).init;
  const b = (await p.pay({ add: 3 })).init;
  await p.notify(a, { PaymentId: 103 });
  await p.notify(b, { PaymentId: 104 });
  assert.deepEqual(p.tariff(), [11, until]);

  for (const bad of [0, -1, 1.5, 'x', 990]) assert.equal((await p.pay({ add: bad })).status, 400, String(bad));
});

test('доплата за экраны: цена месяца без скидки, со второй ступени дешевле, в последний день нельзя', async (t) => {
  const p = await start(t);
  const add = async (n) => (await p.post('/api/pay/offer', { serverId: SERVER, displays: 5, add: n })).data.add;
  await p.notify((await p.pay({ months: 1 })).init);
  assert.equal((await add(1)).price, 490);
  p.setTariff(20, addMonths(day(0), 1));
  assert.equal((await add(1)).price, 390);
  p.setTariff(5, day(0));
  assert.equal(await add(1), null);
  p.setTariff(5, day(-2));
  assert.equal(await add(1), null, 'в отсрочку сначала продление');
  p.store.db.prepare('DELETE FROM payments').run();
  p.setTariff(5, addMonths(day(0), 12)); // срок задал продавец
  assert.equal((await add(1)).price, 4704);
});

test('доплата не пропадает, если подписку продлили или она кончилась, а продление не убирает добавленные экраны', async (t) => {
  const p = await start(t);
  p.setTariff(5, day(100));
  const add = (await p.pay({ add: 5 })).init;
  const renew = (await p.pay({ months: 12 })).init;

  p.setTariff(5, day(200));
  await p.notify(add, { PaymentId: 101 });
  assert.deepEqual(p.tariff(), [10, day(150)], '100 дней по 10 экранов и ещё 100 по 5');

  await p.notify(renew, { PaymentId: 102 });
  const year = (Date.parse(addMonths(day(150), 12)) - Date.parse(day(150))) / 86_400_000;
  assert.deepEqual(p.tariff(), [10, day(150 + Math.floor(year / 2))]);

  p.setTariff(5, day(100));
  const late = (await p.pay({ add: 5 })).init;
  p.setTariff(5, day(-20));
  await p.notify(late, { PaymentId: 103 });
  assert.deepEqual(p.tariff(), [10, day(50)]);
});

test('уведомление не дошло: портал спрашивает банк сам', async (t) => {
  const p = await start(t);
  const { init } = await p.pay();
  await p.checkPayments();
  assert.deepEqual(p.tariff(), [0, null]);
  p.states[101] = { Status: 'CONFIRMED', Amount: init.Amount };
  await p.checkPayments();
  assert.deepEqual(p.tariff(), [5, addMonths(day(0), 1)]);
  const asked = p.sent.length;
  await p.checkPayments();
  assert.equal(p.sent.length, asked, 'оплаченный платёж больше не проверяется');
});

test('ошибки: нет настроек, свой сервер, неверные данные, банк не отвечает', async (t) => {
  const off = await start(t, { password: '' });
  assert.deepEqual((await off.post('/api/pay/offer', { serverId: SERVER, displays: 5 })).data, { ok: true, enabled: false, invoice: false });
  assert.equal((await off.post('/api/pay/start', { serverId: SERVER })).status, 409);
  assert.equal((await off.post('/api/pay/notify', { TerminalKey: TERMINAL })).status, 403);

  const p = await start(t);
  assert.equal((await p.pay({ serverId: 'ffffffffffffffff' })).status, 404);
  assert.equal((await p.pay({ months: 3 })).status, 400);
  assert.equal((await p.pay({ displays: 1 })).status, 400);
  assert.equal((await p.pay({ email: 'нет' })).status, 400);
  const { init } = await p.pay({ returnUrl: 'https://evil.example/tveasy.ru' });
  assert.doesNotMatch((await p.app.inject(`/pay/${init.OrderId}`)).body, /evil/);
  p.break(true);
  const r = await p.pay();
  assert.equal(r.status, 424);
  assert.match(r.data.error, /Банк не принял/);
});

const REQUISITES = { name: 'ИП Иванов Иван Иванович', inn: '500100732259', ogrnip: '304500116000157', address: 'г. Москва', bank: 'Банк-пример', bik: '044525225',
  account: '40702 810 0 0000 0000001', corr: '30101810400000000225', contacts: 'info@tveasy.ru' };

test('реквизиты: ИНН, счета и сумма прописью', () => {
  assert.ok(validInn('7707083893') && validInn('500100732259'));
  assert.ok(!validInn('7707083894') && !validInn('500100732258') && !validInn('123') && !validInn(''));
  assert.ok(validAccount('30101810400000000225', '044525225', true));
  assert.ok(!validAccount('30101810400000000226', '044525225', true));
  assert.equal(rublesInWords(23_520), 'Двадцать три тысячи пятьсот двадцать рублей 00 копеек');
  assert.equal(rublesInWords(1_002_001), 'Один миллион две тысячи один рубль 00 копеек');
  assert.equal(rublesInWords(112_000), 'Сто двенадцать тысяч рублей 00 копеек');
});

test('счёт для организации: реквизиты, PDF, отметка об оплате', async (t) => {
  const p = await start(t, { terminalKey: '', password: '' }); // эквайринг не подключён
  const { token } = (await p.post('/api/admin/login', { login: 'owner', password: 'pw' })).data;
  const admin = async (method, url, payload) => {
    const r = await p.app.inject({ method, url: `/api/admin${url}`, payload, headers: { authorization: `Bearer ${token}` } });
    return { status: r.statusCode, data: r.json() };
  };
  const ask = (body = {}) => p.post('/api/pay/invoice', { serverId: SERVER, displays: 5, months: 12, buyer: 'ООО «Ромашка»', inn: '7707083893', kpp: '770701001', email: 'a@b.ru', ...body });
  assert.equal((await ask()).status, 409, 'реквизиты не заполнены');

  // Верный расчётный счёт для этого БИК подбирается контрольной цифрой.
  const account = [...Array(10).keys()].map((d) => `40802810${d}00000000001`).find((a) => validAccount(a, REQUISITES.bik));
  assert.equal((await admin('PUT', '/seller', { ...REQUISITES, account: account.replace(/1$/, '2') })).status, 400, 'опечатка в счёте');
  assert.equal((await admin('PUT', '/seller', { ...REQUISITES, account: account.replace(/(.{5})/g, '$1 ') })).status, 200);

  const offer = (await p.post('/api/pay/offer', { serverId: SERVER, displays: 5 })).data;
  assert.deepEqual([offer.enabled, offer.invoice, offer.test], [false, true, false]);
  assert.equal((await ask({ inn: '7707083894' })).status, 400);
  assert.equal((await ask({ inn: '500100732259' })).status, 400, 'у ИП нет КПП');
  assert.equal((await ask({ buyer: '' })).status, 400);

  const first = (await ask()).data;
  assert.deepEqual([first.number, first.amount], [1, 23_520]);
  assert.equal((await ask()).data.url, first.url, 'повторный запрос отдаёт тот же счёт');
  const second = (await ask({ months: 1 })).data;
  assert.equal(second.number, 2);
  const pdf = await p.app.inject(new URL(first.url).pathname);
  assert.equal(pdf.headers['content-type'], 'application/pdf');
  assert.equal(pdf.rawPayload.subarray(0, 5).toString(), '%PDF-');
  assert.deepEqual(p.tariff(), [0, null], 'счёт сам ничего не продлевает');

  const id = new URL(first.url).pathname.split('/')[2];
  assert.equal((await p.app.inject({ method: 'POST', url: `/api/admin/payments/${id}/paid` })).statusCode, 401);
  assert.equal((await admin('POST', `/payments/${id}/paid`)).data.until, addMonths(day(0), 12));
  assert.deepEqual(p.tariff(), [5, addMonths(day(0), 12)]);
  assert.equal((await admin('POST', `/payments/${id}/paid`)).status, 409, 'второй раз не продлевает');

  const more = (await ask({ add: 2, months: undefined })).data;
  assert.deepEqual([more.number, more.amount], [3, 9408]);
  assert.equal((await ask({ add: 2 })).data.url, more.url);
  assert.equal((await p.app.inject(new URL(more.url).pathname)).statusCode, 200);
  const id3 = new URL(more.url).pathname.split('/')[2];
  assert.deepEqual((await admin('GET', '/payments')).data.find((x) => x.number === 3).added, 2);
  assert.deepEqual((await admin('POST', `/payments/${id3}/paid`)).data, { until: addMonths(day(0), 12), displays: 7 });

  const id2 = new URL(second.url).pathname.split('/')[2];
  assert.equal((await admin('POST', `/payments/${id2}/cancel`)).status, 200);
  assert.equal((await admin('POST', `/payments/${id2}/paid`)).status, 409);
  assert.deepEqual((await admin('GET', '/payments')).data.map((x) => [x.number, x.status]), [[3, 'paid'], [1, 'paid']]);

  assert.equal((await admin('PUT', '/seller', {})).status, 200);
  assert.equal((await ask()).status, 409, 'реквизиты очищены: счета выключены');
});

test('свой сервер покупает экраны навсегда: счёт, «Деньги пришли», экраны без ввода ключа', async (t) => {
  const p = await start(t);
  const { token } = (await p.post('/api/admin/login', { login: 'owner', password: 'pw' })).data;
  const admin = async (method, url, payload) => {
    const r = await p.app.inject({ method, url: `/api/admin${url}`, payload, headers: { authorization: `Bearer ${token}` } });
    return { status: r.statusCode, data: r.json() };
  };
  const account = [...Array(10).keys()].map((d) => `40802810${d}00000000001`).find((a) => validAccount(a, REQUISITES.bik));
  await admin('PUT', '/seller', { ...REQUISITES, account });

  const { createLicense } = await import('../../server/src/license.js');
  const serverId = '00112233445566aa';
  process.env.LICENSE_PORTAL_URL = 'https://portal.example.ru';
  t.after(() => delete process.env.LICENSE_PORTAL_URL);
  let online = true;
  const lic = createLicense({
    dataDir: fs.mkdtempSync(path.join(os.tmpdir(), 'own-')), serverId, proof: 'a'.repeat(64), log: {},
    keys: [crypto.createPublicKey({ key: Buffer.from(p.signingKey.publicKey, 'base64url'), format: 'der', type: 'spki' })],
    fetchImpl: async (url, { body }) => {
      if (!online) throw new Error('нет сети');
      const r = await p.app.inject({ method: 'POST', url: new URL(url).pathname, payload: JSON.parse(body) });
      return new Response(r.body, { status: r.statusCode });
    },
  });
  const buyer = { buyer: 'ООО «Ромашка»', inn: '7707083893', kpp: '770701001', email: 'a@b.ru' };

  const offer = await lic.payOffer(undefined, 4);
  assert.deepEqual([offer.own, offer.invoice, offer.add], [true, true, { added: 4, displays: 5, max: 1000, unit: 2000, price: 8000 }]);
  assert.equal(await lic.refresh(), false, 'до покупки бесплатный сервер портал не спрашивает');
  online = false;
  await assert.rejects(lic.payInvoice({ add: 4, ...buyer }), /Нет связи/);
  online = true;
  const invoice = await lic.payInvoice({ add: 4, ...buyer });
  assert.equal(invoice.amount, 8000);
  assert.equal((await lic.payInvoice({ add: 4, ...buyer })).url, invoice.url, 'повторный запрос отдаёт тот же счёт');
  assert.equal((await p.app.inject(new URL(invoice.url).pathname)).rawPayload.subarray(0, 5).toString(), '%PDF-');
  await lic.refresh();
  assert.equal(lic.maxDisplays, 1, 'счёт сам ничего не добавляет');

  const id = new URL(invoice.url).pathname.split('/')[2];
  assert.deepEqual((await admin('POST', `/payments/${id}/paid`)).data, { until: null, displays: 5 });
  assert.equal((await admin('POST', `/payments/${id}/paid`)).status, 409, 'второй раз не добавляет');
  await lic.refresh();
  assert.equal(lic.maxDisplays, 5);
  assert.equal(lic.cloud, false);
  const [key] = (await admin('GET', '/codes')).data;
  assert.deepEqual([key.displays, key.status, key.serverId, key.basis], [4, 'active', serverId, `Счёт № ${invoice.number}, ООО «Ромашка»`]);

  // Картой: после уведомления банка так же, повтор не добавляет второй раз.
  await lic.payStart({ add: 2, email: 'a@b.ru' });
  const init = p.sent.at(-1);
  assert.equal(init.Amount, 400_000);
  assert.match(init.Description, /^Лицензия TVEasy для своего сервера: 2 экрана, бессрочно$/);
  await p.notify(init);
  await p.notify(init);
  assert.match((await p.app.inject(`/pay/${init.OrderId}`)).body, /Куплено: 2 экрана, бессрочно/);
  await lic.refresh();
  assert.equal(lic.maxDisplays, 7);

  for (const add of [0, 1.5, 1001, 'x', undefined]) await assert.rejects(lic.payInvoice({ add, ...buyer }), /Купить можно/);
  assert.equal((await p.post('/api/pay/invoice', { serverId: SERVER, cloud: false, add: 1, ...buyer })).status, 409, 'облачный сервер не покупает экраны навсегда');

  // Пока шли деньги, сервер стал облачным: ключ не теряется, но в облаке не действует.
  const late = await lic.payInvoice({ add: 3, ...buyer });
  await p.post('/api/license', { serverId, cloud: true });
  await admin('POST', `/payments/${new URL(late.url).pathname.split('/')[2]}/paid`);
  assert.deepEqual((await admin('GET', '/codes')).data.map((c) => [c.displays, c.status])[0], [3, 'new']);
});
