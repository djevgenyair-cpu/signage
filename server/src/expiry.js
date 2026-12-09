import { tx } from './db.js';

/** Текущее время в том же формате, в котором хранится expires_at (ISO 8601, UTC). */
export const nowIso = () => new Date().toISOString();

const EXPIRED = 'SELECT id FROM media WHERE expires_at IS NOT NULL AND expires_at <= ?';

/**
 * Убирает из плейлистов медиа с истёкшим сроком действия.
 * Сам файл остаётся в библиотеке (в админке он помечен красной точкой).
 * Возвращает число удалённых элементов плейлистов.
 */
export function removeExpired(db) {
  const now = nowIso();
  return tx(db, () => {
    db.prepare(
      `UPDATE playlists SET updated_at = datetime('now')
       WHERE id IN (SELECT DISTINCT playlist_id FROM playlist_items WHERE media_id IN (${EXPIRED}))`,
    ).run(now);
    return Number(db.prepare(`DELETE FROM playlist_items WHERE media_id IN (${EXPIRED})`).run(now).changes);
  });
}
