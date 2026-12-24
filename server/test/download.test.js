import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import zlib from 'node:zlib';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { createZip, safeNames } from '../src/zip.js';

const PORT = 18094;
const base = `http://127.0.0.1:${PORT}`;

/** Читает архив по оглавлению: имя → содержимое, со сверкой контрольных сумм. */
function unzip(buf) {
  const end = buf.lastIndexOf(Buffer.from([0x50, 0x4b, 5, 6]));
  let p = buf.readUInt32LE(end + 16);
  const files = {};
  for (let i = 0; i < buf.readUInt16LE(end + 10); i++) {
    assert.equal(buf.readUInt32LE(p), 0x02014b50);
    const size = buf.readUInt32LE(p + 24);
    const nameLen = buf.readUInt16LE(p + 28);
    const extraLen = buf.readUInt16LE(p + 30);
    const at = buf.readUInt32LE(p + 42);
    assert.equal(buf.readUInt32LE(at), 0x04034b50);
    const start = at + 30 + buf.readUInt16LE(at + 26) + buf.readUInt16LE(at + 28);
    const data = buf.subarray(start, start + size);
    assert.equal(zlib.crc32(data), buf.readUInt32LE(p + 16));
    assert.equal(buf.readUInt32LE(at + 14), buf.readUInt32LE(p + 16));
    files[buf.subarray(p + 46, p + 46 + nameLen).toString('utf8')] = data;
    p += 46 + nameLen + extraLen;
  }
  return files;
}

test('скачивание одного файла и выбранных файлов архивом', async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tvizion-download-'));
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
  const json = { 'content-type': 'application/json' };
  const { token } = await (await fetch(`${base}/api/admin/login`, { method: 'POST', headers: json, body: JSON.stringify({ login: 'a@b.ru', password: 'right-pass' }) })).json();
  const auth = { authorization: `Bearer ${token}` };
  const upload = async (name, data, type) => {
    const fd = new FormData();
    fd.append('file', new Blob([data], { type }), name);
    return (await (await fetch(`${base}/api/admin/media`, { method: 'POST', headers: auth, body: fd })).json()).id;
  };
  const picture = crypto.randomBytes(5000);
  const video = crypto.randomBytes(3_000_000);
  const a = await upload('Баннер (1).png', picture, 'image/png');
  const b = await upload('ролик.mp4', video, 'video/mp4');
  const c = await upload('лишний.png', crypto.randomBytes(10), 'image/png');

  const one = await fetch(`${base}/api/admin/media/${a}/file?download=1&t=${token}`);
  assert.match(one.headers.get('content-disposition'), /^attachment;/);
  assert.equal(decodeURIComponent(one.headers.get('content-disposition').split("UTF-8''")[1]), 'Баннер (1).png');
  assert.deepEqual(Buffer.from(await one.arrayBuffer()), picture);
  // Без download=1 файл по-прежнему открывается в браузере.
  assert.equal((await fetch(`${base}/api/admin/media/${a}/file?t=${token}`)).headers.get('content-disposition'), null);

  const prepare = (ids) => fetch(`${base}/api/admin/media/zip`, { method: 'POST', headers: { ...auth, ...json }, body: JSON.stringify({ ids }) });
  const z = await (await prepare([a, b, 999])).json();
  assert.equal(z.files, 2);
  assert.equal((await fetch(`${base}/api/admin/media/zip/${z.key}`)).status, 401);
  const res = await fetch(`${base}/api/admin/media/zip/${z.key}?t=${token}`);
  assert.equal(res.status, 200);
  assert.match(res.headers.get('content-disposition'), /tvizion-media-\d{4}-\d\d-\d\d\.zip/);
  const buf = Buffer.from(await res.arrayBuffer());
  assert.equal(buf.length, z.size);
  assert.equal(Number(res.headers.get('content-length')), z.size);
  const files = unzip(buf);
  assert.deepEqual(Object.keys(files), ['Баннер (1).png', 'ролик.mp4']);
  assert.ok(files['Баннер (1).png'].equals(picture));
  assert.ok(files['ролик.mp4'].equals(video));

  assert.equal((await prepare([])).status, 400);
  assert.equal((await prepare([999])).status, 404);
  assert.equal((await fetch(`${base}/api/admin/media/zip/unknown?t=${token}`)).status, 404);
  assert.ok(c);
});

test('имена в архиве допустимы в Windows и не повторяются', () => {
  assert.deepEqual(safeNames(['a:b.png', 'a?b.png', '..', 'con.png', 'ok.mp4']), ['a_b.png', 'a_b (2).png', 'file', '_con.png', 'ok.mp4']);
});

test('размер архива больше 4 ГБ считается с полями ZIP64', () => {
  const entry = (name, size) => ({ name, path: '', size, date: new Date() });
  const gb = 1024 ** 3;
  const small = createZip([entry('a', gb), entry('b', gb)]).size - 2 * gb;
  assert.equal(small, 2 * (30 + 1 + 46 + 1) + 22);
  // a: 20 + 20 байт на размер; b: смещение — 12; конец ZIP64 — 56 + 20.
  assert.equal(createZip([entry('a', 5 * gb), entry('b', gb)]).size - 6 * gb, small + 20 + 20 + 12 + 76);
});
