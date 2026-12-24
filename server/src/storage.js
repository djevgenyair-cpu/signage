import fs from 'node:fs';

/**
 * Место для файлов на сервере.
 *
 * Лимит есть только на облачных серверах. Их запускаем мы сами с TVIZION_CLOUD=on: переменная задаётся
 * при запуске, куда у клиента нет доступа. Сервер без неё — свой сервер клиента, файлы лежат на его диске,
 * и лимита нет. Объём облачного сервера (тариф и ключи на место) приходит в подписанной лицензии
 * (maxStorageGb), без неё — FREE_STORAGE_GB.
 *
 * Файлы сервер сам не удаляет: сверх лимита нельзя только загрузить новые, а что удалить, выбирает
 * администратор.
 */

export const GB = 1024 ** 3;

export function createStorage({ db, license, mediaDir }) {
  let uploading = 0; // байты файлов, которые загружаются сейчас: параллельные загрузки не превысят лимит вместе

  const used = () => db.prepare('SELECT coalesce(sum(size), 0) AS n FROM media').get().n;
  const limit = () => (license.cloud ? license.maxStorageGb * GB : null);

  return {
    /** Сколько байт не хватает, чтобы загрузить ещё bytes. 0 — помещается. */
    shortage(bytes) {
      const max = limit();
      return max == null ? 0 : Math.max(0, used() + uploading + bytes - max);
    },

    /** Занимает место на время загрузки. Возвращает функцию, которая его освобождает. */
    reserve(bytes) {
      uploading += bytes;
      let held = true;
      return () => {
        if (held) uploading -= bytes;
        held = false;
      };
    },

    /** Для настроек: занято, лимит и свободно. Без лимита свободно столько, сколько есть на диске. */
    async info() {
      const u = used();
      const max = limit();
      let free = max == null ? null : Math.max(0, max - u);
      if (max == null) {
        try {
          const s = await fs.promises.statfs(mediaDir);
          free = s.bavail * s.bsize;
        } catch {
          /* файловая система не сообщает свободное место */
        }
      }
      return { used: u, limit: max, free, until: license.cloud ? license.storageUntil : null, demoUntil: license.cloud ? license.demoUntil : null };
    },

    /**
     * Файлы, которые можно предложить удалить: сначала с истёкшим сроком, затем те, которых нет ни в одном
     * плейлисте, затем остальные; внутри — от старых к новым.
     */
    candidates(now = new Date().toISOString()) {
      return db
        .prepare(
          `SELECT m.id, m.name, m.type, m.size, m.created_at AS createdAt,
                  (m.expires_at IS NOT NULL AND m.expires_at <= ?) AS expired,
                  (SELECT count(DISTINCT playlist_id) FROM playlist_items i WHERE i.media_id = m.id) AS playlists
           FROM media m ORDER BY expired DESC, playlists > 0, m.id`,
        )
        .all(now)
        .map((m) => ({ ...m, expired: !!m.expired }));
    },
  };
}
