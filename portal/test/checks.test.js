import { test } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { buildPortal } from '../src/app.js';
import { createLicense } from '../../server/src/license.js';

const HOUR = 3600_000;
const DAY = 24 * HOUR;
const ID = 'a1b2c3d4e5f60718';
const PROOF = 'ab'.repeat(32);
const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'checks-'));

/** Портал и настоящие лицензии серверов, время общее. down — у сервера нет интернета. */
async function setup(t) {
  let time = Date.parse('2027-01-01T00:00:00Z');
  const { app, store, signingKey } = await buildPortal({ dataDir: tmp(), adminLogin: 'owner', adminPassword: 'pw', clock: () => time });
  t.after(() => app.close());
  // Время в тестах своё, а лимит запросов считает настоящее: каждый запрос идёт с нового адреса.
  let n = 0;
  const remoteAddress = () => `203.0.${(n >> 8) & 255}.${n++ & 255}`;
  const call = async (method, url, payload, token) => {
    const r = await app.inject({ method, url, payload, remoteAddress: remoteAddress(), headers: token ? { authorization: `Bearer ${token}` } : {} });
    return { status: r.statusCode, data: r.headers['content-type']?.includes('json') ? r.json() : r.body };
  };
  const { data: { token } } = await call('POST', '/api/admin/login', { login: 'owner', password: 'pw' });
  const admin = (method, url, payload) => call(method, `/api/admin${url}`, payload, token);
  const key = async (displays = 9) => (await admin('POST', '/codes', { customerName: 'Тест', displays })).data[0].code;
  const keys = [crypto.createPublicKey(signingKey.privateKey)];
  const server = (dir = tmp(), { id = ID, proof = PROOF } = {}) => {
    const net = { down: false, loseAnswer: false };
    const fetchImpl = async (url, init) => {
      if (net.down) throw new TypeError('fetch failed');
      const r = await app.inject({ method: 'POST', url: new URL(url).pathname, payload: init.body, headers: init.headers, remoteAddress: remoteAddress() });
      if (net.loseAnswer) throw new TypeError('ответ потерян');
      return new Response(r.body, { status: r.statusCode });
    };
    const make = () => createLicense({ dataDir: dir, serverId: id, proof, fetchImpl, keys, now: () => time, log: {} });
    const s = { dir, net, lic: make(), restart: () => (s.lic = make()), copy: () => {
      const to = tmp();
      fs.cpSync(dir, to, { recursive: true });
      return server(to, { id, proof });
    } };
    return s;
  };
  process.env.LICENSE_PORTAL_URL = 'https://portal.example';
  t.after(() => delete process.env.LICENSE_PORTAL_URL);
  return { store, call, admin, key, server, pass: (ms) => (time += ms), log: () => store.db.prepare('SELECT action FROM log').all().map((r) => r.action) };
}

test('лицензия действует 30 дней без сверки и возвращается после неё', async (t) => {
  const p = await setup(t);
  const a = p.server();
  await a.lic.activate(await p.key());
  assert.equal(a.lic.maxDisplays, 10);
  a.net.down = true;
  p.pass(15 * DAY);
  assert.equal(a.lic.notice, null);
  p.pass(2 * DAY);
  assert.equal(a.lic.notice.kind, 'soon');
  p.pass(12 * DAY);
  assert.equal(a.lic.maxDisplays, 10);
  p.pass(DAY);
  assert.equal(a.lic.maxDisplays, 1);
  assert.equal(a.lic.notice.kind, 'stale');
  p.pass(-20 * DAY);
  a.restart();
  assert.equal(a.lic.maxDisplays, 1, 'перевод часов назад не помогает');
  p.pass(20 * DAY);
  a.net.down = false;
  await a.lic.refresh();
  assert.equal(a.lic.maxDisplays, 10);
  assert.equal(a.lic.notice, null);
});

test('часы, убежавшие вперёд, не портят лицензию навсегда', async (t) => {
  const p = await setup(t);
  const a = p.server();
  await a.lic.activate(await p.key());
  p.pass(3000 * DAY);
  assert.equal(a.lic.maxDisplays, 1);
  p.pass(-3000 * DAY + HOUR);
  assert.equal(a.lic.maxDisplays, 1);
  await a.lic.refresh();
  assert.equal(a.lic.maxDisplays, 10);
});

