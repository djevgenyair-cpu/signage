import crypto from 'node:crypto';

/**
 * Поиск копий сервера.
 *
 * Номер сервера хранится в папке данных, поэтому у копии папки он тот же. Чтобы отличить копию от переезда,
 * портал при каждой сверке выдаёт серверу новую метку, а сервер возвращает её в следующий раз. Серверы, которые
 * пошли от одной папки данных, расходятся на ветки:
 *
 *   переезд или восстановление из резервной копии — приходит прежняя метка, начинается новая ветка, а старая
 *     больше не появляется. Это не нарушение;
 *   копия — ветки приходят по очереди: старая возвращается, когда новая уже работает.
 *
 * Считаются только такие возвраты. Ветка, которая сверилась всего раз, не считается работающей: она остаётся,
 * когда ответ портала не дошёл до сервера.
 *
 * После COPY_RETURNS возвратов обе админки предупреждают. Если копия работает и через COPY_GRACE_DAYS дней, лицензия у всех
 * веток становится бесплатной, пока главный администратор не закрепит её за одной кнопкой в админке. Тогда остальные ветки
 * закрыты (retired) и получают бесплатный режим.
 *
 * Номер сервера не секрет, поэтому сервер присылает ещё и proof — число, выведенное из его секрета. Портал
 * запоминает первое и по запросам с другим ветки не ведёт: посторонний не может изобразить чужую копию.
 */
export const COPY_RETURNS = 2;
export const COPY_GRACE_DAYS = 14;
/** Через столько дней без новых возвратов подозрение снимается. Больше CHECK_DAYS: копию могут подключать к интернету раз в месяц. */
const FORGET_DAYS = 45;
/** Сколько дней после последнего возврата показывать предупреждение. */
const WARN_DAYS = 2;

const DAY = 86_400_000;
const hash = (s) => crypto.createHash('sha256').update(s).digest('hex');
const hex64 = (s) => (/^[0-9a-f]{64}$/.test(s ?? '') ? s : null);

