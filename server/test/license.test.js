import { test } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { createLicense, normalizeCode, verifyLicense } from '../src/license.js';

const { publicKey, privateKey } = crypto.generateKeyPairSync('ed25519');
const PUB = publicKey.export({ type: 'spki', format: 'der' }).toString('base64url');

function issue(fields, key = privateKey) {
  const data = Buffer.from(JSON.stringify({ licenseId: 'L-1', customer: 'Тест', codes: [], issuedAt: '2027-01-01T00:00:00Z', ...fields }));
  return JSON.stringify({ license: data.toString('base64url'), sig: crypto.sign(null, data, key).toString('base64url') });
}
const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'lic-'));

test('normalizeCode', () => {
  assert.equal(normalizeCode('ssg-7kq2-m9xa-4tpl-h8rd'), 'SSG-7KQ2-M9XA-4TPL-H8RD');
  assert.equal(normalizeCode(' 7KQ2 M9XA 4TPL H8RD '), 'TVE-7KQ2-M9XA-4TPL-H8RD');
  assert.equal(normalizeCode('tve7kq2m9xa4tplh8rd'), 'TVE-7KQ2-M9XA-4TPL-H8RD');
  assert.equal(normalizeCode('TVZ-7KQ2-M9XA-4TPL-H8RD'), 'TVZ-7KQ2-M9XA-4TPL-H8RD'); // выдан версией 0.6.0
  assert.equal(normalizeCode('SSG-7KQ2'), null);
  assert.equal(normalizeCode(''), null);
});

test('verifyLicense: подпись, сервер, подделка', () => {
  const ok = verifyLicense(issue({ serverId: 'abc', maxDisplays: 5, maxUsers: 2 }), 'abc', [publicKey]);
  assert.equal(ok.ok, true);
  assert.equal(ok.license.maxDisplays, 5);
  assert.equal(ok.license.maxUsers, 2);

  assert.match(verifyLicense(issue({ serverId: 'abc', maxDisplays: 5 }), 'other', [publicKey]).error, /другого сервера/);

  const other = crypto.generateKeyPairSync('ed25519').privateKey;
  assert.match(verifyLicense(issue({ serverId: 'abc', maxDisplays: 5 }, other), 'abc', [publicKey]).error, /Подпись/);

  const file = JSON.parse(issue({ serverId: 'abc', maxDisplays: 5 }));
  const forged = Buffer.from(JSON.stringify({ serverId: 'abc', maxDisplays: 500 })).toString('base64url');
  assert.match(verifyLicense({ ...file, license: forged }, 'abc', [publicKey]).error, /Подпись/);

  assert.match(verifyLicense('мусор', 'abc', [publicKey]).error, /повреждён/);
  assert.match(verifyLicense(issue({ serverId: 'abc' }), 'abc', []).error, /ключ/);
});

