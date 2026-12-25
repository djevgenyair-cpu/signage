import { test } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { DatabaseSync } from 'node:sqlite';
import { fileURLToPath } from 'node:url';
import { buildPortal } from '../src/app.js';

const here = path.dirname(fileURLToPath(import.meta.url));
const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'portal-'));

async function startPortal() {
  const mail = [];
  const { app, store, signingKey } = await buildPortal({ dataDir: tmp(), adminLogin: 'owner', adminPassword: 'pw', sendCode: async (email, code) => mail.push({ email, code }) });
  await app.listen({ port: 0, host: '127.0.0.1' });
  const base = `http://127.0.0.1:${app.server.address().port}`;
  const call = async (p, { method = 'GET', body, token } = {}) => {
    const r = await fetch(base + p, {
      method,
      headers: { ...(body ? { 'Content-Type': 'application/json' } : {}), ...(token ? { Authorization: `Bearer ${token}` } : {}) },
      body: body && JSON.stringify(body),
    });
    const text = await r.text();
    let data = text;
    try { data = JSON.parse(text); } catch { /* не JSON */ }
    return { status: r.status, data, headers: r.headers };
  };
  const { data: { token } } = await call('/api/admin/login', { method: 'POST', body: { login: 'Owner', password: 'pw' } });
  const lastCode = (email) => mail.findLast((m) => m.email === email)?.code;
  return { app, store, base, call, token, signingKey, mail, lastCode };
}

test('ключи SSG-, выданные до переименования, действуют', async (t) => {
  const { app, store, call, token } = await startPortal();
  t.after(() => app.close());
  const { data: [k] } = await call('/api/admin/codes', { method: 'POST', token, body: { customerName: 'Старый', displays: 2, count: 1 } });
  const old = k.code.replace('TVE', 'SSG');
  store.db.prepare('UPDATE codes SET code = ? WHERE id = ?').run(old, k.id);
  for (const code of [old, old.slice(4), old.replace('SSG', 'TVE'), old.replace('SSG', 'TVZ')]) {
    const r = await call('/api/activate', { method: 'POST', body: { code, serverId: 'a1b2c3d4e5f60718' } });
    assert.equal(r.data.maxDisplays, 3, code);
  }
});

test('номер аккаунта: получает каждый клиент, поиск ключей, номер удалённого не повторяется', async (t) => {
  const { app, store, call, token } = await startPortal();
  t.after(() => app.close());
  const post = (url, body) => call(url, { method: 'POST', token, body });
  const a = (await post('/api/admin/customers', { name: 'Ромашка', email: 'r@example.ru' })).data;
  assert.equal(a.number, 100001);
  const [k] = (await post('/api/admin/codes', { customerName: 'Василёк', displays: 1 })).data;
  assert.equal(k.customerNumber, 100002);
  await call('/api/account/attach', { method: 'POST', body: { email: 'new@example.ru', password: 'secret', serverId: 'a1b2c3d4e5f60718' } });
  assert.deepEqual((await call('/api/admin/customers', { token })).data.map((c) => c.number).sort(), [100001, 100002, 100003]);

  const last = store.db.prepare('SELECT id FROM customers WHERE number = 100003').get().id;
  await call(`/api/admin/customers/${last}`, { method: 'DELETE', token });
  assert.equal((await post('/api/admin/customers', { name: 'Лютик' })).data.number, 100004);

  await post('/api/admin/codes', { customerId: a.id, displays: 1 });
  for (const q of ['100001', '№ 100001', 'R@example.ru']) {
    assert.deepEqual((await call(`/api/admin/codes?q=${encodeURIComponent(q)}`, { token })).data.map((r) => r.customer), ['Ромашка'], q);
  }
  assert.equal((await call(`/api/admin/customers/${a.id}`, { token })).data.number, 100001);
});

