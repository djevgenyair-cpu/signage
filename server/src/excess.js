/**
 * Экраны сверх лицензии: ключ отозван или перенесён на другой сервер либо лицензия долго не сверялась с порталом, а экраны остались.
 *
 * Сначала GRACE_DAYS дней всё работает как обычно, админка предупреждает. Потом лишние экраны показывают
 * последнее, что у них было: новые плейлисты, файлы и расписание до них не доходят. Чёрного экрана не бывает.
 * Лишними считаются добавленные последними. Как только мест снова хватает (добавили лицензии или удалили
 * экраны), обновления возвращаются сами.
 */
export const GRACE_DAYS = 14;
const SINCE = 'displays_over_since'; // когда экранов стало больше, чем мест (ISO)

export function createExcess({ db, license, now = () => Date.now() }) {
  const getSince = () => db.prepare('SELECT value FROM settings WHERE key = ?').get(SINCE)?.value ?? null;

  /** { ids: Set лишних экранов, freezeAt: ISO | null, frozen: обновления уже остановлены }. */
  function state() {
    const ids = new Set(
      db.prepare('SELECT id FROM displays WHERE paired = 1 ORDER BY id LIMIT -1 OFFSET ?').all(license.maxDisplays).map((r) => r.id),
    );
    let since = getSince();
    if (!ids.size) {
      if (since) db.prepare('DELETE FROM settings WHERE key = ?').run(SINCE);
      return { ids, freezeAt: null, frozen: false };
    }
    if (!since) {
      since = new Date(now()).toISOString();
      db.prepare('INSERT INTO settings (key, value) VALUES (?, ?)').run(SINCE, since);
    }
    const freezeAt = Date.parse(since) + GRACE_DAYS * 86_400_000;
    return { ids, freezeAt: new Date(freezeAt).toISOString(), frozen: now() >= freezeAt };
  }

  return {
    state,

    /**
     * Манифест экрана с учётом лицензии: build() — обычный манифест. У лишнего экрана после отсрочки он
     * запоминается и дальше не меняется; звук переключается и у него.
     */
    manifest(display, build) {
      const s = state();
      if (!s.frozen || !s.ids.has(display.id)) {
        if (display.frozen_manifest) db.prepare('UPDATE displays SET frozen_manifest = NULL WHERE id = ?').run(display.id);
        return build();
      }
      if (display.frozen_manifest) return { ...JSON.parse(display.frozen_manifest), muted: !!display.muted };
      const m = build();
      db.prepare('UPDATE displays SET frozen_manifest = ? WHERE id = ?').run(JSON.stringify(m), display.id);
      return m;
    },
  };
}