test('createLicense: бесплатный режим, файл, активация через портал', async () => {
  const dir = tmp();
  process.env.LICENSE_PORTAL_URL = 'https://portal.example/';
  let sent;
  let portalDisplays = 11;
  let portalDown = false;
  const fetchImpl = async (url, init) => {
    if (portalDown) throw Object.assign(new TypeError('fetch failed'), { cause: { code: 'ENOTFOUND' } });
    sent = { url, body: JSON.parse(init.body) };
    if (sent.body.code === 'SSG-AAAA-AAAA-AAAA-AAAA' && !sent.body.transfer) {
      return new Response(JSON.stringify({ error: 'Код уже активирован на другом сервере', transfer: { fromServer: 'old', codes: 2, displays: 7 } }), { status: 409 });
    }
    return new Response(JSON.stringify({ licenseFile: issue({ serverId: 'srv1', maxDisplays: portalDisplays, maxUsers: 3 }) }));
  };
  const lic = createLicense({ dataDir: dir, serverId: 'srv1', fetchImpl, keys: [publicKey], log: {} });
  assert.equal(lic.maxDisplays, 1);
  assert.equal(lic.maxUsers, 1);
  assert.equal(lic.license, null);

  await lic.activate('ssg 7kq2 m9xa 4tpl h8rd');
  assert.equal(sent.url, 'https://portal.example/api/activate');
  assert.deepEqual(sent.body, { code: 'SSG-7KQ2-M9XA-4TPL-H8RD', serverId: 'srv1', cloud: false });
  assert.equal(lic.maxDisplays, 11);
  assert.equal(lic.maxUsers, 3);

  await assert.rejects(lic.activate('SSG-AAAA-AAAA-AAAA-AAAA'), (e) => /другом сервере/.test(e.message) && e.transfer.fromServer === 'old');
  await assert.rejects(lic.activate('123'), /TVE-XXXX/);
  assert.equal(lic.maxDisplays, 11, 'ошибка активации не сбрасывает лицензию');

  // Перенос с другого сервера: повтор с transfer.
  portalDisplays = 18;
  await lic.activate('SSG-AAAA-AAAA-AAAA-AAAA', { transfer: true });
  assert.equal(sent.body.transfer, true);
  assert.equal(lic.maxDisplays, 18);

  // Вход по аккаунту: e-mail и пароль уходят на портал, сервер их не хранит.
  portalDisplays = 21;
  const r = await lic.login('ivan@example.ru', 'pw', { fromServer: 'old' });
  assert.equal(sent.url, 'https://portal.example/api/account/attach');
  assert.deepEqual(sent.body, { email: 'ivan@example.ru', password: 'pw', serverId: 'srv1', cloud: false, fromServer: 'old' });
  assert.deepEqual(r.servers, []);
  assert.equal(lic.maxDisplays, 21);

  // Ежедневное обновление: ключи ушли на другой сервер — лимит уменьшается.
  portalDisplays = 11;
  assert.equal(await lic.refresh(), true);
  assert.equal(sent.url, 'https://portal.example/api/license');
  assert.deepEqual(sent.body, { serverId: 'srv1', cloud: false });
  assert.equal(lic.maxDisplays, 11);
  assert.equal(lic.check.ok, true);

  // Отзыв ключа на портале: при сверке лимит уменьшается.
  portalDisplays = 6;
  await lic.refresh();
  assert.equal(lic.maxDisplays, 6);
  // Портал недоступен: последний файл действует, ошибка видна в check.
  portalDown = true;
  await assert.rejects(lic.refresh(), /Нет связи с порталом/);
  assert.equal(lic.maxDisplays, 6);
  assert.equal(lic.check.ok, false);
  assert.match(lic.check.error, /ENOTFOUND/);
  assert.ok(lic.check.okAt);
  portalDown = false;
  portalDisplays = 11;
  await lic.refresh();

  // После перезапуска лицензия читается из файла.
  const again = createLicense({ dataDir: dir, serverId: 'srv1', fetchImpl, keys: [publicKey], log: {} });
  assert.equal(again.maxDisplays, 11);
  assert.match(again.offlineUrl('SSG-7KQ2-M9XA-4TPL-H8RD'), /^https:\/\/portal\.example\/activate\?code=SSG-7KQ2-M9XA-4TPL-H8RD&server=srv1$/);

  // Файл чужого сервера не принимается и не портит текущую лицензию.
  assert.throws(() => again.install(issue({ serverId: 'srv2', maxDisplays: 99 })), /другого сервера/);
  assert.equal(again.maxDisplays, 11);

  // Файл, испорченный на диске, — бесплатный режим и понятная причина.
  fs.writeFileSync(path.join(dir, 'license.lic'), '{}');
  const broken = createLicense({ dataDir: dir, serverId: 'srv1', fetchImpl, keys: [publicKey], log: {} });
  assert.equal(broken.maxDisplays, 1);
  assert.match(broken.problem, /не файл лицензии/);
  delete process.env.LICENSE_PORTAL_URL;
});

