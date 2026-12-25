import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createHelper, parseWanted } from '../src/cloud-helper.js';

const DAY = 86_400_000;
const HASH = `scrypt$16384$${'a'.repeat(32)}$${'b'.repeat(64)}`;
const ID = '0123456789abcdef';
const rec = (o = {}) => ({ id: ID, name: 'romashka', want: 'running', login: 'a@b.ru', passHash: HASH, fresh: true, ...o });
const quiet = { info() {}, error() {}, warn() {} };

/** Docker в памяти: только то, чем пользуется помощник. */
function fakeDocker() {
  const all = new Map(); // имя → контейнер
  const calls = [];
  const busyPorts = new Set();
  let n = 0;
  const find = (key) => [...all.values()].find((c) => c.Id === key || c.Name === key);
  const docker = async (method, url, body) => {
    const u = new URL(url, 'http://d');
    if (method !== 'GET') calls.push(`${method} ${u.pathname}`);
    if (u.pathname === '/containers/json') return [...all.values()].map((c) => ({ Ports: [{ PublicPort: c.port }] }));
    if (u.pathname === '/containers/create') {
      const Name = u.searchParams.get('name');
      const c = { Id: `id${++n}`, Name, Config: { Labels: body.Labels, Env: body.Env }, State: { Running: false }, HostConfig: body.HostConfig, Image: body.Image, port: Number(body.HostConfig.PortBindings['8080/tcp'][0].HostPort) };
      all.set(Name, c);
      return c;
    }
    const [, , key, op] = u.pathname.split('/');
    const c = find(decodeURIComponent(key));
    if (!c) return null;
    if (op === 'start') {
      if (busyPorts.has(c.port)) throw new Error('Docker: port is already allocated');
      c.State.Running = true;
      // Сервер при первом запуске создаёт базу.
      fs.writeFileSync(path.join(c.HostConfig.Binds[0].replace(':/data', '').replace('/volume1/tveasy-demo', docker.root), 'signage.db'), 'db');
    }
    if (op === 'stop') c.State.Running = false;
    if (method === 'DELETE') all.delete(c.Name);
    return c;
  };
  return Object.assign(docker, { all, calls, busyPorts });
}

function setup(over = {}) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'helper-'));
  const docker = fakeDocker();
  docker.root = root;
  const t = { now: Date.parse('2027-01-01') };
  const settings = { root, hostRoot: '/volume1/tveasy-demo', image: 'sha256:1', portalUrl: 'http://p:8090', domain: '', lanHost: '10.0.0.5', bind: '0.0.0.0', portFrom: 8201, portTo: 8205, maxServers: 3, minFreeGb: 20, tz: 'UTC', ...over };
  const make = (more = {}) => createHelper({ docker, log: quiet, now: () => t.now, freeGb: () => over.free ?? 100, probe: async () => 'cccccccccccccccc', settings: { ...settings, ...more } });
  return { root, docker, t, make, helper: make(), file: (...p) => path.join(root, ...p) };
}

test('данные портала проверяются', () => {
  assert.deepEqual(parseWanted({ ...rec(), image: 'evil', binds: ['/:/host'] }), rec());
  for (const bad of [{ name: '../x' }, { name: 'a/b' }, { name: 'A' }, { name: '-a' }, { name: '' }, { id: '../../etc' }, { want: 'exec' }, { login: 'a@b.ru\nX=1' }, { login: 'нет' }, { passHash: 'x' }, { passHash: `${HASH}\n` }, { name: ['a'] }]) {
    assert.throws(() => parseWanted(rec(bad)), JSON.stringify(bad));
  }
});

