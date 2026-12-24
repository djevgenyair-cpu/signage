import crypto from 'node:crypto';

/**
 * Подключение плееров из других сетей. Плеер показывает код из 8 символов, полученный от портала; код
 * вводят в админке, сервер отправляет порталу свой внешний адрес и одноразовый ticket, портал отдаёт их
 * плееру. Плеер регистрируется здесь с этим ticket и сразу становится подключённым экраном с названием,
 * группой и плейлистом из формы. См. portal/src/pairing.js.
 */

export const PORTAL_CODE_LENGTH = 8; // код самого сервера (в локальной сети) — 6 символов
const TICKET_TTL_MIN = 15;
const hash = (t) => crypto.createHash('sha256').update(String(t)).digest('hex');

/** Внешний адрес сервера: http(s)://хост[:порт][/путь] без / в конце. Возвращает null, если не подходит. */
export function normalizePublicUrl(input) {
  const s = String(input ?? '').trim();
  if (s.length > 200 || !URL.canParse(s)) return null;
  const u = new URL(s);
  if (!['http:', 'https:'].includes(u.protocol) || u.username || u.password || u.search || u.hash) return null;
  if (/^(localhost|127\.|0\.0\.0\.0|\[::1?\])/i.test(u.hostname)) return null;
  return `${u.origin}${u.pathname}`.replace(/\/+$/, '');
}

export function createPairing({ db, serverId, fetchImpl = globalThis.fetch }) {
  const clean = () => db.prepare("DELETE FROM pair_tickets WHERE expires_at <= datetime('now')").run();

  return {
    /** Адрес из админки, а пока он не задан — из PUBLIC_URL: его указывают при запуске облачного сервера. */
    get publicUrl() {
      return db.prepare("SELECT value FROM settings WHERE key = 'public_url'").get()?.value || normalizePublicUrl(process.env.PUBLIC_URL);
    },
    setPublicUrl(url) {
      if (url) db.prepare("INSERT INTO settings (key, value) VALUES ('public_url', ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value").run(url);
      else db.prepare("DELETE FROM settings WHERE key = 'public_url'").run();
    },

    /**
     * Отвечает ли по адресу этот сервер. 'ok', 'other' — там другой сервер TVIZION, 'unknown' — проверить
     * не удалось. Последнее не всегда ошибка: многие роутеры не пускают на внешний адрес изнутри сети.
     */
    async checkPublicUrl(url) {
      try {
        const res = await fetchImpl(`${url}/api/player/hello`, { redirect: 'manual', signal: AbortSignal.timeout(7000) });
        const data = res.ok ? await res.json() : null;
        if (data?.signage !== 1) return 'unknown';
        return data.serverId === serverId ? 'ok' : 'other';
      } catch {
        return 'unknown';
      }
    },

    /** Место для экрана, который придёт с ticket. */
    createTicket({ code, name, groupId, playlistId }) {
      clean();
      const ticket = crypto.randomBytes(32).toString('base64url');
      db.prepare(`INSERT INTO pair_tickets (ticket_hash, code, name, group_id, playlist_id, expires_at)
                  VALUES (?, ?, ?, ?, ?, datetime('now', '+${TICKET_TTL_MIN} minutes'))`).run(hash(ticket), code, name, groupId, playlistId);
      return ticket;
    },
    dropTicket(ticket) {
      db.prepare('DELETE FROM pair_tickets WHERE ticket_hash = ?').run(hash(ticket));
    },
    findTicket(ticket) {
      if (typeof ticket !== 'string' || !ticket) return null;
      return db.prepare("SELECT * FROM pair_tickets WHERE ticket_hash = ? AND expires_at > datetime('now')").get(hash(ticket)) ?? null;
    },
    /** Экран создан. Запись живёт до конца срока: если ответ потерялся, повтор вернёт тот же экран. */
    useTicket(t, displayId) {
      db.prepare('UPDATE pair_tickets SET display_id = ? WHERE ticket_hash = ?').run(displayId, t.ticket_hash);
    },
    /** Коды, которые приняты порталом, но плеер ещё не подключился. */
    waiting() {
      return db.prepare(`SELECT code, name FROM pair_tickets WHERE display_id IS NULL AND expires_at > datetime('now') ORDER BY expires_at DESC`).all();
    },
  };
}
