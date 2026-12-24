import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { backupAll, msUntil } from '../src/cloud-backup.js';

const quiet = { info() {}, error() {} };

function start(t, dir, port) {
  const srv = spawn(process.execPath, [fileURLToPath(new URL('../src/index.js', import.meta.url))], {
    env: {
      ...process.env, DATA_DIR: dir, PORT: String(port), DISCOVERY: 'off', LICENSE_PORTAL_URL: '', TVIZION_CLOUD: 'on',
      PUBLIC_URL: 'https://romashka.example.ru/', ADMIN_LOGIN: 'a@b.ru', ADMIN_PASSWORD: 'right-pass',
    },
    stdio: 'ignore',
  });
  t.after(() => srv.kill());
  const base = `http://127.0.0.1:${port}`;
  return {
    async ready() {
      for (let i = 0; i < 80; i++) {
        if (await fetch(base).then((r) => r.ok, () => false)) return;
        await new Promise((r) => setTimeout(r, 100));
      }
      throw new Error('сервер не запустился');
    },
    async login() {
      const r = await fetch(`${base}/api/admin/login`, {
        method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ login: 'a@b.ru', password: 'right-pass' }),
      });
      return (await r.json()).token;
    },
    async api(token, p, opts = {}) {
      return fetch(`${base}/api${p}`, { ...opts, headers: { ...opts.headers, authorization: `Bearer ${token}` } });
    },
  };
}

test('копия работающего облачного сервера запускается с тем же номером, файлами и адресом', async (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'tvizion-cloud-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const src = path.join(root, 'clients', 'romashka');
  fs.mkdirSync(src, { recursive: true });
  fs.mkdirSync(path.join(root, 'clients', '@eaDir'));
  fs.mkdirSync(path.join(root, 'clients', 'pusto'));

  const a = start(t, src, 18095);
  await a.ready();
  const token = await a.login();
  const form = new FormData();
  form.append('file', new Blob(['картинка'], { type: 'image/png' }), 'a.png');
  assert.equal((await a.api(token, '/admin/media', { method: 'POST', body: form })).status, 200);
  const info = await (await a.api(token, '/admin/info')).json();
  assert.equal(info.publicUrl, 'https://romashka.example.ru');
  assert.deepEqual(info.addresses, ['https://romashka.example.ru']);
  const { serverId } = await (await a.api(token, '/player/hello')).json();

  // Сервер работает, база открыта им в режиме WAL.
  assert.deepEqual(backupAll(root, { log: quiet }), { done: ['romashka'], failed: [] });
  const latest = path.join(root, 'backups', 'latest', 'romashka');
  assert.equal(fs.statSync(path.join(latest, 'secret')).mode & 0o044, 0o044);

  const b = start(t, latest, 18096);
  await b.ready();
  const token2 = await b.login();
  assert.equal((await (await b.api(token2, '/player/hello')).json()).serverId, serverId);
  const [m] = await (await b.api(token2, '/admin/media')).json();
  assert.equal(await (await b.api(token2, `/admin/media/${m.id}/file`)).text(), 'картинка');
});

test('хранятся последние дни, а при ошибке старые копии остаются', (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'tvizion-cloud-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const days = path.join(root, 'backups', 'days');
  for (const d of ['2026-01-01', '2026-01-02', '2026-01-03']) fs.mkdirSync(path.join(days, d), { recursive: true });
  const bad = path.join(root, 'clients', 'bad');
  fs.mkdirSync(bad, { recursive: true });
  fs.writeFileSync(path.join(bad, 'signage.db'), 'это не база');
  const good = path.join(root, 'backups', 'latest', 'bad');
  fs.mkdirSync(good, { recursive: true });
  const now = new Date(2026, 0, 4, 3, 30);
  assert.deepEqual(backupAll(root, { keepDays: 2, now, log: quiet }), { done: [], failed: ['bad'] });
  assert.ok(fs.existsSync(path.join(days, '2026-01-01')));
  assert.ok(fs.existsSync(good), 'прежняя копия не должна пропасть');
});

test('время следующей копии', () => {
  assert.equal(msUntil('03:30', new Date(2026, 0, 4, 3, 0)), 30 * 60_000);
  assert.equal(msUntil('03:30', new Date(2026, 0, 4, 3, 30)), 24 * 3600_000);
});