test('номер аккаунта: клиенты прежней версии портала получают номера один раз', async (t) => {
  const dataDir = tmp();
  const old = new DatabaseSync(path.join(dataDir, 'portal.db'));
  old.exec(`CREATE TABLE customers (id INTEGER PRIMARY KEY, name TEXT NOT NULL, email TEXT, note TEXT, created_at TEXT NOT NULL DEFAULT (datetime('now')));
            INSERT INTO customers (id, name) VALUES (2, 'Первый'), (7, 'Второй')`);
  old.close();
  const open = () => buildPortal({ dataDir, adminLogin: 'owner', adminPassword: 'pw', sendCode: async () => {} });
  const numbers = (p) => p.store.db.prepare('SELECT name, number FROM customers ORDER BY number').all().map((r) => [r.name, r.number]);
  const p1 = await open();
  assert.deepEqual(numbers(p1), [['Первый', 100001], ['Второй', 100002]]);
  p1.store.db.exec("INSERT INTO customers (name) VALUES ('Третий')");
  p1.store.db.close();
  await p1.app.close();
  const p2 = await open();
  t.after(() => p2.app.close());
  assert.deepEqual(numbers(p2), [['Первый', 100001], ['Второй', 100002], ['Третий', 100003]]);
});

test('портал: ключи, активация, повтор, чужой сервер, отвязка, отзыв', async (t) => {
  const { app, base, call, token, signingKey } = await startPortal();
  t.after(() => app.close());

  assert.equal((await call('/api/admin/codes')).status, 401);
  assert.equal((await call('/api/admin/login', { method: 'POST', body: { login: 'owner', password: 'нет' } })).status, 401);

  const made = await call('/api/admin/codes', { method: 'POST', token, body: { customerName: 'ООО Ромашка', displays: 5, users: 2, count: 3, basis: 'счёт 42' } });
  assert.equal(made.status, 200);
  assert.equal(made.data.length, 3);
  assert.match(made.data[0].code, /^TVE(-[A-Z2-9]{4}){4}$/);
  assert.equal(made.data[0].customer, 'ООО Ромашка');
  const [a, b, c] = made.data;

  const srv = 'a1b2c3d4e5f60718';
  let r = await call('/api/activate', { method: 'POST', body: { code: a.code.toLowerCase(), serverId: srv } });
  assert.equal(r.status, 200);
  assert.equal(r.data.maxDisplays, 6); // 1 бесплатный + 5
  assert.equal(r.data.maxUsers, 3);
  const file = JSON.parse(r.data.licenseFile);
  const data = Buffer.from(file.license, 'base64url');
  const pub = crypto.createPublicKey({ key: Buffer.from(signingKey.publicKey, 'base64url'), format: 'der', type: 'spki' });
  assert.ok(crypto.verify(null, data, pub, Buffer.from(file.sig, 'base64url')));
  assert.equal(JSON.parse(data).serverId, srv);

  // Второй ключ на тот же сервер — суммируется; повтор первого — не ошибка.
  r = await call('/api/activate', { method: 'POST', body: { code: b.code, serverId: srv } });
  assert.equal(r.data.maxDisplays, 11);
  r = await call('/api/activate', { method: 'POST', body: { code: a.code, serverId: srv } });
  assert.equal(r.data.maxDisplays, 11);

  r = await call('/api/activate', { method: 'POST', body: { code: a.code, serverId: 'ffffffffffffffff' } });
  assert.equal(r.status, 409);
  assert.match(r.data.error, /другом сервере/);
  assert.deepEqual(r.data.transfer, { fromServer: srv, codes: 2, displays: 10, storageGb: 0 });

  // Перенос клиентом: все ключи старого сервера переходят на новый, и обратно — без ограничений.
  const srv2 = 'ffffffffffffffff';
  for (let i = 0; i < 3; i++) {
    r = await call('/api/activate', { method: 'POST', body: { code: b.code, serverId: srv2, transfer: true } });
    assert.equal(r.data.maxDisplays, 11);
    assert.equal((await call('/api/license', { method: 'POST', body: { serverId: srv } })).data.maxDisplays, 1, 'старый сервер остался без ключей');
    r = await call('/api/activate', { method: 'POST', body: { code: a.code, serverId: srv, transfer: true } });
    assert.equal(r.data.maxDisplays, 11);
    assert.equal((await call('/api/license', { method: 'POST', body: { serverId: srv2 } })).data.maxDisplays, 1);
  }
  // Сервер 0.5.1 дописывает SSG- к ключу, введённому без начала: портал всё равно находит новый ключ.
  r = await call('/api/activate', { method: 'POST', body: { code: a.code.replace('TVE', 'SSG'), serverId: srv } });
  assert.equal(r.data.maxDisplays, 11);
  assert.equal((await call('/api/activate', { method: 'POST', body: { code: 'SSG-AAAA-AAAA-AAAA-AAAA', serverId: srv } })).status, 404);
  assert.equal((await call('/api/activate', { method: 'POST', body: { code: a.code, serverId: 'xyz' } })).status, 400);

  // Список, поиск, сводка, карточка клиента.
  assert.equal((await call(`/api/admin/codes?status=active`, { token })).data.length, 2);
  assert.equal((await call(`/api/admin/codes?q=${srv}`, { token })).data.length, 2);
  const sum = (await call('/api/admin/summary', { token })).data;
  assert.equal(sum.sold.displays, 15);
  assert.equal(sum.notActivated, 1);
  assert.equal(sum.servers, 1);
  const cust = (await call(`/api/admin/customers/${a.customerId}`, { token })).data;
  assert.equal(cust.servers[0].maxDisplays, 11);

  // Отвязка: ключ можно активировать на другом сервере.
  await call(`/api/admin/codes/${a.id}/unbind`, { method: 'POST', token });
  r = await call('/api/activate', { method: 'POST', body: { code: a.code, serverId: 'ffffffffffffffff' } });
  assert.equal(r.data.maxDisplays, 6);
  // Отзыв: ключ больше не активируется, лицензия сервера уменьшается.
  await call(`/api/admin/codes/${c.id}/revoke`, { method: 'POST', token });
  assert.equal((await call('/api/activate', { method: 'POST', body: { code: c.code, serverId: srv } })).status, 409);
  await call(`/api/admin/codes/${b.id}/revoke`, { method: 'POST', token });
  const lic = await call(`/api/admin/servers/${srv}/license`, { token });
  assert.equal(JSON.parse(Buffer.from(lic.data.license, 'base64url')).maxDisplays, 1);

  // Офлайн-страница отдаёт файл.
  const d = await call(`/api/admin/codes`, { method: 'POST', token, body: { displays: 2 } });
  const form = await fetch(`${base}/activate`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ code: d.data[0].code, server: srv }),
  });
  assert.equal(form.status, 200);
  assert.match(form.headers.get('content-disposition'), /license-a1b2c3d4e5f60718\.lic/);
  assert.ok(JSON.parse(await form.text()).sig);

  // Удаление ключа: только отозванного; удалённый код больше не активируется.
  assert.equal((await call(`/api/admin/codes/${d.data[0].id}`, { method: 'DELETE', token })).status, 409, 'активный ключ не удаляется');
  const licBefore = (await call('/api/license', { method: 'POST', body: { serverId: srv } })).data.maxDisplays;
  assert.equal((await call(`/api/admin/codes/${b.id}`, { method: 'DELETE', token })).status, 200);
  assert.equal((await call('/api/license', { method: 'POST', body: { serverId: srv } })).data.maxDisplays, licBefore, 'лицензия не меняется');
  assert.equal((await call('/api/activate', { method: 'POST', body: { code: b.code, serverId: srv } })).status, 404);

  // Удаление клиента: нельзя, пока есть активированные ключи; остальные ключи остаются без клиента.
  const del = await call(`/api/admin/customers/${a.customerId}`, { method: 'DELETE', token });
  assert.equal(del.status, 409);
  assert.match(del.data.error, /активированных ключей: 1/);
  await call(`/api/admin/codes/${a.id}/unbind`, { method: 'POST', token });
  assert.equal((await call(`/api/admin/customers/${a.customerId}`, { method: 'DELETE', token })).status, 200);
  assert.equal((await call(`/api/admin/customers/${a.customerId}`, { token })).status, 404);
  const left = (await call('/api/admin/codes', { token })).data.find((x) => x.id === a.id);
  assert.equal(left.customerId, null);
  assert.equal((await call('/api/activate', { method: 'POST', body: { code: a.code, serverId: srv } })).status, 200, 'новый ключ без клиента активируется');

  const logRows = (await call('/api/admin/log', { token })).data;
  assert.ok(logRows.some((x) => x.action === 'revoke'));
});

