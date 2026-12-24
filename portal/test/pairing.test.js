import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { buildPortal } from '../src/app.js';
import { clientKey, trustProxy } from '../src/net.js';
import { normalizeServerUrl } from '../src/pairing.js';

const here = path.dirname(fileURLToPath(import.meta.url));
const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'pairing-'));
const SRV = 'a1b2c3d4e5f60718';
const TICKET = 'x'.repeat(43);

async function startPortal(t) {
  const { app, store } = await buildPortal({ dataDir: tmp(), adminLogin: 'owner', adminPassword: 'pw', sendCode: async () => {} });
  await app.listen({ port: 0, host: '127.0.0.1' });
  t.after(() => app.close());
  const base = `http://127.0.0.1:${app.server.address().port}`;
  const post = async (p, body, headers = {}) => {
    const r = await fetch(base + p, { method: 'POST', headers: { 'Content-Type': 'application/json', ...headers }, body: JSON.stringify(body) });
    return { status: r.status, data: await r.json() };
  };
  return { base, post, db: store.db };
}

test('адрес клиента: прокси, IPv6, внешний адрес сервера', () => {
  for (const ip of [undefined, '127.0.0.1', '::1', '::ffff:172.17.0.1', '192.168.1.5', 'fd00::1']) assert.equal(trustProxy(ip), true, ip);
  for (const ip of ['203.0.113.7', '::ffff:203.0.113.7', '2001:db8::1', '172.32.0.1', 'мусор']) assert.equal(trustProxy(ip), false, ip);
  assert.equal(clientKey('2001:db8:1:2:aaaa::1'), clientKey('2001:0db8:1:2:bbbb:cccc:dddd:eeee'));
  assert.notEqual(clientKey('2001:db8:1:2::1'), clientKey('2001:db8:1:3::1'));
  assert.equal(clientKey('::ffff:203.0.113.7'), '203.0.113.7');

  assert.equal(normalizeServerUrl(' https://Signage.Example.ru/ '), 'https://signage.example.ru');
  assert.equal(normalizeServerUrl('http://10.0.0.5:8080'), 'http://10.0.0.5:8080');
  assert.equal(normalizeServerUrl('https://example.ru/tv/'), 'https://example.ru/tv');
  for (const bad of ['', 'signage.example.ru', 'ftp://a.ru', 'javascript:alert(1)', 'https://u:p@a.ru', 'https://a.ru/?x=1', 'http://localhost:8080', 'http://127.0.0.1', `https://${'a'.repeat(200)}.ru`]) {
    assert.equal(normalizeServerUrl(bad), null, bad);
  }
});

test('код: выдача, ввод на сервере, адрес получает только плеер и только один раз', async (t) => {
  const { post, db } = await startPortal(t);
  const { data: s } = await post('/api/pair/start', { platform: 'android' });
  assert.match(s.code, /^[A-HJKMNP-Z2-9]{8}$/);
  assert.deepEqual((await post('/api/pair/poll', { secret: s.secret })).data, { status: 'waiting' });
  assert.equal((await post('/api/pair/poll', { secret: s.code })).status, 410, 'по коду с экрана адрес не узнать');
  assert.equal((await post('/api/pair/poll', {})).status, 410);

  const claim = (body) => post('/api/pair/claim', { code: s.code, url: 'https://tv.example.ru/', serverId: SRV, ticket: TICKET, ...body });
  assert.equal((await claim({ url: 'ftp://x' })).status, 400);
  assert.equal((await claim({ serverId: 'нет' })).status, 400);
  assert.equal((await claim({ ticket: 'short' })).status, 400);
  const ok = await claim({ code: `${s.code.slice(0, 4).toLowerCase()}-${s.code.slice(4)}` });
  assert.deepEqual(ok, { status: 200, data: { ok: true, platform: 'android' } });

  const claimed = { status: 'claimed', url: 'https://tv.example.ru', serverId: SRV, ticket: TICKET };
  assert.deepEqual((await post('/api/pair/poll', { secret: s.secret })).data, claimed);
  // Другой сервер не может подменить адрес, даже зная код.
  assert.equal((await claim({ url: 'https://evil.example', serverId: 'ffffffffffffffff' })).status, 404);
  assert.deepEqual((await post('/api/pair/poll', { secret: s.secret })).data, claimed);

  db.exec("UPDATE pair_requests SET expires_at = datetime('now', '-1 second')");
  assert.equal((await post('/api/pair/poll', { secret: s.secret })).status, 410);
  const { data: old } = await post('/api/pair/start', {});
  db.exec("UPDATE pair_requests SET expires_at = datetime('now', '-1 second')");
  assert.equal((await claim({ code: old.code })).status, 404, 'устаревший код не принимается');
});

