import crypto from 'node:crypto';
import path from 'node:path';
import { removeExpired } from './expiry.js';

/**
 * Манифест для плеера: все плейлисты из расписания группы экрана,
 * список нужных файлов и само расписание. Плеер сам выбирает, что
 * играть сейчас, поэтому продолжает работать без связи с сервером.
 */
export function buildManifest(db, display) {
  removeExpired(db);
  // Плейлист, назначенный самому экрану, играет всегда и заменяет расписание группы.
  const ownPlaylist = display.playlist_id ? db.prepare('SELECT 1 FROM playlists WHERE id = ?').get(display.playlist_id) : null;
  const schedules = ownPlaylist
    ? [{ playlist_id: display.playlist_id, days: '1234567', start_time: '00:00', end_time: '24:00', priority: 0 }]
    : display.group_id
      ? db.prepare('SELECT * FROM schedules WHERE group_id = ? ORDER BY id').all(display.group_id)
      : [];

  const playlistIds = [...new Set(schedules.map((s) => s.playlist_id))];
  const getPlaylist = db.prepare('SELECT id, name FROM playlists WHERE id = ?');
  const getItems = db.prepare(
    'SELECT media_id AS mediaId, duration FROM playlist_items WHERE playlist_id = ? ORDER BY position',
  );
  const playlists = playlistIds.map((id) => {
    const p = getPlaylist.get(id);
    return { id: p.id, name: p.name, items: getItems.all(id).map((i) => ({ ...i })) };
  });

  const mediaIds = [...new Set(playlists.flatMap((p) => p.items.map((i) => i.mediaId)))];
  const getMedia = db.prepare('SELECT id, type, size, sha256, filename, expires_at FROM media WHERE id = ?');
  const media = mediaIds.map((id) => {
    const m = getMedia.get(id);
    // expiresAt передаём плееру: он перестанет показывать файл вовремя даже без связи.
    return { id: m.id, type: m.type, size: m.size, sha256: m.sha256, ext: path.extname(m.filename), expiresAt: m.expires_at };
  });

  const schedule = schedules.map((s) => ({
    playlistId: s.playlist_id,
    days: s.days.split('').map(Number),
    start: s.start_time,
    end: s.end_time,
    priority: s.priority,
  }));

  const body = { displayName: display.name, playlists, media, schedule };
  const version = crypto.createHash('sha256').update(JSON.stringify(body)).digest('hex').slice(0, 16);
  // Звук не входит в version: его переключение не перезапускает показ на экране.
  return { version, muted: !!display.muted, ...body };
}
