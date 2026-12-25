import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

/**
 * Помощник облачных серверов (server/cloud/demo/docker-compose.yml, контейнер tveasy-helper).
 *
 * Раз в несколько секунд сам спрашивает у портала, какие серверы должны работать, и приводит к этому Docker:
 * создаёт, останавливает, удаляет. К помощнику никто не подключается, и портал не имеет доступа к Docker.
 * Портал может попросить только «сервер с таким именем: работает / остановлен / удалён». Образ, папки, порты и
 * ограничения контейнера задаёт этот файл, а всё, что пришло от портала, проверяется в parseWanted().
 *
 *   <CLOUD_DIR>/clients/<имя>     — данные серверов (их же копирует cloud-backup.js)
 *   <CLOUD_DIR>/trash/<id>        — удалённые: стираются через TRASH_DAYS дней (или сразу, если продавец
 *                                   нажал «Стереть сейчас»), до этого их можно вернуть
 *   <CLOUD_DIR>/helper.json       — что создано: id → { name, port, trashedAt }
 *
 * Чего помощник не делает никогда:
 *   - не трогает контейнеры без своей метки LABEL и папки вне CLOUD_DIR, то есть клиентов, заведённых вручную;
 *   - не удаляет сервер, если портал о нём просто не упомянул или недоступен: нужна явная команда «удалён».
 */

const LABEL = 'ru.tveasy.auto';
const PREFIX = 'tveasy-auto-';
const NETWORK = 'tveasy-auto';
// До версии 0.7.0 сервис назывался TVIZION. Контейнеры с прежними именами помощник заменяет, данные остаются в папке.
const OLD_LABEL = 'ru.tvizion.auto';
const OLD_PREFIX = 'tvizion-auto-';
export const TRASH_DAYS = 7;
const DAY = 86_400_000;
const START_LIMIT_MS = 3 * 60_000;

const NAME_RE = /^[a-z][a-z0-9-]{0,28}[a-z0-9]$/;
const HASH_RE = /^scrypt\$16384\$[0-9a-f]{32}\$[0-9a-f]{64}$/;
const isDir = (p) => fs.statSync(p, { throwIfNoEntry: false })?.isDirectory() ?? false;

/** Проверяет запись портала. Возвращает только известные поля или бросает Error. */
export function parseWanted(d) {
  if (!d || typeof d !== 'object') throw new Error('неверная запись');
  const { id, name, want, login, passHash } = d;
  if (typeof id !== 'string' || !/^[0-9a-f]{16}$/.test(id)) throw new Error('неверный id');
  if (typeof name !== 'string' || !NAME_RE.test(name)) throw new Error('неверное имя');
  if (!['running', 'stopped', 'deleted'].includes(want)) throw new Error('неизвестное состояние');
  if (want === 'deleted') return { id, name, want, purge: d.purge === true };
  if (typeof login !== 'string' || login.length > 200 || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(login) || /[\u0000-\u001f\u007f]/.test(login)) throw new Error('неверный логин');
  if (typeof passHash !== 'string' || !HASH_RE.test(passHash)) throw new Error('неверный хеш пароля');
  return { id, name, want, login, passHash, fresh: d.fresh === true };
}

/** Запросы к Docker через его сокет. */
export function dockerApi(socketPath = '/var/run/docker.sock') {
  return function call(method, url, body, { ok404 = false } = {}) {
    return new Promise((resolve, reject) => {
      const data = body === undefined ? null : JSON.stringify(body);
      const req = http.request({ socketPath, method, path: url, timeout: 90_000, headers: data ? { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(data) } : {} }, (res) => {
        let text = '';
        res.setEncoding('utf8');
        res.on('data', (c) => (text += c));
        res.on('error', reject);
        res.on('end', () => {
          let json = null;
          try {
            json = text ? JSON.parse(text) : null;
          } catch {
            /* не JSON */
          }
          if (res.statusCode === 404 && ok404) return resolve(null);
          if (res.statusCode >= 400) return reject(Object.assign(new Error(`Docker: ${json?.message || res.statusCode}`), { status: res.statusCode }));
          resolve(json);
        });
      });
      req.on('timeout', () => req.destroy(new Error('Docker не отвечает')));
      req.on('error', reject);
      req.end(data ?? undefined);
    });
  };
}