test('сервер TVEasy активирует код на портале и подключает купленные экраны', async (t) => {
  const { app, base, call, token, signingKey, lastCode } = await startPortal();
  t.after(() => app.close());
  const dir = tmp();
  const port = 20000 + Math.floor(Math.random() * 20000);
  const srv = spawn(process.execPath, [path.join(here, '..', '..', 'server', 'test-support', 'with-key.js')], {
    env: { ...process.env, DATA_DIR: dir, PORT: String(port), HOST: '127.0.0.1', DISCOVERY: 'off', ADMIN_LOGIN: 'Test@Example.ru', ADMIN_PASSWORD: 'secret',
      TEST_LICENSE_KEY: signingKey.publicKey, LICENSE_PORTAL_URL: base, LOG_LEVEL: 'warn' },
    stdio: ['ignore', 'ignore', 'inherit'],
  });
  t.after(() => srv.kill());
  const sbase = `http://127.0.0.1:${port}`;
  for (let i = 0; ; i++) {
    try { await fetch(sbase); break; } catch { if (i > 100) throw new Error('сервер не запустился'); await new Promise((r) => setTimeout(r, 100)); }
  }
  const scall = async (p, body, tk) => {
    const r = await fetch(sbase + p, { method: body ? 'POST' : 'GET',
      headers: { ...(body ? { 'Content-Type': 'application/json' } : {}), ...(tk ? { Authorization: `Bearer ${tk}` } : {}) },
      body: body && JSON.stringify(body) });
    return { status: r.status, data: await r.json() };
  };
  const stoken = (await scall('/api/admin/login', { login: 'test@example.ru', password: 'secret' })).data.token;
  const code = (await call('/api/admin/codes', { method: 'POST', token, body: { customerName: 'Тест', displays: 2, users: 1 } })).data[0].code;

  const r = await scall('/api/admin/license/activate', { code }, stoken);
  assert.equal(r.status, 200, JSON.stringify(r.data));
  assert.equal(r.data.maxDisplays, 3);
  assert.equal(r.data.maxUsers, 2);
  assert.deepEqual(r.data.license.codes, [code]);

  const pair = async () => {
    const { data } = await scall('/api/player/register', {});
    return (await scall('/api/admin/displays/pair', { code: data.pairCode }, stoken)).status;
  };
  assert.deepEqual([await pair(), await pair(), await pair(), await pair()], [200, 200, 200, 402]);

  // Логин админки — e-mail: при входе сервер сам заводит аккаунт на портале, почта подтверждается кодом из письма.
  const waitAccount = async (pred) => {
    for (let i = 0; i < 60; i++) {
      const info = (await scall('/api/admin/license', null, stoken)).data;
      if (info.account && pred(info.account)) return info;
      await new Promise((r) => setTimeout(r, 50));
    }
    throw new Error('аккаунт не дождались');
  };
  let info = await waitAccount((a) => a.needCode);
  assert.equal(info.account.email, 'test@example.ru');
  assert.equal(info.maxDisplays, 3, 'до подтверждения ключи аккаунта не привязаны');
  const cust = (await call('/api/admin/customers', { token })).data.find((c) => c.email === 'test@example.ru');
  assert.equal(cust.emailVerified, 0);
  await call('/api/admin/codes', { method: 'POST', token, body: { customerId: cust.id, displays: 5 } });
  assert.equal((await scall('/api/admin/license/confirm', { code: '000000' === lastCode('test@example.ru') ? '111111' : '000000' }, stoken)).status, 400);
  info = (await scall('/api/admin/license/confirm', { code: lastCode('test@example.ru') }, stoken)).data;
  assert.equal(info.account.ok, true, JSON.stringify(info.account));
  assert.equal(info.maxDisplays, 8);
  assert.equal(info.license.account, 'test@example.ru');
  assert.equal(info.license.accountNumber, cust.number, 'клиент видит свой номер в настройках сервера');
  // Повторный вход из карточки лицензии — с паролем админки, кода уже не нужно.
  assert.equal((await scall('/api/admin/license/account', { password: 'нет' }, stoken)).status, 400);
  assert.equal((await scall('/api/admin/license/account', { password: 'secret' }, stoken)).data.account.ok, true);
  // Смена пароля админки меняет пароль аккаунта на портале.
  const put = await fetch(`${sbase}/api/admin/account`, { method: 'PUT', headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${stoken}` },
    body: JSON.stringify({ currentPassword: 'secret', login: 'test@example.ru', newPassword: 'secret2' }) });
  assert.equal(put.status, 200);
  const stoken2 = (await put.json()).token;
  const attach = (password) => call('/api/account/attach', { method: 'POST', body: { email: 'test@example.ru', password, serverId: '9999999999999999' } });
  assert.equal((await attach('secret')).status, 401);
  assert.equal((await attach('secret2')).status, 200);

  // Смена почты в админке: аккаунт с лицензиями переезжает на новую почту после кода из письма.
  const put2 = await fetch(`${sbase}/api/admin/account`, { method: 'PUT', headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${stoken2}` },
    body: JSON.stringify({ currentPassword: 'secret2', login: 'new@example.ru', newPassword: 'secret3' }) });
  assert.equal(put2.status, 200);
  const tk = (await put2.json()).token;
  for (let i = 0; i < 60 && !lastCode('new@example.ru'); i++) await new Promise((r) => setTimeout(r, 50));
  info = (await scall('/api/admin/license/confirm', { code: lastCode('new@example.ru') }, tk)).data;
  assert.equal(info.account.ok, true, JSON.stringify(info.account));
  assert.equal(info.maxDisplays, 8);
  assert.equal(info.license.account, 'new@example.ru');
  const all = (await call('/api/admin/customers', { token })).data;
  assert.equal(all.filter((c) => c.email === 'new@example.ru').length, 1);
  assert.ok(!all.some((c) => c.email === 'test@example.ru'), 'старая почта заменена, а не продублирована');
});