test('создание, повтор, остановка, запуск', async () => {
  const { helper, docker, file } = setup();
  assert.deepEqual(await helper.reconcile([rec()]), [{ id: ID, state: 'running', url: 'http://10.0.0.5:8201', port: 8201, serverId: 'cccccccccccccccc' }]);
  const c = docker.all.get('tveasy-auto-romashka');
  assert.deepEqual(c.HostConfig.Binds, ['/volume1/tveasy-demo/clients/romashka:/data']);
  assert.deepEqual(c.HostConfig.CapDrop, ['ALL']);
  assert.ok(!c.HostConfig.Privileged);
  assert.ok(c.Config.Env.includes(`ADMIN_PASSWORD_HASH=${HASH}`));
  docker.calls.length = 0;
  await helper.reconcile([rec({ fresh: false })]);
  assert.deepEqual(docker.calls, [], 'без изменений Docker не трогаем');
  assert.equal((await helper.reconcile([rec({ fresh: false, want: 'stopped' })]))[0].state, 'stopped');
  assert.equal(c.State.Running, false);
  assert.ok(fs.existsSync(file('clients/romashka/signage.db')));
  assert.equal((await helper.reconcile([rec({ fresh: false })]))[0].state, 'running');
});

test('новая версия и новый пароль пересоздают контейнер, данные и порт остаются', async () => {
  const { helper, make, docker } = setup();
  await helper.reconcile([rec()]);
  const first = docker.all.get('tveasy-auto-romashka');
  const next = make({ image: 'sha256:2' });
  assert.equal(next.helperId, helper.helperId);
  await next.reconcile([rec({ fresh: false })]);
  const second = docker.all.get('tveasy-auto-romashka');
  assert.notEqual(second.Id, first.Id);
  assert.equal(second.Image, 'sha256:2');
  assert.equal(second.port, first.port);
  await next.reconcile([rec({ fresh: false, passHash: HASH.replace(/b/g, 'd') })]);
  assert.notEqual(docker.all.get('tveasy-auto-romashka').Id, second.Id);
});

test('сервер, о котором портал не упомянул, продолжает работать', async () => {
  const { helper, docker } = setup();
  await helper.reconcile([rec()]);
  docker.calls.length = 0;
  for (const list of [[], null, undefined, 'x', [{}]]) await helper.reconcile(list);
  assert.deepEqual(docker.calls, []);
});

test('удаление: корзина, возврат, стирание с копиями', async () => {
  const { helper, docker, t, file } = setup();
  await helper.reconcile([rec()]);
  for (const d of ['backups/latest/romashka', 'backups/days/2027-01-01/romashka', 'backups/latest/other']) fs.mkdirSync(file(d), { recursive: true });
  const del = rec({ want: 'deleted' });
  assert.equal((await helper.reconcile([del]))[0].state, 'trash');
  assert.equal(docker.all.size, 0);
  assert.ok(fs.existsSync(file('trash', ID, 'signage.db')));
  assert.equal((await helper.reconcile([rec({ fresh: false })]))[0].state, 'running');
  assert.ok(fs.existsSync(file('clients/romashka/signage.db')));

  await helper.reconcile([del]);
  t.now += 6.9 * DAY;
  assert.equal((await helper.reconcile([del]))[0].state, 'trash');
  t.now += 0.2 * DAY;
  assert.equal((await helper.reconcile([del]))[0].state, 'gone');
  assert.ok(!fs.existsSync(file('trash', ID)));
  assert.ok(!fs.existsSync(file('backups/latest/romashka')));
  assert.ok(!fs.existsSync(file('backups/days/2027-01-01/romashka')));
  assert.ok(fs.existsSync(file('backups/latest/other')));
  assert.match((await helper.reconcile([rec({ fresh: false })]))[0].error, /нет данных/);
});

test('«Стереть сейчас»: данные и копии стираются сразу, но только у удалённого сервера', async () => {
  const { helper, docker, file } = setup();
  await helper.reconcile([rec()]);
  for (const d of ['backups/latest/romashka', 'backups/days/2027-01-01/romashka', 'backups/latest/other']) fs.mkdirSync(file(d), { recursive: true });
  assert.equal((await helper.reconcile([rec({ purge: true })]))[0].state, 'running', 'без команды «удалён» ничего не стирается');
  assert.ok(fs.existsSync(file('clients/romashka/signage.db')));
  await helper.reconcile([rec({ want: 'deleted', purge: 'да' })]);
  assert.ok(fs.existsSync(file('trash', ID, 'signage.db')), 'принимается только true');
  assert.equal((await helper.reconcile([rec({ want: 'deleted', purge: true })]))[0].state, 'gone');
  assert.equal(docker.all.size, 0);
  for (const p of [['trash', ID], ['clients/romashka'], ['backups/latest/romashka'], ['backups/days/2027-01-01/romashka']]) assert.ok(!fs.existsSync(file(...p)), p[0]);
  assert.ok(fs.existsSync(file('backups/latest/other')));
});