test('подбор кода: лимит не обходится подменой X-Forwarded-For', async (t) => {
  const { post } = await startPortal(t);
  const { data: s } = await post('/api/pair/start', {});
  // Прокси дописывает настоящий адрес в конец, всё левее присылает сам клиент.
  const claim = (code, xff) => post('/api/pair/claim', { code, url: 'https://tv.example.ru', serverId: SRV, ticket: TICKET }, { 'X-Forwarded-For': xff });
  for (let i = 0; i < 10; i++) assert.equal((await claim('AAAAAAAA', `1.2.3.${i}, 203.0.113.7`)).status, 404);
  assert.equal((await claim(s.code, '9.9.9.9, 203.0.113.7')).status, 429, 'заблокирован даже верный код');
  assert.equal((await claim(s.code, '198.51.100.4')).status, 200, 'другим серверам это не мешает');

  const login = (i) => post('/api/admin/login', { login: 'owner', password: 'x' }, { 'X-Forwarded-For': `1.2.3.${i}, 203.0.113.7` });
  for (let i = 0; i < 5; i++) assert.equal((await login(i)).status, 401);
  assert.equal((await login(6)).status, 429);
});

test('от начала до конца: код с экрана в админке сервера → экран подключён', async (t) => {
  const { base: portal, post } = await startPortal(t);
  const port = 20000 + Math.floor(Math.random() * 20000);
  const srv = spawn(process.execPath, [path.join(here, '..', '..', 'server', 'src', 'index.js')], {
    env: { ...process.env, DATA_DIR: tmp(), PORT: String(port), HOST: '127.0.0.1', DISCOVERY: 'off', ADMIN_LOGIN: 'admin',
      ADMIN_PASSWORD: 'secret', LICENSE_PORTAL_URL: portal, LOG_LEVEL: 'warn' },
    stdio: ['ignore', 'ignore', 'inherit'],
  });
  t.after(() => srv.kill());
  const base = `http://127.0.0.1:${port}`;
  for (let i = 0; i < 100; i++) {
    if (await fetch(base).then((r) => r.ok, () => false)) break;
    await new Promise((r) => setTimeout(r, 100));
  }
  let token;
  const call = async (method, p, body, auth = token) => {
    const r = await fetch(base + p, {
      method,
      headers: { ...(body ? { 'Content-Type': 'application/json' } : {}), ...(auth ? { Authorization: `Bearer ${auth}` } : {}) },
      body: body && JSON.stringify(body),
    });
    return { status: r.status, data: await r.json() };
  };
  token = (await call('POST', '/api/admin/login', { login: 'admin', password: 'secret' })).data.token;
  const { data: groups } = await call('GET', '/api/admin/groups');
  const { data: s } = await post('/api/pair/start', { platform: 'linux' });
  const pair = (code) => call('POST', '/api/admin/displays/pair', { code, name: 'Холл', groupId: groups[0].id });

  // Без внешнего адреса сервер код не отправляет.
  let r = await pair(s.code);
  assert.equal(r.status, 409);
  assert.equal(r.data.needPublicUrl, true);
  assert.equal((await call('PUT', '/api/admin/public-url', { url: 'http://localhost:1' })).status, 400);
  r = await call('PUT', '/api/admin/public-url', { url: 'http://signage.invalid/' });
  assert.equal(r.data.publicUrl, 'http://signage.invalid');
  assert.match(r.data.warning, /не удалось проверить/i);

  assert.match((await pair('ZZZZ-ZZZZ')).data.error, /Код не найден/);
  assert.equal((await call('GET', '/api/admin/displays/pending')).data.length, 0, 'неверный код не оставляет ожидания');
  r = await pair(`${s.code.slice(0, 4)}-${s.code.slice(4)}`);
  assert.deepEqual(r, { status: 200, data: { connecting: true } });
  r = await call('GET', '/api/admin/displays/pending');
  assert.equal(r.data.length, 1);
  assert.equal(r.data[0].connecting, true);
  assert.equal(r.data[0].code, s.code);

  const { data: got } = await post('/api/pair/poll', { secret: s.secret });
  assert.equal(got.status, 'claimed');
  assert.equal(got.url, 'http://signage.invalid');
  const reg = await call('POST', '/api/player/register', { platform: 'linux', ticket: got.ticket }, null);
  assert.equal(reg.data.serverId, got.serverId);
  assert.equal(reg.data.pairCode, null);
  assert.equal((await call('GET', '/api/player/manifest', null, reg.data.token)).data.status, 'ok');
  const { data: displays } = await call('GET', '/api/admin/displays');
  assert.deepEqual(displays.map((d) => [d.name, d.groupId]), [['Холл', groups[0].id]]);
  assert.equal((await call('GET', '/api/admin/displays/pending')).data.length, 0);

  // Ответ потерялся, плеер повторил запрос — тот же экран, а не второй.
  assert.equal((await call('POST', '/api/player/register', { ticket: got.ticket }, null)).data.token, reg.data.token);
  // Чужой ticket ничего не даёт: обычный экран в ожидании.
  const bad = await call('POST', '/api/player/register', { ticket: 'y'.repeat(43) }, null);
  assert.match(bad.data.pairCode, /^\w{6}$/);
  // Все места заняты — код не отправляется на портал.
  const { data: s2 } = await post('/api/pair/start', {});
  assert.equal((await pair(s2.code)).status, 402);
  assert.equal((await post('/api/pair/poll', { secret: s2.secret })).data.status, 'waiting');
});