test('аккаунт клиента: подтверждение почты, пароль, перенос лицензий', async (t) => {
  const { app, call, token, mail, lastCode } = await startPortal();
  t.after(() => app.close());
  const { data: { id } } = await call('/api/admin/customers', { method: 'POST', token, body: { name: 'ООО Лето', email: ' Ivan@Example.RU ' } });
  assert.equal((await call('/api/admin/customers', { method: 'POST', token, body: { name: 'Другой', email: 'ivan@example.ru' } })).status, 409);
  await call('/api/admin/codes', { method: 'POST', token, body: { customerId: id, displays: 4, users: 1, count: 2 } });

  const srvA = '1111111111111111';
  const srvB = '2222222222222222';
  const attach = (body) => call('/api/account/attach', { method: 'POST', body });
  assert.equal((await attach({ email: 'admin', password: 'secret', serverId: srvA })).status, 400, 'логин не e-mail');

  // Клиент, заведённый продавцом: первый вход с сервера — письмо с кодом, лицензии не выдаются.
  let r = await attach({ email: 'IVAN@example.ru', password: 'password1', serverId: srvA });
  assert.equal(r.status, 403);
  assert.equal(r.data.needCode, true);
  assert.equal(mail.length, 1);
  const code = lastCode('ivan@example.ru');
  assert.match(code, /^\d{6}$/);
  // Повтор в течение минуты не шлёт новое письмо.
  assert.equal((await attach({ email: 'ivan@example.ru', password: 'password1', serverId: srvA })).status, 403);
  assert.equal(mail.length, 1);
  // Чужой пароль с верным кодом не проходит; неверный код — тоже.
  assert.equal((await attach({ email: 'ivan@example.ru', password: 'other', serverId: srvA, emailCode: code })).status, 400);
  assert.equal((await attach({ email: 'ivan@example.ru', password: 'password1', serverId: srvA, emailCode: code === '000000' ? '111111' : '000000' })).status, 400);
  r = await attach({ email: 'ivan@example.ru', password: 'password1', serverId: srvA, emailCode: code });
  assert.equal(r.status, 200, JSON.stringify(r.data));
  assert.equal(r.data.maxDisplays, 9); // 1 + 4 + 4: новые ключи привязались к серверу
  assert.equal(r.data.account, 'ivan@example.ru');
  assert.equal(JSON.parse(Buffer.from(JSON.parse(r.data.licenseFile).license, 'base64url')).account, 'ivan@example.ru');
  assert.deepEqual(r.data.servers, []);
  assert.equal((await attach({ email: 'ivan@example.ru', password: 'wrong', serverId: srvA })).status, 401);

  // Новый сервер: вход без кода (почта подтверждена) показывает старый, перенос по fromServer.
  r = await attach({ email: 'ivan@example.ru', password: 'password1', serverId: srvB });
  assert.equal(r.data.maxDisplays, 1);
  assert.equal(r.data.servers[0].serverId, srvA);
  assert.equal(r.data.servers[0].displays, 8);
  r = await attach({ email: 'ivan@example.ru', password: 'password1', serverId: srvB, fromServer: srvA });
  assert.equal(r.data.maxDisplays, 9);
  assert.equal((await call('/api/license', { method: 'POST', body: { serverId: srvA } })).data.maxDisplays, 1);
  assert.equal((await attach({ email: 'ivan@example.ru', password: 'password1', serverId: srvA, fromServer: '3333333333333333' })).status, 404);

  // Смена пароля.
  const pw = (oldPassword, newPassword) => call('/api/account/password', { method: 'POST', body: { email: 'ivan@example.ru', oldPassword, newPassword } });
  assert.equal((await pw('wrong', 'password2')).status, 401);
  assert.equal((await pw('password1', 'password2')).status, 200);
  assert.equal((await attach({ email: 'ivan@example.ru', password: 'password1', serverId: srvB })).status, 401);
  assert.equal((await attach({ email: 'ivan@example.ru', password: 'password2', serverId: srvB })).status, 200);

  // Смена почты на сервере: тот же аккаунт с ключами получает новую почту, нового клиента нет.
  const before = (await call('/api/admin/customers', { token })).data.length;
  r = await attach({ email: 'ivan.new@example.ru', password: 'password2', serverId: srvB });
  assert.equal(r.status, 403);
  assert.equal(r.data.email, 'ivan.new@example.ru');
  assert.equal(mail.at(-1).email, 'ivan.new@example.ru');
  r = await attach({ email: 'ivan.new@example.ru', password: 'password2', serverId: srvB, emailCode: lastCode('ivan.new@example.ru') });
  assert.equal(r.status, 200, JSON.stringify(r.data));
  assert.equal(r.data.maxDisplays, 9);
  assert.equal(r.data.account, 'ivan.new@example.ru');
  assert.equal((await call('/api/admin/customers', { token })).data.length, before);
  assert.equal((await call(`/api/admin/customers/${id}`, { token })).data.email, 'ivan.new@example.ru');
  assert.equal((await attach({ email: 'ivan.new@example.ru', password: 'password2', serverId: srvA })).status, 200, 'новая почта работает и на других серверах');

  // Неизвестный e-mail — новый аккаунт после подтверждения.
  assert.equal((await attach({ email: 'new@example.ru', password: 'pass', serverId: '4444444444444444' })).status, 403);
  r = await attach({ email: 'new@example.ru', password: 'pass', serverId: '4444444444444444', emailCode: lastCode('new@example.ru') });
  assert.equal(r.data.created, true);
  assert.equal(r.data.maxDisplays, 1);
  const customers = (await call('/api/admin/customers', { token })).data;
  assert.ok(customers.some((c) => c.email === 'new@example.ru' && c.emailVerified));

  const cust = (await call(`/api/admin/customers/${id}`, { token })).data;
  assert.equal(cust.emailVerified, 1);
  assert.equal(cust.pass_hash, undefined);
});

