import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { fileURLToPath } from 'node:url';

/**
 * Копии данных облачных серверов (server/cloud/docker-compose.yml, контейнер backup).
 *
 *   <CLOUD_DIR>/clients/<имя>                 — данные работающих серверов
 *   <CLOUD_DIR>/backups/latest/<имя>          — последняя копия: её забирает Hyper Backup
 *   <CLOUD_DIR>/backups/days/<дата>/<имя>     — копии за последние BACKUP_KEEP_DAYS дней
 *
 * Копия — готовая папка данных: из неё сервер запускается как есть, с тем же номером и лицензией.
 * Серверы при этом не останавливаются: база копируется средствами SQLite. Ролики после загрузки не меняются,
 * поэтому в копии это жёсткие ссылки, и места на диске они не занимают, пока файл не удалён у клиента.
 */

const isDir = (p) => fs.statSync(p, { throwIfNoEntry: false })?.isDirectory() ?? false;

function linkOrCopy(from, to) {
  try {
    fs.linkSync(from, to);
  } catch (e) {
    if (e.code === 'ENOENT') throw e;
    fs.copyFileSync(from, to); // файловая система без жёстких ссылок
  }
}

/** Копирует данные одного сервера в dest. Прежняя копия заменяется, только когда новая готова. */
export function backupClient(src, dest) {
  const tmp = `${dest}.tmp`;
  fs.rmSync(tmp, { recursive: true, force: true });
  fs.mkdirSync(path.join(tmp, 'media'), { recursive: true });

  const live = new DatabaseSync(path.join(src, 'signage.db'));
  try {
    live.exec('PRAGMA busy_timeout = 10000');
    live.prepare('VACUUM INTO ?').run(path.join(tmp, 'signage.db'));
  } finally {
    live.close();
  }

  // Номер сервера вычисляется из secret: без него лицензия не подойдёт. Файл пишется заново, а не копируется,
  // чтобы его права (только root) не помешали скопировать папку через File Station.
  for (const f of ['secret', 'license.lic']) {
    const file = path.join(src, f);
    if (fs.existsSync(file)) fs.writeFileSync(path.join(tmp, f), fs.readFileSync(file));
  }

  const copy = new DatabaseSync(path.join(tmp, 'signage.db'), { readOnly: true });
  let missing = 0;
  let files = 0;
  try {
    for (const { filename } of copy.prepare('SELECT filename FROM media').all()) {
      try {
        linkOrCopy(path.join(src, 'media', filename), path.join(tmp, 'media', filename));
        files++;
      } catch (e) {
        if (e.code !== 'ENOENT') throw e;
        missing++; // удалён, пока шло копирование
      }
    }
  } finally {
    copy.close();
  }

  fs.rmSync(dest, { recursive: true, force: true });
  fs.renameSync(tmp, dest);
  return { files, missing };
}

const localDate = (d) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;

/** Копии всех клиентов. Ошибка у одного не мешает остальным. Возвращает { done, failed }. */
export function backupAll(root, { keepDays = 7, now = new Date(), log = console } = {}) {
  const clients = path.join(root, 'clients');
  const latest = path.join(root, 'backups', 'latest');
  const days = path.join(root, 'backups', 'days');
  const today = localDate(now);
  const done = [];
  const failed = [];
  for (const name of isDir(clients) ? fs.readdirSync(clients).sort() : []) {
    const src = path.join(clients, name);
    // Служебные папки DSM (@eaDir) и папки, где сервер ещё не запускался.
    if (/^[.@#]/.test(name) || !fs.existsSync(path.join(src, 'signage.db'))) continue;
    try {
      let r;
      for (const dir of [latest, path.join(days, today)]) {
        fs.mkdirSync(dir, { recursive: true });
        r = backupClient(src, path.join(dir, name));
      }
      done.push(name);
      log.info(`${name}: копия готова, файлов ${r.files}${r.missing ? `, не найдено ${r.missing}` : ''}`);
    } catch (e) {
      failed.push(name);
      log.error(`${name}: КОПИЯ НЕ СДЕЛАНА: ${e.message}`);
    }
  }
  // Старые дни удаляются, только если сегодня копии сделаны: иначе при сбое пропали бы и последние хорошие.
  if (done.length && !failed.length) {
    const old = fs.readdirSync(days).filter((d) => /^\d{4}-\d\d-\d\d$/.test(d)).sort().slice(0, -keepDays);
    for (const d of old) fs.rmSync(path.join(days, d), { recursive: true, force: true });
  }
  return { done, failed };
}

/** Миллисекунды до ближайшего времени ЧЧ:ММ. */
export function msUntil(hhmm, now = new Date()) {
  const [h, m] = hhmm.split(':').map(Number);
  const next = new Date(now);
  next.setHours(h, m, 0, 0);
  if (next <= now) next.setDate(next.getDate() + 1);
  return next - now;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const root = process.env.CLOUD_DIR || '/cloud';
  const at = /^([01]\d|2[0-3]):[0-5]\d$/.test(process.env.BACKUP_AT ?? '') ? process.env.BACKUP_AT : '03:30';
  const keepDays = Math.max(1, Math.floor(Number(process.env.BACKUP_KEEP_DAYS)) || 7);
  const run = () => {
    const { done, failed } = backupAll(root, { keepDays });
    console.info(`${new Date().toLocaleString('ru-RU')} Копии: готово ${done.length}, с ошибкой ${failed.length}. Следующие в ${at}`);
    return failed.length;
  };
  if (process.argv.includes('--once')) {
    process.exitCode = run() ? 1 : 0;
  } else {
    const loop = () => {
      run();
      setTimeout(loop, msUntil(at));
    };
    loop();
  }
}
