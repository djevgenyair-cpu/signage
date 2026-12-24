import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const PORT = 18093;
const base = `http://127.0.0.1:${PORT}`;

test('за обратным прокси: пауза после неверных паролей не обходится подменой X-Forwarded-For', async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'signage-proxy-'));
  const srv = spawn(process.execPath, [fileURLToPath(new URL('../src/index.js', import.meta.url))], {
    env: { ...process.env, DATA_DIR: dir, PORT: String(PORT), DISCOVERY: 'off', LICENSE_PORTAL_URL: '', ADMIN_LOGIN: 'a@b.ru', ADMIN_PASSWORD: 'right-pass' },
    stdio: 'ignore',
  });
  t.after(() => {
    srv.kill();
    fs.rmSync(dir, { recursive: true, force: true });
  });
  for (let i = 0; i < 50; i++) {
    if (await fetch(base).then((r) => r.ok, () => false)) break;
    await new Promise((r) => setTimeout(r, 100));
  }
  // Прокси дописывает настоящий адрес клиента в конец; всё, что левее, присылает сам клиент.
  const login = async (password, xff) =>
    (await fetch(`${base}/api/admin/login`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-forwarded-for': xff },
      body: JSON.stringify({ login: 'a@b.ru', password }),
    })).status;

  for (let i = 0; i < 5; i++) assert.equal(await login('wrong', `1.2.3.${i}, 203.0.113.7`), 401);
  assert.equal(await login('wrong', '1.2.3.99, 203.0.113.7'), 429);
  // Другой посетитель через тот же прокси не заблокирован.
  assert.equal(await login('right-pass', '198.51.100.4'), 200);
});