/**
 * docker — функция из dockerApi (в тестах своя). settings:
 *   root, hostRoot — папка помощника внутри контейнера и на самом NAS; image — образ серверов;
 *   portalUrl, domain, lanHost, bind, portFrom, portTo, maxServers, minFreeGb, tz.
 */
export function createHelper({ docker, settings: s, log = console, probe = probeServer, now = () => Date.now(), freeGb = diskFreeGb }) {
  const stateFile = path.join(s.root, 'helper.json');
  const dir = (kind, name) => path.join(s.root, kind, name);
  const state = fs.existsSync(stateFile) ? JSON.parse(fs.readFileSync(stateFile, 'utf8')) : { helperId: crypto.randomBytes(8).toString('hex'), servers: {} };
  const save = () => {
    fs.writeFileSync(`${stateFile}.tmp`, JSON.stringify(state, null, 1));
    fs.renameSync(`${stateFile}.tmp`, stateFile);
  };
  save();
  const startedAt = new Map(); // id → когда помощник запустил контейнер

  const urlOf = (rec) => (s.domain ? `https://${rec.name}.${s.domain}` : `http://${s.lanHost}:${rec.port}`);
  const enc = encodeURIComponent;
  const inspect = (name) => docker('GET', `/containers/${enc(name)}/json`, undefined, { ok404: true });
  /** Контейнер сервера; чужой контейнер с тем же именем — ошибка. */
  async function ours(id, name) {
    const c = await inspect(PREFIX + name);
    if (c && c.Config?.Labels?.[LABEL] !== id) throw new Error(`Имя контейнера ${PREFIX + name} занято другим контейнером`);
    return c;
  }
  /** Убирает контейнер этого сервера с прежним именем: он держит порт и папку данных. */
  async function removeOld(id, name) {
    const c = await inspect(OLD_PREFIX + name);
    if (!c || c.Config?.Labels?.[OLD_LABEL] !== id) return;
    log.info(`${name}: контейнер ${OLD_PREFIX + name} заменяется на ${PREFIX + name}`);
    await stopAndRemove(c);
  }
  async function stopAndRemove(c) {
    if (c.State.Running) await docker('POST', `/containers/${c.Id}/stop?t=20`);
    await docker('DELETE', `/containers/${c.Id}`, undefined, { ok404: true });
  }

  function spec(id, rec, d) {
    const body = {
      Image: s.image,
      Env: [
        'TVEASY_CLOUD=on',
        'DISCOVERY=off',
        'LOG_LEVEL=warn',
        `TZ=${s.tz}`,
        `PUBLIC_URL=${urlOf(rec)}`,
        `LICENSE_PORTAL_URL=${s.portalUrl}`,
        `ADMIN_LOGIN=${d.login}`,
        `ADMIN_PASSWORD_HASH=${d.passHash}`,
      ],
      ExposedPorts: { '8080/tcp': {} },
      HostConfig: {
        Binds: [`${path.posix.join(s.hostRoot, 'clients', rec.name)}:/data`],
        PortBindings: { '8080/tcp': [{ HostIp: s.bind, HostPort: String(rec.port) }] },
        NetworkMode: NETWORK,
        RestartPolicy: { Name: 'unless-stopped' },
        Init: true,
        Memory: 512 * 1024 * 1024,
        PidsLimit: 200,
        // Сюда загружают файлы посторонние: контейнеру оставлено только право писать в свою папку данных.
        CapDrop: ['ALL'],
        CapAdd: ['DAC_OVERRIDE', 'FOWNER'],
        SecurityOpt: ['no-new-privileges'],
      },
    };
    const hash = crypto.createHash('sha256').update(JSON.stringify(body)).digest('hex').slice(0, 16);
    return { ...body, Labels: { [LABEL]: id, [`${LABEL}.config`]: hash } };
  }

  const isTaken = (e) => /port is already allocated|address already in use|failed to bind/i.test(e.message);

  /** Свободный порт: не занят ни одним контейнером и ни одним нашим сервером, даже остановленным. */
  async function freePort(tried) {
    const used = new Set([...tried, ...Object.values(state.servers).map((r) => r.port)]);
    for (const c of await docker('GET', '/containers/json?all=1')) for (const p of c.Ports ?? []) if (p.PublicPort) used.add(p.PublicPort);
    for (let p = s.portFrom; p <= s.portTo; p++) if (!used.has(p)) return p;
    throw new Error(`Нет свободных портов (${s.portFrom}–${s.portTo})`);
  }

  async function add(d) {
    const live = Object.values(state.servers).filter((r) => !r.trashedAt).length;
    if (live >= s.maxServers) throw new Error(`Достигнут предел помощника: серверов ${s.maxServers} (MAX_SERVERS)`);
    const free = freeGb(s.root);
    if (free < s.minFreeGb) throw new Error(`Мало места на диске: свободно ${Math.floor(free)} ГБ, нужно не меньше ${s.minFreeGb}`);
    if (fs.existsSync(dir('clients', d.name))) throw new Error(`Папка clients/${d.name} уже есть`);
    // tveasy-<имя> (раньше tvizion-<имя>) — так называются контейнеры клиентов, заведённых вручную: адрес был бы общим.
    if ((await inspect(`tveasy-${d.name}`)) || (await inspect(`tvizion-${d.name}`))) throw new Error(`Имя ${d.name} занято клиентом, заведённым вручную`);
    const rec = { name: d.name, port: await freePort([]), trashedAt: null };
    state.servers[d.id] = rec;
    save();
    log.info(`${d.name}: новый сервер, порт ${rec.port}`);
    return rec;
  }

  async function run(d, rec) {
    const home = dir('clients', rec.name);
    // Без данных сервер создался бы пустым, с новым номером: так можно только в первый раз.
    if (!d.fresh && !fs.existsSync(path.join(home, 'signage.db'))) throw new Error(`Нет данных сервера в clients/${rec.name}`);
    fs.mkdirSync(home, { recursive: true });
    let c = await ours(d.id, rec.name);
    const tried = [];
    for (;;) {
      const body = spec(d.id, rec, d);
      if (c && c.Config.Labels[`${LABEL}.config`] !== body.Labels[`${LABEL}.config`]) {
        log.info(`${rec.name}: пересоздаётся с новой версией или настройками`);
        await stopAndRemove(c);
        c = null;
      }
      if (c?.State.Running) break;
      const Id = c?.Id ?? (await docker('POST', `/containers/create?name=${enc(PREFIX + rec.name)}`, body)).Id;
      try {
        await docker('POST', `/containers/${Id}/start`);
        startedAt.set(d.id, now());
        break;
      } catch (e) {
        if (!d.fresh || !isTaken(e) || tried.length >= 10) throw e;
        tried.push(rec.port);
        await docker('DELETE', `/containers/${Id}?force=1`, undefined, { ok404: true });
        c = null;
        rec.port = await freePort(tried);
        save();
      }
    }
    const serverId = await probe(`http://${PREFIX}${rec.name}:8080`);
    if (serverId) return { state: 'running', url: urlOf(rec), port: rec.port, serverId };
    if (!startedAt.has(d.id)) startedAt.set(d.id, now());
    if (now() - startedAt.get(d.id) > START_LIMIT_MS) throw new Error(`Сервер не отвечает. Журнал: контейнер ${PREFIX}${rec.name}`);
    return { state: 'starting', url: urlOf(rec), port: rec.port };
  }

  async function remove(d, rec) {
    if (!rec) return { state: 'gone' };
    if (!rec.trashedAt) {
      const c = await ours(d.id, rec.name);
      if (c) await stopAndRemove(c);
      fs.mkdirSync(path.join(s.root, 'trash'), { recursive: true });
      if (isDir(dir('clients', rec.name))) fs.renameSync(dir('clients', rec.name), dir('trash', d.id));
      rec.trashedAt = new Date(now()).toISOString();
      save();
      log.info(`${rec.name}: удалён, данные ещё ${TRASH_DAYS} дн. в trash/${d.id}`);
    }
    if (!d.purge && now() - Date.parse(rec.trashedAt) < TRASH_DAYS * DAY) return { state: 'trash' };
    fs.rmSync(dir('trash', d.id), { recursive: true, force: true });
    // Копии этого сервера. Имя до сих пор числится за ним, поэтому чужих копий здесь быть не может.
    if (!fs.existsSync(dir('clients', rec.name))) {
      const days = path.join(s.root, 'backups', 'days');
      const copies = [path.join(s.root, 'backups', 'latest'), ...(isDir(days) ? fs.readdirSync(days).map((x) => path.join(days, x)) : [])];
      for (const c of copies) fs.rmSync(path.join(c, rec.name), { recursive: true, force: true });
    }
    delete state.servers[d.id];
    save();
    log.info(`${rec.name}: данные и копии стёрты`);
    return { state: 'gone' };
  }

  async function apply(d) {
    let rec = Object.hasOwn(state.servers, d.id) ? state.servers[d.id] : null;
    if (rec && rec.name !== d.name) throw new Error(`У сервера ${d.id} другое имя: ${rec.name}`);
    if (rec) await removeOld(d.id, rec.name);
    if (d.want === 'deleted') return remove(d, rec);
    if (!rec) {
      if (!d.fresh) throw new Error('У помощника нет данных этого сервера');
      if (d.want === 'stopped') return { state: 'stopped' };
      rec = await add(d);
    }
    if (rec.trashedAt) {
      if (fs.existsSync(dir('clients', rec.name))) throw new Error(`Папка clients/${rec.name} занята, вернуть данные некуда`);
      if (isDir(dir('trash', d.id))) fs.renameSync(dir('trash', d.id), dir('clients', rec.name));
      rec.trashedAt = null;
      save();
      log.info(`${rec.name}: возвращён из корзины`);
    }
    if (d.want === 'running') return run(d, rec);
    const c = await ours(d.id, rec.name);
    if (c?.State.Running) {
      await docker('POST', `/containers/${c.Id}/stop?t=20`);
      log.info(`${rec.name}: остановлен`);
    }
    return { state: 'stopped' };
  }

  const failures = new Map(); // id → { at, error, key }: после ошибки повтор раз в минуту
  return {
    helperId: state.helperId,
    /** Приводит серверы к списку портала. Ошибка одного не мешает остальным. Возвращает отчёт. */
    async reconcile(list) {
      const report = [];
      for (const raw of Array.isArray(list) ? list : []) {
        let d;
        try {
          d = parseWanted(raw);
        } catch (e) {
          log.error(`Запись портала отклонена: ${e.message}`);
          continue;
        }
        const key = JSON.stringify(d);
        const f = failures.get(d.id);
        if (f && f.key === key && now() - f.at < 60_000) {
          report.push({ id: d.id, state: 'error', error: f.error });
          continue;
        }
        try {
          report.push({ id: d.id, ...(await apply(d)) });
          failures.delete(d.id);
        } catch (e) {
          if (f?.error !== e.message) log.error(`${d.name}: ${e.message}`);
          failures.set(d.id, { at: now(), error: e.message, key });
          report.push({ id: d.id, state: 'error', error: e.message.slice(0, 300) });
        }
      }
      return report;
    },
    /** Есть ли работающий сервер с таким адресом: Caddy спрашивает это перед выпуском сертификата. */
    knows(host) {
      return !!s.domain && Object.values(state.servers).some((r) => !r.trashedAt && `${r.name}.${s.domain}` === String(host ?? '').toLowerCase());
    },
    /** Общая сеть серверов, помощника и Caddy (если он есть). */
    async connectNetwork(names, self = null) {
      if (!(await docker('GET', `/networks/${NETWORK}`, undefined, { ok404: true }))) await docker('POST', '/networks/create', { Name: NETWORK, Driver: 'bridge', Labels: { [LABEL]: 'network' } });
      for (const n of names) {
        const c = await inspect(n);
        if (c?.State.Running && !c.NetworkSettings.Networks[NETWORK]) {
          // Caddy ищет помощника по имени tveasy-helper, а контейнер мог остаться с прежним именем tvizion-helper.
          await docker('POST', `/networks/${NETWORK}/connect`, { Container: c.Id, ...(n === self && { EndpointConfig: { Aliases: ['tveasy-helper'] } }) });
        }
      }
    },
  };
}

