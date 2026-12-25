import { test } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { createSubscription } from '../src/subscription.js';

const at = (license, time) => createSubscription({ license: { cloud: true, storageUntil: null, demoUntil: null, ...license }, now: () => Date.parse(time) });

test('срок тарифа: предупреждение, отсрочка, конец', () => {
  const status = (time) => at({ storageUntil: '2027-01-31' }, time).state().status;
  assert.equal(status('2027-01-17T23:59:00Z'), 'active');
  assert.equal(status('2027-01-18T00:00:00Z'), 'ending');
  assert.equal(status('2027-01-31T23:59:00Z'), 'ending', 'последний день оплачен целиком');
  assert.equal(status('2027-02-01T00:00:00Z'), 'grace');
  assert.equal(status('2027-02-03T23:59:00Z'), 'grace');
  assert.equal(status('2027-02-04T00:00:00Z'), 'expired');
  const s = at({ storageUntil: '2027-01-31' }, '2027-01-31T10:00:00Z').state();
  assert.deepEqual([s.kind, s.until, s.graceUntil, s.daysLeft], ['tariff', '2027-01-31', '2027-02-03', 1]);
});

test('демо кончается без отсрочки, а оплаченный тариф важнее срока демо', () => {
  const demoUntil = '2027-01-31T12:00:00.000Z';
  assert.equal(at({ demoUntil }, '2027-01-31T11:59:00Z').state().status, 'ending');
  assert.equal(at({ demoUntil }, '2027-01-31T12:00:00Z').state().status, 'expired');
  assert.equal(at({ demoUntil, storageUntil: '2027-03-31' }, '2027-02-10T00:00:00Z').state().status, 'active');
  assert.equal(at({}, '2027-01-01T00:00:00Z').state().status, 'none');
  assert.equal(at({ cloud: false, storageUntil: '2020-01-01' }, '2027-01-01T00:00:00Z').state(), null, 'на своём сервере подписки нет');
});

test('строка на экранах — только если портал подтвердил конец срока', () => {
  const notice = (issuedAt, time, extra = {}) => at({ storageUntil: '2027-01-31', license: { issuedAt }, ...extra }, time).screenNotice();
  assert.equal(notice('2027-02-03T23:30:00Z', '2027-02-03T23:40:00Z'), null, 'в отсрочку строки нет');
  assert.equal(notice('2027-01-20T00:00:00Z', '2027-02-10T00:00:00Z'), null, 'портал недоступен с января: об оплате могли не узнать');
  assert.match(notice('2027-02-04T00:10:00Z', '2027-02-04T00:20:00Z'), /истёк.*оплатить подписку/);
  assert.equal(notice('2027-02-04T00:10:00Z', '2027-02-04T00:20:00Z', { storageUntil: '2027-02-28' }), null, 'после оплаты строка исчезает');
  assert.equal(notice('2027-02-04T00:10:00Z', '2027-02-04T00:20:00Z', { cloud: false }), null);
  assert.equal(at({ storageUntil: '2027-01-31', license: null }, '2027-03-01T00:00:00Z').screenNotice(), null);
});

test('плеер получает строку и теряет её после оплаты, version не меняется', async (t) => {
  const { publicKey, privateKey } = crypto.generateKeyPairSync('ed25519');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'subscription-'));
  const port = 20000 + Math.floor(Math.random() * 20000);
  const srv = spawn(process.execPath, [fileURLToPath(new URL('../test-support/with-key.js', import.meta.url))], {
    env: { ...process.env, DATA_DIR: dir, PORT: String(port), HOST: '127.0.0.1', DISCOVERY: 'off', TVEASY_CLOUD: 'on', ADMIN_LOGIN: 'admin', ADMIN_PASSWORD: 'secret',
      TEST_LICENSE_KEY: publicKey.export({ type: 'spki', format: 'der' }).toString('base64url'), LICENSE_PORTAL_URL: '', LOG_LEVEL: 'warn' },
    stdio: ['ignore', 'ignore', 'inherit'],
  });
  t.after(() => { srv.kill(); fs.rmSync(dir, { recursive: true, force: true }); });
  const base = `http://127.0.0.1:${port}/api`;
  for (let i = 0; ; i++) {
    try { await fetch(base); break; } catch { if (i > 100) throw new Error('сервер не запустился'); await new Promise((r) => setTimeout(r, 100)); }
  }
  const call = async (p, { body, token } = {}) => (await fetch(base + p, {
    method: body ? 'POST' : 'GET',
    headers: { ...(body ? { 'Content-Type': 'application/json' } : {}), ...(token ? { Authorization: `Bearer ${token}` } : {}) },
    body: body && JSON.stringify(body),
  })).json();
  const { token } = await call('/admin/login', { body: { login: 'admin', password: 'secret' } });
  const { serverId, subscription } = await call('/admin/subscription', { token });
  assert.equal(subscription.status, 'none');
  const pay = (storageUntil) => {
    const data = Buffer.from(JSON.stringify({ serverId, maxDisplays: 2, maxUsers: 1, maxStorageGb: 5, storageUntil, codes: [], issuedAt: new Date().toISOString() }));
    return call('/admin/license/file', { token, body: { file: JSON.stringify({ license: data.toString('base64url'), sig: crypto.sign(null, data, privateKey).toString('base64url') }) } });
  };
  const player = await call('/player/register', { body: {} });
  await call('/admin/displays/pair', { token, body: { code: player.pairCode, name: 'Касса' } });

  await pay('2020-01-31');
  const unpaid = await call('/player/manifest', { token: player.token });
  assert.match(unpaid.notice, /оплатить подписку/);
  assert.equal((await call('/admin/subscription', { token })).subscription.status, 'expired');

  await pay('2099-01-31');
  const paid = await call('/player/manifest', { token: player.token });
  assert.equal(paid.notice, null);
  assert.equal(paid.version, unpaid.version, 'показ не перезапускается');
});
