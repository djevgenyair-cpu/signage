import { test } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { openDb } from '../src/db.js';
import { GB, createStorage } from '../src/storage.js';

const { publicKey, privateKey } = crypto.generateKeyPairSync('ed25519');
const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'storage-'));
const addMedia = (db, name, size, expiresAt = null) =>
  Number(db.prepare("INSERT INTO media (name, type, filename, size, sha256, expires_at) VALUES (?, 'image', ?, ?, '', ?)").run(name, name, size, expiresAt).lastInsertRowid);

test('лимит: только в облаке, по лицензии, с учётом идущих загрузок', async () => {
  const dir = tmp();
  const db = openDb(path.join(dir, 'signage.db'));
  const license = { cloud: true, maxStorageGb: 5, storageUntil: '2027-01-31', demoUntil: null };
  const storage = createStorage({ db, license, mediaDir: dir });
  addMedia(db, 'a.png', 4 * GB);
  assert.deepEqual(await storage.info(), { used: 4 * GB, limit: 5 * GB, free: GB, until: '2027-01-31', demoUntil: null });
  assert.equal(storage.shortage(GB), 0, 'ровно до лимита помещается');
  assert.equal(storage.shortage(GB + 1), 1);

  const release = storage.reserve(GB);
  assert.equal(storage.shortage(10), 10, 'место занято идущей загрузкой');
  release();
  release();
  assert.equal(storage.shortage(GB), 0, 'повторное освобождение ничего не меняет');

  license.maxStorageGb = 1; // тариф закончился: файлы остаются, свободного места нет
  assert.equal((await storage.info()).free, 0);
  assert.equal(storage.shortage(1), 3 * GB + 1);

  license.cloud = false;
  assert.equal(storage.shortage(1000 * GB), 0, 'на своём сервере лимита нет');
  const own = await storage.info();
  assert.equal(own.limit, null);
  assert.ok(own.free > 0);
});

test('на удаление предлагаются сначала истёкшие, потом неиспользуемые, потом старые', () => {
  const dir = tmp();
  const db = openDb(path.join(dir, 'signage.db'));
  const storage = createStorage({ db, license: { cloud: true, maxStorageGb: 1 }, mediaDir: dir });
  const old = addMedia(db, 'old.png', 1);
  const unused = addMedia(db, 'unused.png', 1);
  const expired = addMedia(db, 'expired.png', 1, '2020-01-01T00:00:00.000Z');
  const p = db.prepare("INSERT INTO playlists (name) VALUES ('p')").run().lastInsertRowid;
  for (const pos of [0, 1]) db.prepare('INSERT INTO playlist_items (playlist_id, media_id, position) VALUES (?, ?, ?)').run(p, old, pos);
  assert.deepEqual(storage.candidates().map((m) => [m.id, m.expired, m.playlists]), [[expired, true, 0], [unused, false, 0], [old, false, 1]]);
});

test('облачный сервер: загрузка сверх лимита отклоняется, после удаления проходит', async (t) => {
  const dir = tmp();
  const port = 20000 + Math.floor(Math.random() * 20000);
  const here = path.dirname(fileURLToPath(import.meta.url));
  const srv = spawn(process.execPath, [path.join(here, '..', 'test-support', 'with-key.js')], {
    env: { ...process.env, DATA_DIR: dir, PORT: String(port), HOST: '127.0.0.1', DISCOVERY: 'off', TVIZION_CLOUD: 'on', /* так переменная называлась до 0.7.0 */
      ADMIN_LOGIN: 'admin', ADMIN_PASSWORD: 'secret', TEST_LICENSE_KEY: publicKey.export({ type: 'spki', format: 'der' }).toString('base64url'),
      LICENSE_PORTAL_URL: '', LOG_LEVEL: 'warn' },
    stdio: ['ignore', 'ignore', 'inherit'],
  });
  t.after(() => srv.kill());
  const base = `http://127.0.0.1:${port}`;
  for (let i = 0; ; i++) {
    try { await fetch(base); break; } catch { if (i > 100) throw new Error('сервер не запустился'); await new Promise((r) => setTimeout(r, 100)); }
  }
  let token;
  const call = async (p, body) => {
    const form = body instanceof FormData;
    const r = await fetch(`${base}/api/admin${p}`, { method: body ? 'POST' : 'GET',
      headers: { ...(body && !form ? { 'Content-Type': 'application/json' } : {}), ...(token ? { Authorization: `Bearer ${token}` } : {}) },
      body: form ? body : body && JSON.stringify(body) });
    return { status: r.status, data: await r.json() };
  };
  token = (await call('/login', { login: 'admin', password: 'secret' })).data.token;
  const upload = (name, size) => {
    const fd = new FormData();
    fd.append('file', new Blob([Buffer.alloc(size)], { type: 'image/png' }), name);
    return call('/media', fd);
  };
  assert.equal((await call('/storage')).data.limit, GB, 'без лицензии — 1 ГБ');

  // Почти весь гигабайт занят записью в базе: сам файл такого размера для проверки не нужен.
  const db = openDb(path.join(dir, 'signage.db'));
  const big = addMedia(db, 'big.png', GB - 10_000);
  const refused = await upload('new.png', 50_000);
  assert.equal(refused.status, 413);
  assert.ok(refused.data.shortage > 30_000 && refused.data.shortage <= 40_000);
  // Мелкий перебор виден только по точному размеру.
  const exact = await upload('new.png', 10_001);
  assert.deepEqual([exact.status, exact.data.shortage], [413, 1]);
  assert.deepEqual(fs.readdirSync(path.join(dir, 'media')), [], 'недогруженные файлы не остаются на диске');
  assert.equal((await upload('fits.png', 10_000)).status, 200);

  // Лицензия с большим местом снимает нехватку.
  const { serverId } = (await call('/license')).data;
  const data = Buffer.from(JSON.stringify({ serverId, maxDisplays: 1, maxUsers: 1, maxStorageGb: 5, storageUntil: '2027-01-31', codes: [], issuedAt: '2027-01-01' }));
  const file = JSON.stringify({ license: data.toString('base64url'), sig: crypto.sign(null, data, privateKey).toString('base64url') });
  assert.equal((await call('/license/file', { file })).data.maxStorageGb, 5);
  assert.equal((await upload('new.png', 50_000)).status, 200);
  assert.equal((await call('/storage')).data.until, '2027-01-31');
  await call('/media/delete', { ids: [big] });
  assert.equal((await call('/storage')).data.used, 60_000);
});