test('облако: тариф, ключи на место, отказ на своём сервере', async (t) => {
  const { app, store, call, token } = await startPortal();
  t.after(() => app.close());
  const make = async (body) => (await call('/api/admin/codes', { method: 'POST', token, body: { customerName: 'Клиент', ...body } }));
  assert.equal((await make({ storageGb: 7 })).status, 400, 'такого размера нет');
  assert.equal((await make({ displays: 1, storageGb: 5 })).status, 400, 'место отдельно от экранов');
  const { data: [k] } = await make({ storageGb: 10 });
  const { data: [d] } = await make({ displays: 2 });
  assert.equal(k.storageGb, 10);

  const own = 'aaaaaaaaaaaaaaaa';
  const cloud = 'bbbbbbbbbbbbbbbb';
  const activate = (code, serverId, extra) => call('/api/activate', { method: 'POST', body: { code, serverId, ...extra } });
  const license = async (serverId, isCloud) => {
    const r = await call('/api/license', { method: 'POST', body: { serverId, cloud: isCloud } });
    return JSON.parse(Buffer.from(JSON.parse(r.data.licenseFile).license, 'base64url'));
  };
  const tariff = (displays, until) => call(`/api/admin/servers/${cloud}/tariff`, { method: 'PUT', token, body: { displays, until } });
  const day = (n) => new Date(Date.now() + n * 86400_000).toISOString().slice(0, 10);

  for (const extra of [{ cloud: false }, {}]) {
    const r = await activate(k.code, own, extra);
    assert.equal(r.status, 409);
    assert.match(r.data.error, /своём сервере/);
  }
  assert.equal(store.db.prepare('SELECT status FROM codes WHERE id = ?').get(k.id).status, 'new', 'ключ не потрачен');
  assert.equal((await license(own, false)).maxStorageGb, undefined);

  assert.equal((await tariff(2, day(30))).status, 404, 'сервер ещё не сообщил, что он облачный');
  assert.equal((await license(cloud, true)).maxStorageGb, 1);
  assert.match((await activate(k.code, cloud, { cloud: true })).data.error, /оплатите тариф/);
  assert.equal((await tariff(1, day(30))).status, 400, 'не меньше 2 экранов');
  assert.equal((await tariff(2.5, day(30))).status, 400);
  assert.equal((await tariff(2, '2027-02-31')).status, 400);
  assert.equal((await tariff(2, day(30))).status, 200);
  assert.deepEqual([(await license(cloud, true)).maxStorageGb, (await license(cloud, true)).maxDisplays], [5, 2]);
  assert.equal((await activate(k.code, cloud, { cloud: true })).status, 200);
  let lic = await license(cloud, true);
  assert.deepEqual([lic.maxStorageGb, lic.storageUntil], [15, day(30)]);
  assert.equal((await license(cloud, false)).maxStorageGb, 15, 'чужой запрос не снимает признак облака при заданном тарифе');

  // Перенос экранов с облачного сервера на свой: ключ на место остаётся в облаке.
  assert.match((await activate(d.code, cloud, { cloud: true })).data.error, /только на своём сервере/);
  store.db.prepare("UPDATE codes SET status = 'active', server_id = ? WHERE id = ?").run(cloud, d.id); // активирован до оплаты за экраны
  assert.equal((await license(cloud, true)).maxDisplays, 4, 'купленное раньше не пропадает');
  assert.deepEqual((await activate(d.code, own, { cloud: false })).data.transfer, { fromServer: cloud, codes: 1, displays: 2, storageGb: 0 });
  assert.equal((await activate(d.code, own, { cloud: false, transfer: true })).data.maxDisplays, 3);
  assert.equal((await license(cloud, true)).maxStorageGb, 15);
  assert.match((await activate(d.code, cloud, { cloud: true, transfer: true })).data.error, /только на своём сервере/, 'обратно в облако экраны не переносятся');

  // Оплата закончилась: ещё 3 дня тариф действует, потом 1 ГБ; после продления место возвращается.
  await tariff(2, day(-3));
  assert.equal((await license(cloud, true)).maxStorageGb, 15);
  await tariff(2, day(-4));
  assert.deepEqual([(await license(cloud, true)).maxStorageGb, (await license(cloud, true)).maxDisplays], [1, 1]);
  await tariff(8, day(30));
  assert.deepEqual([(await license(cloud, true)).maxStorageGb, (await license(cloud, true)).maxDisplays], [26, 8]);

  store.db.prepare('UPDATE servers SET customer_id = ? WHERE server_id = ?').run(k.customerId, own);
  const card = (await call(`/api/admin/customers/${k.customerId}`, { token })).data.servers;
  const row = card.find((s) => s.serverId === cloud);
  assert.deepEqual([row.cloud, row.tariffDisplays, row.tariffGb, row.tariffPaid, row.storageGb, row.maxStorageGb], [true, 8, 16, true, 10, 26]);
  assert.equal(card.find((s) => s.serverId === own).cloud, false);
});

