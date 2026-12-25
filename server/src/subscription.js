/**
 * Срок подписки облачного сервера: что показать в админке и на экранах.
 *
 * Срок приходит с портала в лицензии: storageUntil — последний оплаченный день тарифа, demoUntil — конец демо.
 * У своего сервера клиента лицензия бессрочная, подписки нет.
 *
 *   active → ending (осталось WARN_DAYS дней) → grace (оплата кончилась, но тариф ещё действует) → expired.
 *
 * Админка предупреждает начиная с ending, экраны — только в expired. У демо отсрочки нет.
 */
export const WARN_DAYS = 14;
/** Сколько дней после конца оплаты тариф ещё действует: TARIFF_GRACE_DAYS на портале (portal/src/store.js). */
export const GRACE_DAYS = 3;

const DAY = 86_400_000;
const NOTICE = {
  tariff: 'Срок лицензии TVEasy истёк. Необходимо оплатить подписку',
  demo: 'Демо TVEasy закончилось. Необходимо оплатить подписку',
};

export function createSubscription({ license, now = () => Date.now() }) {
  /** null на своём сервере, иначе { status, kind, until, graceUntil, daysLeft, expiresAt }; без тарифа и демо status — none. */
  function state() {
    if (!license.cloud) return null;
    const kind = license.storageUntil ? 'tariff' : 'demo';
    const until = license.storageUntil ?? license.demoUntil;
    const last = Date.parse(until ?? '');
    if (Number.isNaN(last)) return { status: 'none', kind: null, until: null, graceUntil: null, daysLeft: null };
    // Портал считает дни по UTC, день storageUntil оплачен целиком. Демо кончается в точное время.
    const endsAt = kind === 'tariff' ? last + DAY : last;
    const expiresAt = kind === 'tariff' ? endsAt + GRACE_DAYS * DAY : endsAt;
    const left = endsAt - now();
    return {
      status: now() >= expiresAt ? 'expired' : left <= 0 ? 'grace' : left <= WARN_DAYS * DAY ? 'ending' : 'active',
      kind,
      until,
      graceUntil: kind === 'tariff' ? new Date(last + GRACE_DAYS * DAY).toISOString().slice(0, 10) : null,
      daysLeft: Math.max(0, Math.ceil(left / DAY)),
      expiresAt,
    };
  }

  return {
    state,

    /**
     * Строка поверх показа или null. Нужна лицензия, которую портал выдал уже после конца срока: если портал
     * недоступен, сервер мог не узнать об оплате, и посетители не должны видеть ложное предупреждение.
     */
    screenNotice() {
      const s = state();
      if (s?.status !== 'expired' || !(Date.parse(license.license?.issuedAt) >= s.expiresAt)) return null;
      return NOTICE[s.kind];
    },
  };
}