function diskFreeGb(root) {
  const f = fs.statfsSync(root);
  return (f.bavail * f.bsize) / 1024 ** 3;
}

/** Номер сервера, если он уже отвечает, иначе null. */
async function probeServer(base) {
  try {
    const r = await fetch(`${base}/api/player/hello`, { signal: AbortSignal.timeout(3000) });
    const { serverId } = await r.json();
    return /^[0-9a-f]{16}$/.test(serverId) ? serverId : null;
  } catch {
    return null;
  }
}

async function main() {
  const env = (k, def = '') => String(process.env[k] ?? '').trim() || def;
  const num = (k, def) => (Number.isInteger(Number(env(k))) && Number(env(k)) > 0 ? Number(env(k)) : def);
  const portalUrl = env('PORTAL_URL').replace(/\/+$/, '');
  const token = env('HELPER_TOKEN');
  const domain = env('DOMAIN').toLowerCase();
  const lanHost = env('LAN_HOST');
  const fail = (m) => {
    console.error(m);
    process.exit(1);
  };
  if (!URL.canParse(portalUrl)) fail('Укажите PORTAL_URL: адрес портала, например http://192.168.1.10:8090');
  if (!token) fail('Укажите HELPER_TOKEN: код из портала, раздел «Облако»');
  if (domain ? !/^[a-z0-9.-]+\.[a-z]{2,}$/.test(domain) : !/^[a-zA-Z0-9.-]+$/.test(lanHost)) fail('Укажите DOMAIN (tveasy.ru) или, для своей сети, LAN_HOST (IP этого NAS)');

  const docker = dockerApi();
  const root = env('CLOUD_DIR', '/cloud');
  // Помощник узнаёт у Docker, где на самом NAS лежит его папка и из какого образа он запущен. Серверы клиентов
  // запускаются из того же образа: обновили помощника — обновились все.
  const self = await docker('GET', `/containers/${os.hostname()}/json`);
  const hostRoot = self.Mounts.find((m) => m.Destination === root)?.Source;
  if (!hostRoot) fail(`Папка ${root} не подключена к контейнеру`);
  const helper = createHelper({
    docker,
    settings: {
      root, hostRoot, image: self.Image, portalUrl, domain, lanHost,
      bind: env('BIND', '0.0.0.0'), portFrom: num('PORT_FROM', 8201), portTo: num('PORT_TO', 8299),
      maxServers: num('MAX_SERVERS', 20), minFreeGb: num('MIN_FREE_GB', 20), tz: env('TZ', 'Europe/Moscow'),
    },
  });

  // Только для Caddy: порт наружу не публикуется.
  http
    .createServer((req, res) => {
      const u = new URL(req.url, 'http://helper');
      res.writeHead(u.pathname === '/ask' && helper.knows(u.searchParams.get('domain')) ? 200 : 404).end();
    })
    .listen(9100);

  let report = [];
  let trouble = null;
  const every = num('SYNC_SECONDS', 10) * 1000;
  for (;;) {
    let pause = every;
    try {
      await helper.connectNetwork([self.Id, 'tveasy-https'], self.Id);
      const send = async () => {
        const r = await fetch(`${portalUrl}/api/helper/sync`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
          body: JSON.stringify({ helperId: helper.helperId, canPurge: true, servers: report }),
          redirect: 'error',
          signal: AbortSignal.timeout(20_000),
        });
        const data = await r.json().catch(() => null);
        if (!r.ok || !Array.isArray(data?.servers)) throw new Error(`Портал: ${data?.error || r.status}`);
        return data.servers;
      };
      const before = JSON.stringify(report);
      report = await helper.reconcile(await send());
      if (JSON.stringify(report) !== before) await send(); // новое состояние — сразу, не дожидаясь следующего раза
      if (trouble !== null) console.info(`Связь с порталом ${portalUrl} есть`);
      trouble = null;
    } catch (e) {
      const m = `${e.message}${e.cause?.code ? ` (${e.cause.code})` : ''}`;
      if (m !== trouble) console.error(`${m}. Серверы работают как раньше, повтор раз в минуту`);
      trouble = m;
      pause = Math.max(every, 60_000);
    }
    await new Promise((r) => setTimeout(r, pause));
  }
}

if (process.argv[1] === fileURLToPath(import.meta.url)) main().catch((e) => {
  console.error(e.message);
  process.exit(1);
});
