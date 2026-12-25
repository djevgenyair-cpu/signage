import { DatabaseSync } from 'node:sqlite';

export function openDb(file) {
  const db = new DatabaseSync(file);
  db.exec(`
    PRAGMA journal_mode = WAL;
    PRAGMA foreign_keys = ON;

    CREATE TABLE IF NOT EXISTS media (
      id         INTEGER PRIMARY KEY,
      name       TEXT NOT NULL,
      type       TEXT NOT NULL CHECK (type IN ('image', 'video')),
      filename   TEXT NOT NULL,
      mime       TEXT,
      size       INTEGER NOT NULL,
      sha256     TEXT NOT NULL,
      created_at TEXT NOT NULL DEFAULT (datetime('now'))
    );

    CREATE TABLE IF NOT EXISTS playlists (
      id         INTEGER PRIMARY KEY,
      name       TEXT NOT NULL,
      updated_at TEXT NOT NULL DEFAULT (datetime('now'))
    );

    CREATE TABLE IF NOT EXISTS playlist_items (
      id          INTEGER PRIMARY KEY,
      playlist_id INTEGER NOT NULL REFERENCES playlists(id) ON DELETE CASCADE,
      media_id    INTEGER NOT NULL REFERENCES media(id) ON DELETE CASCADE,
      position    INTEGER NOT NULL,
      duration    INTEGER            -- секунды; NULL = по умолчанию (картинка 10 с, видео до конца)
    );

    CREATE TABLE IF NOT EXISTS playlist_folders (
      id   INTEGER PRIMARY KEY,
      name TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS media_folders (
      id   INTEGER PRIMARY KEY,
      name TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS display_groups (
      id   INTEGER PRIMARY KEY,
      name TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS displays (
      id          INTEGER PRIMARY KEY,
      name        TEXT,
      token       TEXT NOT NULL UNIQUE,
      pair_code   TEXT,
      paired      INTEGER NOT NULL DEFAULT 0,
      group_id    INTEGER REFERENCES display_groups(id) ON DELETE SET NULL,
      platform    TEXT,
      app_version TEXT,
      ip          TEXT,
      last_seen   TEXT,
      created_at  TEXT NOT NULL DEFAULT (datetime('now'))
    );

    CREATE TABLE IF NOT EXISTS schedules (
      id          INTEGER PRIMARY KEY,
      playlist_id INTEGER NOT NULL REFERENCES playlists(id) ON DELETE CASCADE,
      group_id    INTEGER NOT NULL REFERENCES display_groups(id) ON DELETE CASCADE,
      days        TEXT NOT NULL DEFAULT '1234567',  -- 1 = пн … 7 = вс
      start_time  TEXT NOT NULL DEFAULT '00:00',
      end_time    TEXT NOT NULL DEFAULT '24:00',
      priority    INTEGER NOT NULL DEFAULT 0
    );

    CREATE TABLE IF NOT EXISTS settings (
      key   TEXT PRIMARY KEY,
      value TEXT NOT NULL
    );

    -- Экраны, подключаемые по коду через портал: см. pairing.js.
    CREATE TABLE IF NOT EXISTS pair_tickets (
      ticket_hash TEXT PRIMARY KEY,
      code        TEXT NOT NULL,
      name        TEXT NOT NULL,
      group_id    INTEGER REFERENCES display_groups(id) ON DELETE SET NULL,
      playlist_id INTEGER REFERENCES playlists(id) ON DELETE SET NULL,
      display_id  INTEGER REFERENCES displays(id) ON DELETE CASCADE,
      expires_at  TEXT NOT NULL
    );
  `);

  // Миграции для баз, созданных предыдущими версиями.
  const mediaCols = db.prepare('PRAGMA table_info(media)').all().map((c) => c.name);
  if (!mediaCols.includes('expires_at')) db.exec('ALTER TABLE media ADD COLUMN expires_at TEXT'); // ISO 8601, UTC
  if (!mediaCols.includes('folder_id')) {
    // Папка медиа — только для порядка в админке; NULL = «Без папки».
    db.exec('ALTER TABLE media ADD COLUMN folder_id INTEGER REFERENCES media_folders(id) ON DELETE SET NULL');
  }
  const playlistCols = db.prepare('PRAGMA table_info(playlists)').all().map((c) => c.name);
  if (!playlistCols.includes('folder_id')) {
    // Папка плейлиста — только для порядка в админке; NULL = «Без папки».
    db.exec('ALTER TABLE playlists ADD COLUMN folder_id INTEGER REFERENCES playlist_folders(id) ON DELETE SET NULL');
  }
  for (const t of ['playlist_folders', 'media_folders']) {
    // Вложенные папки: parent_id = NULL — папка верхнего уровня.
    const cols = db.prepare(`PRAGMA table_info(${t})`).all().map((c) => c.name);
    if (!cols.includes('parent_id')) db.exec(`ALTER TABLE ${t} ADD COLUMN parent_id INTEGER REFERENCES ${t}(id) ON DELETE SET NULL`);
  }
  const displayCols = db.prepare('PRAGMA table_info(displays)').all().map((c) => c.name);
  if (!displayCols.includes('playlist_id')) {
    // Плейлист экрана: если задан, экран играет его всегда, вместо расписания группы.
    db.exec('ALTER TABLE displays ADD COLUMN playlist_id INTEGER REFERENCES playlists(id) ON DELETE SET NULL');
  }
  if (!displayCols.includes('muted')) {
    // 1 — плеер играет видео без звука.
    db.exec('ALTER TABLE displays ADD COLUMN muted INTEGER NOT NULL DEFAULT 0');
  }
  if (!displayCols.includes('frozen_manifest')) {
    // Последний манифест экрана, на который не хватает лицензий: см. excess.js.
    db.exec('ALTER TABLE displays ADD COLUMN frozen_manifest TEXT');
  }

  const { n } = db.prepare('SELECT count(*) AS n FROM display_groups').get();
  if (n === 0) db.prepare('INSERT INTO display_groups(name) VALUES (?)').run('Основная');

  return db;
}

/** Выполняет fn внутри транзакции. */
export function tx(db, fn) {
  db.exec('BEGIN');
  try {
    const r = fn();
    db.exec('COMMIT');
    return r;
  } catch (e) {
    db.exec('ROLLBACK');
    throw e;
  }
}