export function createChecks({ db, log, clock }) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS server_checks (
      id         INTEGER PRIMARY KEY,
      server_id  TEXT NOT NULL,
      token      TEXT NOT NULL,              -- хеш метки, которую ветка пришлёт в следующий раз
      prev_token TEXT,
      checks     INTEGER NOT NULL DEFAULT 1,
      seq        INTEGER NOT NULL,           -- порядок последней сверки среди веток сервера
      first_seen TEXT NOT NULL,
      last_seen  TEXT NOT NULL,
      ip         TEXT,
      retired    INTEGER NOT NULL DEFAULT 0  -- лицензия закреплена за другой веткой
    );
    CREATE INDEX IF NOT EXISTS server_checks_server ON server_checks(server_id);
  `);
  const cols = db.prepare('PRAGMA table_info(servers)').all().map((c) => c.name);
  for (const [col, type] of [['check_proof', 'TEXT'], ['copy_returns', 'INTEGER NOT NULL DEFAULT 0'], ['copy_return_at', 'TEXT'],
    ['copy_since', 'TEXT'], ['copy_limited', 'INTEGER NOT NULL DEFAULT 0']]) {
    if (!cols.includes(col)) db.exec(`ALTER TABLE servers ADD COLUMN ${col} ${type}`);
  }

  const iso = (ms) => new Date(ms).toISOString();
  const branches = (serverId) => db.prepare('SELECT * FROM server_checks WHERE server_id = ? ORDER BY seq DESC').all(serverId);
  const setCopy = (serverId, returns, at, since, limited) =>
    db.prepare('UPDATE servers SET copy_returns = ?, copy_return_at = ?, copy_since = ?, copy_limited = ? WHERE server_id = ?').run(returns, at, since, limited, serverId);

  /** { since, deadline, limited, active } или null. active — копия замечена в последние дни. */
  function copyOf(serverId) {
    const s = db.prepare('SELECT copy_since AS since, copy_return_at AS at, copy_limited AS limited FROM servers WHERE server_id = ?').get(serverId);
    if (!s?.since) return null;
    const age = clock() - Date.parse(s.at);
    if (!s.limited && age > FORGET_DAYS * DAY) return null;
    return { since: s.since, deadline: iso(Date.parse(s.since) + COPY_GRACE_DAYS * DAY), limited: !!s.limited, active: age <= WARN_DAYS * DAY };
  }

  /** Старая ветка вернулась, когда новая уже работает. */
  function returned(serverId) {
    const now = clock();
    const s = db.prepare('SELECT copy_returns AS n, copy_return_at AS at, copy_since AS since, copy_limited AS limited FROM servers WHERE server_id = ?').get(serverId);
    const fresh = s.limited || (s.at && now - Date.parse(s.at) <= FORGET_DAYS * DAY);
    const n = fresh ? s.n + 1 : 1;
    let since = fresh ? s.since : null;
    if (!since && n >= COPY_RETURNS) {
      since = iso(now);
      log(`server:${serverId}`, 'copy', 'сервер с этим номером работает в двух местах');
    }
    const limited = !!since && now - Date.parse(since) >= COPY_GRACE_DAYS * DAY;
    if (limited && !s.limited) log(`server:${serverId}`, 'copy-limit', `копия работает больше ${COPY_GRACE_DAYS} дней, лицензия приостановлена`);
    setCopy(serverId, n, iso(now), since, limited ? 1 : 0);
  }

  return {
    copyOf,

    /** Ветки, которые действительно работали: { ip, firstSeen, lastSeen, retired }. */
    places: (serverId) =>
      branches(serverId)
        .filter((b) => b.checks > 1 && clock() - Date.parse(b.last_seen) <= FORGET_DAYS * DAY)
        .map((b) => ({ ip: b.ip, firstSeen: b.first_seen, lastSeen: b.last_seen, retired: !!b.retired })),

    /** Когда сервер последний раз сверялся сам (ISO) или null. */
    lastCheck: (serverId) => branches(serverId)[0]?.last_seen ?? null,

    /**
     * Сверка сервера, строка в servers уже есть. check — { proof, token, claim } из запроса; claim закрепляет лицензию за этой веткой.
     * Возвращает { token, limited, copy } или null, если сервер прежней версии или proof чужой.
     */
    checkIn(serverId, check, ip) {
      const proof = hex64(check?.proof);
      if (!proof) return null;
      const known = db.prepare('SELECT check_proof AS p FROM servers WHERE server_id = ?').get(serverId).p;
      if (!known) db.prepare('UPDATE servers SET check_proof = ? WHERE server_id = ?').run(hash(proof), serverId);
      else if (known !== hash(proof)) return null;

      const now = iso(clock());
      const list = branches(serverId);
      const sent = hex64(check.token) && hash(check.token);
      // Закрытую ветку узнаём и по прошлой метке: потерянный ответ не должен открывать её заново.
      let me = sent && (list.find((b) => b.token === sent) ?? list.find((b) => b.retired && b.prev_token === sent));
      const last = list.find((b) => !b.retired);
      if (me && !me.retired && last.id !== me.id && last.checks > 1) returned(serverId);

      const token = crypto.randomBytes(32).toString('hex');
      const seq = (list[0]?.seq ?? 0) + 1;
      if (me) {
        db.prepare('UPDATE server_checks SET token = ?, prev_token = ?, checks = checks + 1, seq = ?, last_seen = ?, ip = ? WHERE id = ?')
          .run(hash(token), sent, seq, now, ip ?? null, me.id);
      } else {
        const r = db.prepare('INSERT INTO server_checks (server_id, token, seq, first_seen, last_seen, ip) VALUES (?, ?, ?, ?, ?, ?)')
          .run(serverId, hash(token), seq, now, now, ip ?? null);
        me = { id: Number(r.lastInsertRowid), retired: 0 };
      }
      if (check.claim === true) {
        db.prepare('UPDATE server_checks SET retired = (id != ?) WHERE server_id = ?').run(me.id, serverId);
        setCopy(serverId, 0, null, null, 0);
        me.retired = 0;
        log(`server:${serverId}`, 'copy-claim', `лицензия закреплена за сервером с адресом ${ip ?? '—'}`);
      }
      db.prepare('DELETE FROM server_checks WHERE server_id = ? AND id != ? AND last_seen < ?')
        .run(serverId, me.id, iso(clock() - 400 * DAY));

      const copy = copyOf(serverId);
      const state = me.retired ? 'elsewhere' : copy?.limited ? 'limited' : copy?.active ? 'warn' : null;
      const others = db.prepare('SELECT ip, last_seen AS lastSeen FROM server_checks WHERE server_id = ? AND id != ? AND retired = 0 AND (checks > 1 OR ?) ORDER BY seq DESC LIMIT 3')
        .all(serverId, me.id, me.retired);
      return { token, limited: !!me.retired || !!copy?.limited, copy: state && { state, deadline: copy?.deadline ?? null, others } };
    },

    /** Продавец решил, что это не копия: подозрение снято, закрытые ветки снова действуют. */
    reset(serverId) {
      db.prepare('DELETE FROM server_checks WHERE server_id = ?').run(serverId);
      setCopy(serverId, 0, null, null, 0);
    },
  };
}