test('файл прежней версии: 30 дней идут с обновления сервера', () => {
  const { privateKey, publicKey } = crypto.generateKeyPairSync('ed25519');
  const data = Buffer.from(JSON.stringify({ serverId: ID, maxDisplays: 5, issuedAt: '2026-01-01T00:00:00Z' }));
  const dir = tmp();
  fs.writeFileSync(path.join(dir, 'license.lic'), JSON.stringify({ license: data.toString('base64url'), sig: crypto.sign(null, data, privateKey).toString('base64url') }));
  let time = Date.parse('2027-01-01T00:00:00Z');
  const lic = createLicense({ dataDir: dir, serverId: ID, keys: [publicKey], now: () => time, log: {} });
  assert.equal(lic.maxDisplays, 5);
  time += 29 * DAY;
  assert.equal(lic.maxDisplays, 5);
  time += DAY;
  assert.equal(lic.maxDisplays, 1);
});

test('переезд, резервная копия и потерянный ответ — не копия', async (t) => {
  const p = await setup(t);
  const a = p.server();
  await a.lic.activate(await p.key());
  const backup = a.copy();
  for (let i = 0; i < 5; i++) p.pass(HOUR), await a.lic.refresh();

  // Переезд: новый сервер включили, старый выключили; через неделю вернулись на старый.
  const b = a.copy();
  for (let i = 0; i < 5; i++) p.pass(HOUR), await b.lic.refresh();
  for (let i = 0; i < 5; i++) p.pass(HOUR), await a.lic.refresh();
  // Восстановили из старой резервной копии.
  for (let i = 0; i < 5; i++) p.pass(HOUR), await backup.lic.refresh();
  assert.equal(backup.lic.copy, null);

  // Ответы портала теряются раз за разом.
  for (let i = 0; i < 10; i++) {
    p.pass(HOUR);
    backup.net.loseAnswer = i % 2 === 0;
    await backup.lic.refresh().catch(() => {});
  }
  assert.equal(backup.lic.copy, null);
  assert.equal(backup.lic.maxDisplays, 10);
  assert.ok(!p.log().includes('copy'));
});

test('копия: предупреждение, приостановка через 14 дней, лицензия остаётся на одном', async (t) => {
  const p = await setup(t);
  const a = p.server();
  await a.lic.activate(await p.key());
  p.pass(HOUR);
  await a.lic.refresh();
  const b = a.copy();
  const both = async (hours) => {
    for (let i = 0; i < hours; i += 6) {
      p.pass(6 * HOUR);
      await a.lic.refresh();
      await b.lic.refresh();
    }
  };
  await both(24);
  assert.equal(a.lic.copy.state, 'warn');
  assert.equal(b.lic.copy.state, 'warn');
  assert.equal(b.lic.copy.others.length, 1);
  assert.equal(a.lic.maxDisplays, 10, 'пока только предупреждение');
  let [srv] = (await p.admin('GET', '/servers')).data;
  assert.equal(srv.places.length, 2);
  assert.equal(srv.copy.limited, false);

  await both(15 * 24);
  assert.equal(a.lic.copy.state, 'limited');
  assert.equal(a.lic.maxDisplays, 1);
  assert.equal(b.lic.maxDisplays, 1);
  assert.equal(b.lic.notice.kind, 'copy');

  await b.lic.refresh({ claim: true });
  assert.equal(b.lic.maxDisplays, 10);
  assert.equal(b.lic.copy, null);
  await both(24);
  assert.equal(a.lic.maxDisplays, 1);
  assert.equal(a.lic.copy.state, 'elsewhere');
  assert.equal(b.lic.maxDisplays, 10);
  assert.equal(b.lic.copy, null);

  // Потерянный ответ не возвращает лицензию закрытой копии.
  a.net.loseAnswer = true;
  await a.lic.refresh().catch(() => {});
  a.net.loseAnswer = false;
  await a.lic.refresh();
  assert.equal(a.lic.maxDisplays, 1);
  // Ввод того же кода тоже.
  await a.lic.activate(a.lic.license.codes[0]);
  assert.equal(a.lic.maxDisplays, 1);

  // Продавец решил, что это не копия.
  assert.equal((await p.admin('POST', `/servers/${ID}/not-copy`)).status, 200);
  await a.lic.refresh();
  assert.equal(a.lic.maxDisplays, 10);
});