test('чужие контейнеры и папки не трогаются', async () => {
  const { helper, docker, file } = setup();
  const alien = { Id: 'x1', Name: 'tveasy-auto-romashka', Config: { Labels: {} }, State: { Running: true }, port: 8201 };
  docker.all.set(alien.Name, alien);
  for (const want of ['running', 'stopped', 'deleted']) await helper.reconcile([rec({ want })]);
  assert.equal(docker.all.get(alien.Name), alien);
  assert.equal(alien.State.Running, true);
  // Клиент, заведённый вручную, с тем же именем.
  docker.all.set('tveasy-vasilek', { Id: 'x2', Name: 'tveasy-vasilek', Config: { Labels: {} }, State: { Running: true }, port: 8102 });
  assert.match((await helper.reconcile([rec({ id: 'f'.repeat(16), name: 'vasilek' })]))[0].error, /вручную/);
  fs.mkdirSync(file('clients/lotos'), { recursive: true });
  assert.match((await helper.reconcile([rec({ id: 'e'.repeat(16), name: 'lotos' })]))[0].error, /уже есть/);
});

test('контейнер с прежним именем (tvizion-auto-*) заменяется, данные и порт остаются', async () => {
  const { helper, docker, file } = setup();
  await helper.reconcile([rec()]);
  const old = docker.all.get('tveasy-auto-romashka');
  docker.all.delete(old.Name);
  Object.assign(old, { Name: 'tvizion-auto-romashka' }).Config.Labels = { 'ru.tvizion.auto': ID };
  docker.all.set(old.Name, old);
  fs.writeFileSync(file('clients/romashka/signage.db'), 'данные клиента');
  const [r] = await helper.reconcile([rec({ fresh: false })]);
  assert.equal(r.state, 'running');
  assert.equal(r.port, 8201);
  assert.equal(docker.all.has('tvizion-auto-romashka'), false);
  assert.equal(docker.all.get('tveasy-auto-romashka').State.Running, true);
  // Контейнер с таким именем, но без метки помощника — чужой.
  const alien = { Id: 'x9', Name: 'tvizion-auto-romashka', Config: { Labels: {} }, State: { Running: true }, port: 1 };
  docker.all.set(alien.Name, alien);
  await helper.reconcile([rec({ fresh: false })]);
  assert.equal(docker.all.get(alien.Name), alien);
});

test('пропавшие данные не подменяются пустым сервером', async () => {
  const { helper, docker, file } = setup();
  await helper.reconcile([rec()]);
  docker.all.clear();
  fs.rmSync(file('clients/romashka'), { recursive: true });
  assert.match((await helper.reconcile([rec({ fresh: false })]))[0].error, /Нет данных/);
  assert.equal(docker.all.size, 0);
});

test('пределы: число серверов, место, занятый порт', async () => {
  const a = setup();
  a.docker.busyPorts.add(8201);
  const list = ['a', 'b', 'c', 'd'].map((x) => rec({ id: x.repeat(16), name: `client-${x}` }));
  const r = await a.helper.reconcile(list);
  assert.equal(r[0].port, 8202, 'порт занят другой программой NAS');
  assert.deepEqual(r.map((x) => x.state), ['running', 'running', 'running', 'error']);
  assert.match(r[3].error, /предел/);
  const b = setup({ free: 5 });
  assert.match((await b.helper.reconcile([rec()]))[0].error, /Мало места/);
});

test('сертификат выпускается только для работающих серверов', async () => {
  const { helper } = setup({ domain: 'tveasy.ru' });
  assert.equal((await helper.reconcile([rec()]))[0].url, 'https://romashka.tveasy.ru');
  assert.equal(helper.knows('Romashka.tveasy.ru'), true);
  for (const h of ['x.tveasy.ru', 'tveasy.ru', 'a.romashka.tveasy.ru', '', null]) assert.equal(helper.knows(h), false);
  await helper.reconcile([rec({ want: 'deleted' })]);
  assert.equal(helper.knows('romashka.tveasy.ru'), false);
});