test('сервер: лимит экранов при привязке и загрузка файла лицензии', async (t) => {
  const dir = tmp();
  const port = 20000 + Math.floor(Math.random() * 20000);
  const here = path.dirname(fileURLToPath(import.meta.url));
  const srv = spawn(process.execPath, [path.join(here, '..', 'test-support', 'with-key.js')], {
    env: { ...process.env, DATA_DIR: dir, PORT: String(port), HOST: '127.0.0.1', DISCOVERY: 'off',
      ADMIN_LOGIN: 'admin', ADMIN_PASSWORD: 'secret', TEST_LICENSE_KEY: PUB, LICENSE_PORTAL_URL: '', LOG_LEVEL: 'warn' },
    stdio: ['ignore', 'ignore', 'inherit'],
  });
  t.after(() => srv.kill());
  const base = `http://127.0.0.1:${port}`;
  for (let i = 0; ; i++) {
    try {
      await fetch(`${base}/`);
      break;
    } catch {
      if (i > 100) throw new Error('сервер не запустился');
      await new Promise((r) => setTimeout(r, 100));
    }
  }
  const call = async (p, { method = 'GET', body, token } = {}) => {
    const r = await fetch(base + p, {
      method,
      headers: { ...(body ? { 'Content-Type': 'application/json' } : {}), ...(token ? { Authorization: `Bearer ${token}` } : {}) },
      body: body && JSON.stringify(body),
    });
    return { status: r.status, data: await r.json() };
  };
  const { data: { token } } = await call('/api/admin/login', { method: 'POST', body: { login: 'admin', password: 'secret' } });
  const pair = async () => {
    const { data } = await call('/api/player/register', { method: 'POST', body: {} });
    return call('/api/admin/displays/pair', { method: 'POST', token, body: { code: data.pairCode } });
  };

  let info = (await call('/api/admin/license', { token })).data;
  assert.equal(info.maxDisplays, 1);
  assert.equal(info.usedDisplays, 0);

  assert.equal((await pair()).status, 200);
  const refused = await pair();
  assert.equal(refused.status, 402);
  assert.match(refused.data.error, /все заняты/);

  const bad = await call('/api/admin/license/file', { method: 'POST', token, body: { file: issue({ serverId: 'чужой', maxDisplays: 5 }) } });
  assert.equal(bad.status, 400);

  info = (await call('/api/admin/license/file', { method: 'POST', token, body: { file: issue({ serverId: info.serverId, maxDisplays: 3, maxUsers: 2 }) } })).data;
  assert.equal(info.maxDisplays, 3);
  assert.equal(info.maxUsers, 2);
  assert.equal(info.license.licenseId, 'L-1');
  assert.equal((await pair()).status, 200);
  assert.equal((await pair()).status, 200);
  assert.equal((await pair()).status, 402);

  // Удалённый экран освобождает место.
  const list = (await call('/api/admin/displays', { token })).data;
  await call(`/api/admin/displays/${list[0].id}`, { method: 'DELETE', token });
  assert.equal((await pair()).status, 200);

  // Администраторы: лицензия на 2 аккаунта — главный и ещё один.
  let admins = (await call('/api/admin/admins', { token })).data;
  assert.deepEqual([admins.used, admins.max], [1, 2]);
  assert.equal((await call('/api/admin/admins', { method: 'POST', token, body: { login: 'Admin', password: 'pass1' } })).status, 409);
  admins = (await call('/api/admin/admins', { method: 'POST', token, body: { login: 'olga', password: 'pass1' } })).data;
  assert.equal(admins.used, 2);
  const over = await call('/api/admin/admins', { method: 'POST', token, body: { login: 'petr', password: 'pass1' } });
  assert.equal(over.status, 402);
  assert.match(over.data.error, /все заняты/);
  assert.equal((await call('/api/admin/license', { token })).data.usedUsers, 2);

  const olga = (await call('/api/admin/login', { method: 'POST', body: { login: 'OLGA', password: 'pass1' } })).data;
  assert.equal(olga.owner, false);
  assert.equal((await call('/api/admin/displays', { token: olga.token })).status, 200);
  assert.equal((await call('/api/admin/admins', { token: olga.token })).status, 403);
  assert.equal((await call('/api/admin/license/activate', { method: 'POST', token: olga.token, body: { code: 'x' } })).status, 403);
  assert.deepEqual((await call('/api/admin/account', { token: olga.token })).data, { login: 'olga', owner: false });
  // Свой пароль администратор меняет сам; главный не трогается.
  const ch = await call('/api/admin/account', { method: 'PUT', token: olga.token, body: { currentPassword: 'pass1', login: 'olga', newPassword: 'pass2' } });
  assert.equal(ch.status, 200);
  assert.equal((await call('/api/admin/displays', { token: olga.token })).status, 401, 'старый сеанс закрыт');
  assert.equal((await call('/api/admin/displays', { token: ch.data.token })).status, 200);
  assert.equal((await call('/api/admin/displays', { token })).status, 200);
  // Главный сбрасывает пароль и удаляет администратора.
  await call(`/api/admin/admins/${admins.users[0].id}`, { method: 'PUT', token, body: { password: 'pass3' } });
  assert.equal((await call('/api/admin/login', { method: 'POST', body: { login: 'olga', password: 'pass3' } })).status, 200);
  await call(`/api/admin/admins/${admins.users[0].id}`, { method: 'DELETE', token });
  assert.equal((await call('/api/admin/login', { method: 'POST', body: { login: 'olga', password: 'pass3' } })).status, 401);
  assert.equal((await call('/api/admin/admins', { token })).data.used, 1);

  // Без портала активация кодом даёт понятную ошибку.
  const noPortal = await call('/api/admin/license/activate', { method: 'POST', token, body: { code: 'SSG-7KQ2-M9XA-4TPL-H8RD' } });
  assert.equal(noPortal.status, 400);
  assert.match(noPortal.data.error, /LICENSE_PORTAL_URL/);
});

test('ключ проверки лицензий нельзя подставить настройкой сервера', () => {
  process.env.LICENSE_PUBLIC_KEY = PUB;
  assert.match(verifyLicense(issue({ serverId: 'abc', maxDisplays: 99 }), 'abc').error, /не сходится/);
  delete process.env.LICENSE_PUBLIC_KEY;
});