test('адрес из примера: клиент не создаётся, код не отправляется', async (t) => {
  const { app, store, call, token, mail } = await startPortal();
  t.after(() => app.close());
  const customers = () => store.db.prepare('SELECT count(*) AS n FROM customers').get().n;
  const attach = (email) => call('/api/account/attach', { method: 'POST', body: { email, password: 'смените-этот-пароль', serverId: 'a1b2c3d4e5f60718' } });
  let r = await attach('client@example.com');
  assert.equal(r.status, 400);
  assert.match(r.data.error, /адрес из примера/);
  assert.ok(!r.data.needCode);
  r = await call('/api/admin/customers', { method: 'POST', token, body: { name: 'Проба', email: 'you@example.com' } });
  assert.equal(r.status, 400);
  assert.deepEqual([customers(), mail.length], [0, 0]);

  // Клиент, который успел появиться раньше: код ему больше не уходит, удаление окончательное.
  const id = Number(store.db.prepare("INSERT INTO customers (name, email) VALUES ('client@example.com', 'client@example.com')").run().lastInsertRowid);
  assert.equal((await attach('client@example.com')).status, 400);
  assert.equal((await call(`/api/admin/customers/${id}`, { method: 'DELETE', token })).status, 200);
  assert.equal((await attach('client@example.com')).status, 400);
  assert.deepEqual([customers(), mail.length], [0, 0]);

  // Без купленного лицензия сервера по-прежнему сверяется.
  assert.equal((await call('/api/license', { method: 'POST', body: { serverId: 'a1b2c3d4e5f60718' } })).status, 200);
  assert.equal((await attach('ivan@example.ru')).status, 403, 'обычная почта получает код');
});
