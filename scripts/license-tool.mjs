#!/usr/bin/env node
// Ручной выпуск лицензий, пока нет портала (или для проверки).
//
//   node scripts/license-tool.mjs keygen <папка>
//       создаёт license-private.pem (держать в секрете!) и печатает открытый ключ
//       для server/src/license-keys.js
//   node scripts/license-tool.mjs issue --key <license-private.pem> --server <номер сервера>
//       --displays 10 [--users 3] [--storage 5 (место на облачном сервере, ГБ)] [--customer "ООО Ромашка"] [--id L-0001] [--days 365] [--out файл.lic]
//       печатает (или записывает) файл лицензии для загрузки в админку. Он действует --days дней без сверки с порталом
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

const [cmd, ...rest] = process.argv.slice(2);
const opts = {};
for (let i = 0; i < rest.length; i++) {
  if (rest[i].startsWith('--')) opts[rest[i].slice(2)] = rest[i + 1], i++;
  else (opts._ ??= []).push(rest[i]);
}
const die = (m) => (console.error(m), process.exit(1));

if (cmd === 'keygen') {
  const dir = opts._?.[0] || '.';
  const file = path.join(dir, 'license-private.pem');
  if (fs.existsSync(file)) die(`${file} уже существует — не перезаписываю`);
  const { publicKey, privateKey } = crypto.generateKeyPairSync('ed25519');
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(file, privateKey.export({ type: 'pkcs8', format: 'pem' }), { mode: 0o600 });
  console.log(`Закрытый ключ: ${file}`);
  console.log(`Открытый ключ (в server/src/license-keys.js):\n${publicKey.export({ type: 'spki', format: 'der' }).toString('base64url')}`);
} else if (cmd === 'issue') {
  if (!opts.key || !opts.server || !opts.displays) die('Нужны --key, --server и --displays');
  const key = crypto.createPrivateKey(fs.readFileSync(opts.key));
  const lic = {
    licenseId: opts.id || `L-${Date.now().toString(36).toUpperCase()}`,
    customer: opts.customer || '',
    serverId: opts.server,
    maxDisplays: Number(opts.displays),
    maxUsers: Number(opts.users || 1),
    ...(opts.storage && { maxStorageGb: Number(opts.storage) }),
    codes: [],
    issuedAt: new Date().toISOString(),
    offlineUntil: new Date(Date.now() + Number(opts.days || 365) * 86_400_000).toISOString(),
  };
  const data = Buffer.from(JSON.stringify(lic));
  const out = JSON.stringify({ license: data.toString('base64url'), sig: crypto.sign(null, data, key).toString('base64url') });
  if (opts.out) fs.writeFileSync(opts.out, out), console.log(`Записано: ${opts.out}`);
  else console.log(out);
} else {
  die('Команды: keygen <папка> | issue --key … --server … --displays …');
}