test('копию выключили вовремя: лицензия не приостанавливается', async (t) => {
  const p = await setup(t);
  const a = p.server();
  await a.lic.activate(await p.key());
  p.pass(HOUR);
  await a.lic.refresh();
  const b = a.copy();
  for (let i = 0; i < 6; i++) p.pass(HOUR), await a.lic.refresh(), await b.lic.refresh();
  assert.equal(a.lic.copy.state, 'warn');
  for (let i = 0; i < 60; i++) p.pass(DAY), await b.lic.refresh();
  assert.equal(b.lic.copy, null);
  assert.equal(b.lic.maxDisplays, 10);
});

test('копию, которую подключают к интернету раз в месяц, портал тоже находит', async (t) => {
  const p = await setup(t);
  const a = p.server();
  await a.lic.activate(await p.key());
  p.pass(HOUR);
  await a.lic.refresh();
  const b = a.copy();
  for (let i = 0; i < 5; i++) {
    p.pass(28 * DAY);
    await a.lic.refresh();
    p.pass(HOUR);
    await b.lic.refresh();
  }
  assert.equal(a.lic.maxDisplays, 1);
  assert.equal(b.lic.maxDisplays, 1);
});

test('посторонний не может изобразить копию чужого сервера', async (t) => {
  const p = await setup(t);
  const a = p.server();
  await a.lic.activate(await p.key());
  const fake = p.server(tmp(), { proof: 'cd'.repeat(32) });
  fs.copyFileSync(path.join(a.dir, 'license.lic'), path.join(fake.dir, 'license.lic'));
  fake.restart();
  for (let i = 0; i < 20 * 24; i += 6) {
    p.pass(6 * HOUR);
    await a.lic.refresh();
    await fake.lic.refresh({ claim: true });
  }
  assert.equal(a.lic.copy, null);
  assert.equal(a.lic.maxDisplays, 10);
});

test('сервер без интернета: файл на год, ключи переносит продавец', async (t) => {
  const p = await setup(t);
  const code = await p.key();
  const a = p.server();
  a.net.down = true;
  const file = async () => (await p.call('POST', '/activate', { code, server: ID })).data;
  a.lic.install(await file());
  assert.equal(a.lic.confirm.offline, false);
  assert.equal((await p.admin('PUT', `/servers/${ID}/offline`, { offline: true })).status, 200);
  a.lic.install(await file());
  assert.equal(a.lic.confirm.offline, true);
  p.pass(364 * DAY);
  assert.equal(a.lic.maxDisplays, 10);
  assert.equal(a.lic.notice.kind, 'soon');
  p.pass(DAY);
  assert.equal(a.lic.maxDisplays, 1);
  const old = fs.readFileSync(path.join(a.dir, 'license.lic'), 'utf8');
  assert.throws(() => a.lic.install(old), /Срок действия/);
  a.lic.install(await file());
  assert.equal(a.lic.maxDisplays, 10);

  const other = p.server(tmp(), { id: 'ffffffffffffffff', proof: 'ef'.repeat(32) });
  await assert.rejects(other.lic.activate(code, { transfer: true }), /без интернета/);
  await p.admin('PUT', `/servers/${ID}/offline`, { offline: false });
  await other.lic.activate(code, { transfer: true });
  assert.equal(other.lic.maxDisplays, 10);
});

test('страница активации не выдаёт файл серверу, который сверяется сам', async (t) => {
  const p = await setup(t);
  const a = p.server();
  const code = await p.key();
  await a.lic.activate(code);
  const page = () => p.call('POST', '/activate', { code, server: ID });
  assert.equal((await page()).status, 409);
  const fresh = await p.call('POST', '/activate', { code: await p.key(1), server: ID });
  assert.equal(fresh.status, 200, 'новый ключ активировать можно');
  p.pass(15 * DAY);
  assert.equal((await page()).status, 200, 'интернет пропал две недели назад');
});
