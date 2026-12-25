import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { openDb } from '../src/db.js';
import { createExcess, GRACE_DAYS } from '../src/excess.js';

const DAY = 86_400_000;

function setup(t, count, maxDisplays) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'over-'));
  const db = openDb(path.join(dir, 'a.db'));
  t.after(() => { db.close(); fs.rmSync(dir, { recursive: true, force: true }); });
  for (let i = 1; i <= count; i++) db.prepare('INSERT INTO displays (token, paired, name) VALUES (?, 1, ?)').run(`t${i}`, `Экран ${i}`);
  const license = { maxDisplays };
  let time = Date.parse('2027-01-01T00:00:00Z');
  const make = () => createExcess({ db, license, now: () => time });
  let content = 1;
  const show = (excess, id) => excess.manifest(db.prepare('SELECT * FROM displays WHERE id = ?').get(id), () => ({ version: `v${content}`, muted: false }));
  return { db, license, make, show, pass: (days) => (time += days * DAY), edit: () => content++ };
}

test('экраны сверх лицензии: отсрочка, показ без обновлений и возврат', (t) => {
  const s = setup(t, 3, 3);
  let x = s.make();
  assert.equal(x.state().freezeAt, null);

  s.license.maxDisplays = 1;
  assert.deepEqual([...x.state().ids], [2, 3], 'лишние — добавленные последними');
  s.pass(GRACE_DAYS - 1);
  s.edit();
  assert.equal(s.show(x, 3).version, 'v2', 'в отсрочку обновления идут');

  s.pass(1);
  x = s.make(); // перезапуск сервера отсрочку не продлевает
  assert.equal(x.state().frozen, true);
  assert.equal(s.show(x, 3).version, 'v2');
  s.edit();
  assert.equal(s.show(x, 1).version, 'v3', 'экран с лицензией обновляется');
  assert.equal(s.show(x, 3).version, 'v2', 'лишний показывает прежнее');
  s.db.prepare('UPDATE displays SET muted = 1 WHERE id = 3').run();
  assert.deepEqual(s.show(x, 3), { version: 'v2', muted: true }, 'звук переключается');

  s.license.maxDisplays = 2;
  assert.equal(s.show(x, 2).version, 'v3');
  assert.equal(s.show(x, 3).version, 'v2');
  s.db.prepare('DELETE FROM displays WHERE id = 1').run();
  assert.equal(s.show(x, 3).version, 'v3', 'удалили лишний экран — обновления вернулись');

  s.license.maxDisplays = 1;
  assert.equal(x.state().frozen, false, 'новая нехватка — новая отсрочка');
});
