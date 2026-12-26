'use strict';

// ---------- Общее ----------
const $ = (s, el = document) => el.querySelector(s);
const esc = (v) => String(v ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
const DAY = 86_400_000;
const time = (s) => new Date(`${s.replace(' ', 'T')}${s.includes('T') ? '' : 'Z'}`);
const date = (s) => (s ? time(s).toLocaleString('ru-RU', { dateStyle: 'short', timeStyle: 'short' }) : '—');
const day = (s) => new Date(s).toLocaleDateString('ru-RU');
/** «2026-12-26» → «26.12.2026». */
const ruDay = (s) => s.split('-').reverse().join('.');
const plural = (n, one, few, many) => {
  const d = n % 100;
  return `${n.toLocaleString('ru-RU')}\u00a0${d > 10 && d < 20 ? many : n % 10 === 1 ? one : n % 10 > 1 && n % 10 < 5 ? few : many}`;
};
const screens = (n) => plural(n, 'экран', 'экрана', 'экранов');
const accounts = (n) => plural(n, 'аккаунт', 'аккаунта', 'аккаунтов');
const daysText = (n) => plural(n, 'день', 'дня', 'дней');
const rub = (n) => `${n.toLocaleString('ru-RU')} ₽`;
/** Что даёт ключ или лицензия: «5 экранов, 2 аккаунта, 10 ГБ». */
const contents = (r) => [r.displays && screens(r.displays), r.users && accounts(r.users), r.storageGb && `${r.storageGb} ГБ`].filter(Boolean).join(', ');
/** Поиск на странице: каждое слово запроса есть в строке; «№ 100001» — то же, что «100001». */
const matches = (q, ...fields) => {
  const text = fields.join(' ').toLowerCase();
  return q.toLowerCase().replace(/№/g, ' ').split(/\s+/).every((w) => text.includes(w));
};
let token = localStorage.getItem('portalToken');

async function api(path, { method = 'GET', body } = {}) {
  const headers = { ...(token ? { Authorization: `Bearer ${token}` } : {}), ...(body ? { 'Content-Type': 'application/json' } : {}) };
  const r = await fetch(`/api/admin${path}`, { method, headers, body: body && JSON.stringify(body) });
  const data = (r.headers.get('content-type') || '').includes('json') ? await r.json() : null;
  if (r.status === 401 && path !== '/login') {
    logout();
    throw new Error('Требуется вход');
  }
  if (!r.ok) throw new Error(data?.error || r.statusText);
  return data;
}
function toast(msg) {
  const t = $('#toast');
  t.textContent = msg;
  if (t.matches(':popover-open')) t.hidePopover();
  t.showPopover();
  clearTimeout(toast.t);
  toast.t = setTimeout(() => t.hidePopover(), 4500);
}
const safe = (fn) => async (...a) => {
  try {
    await fn(...a);
  } catch (e) {
    toast(e.message);
  }
};
async function copy(text, msg = 'Скопировано') {
  try {
    await navigator.clipboard.writeText(text);
    toast(msg);
  } catch {
    modal({ title: 'Скопируйте текст', html: `<code class="key-box">${esc(text)}</code>`, cancel: 'Закрыть' });
  }
}
function download(name, text) {
  const a = document.createElement('a');
  a.href = URL.createObjectURL(new Blob([text], { type: 'text/plain' }));
  a.download = name;
  a.click();
  URL.revokeObjectURL(a.href);
}
async function downloadLicense(serverId) {
  const r = await fetch(`/api/admin/servers/${serverId}/license`, { headers: { Authorization: `Bearer ${token}` } });
  if (!r.ok) throw new Error('Не удалось получить файл');
  download(`license-${serverId}.lic`, await r.text());
}
const csv = (rows) =>
  ['Ключ;Клиент;Номер клиента;Экраны;Аккаунты;Место, ГБ;Основание', ...rows.map((r) => [r.code, r.customer ?? '', r.customerNumber ?? '', r.displays, r.users, r.storageGb, r.basis ?? ''].map((v) => `"${String(v).replace(/"/g, '""')}"`).join(';'))].join('\r\n');

// ---------- Части страниц ----------
const head = (title, lead = '', actions = '') => `<header class="page-head"><div><h1>${title}</h1>${lead ? `<p class="muted">${lead}</p>` : ''}</div>${actions ? `<div class="row">${actions}</div>` : ''}</header>`;
const badge = (kind, text) => `<span class="status ${kind}">${text}</span>`;
const sub = (html) => (html ? `<div class="sub">${html}</div>` : '');
const help = (title, html) => `<details class="help"><summary>${title}</summary>${html}</details>`;
/** Клиент в таблицах: ссылка на карточку и номер аккаунта. */
const custLink = (r) => (r.customerId ? `<a href="#customers/${r.customerId}">${esc(r.customer)}</a>${sub(`№ ${r.customerNumber}`)}` : '<span class="muted">без клиента</span>');
/** Таблица; столбец без названия — кнопка с действиями. На телефоне названия столбцов становятся подписями. */
const table = (cols, rows) => `<div class="table-wrap"><table><thead><tr>${cols.map((c) => `<th>${c}</th>`).join('')}</tr></thead><tbody>
  ${rows.map((r) => `<tr>${r.map((v, i) => `<td data-l="${cols[i]}"${cols[i] ? '' : ' class="actions"'}${v === '' ? ' data-none' : ''}><div>${v}</div></td>`).join('')}</tr>`).join('')}</tbody></table></div>`;
const more = (id, name) => `<button class="icon" data-more="${esc(id)}" aria-label="Действия: ${esc(name)}" title="Действия"><svg viewBox="0 0 24 24"><path d="M5 12h.01M12 12h.01M19 12h.01"/></svg></button>`;
/** Нажатия на [data-…]: fn(значение, кнопка). */
const on = (el, attr, fn) => el.querySelectorAll(`[data-${attr}]`).forEach((b) => (b.onclick = safe(() => fn(b.getAttribute(`data-${attr}`), b))));

/** Меню действий: items(id) → [[название, действие, опасное]]. */
const bindMore = (el, items) => on(el, 'more', (id, btn) => {
  const m = $('#menu');
  m.replaceChildren(...items(id).filter(Boolean).map(([label, run, danger]) => {
    const b = document.createElement('button');
    b.textContent = label;
    if (danger) b.className = 'danger';
    b.onclick = safe(() => {
      m.hidePopover();
      return run();
    });
    return b;
  }));
  m.showPopover();
  const r = btn.getBoundingClientRect();
  m.style.left = `${Math.max(8, r.right - m.offsetWidth)}px`;
  m.style.top = `${r.bottom + m.offsetHeight + 8 > innerHeight ? Math.max(8, r.top - m.offsetHeight - 4) : r.bottom + 4}px`;
  m.firstChild?.focus();
});
addEventListener('scroll', () => $('#menu').matches(':popover-open') && $('#menu').hidePopover(), { passive: true });

/** Окно. run(form) — действие главной кнопки: ошибка остаётся в окне, после успеха окно закрывается. */
function modal({ title, html = '', ok, cancel = 'Отмена', danger, run, init, once }) {
  const d = document.createElement('dialog');
  d.setAttribute('aria-label', title);
  d.innerHTML = `<form><h2>${esc(title)}</h2>${html}<p class="error" role="alert"></p>
    <div class="row end"><button type="button" class="${ok ? 'secondary' : ''}" data-close>${cancel}</button>${ok ? `<button class="${danger ? 'danger' : ''}">${ok}</button>` : ''}</div></form>`;
  const form = $('form', d);
  $('[data-close]', d).onclick = () => d.close();
  if (once) d.oncancel = (e) => e.preventDefault(); // показанное один раз не закрывается случайной клавишей
  d.onclose = () => d.remove();
  form.onsubmit = async (e) => {
    e.preventDefault();
    if (!run) return d.close();
    const btn = e.submitter ?? $('button:not([type])', form);
    btn.disabled = true;
    try {
      await run(form);
      d.close();
    } catch (ex) {
      $('.error[role]', d).textContent = ex.message;
    }
    btn.disabled = false;
  };
  document.body.append(d);
  init?.(form, d);
  d.showModal();
  return d;
}
/** Подтверждение; typed — слово, которое нужно ввести перед удалением данных. */
const confirmBox = ({ title, text, ok, cancel, danger, typed, run }) => modal({
  title, ok, cancel, danger, html: `<p>${text}</p>${typed ? `<label>Введите ${esc(typed)}, чтобы подтвердить<input name="typed" autocomplete="off" required></label>` : ''}`,
  run: (f) => run(typed ? f.typed.value.trim() : undefined),
});

/** Строка поиска и отборы. filters: { ключ: название }. */
const toolbar = (hint, filters = {}) => `<div class="toolbar"><input type="search" placeholder="${hint}" aria-label="${hint}">
  ${Object.keys(filters).length ? `<div class="chips" role="group" aria-label="Показать">${Object.entries(filters).map(([k, v], i) => `<button type="button" data-filter="${k}" aria-pressed="${!i}">${v}</button>`).join('')}</div>` : ''}</div>`;
/** Что введено в поиск и какой отбор нажат. */
const toolbarState = (view) => ({ q: $('input[type=search]', view)?.value ?? '', filter: $('[data-filter][aria-pressed=true]', view)?.dataset.filter ?? '' });
/** draw(запрос, отбор) сразу и при каждом изменении; для запросов к порталу — с задержкой. Прежние поиск и отбор load() кладёт в view.dataset. */
function bindToolbar(view, draw, delay = 0) {
  const q = $('input[type=search]', view);
  const chips = [...view.querySelectorAll('[data-filter]')];
  const press = (b) => chips.forEach((x) => x.setAttribute('aria-pressed', x === b));
  const redraw = () => draw(q.value.trim(), toolbarState(view).filter);
  let t;
  q.oninput = () => (clearTimeout(t), (t = setTimeout(safe(redraw), delay)));
  on(view, 'filter', (_, b) => {
    press(b);
    return redraw();
  });
  q.value = view.dataset.keptQ ?? '';
  const kept = chips.find((b) => b.dataset.filter === view.dataset.keptFilter);
  if (kept) press(kept);
  return redraw();
}

// ---------- Выбор даты ----------
const MONTHS = ['Январь', 'Февраль', 'Март', 'Апрель', 'Май', 'Июнь', 'Июль', 'Август', 'Сентябрь', 'Октябрь', 'Ноябрь', 'Декабрь'];
/** Сегодня по часам этого компьютера. */
const localToday = () => new Date().toLocaleDateString('sv-SE');
const isoDay = (t) => new Date(t).toISOString().slice(0, 10);
/** «26.12.2026» → «2026-12-26»; такого дня нет — null. */
const parseDay = (v) => {
  const m = /^(\d{2})\.(\d{2})\.(\d{4})$/.exec(v.trim());
  const t = m && Date.parse(`${m[3]}-${m[2]}-${m[1]}`);
  return m && !Number.isNaN(t) && isoDay(t) === `${m[3]}-${m[2]}-${m[1]}` ? isoDay(t) : null;
};
const arrow = (d) => `<svg viewBox="0 0 24 24"><path d="${d}"/></svg>`;
const dateField = (name, label, value) => `<div class="date"><label for="date-${name}">${label}</label>
  <div class="date-box"><input id="date-${name}" name="${name}" value="${value ? ruDay(value) : ''}" inputmode="numeric" maxlength="10" placeholder="дд.мм.гггг" autocomplete="off" required>
    <button type="button" class="icon" aria-label="Открыть календарь">${arrow('M4 6.5A1.5 1.5 0 0 1 5.5 5h13A1.5 1.5 0 0 1 20 6.5v12a1.5 1.5 0 0 1-1.5 1.5h-13A1.5 1.5 0 0 1 4 18.5zM4 10h16M8 3v4M16 3v4')}</button></div>
  <div class="calendar" popover role="group" aria-label="Календарь"></div></div>`;
/** Оживляет dateField. get() → «ГГГГ-ММ-ДД» или null, set(«ГГГГ-ММ-ДД»). */
function bindDate(input) {
  const box = input.closest('.date');
  const cal = $('.calendar', box);
  const get = () => parseDay(input.value);
  const check = () => input.setCustomValidity(!input.value || get() ? '' : 'Введите дату, например 26.12.2026');
  const set = (iso) => {
    input.value = ruDay(iso);
    check();
  };
  input.oninput = (e) => {
    // Точки ставятся сами, пока дату набирают подряд.
    if (e.inputType?.startsWith('insert') && input.selectionStart === input.value.length) {
      const n = input.value.replace(/\D/g, '').slice(0, 8);
      input.value = [n.slice(0, 2), n.slice(2, 4), n.slice(4)].filter(Boolean).join('.');
    }
    check();
  };
  /** Месяц, в котором лежит at; focus — перевести на этот день фокус. */
  const draw = (at, focus) => {
    const [y, m] = at.split('-').map(Number);
    const first = Date.UTC(y, m - 1, 1);
    const start = first - ((new Date(first).getUTCDay() + 6) % 7) * DAY; // неделя с понедельника
    const nav = (n, text, path) => `<button type="button" class="icon" data-step="${n}" aria-label="${text}">${arrow(path)}</button>`;
    cal.innerHTML = `<div class="cal-head">${nav(-12, 'Год назад', 'm12 6-6 6 6 6M18 6l-6 6 6 6')}${nav(-1, 'Месяц назад', 'm15 6-6 6 6 6')}<b aria-live="polite">${MONTHS[m - 1]} ${y}</b>${nav(1, 'Месяц вперёд', 'm9 6 6 6-6 6')}${nav(12, 'Год вперёд', 'm6 6 6 6-6 6M12 6l6 6-6 6')}</div>
      <div class="cal-days">${['пн', 'вт', 'ср', 'чт', 'пт', 'сб', 'вс'].map((d) => `<span>${d}</span>`).join('')}
      ${Array.from({ length: 42 }, (_, i) => {
        const d = isoDay(start + i * DAY);
        return `<button type="button" data-day="${d}" tabindex="${d === at ? 0 : -1}" aria-label="${new Date(d).toLocaleDateString('ru-RU', { dateStyle: 'long', timeZone: 'UTC' })}"${d === get() ? ' aria-pressed="true"' : ''}${d === localToday() ? ' aria-current="date"' : ''}${d.slice(0, 7) === at.slice(0, 7) ? '' : ' class="other"'}>${Number(d.slice(8))}</button>`;
      }).join('')}</div>
      <button type="button" class="secondary small" data-today>Сегодня</button>`;
    const pick = (d) => {
      set(d);
      cal.hidePopover();
      input.dispatchEvent(new Event('change', { bubbles: true }));
    };
    on(cal, 'day', pick);
    on(cal, 'today', () => pick(localToday()));
    on(cal, 'step', (n) => {
      draw(plusMonths(at, Number(n)));
      $(`[data-step="${n}"]`, cal).focus();
    });
    if (focus) $(`[data-day="${at}"]`, cal).focus();
  };
  cal.onkeydown = (e) => {
    const at = e.target.dataset.day;
    if (!at) return;
    const step = { ArrowLeft: -1, ArrowRight: 1, ArrowUp: -7, ArrowDown: 7 }[e.key];
    const to = step ? isoDay(Date.parse(at) + step * DAY) : e.key === 'PageUp' ? plusMonths(at, -1) : e.key === 'PageDown' ? plusMonths(at, 1) : null;
    if (!to) return;
    e.preventDefault();
    draw(to, true);
  };
  $('.date-box button', box).popoverTargetElement = cal;
  cal.addEventListener('beforetoggle', (e) => {
    if (e.newState !== 'open') return;
    draw(get() ?? localToday());
    const r = $('.date-box', box).getBoundingClientRect();
    const [w, h] = [316, 392]; // размер из style.css
    cal.style.left = `${Math.max(8, Math.min(r.right - w, innerWidth - w - 8))}px`;
    cal.style.top = `${Math.max(8, r.bottom + h + 14 > innerHeight ? Math.min(r.top - h - 6, innerHeight - h - 8) : r.bottom + 6)}px`;
  });
  cal.addEventListener('toggle', (e) => e.newState === 'open' && $('[data-day][tabindex="0"]', cal)?.focus({ preventScroll: true }));
  input.closest('dialog')?.addEventListener('scroll', () => cal.matches(':popover-open') && cal.hidePopover(), { passive: true });
  return { get, set };
}

// ---------- Облачный тариф ----------
const SOON = 14;
const today = () => new Date().toISOString().slice(0, 10);
const daysLeft = (until) => Math.round((Date.parse(until) - Date.parse(today())) / DAY);
const needsRenewal = (t) => t.overdue || daysLeft(t.until) <= SOON;
/** Состояние тарифа и до какого дня он оплачен. */
function tariffState(t) {
  if (!t) return '<span class="muted">без тарифа</span>';
  if (!t.paid) return `${badge('bad', 'Не оплачен')}${sub(`закончился ${ruDay(t.until)}`)}`;
  if (t.overdue) return `${badge('bad', 'Пора продлить')}${sub(`до ${ruDay(t.until)}, отключится после ${ruDay(t.worksUntil)}`)}`;
  const left = daysLeft(t.until);
  return `${badge(left <= SOON ? 'warn' : 'ok', left <= SOON ? 'Скоро закончится' : 'Оплачен')}${sub(`до ${ruDay(t.until)}`)}`;
}
/** Состояние демо для строки клиента: демо есть, а тарифа ещё нет. */
const demoState = (d) => {
  if (!d) return tariffState(null);
  const [kind, text] = PHASES[d.phase];
  return `${badge(kind, text)}${d.expiresAt && ['demo', 'grace', 'over'].includes(d.phase) ? sub(`${d.phase === 'demo' ? '' : 'было '}до ${day(d.expiresAt)}`) : ''}`;
};
/** Облачный тариф в месяц: экраны (первые volumeFrom по полной цене) и место ключами. */
function cloudPrice(t, displays, storageGb) {
  const n = Math.max(t.minDisplays, displays);
  return Math.min(n, t.volumeFrom) * t.price + Math.max(0, n - t.volumeFrom) * t.volumePrice + Math.ceil(storageGb / t.extraGb) * t.extraPrice;
}
const cloudPriceText = (t, displays, storageGb) => {
  const month = cloudPrice(t, displays, storageGb);
  return `${rub(month)} в месяц или ${rub(Math.round((month * 12 * (100 - t.yearDiscount)) / 100))} за год`;
};
/** День через n месяцев; 31-е число короткого месяца становится последним. */
function plusMonths(iso, n) {
  const [y, m, d] = iso.split('-').map(Number);
  const last = new Date(Date.UTC(y, m + n, 0)).getUTCDate();
  return new Date(Date.UTC(y, m - 1 + n, Math.min(d, last))).toISOString().slice(0, 10);
}
const saveTariff = async (serverId, displays, until) => {
  await api(`/servers/${serverId}/tariff`, { method: 'PUT', body: { displays, until } });
  toast(displays ? 'Тариф сохранён: сервер получит его в течение часа' : 'Тариф снят');
  route();
};
function tariffDialog(s, { cloud, graceDays, freeStorageGb }) {
  let until;
  modal({
    title: s.tariffDisplays ? 'Изменить тариф' : 'Включить тариф', ok: 'Сохранить тариф',
    html: `<label>Сколько экранов<input name="displays" type="number" min="${cloud.minDisplays}" max="${cloud.maxDisplays}" value="${s.tariffDisplays || cloud.minDisplays}" required></label>
      <div class="grid" style="gap:8px">${dateField('until', 'Оплачено до этого дня включительно', s.tariffUntil)}
        <div class="row"><button type="button" class="secondary small" data-plus="1">+ 1 месяц</button><button type="button" class="secondary small" data-plus="12">+ 1 год</button></div></div>
      <p><b data-price></b></p>
      <p class="muted small">После этого дня тариф действует ещё ${daysText(graceDays)}. Затем остаются 1 экран и ${freeStorageGb} ГБ: новые файлы не загрузить,
        а лишние экраны через 14 дней перестают обновляться, пока вы не продлите тариф. В тариф входит ${cloud.gbPerDisplay} ГБ на экран, не меньше ${cloud.minGb} ГБ.</p>`,
    init: (f) => {
      const price = () => { $('[data-price]', f).textContent = cloudPriceText(cloud, Number(f.displays.value), s.storageGb); };
      f.displays.oninput = price;
      price();
      until = bindDate(f.until);
      on(f, 'plus', (n) => until.set(plusMonths(until.get() > localToday() ? until.get() : localToday(), Number(n))));
    },
    run: (f) => saveTariff(s.serverId, Number(f.displays.value), until.get()),
  });
}

// ---------- Обзор ----------
async function viewHome(view) {
  const [sum, customers, servers, cloud, payments, settings, log] = await Promise.all(['/summary', '/customers', '/servers', '/demos', '/payments', '/settings', '/log'].map((p) => api(p)));
  const { mail } = settings;
  const events = log.filter((r) => r.action !== 'login').slice(0, 6);
  const todo = []; // [вид, состояние, текст, подробности, ссылка, кнопка]
  if (mail.problem || mail.error) todo.push(['bad', 'Почта', mail.problem ? 'Портал не может отправлять письма' : 'Последнее письмо не ушло', esc(mail.problem || mail.error), '#settings/mail', 'Проверить почту']);
  if (cloud.helper.token && !cloud.helper.online) todo.push(['bad', 'Облако', 'Помощник не на связи', 'Созданные серверы работают, но новые не появятся', '#cloud', 'Открыть облако']);
  for (const s of servers.filter((x) => x.copy)) {
    todo.push([s.copy.limited ? 'bad' : 'warn', 'Копия', `Сервер ${s.customer ? `клиента «${esc(s.customer)}»` : esc(s.serverId)} работает в двух местах`,
      s.copy.limited ? 'Купленные экраны приостановлены' : `Экраны приостановятся после ${date(s.copy.deadline)}`, '#servers', 'Посмотреть']);
  }
  for (const p of payments.filter((x) => x.status === 'new')) todo.push(['info', 'Счёт', `Счёт № ${p.number} на ${rub(p.amount / 100)} ждёт оплаты`, `${esc(p.buyer)}, выписан ${date(p.createdAt)}`, '#payments', 'Открыть счета']);
  for (const c of customers) {
    for (const t of c.tariffs.filter(needsRenewal)) {
      const left = daysLeft(t.until);
      todo.push([t.overdue ? 'bad' : 'warn', 'Тариф', `${esc(c.name)}: ${t.overdue ? `оплата закончилась ${ruDay(t.until)}` : left ? `тариф закончится через ${daysText(left)}` : 'тариф заканчивается сегодня'}`,
        `${t.displays ? screens(t.displays) : `${t.gb} ГБ`}${t.overdue && t.paid ? `, действует до ${ruDay(t.worksUntil)}` : ''}`, `#customers/${c.id}`, 'Продлить']);
    }
  }
  for (const d of cloud.demos.filter((x) => !x.paidAt && x.phase !== 'deleting')) {
    const left = d.expiresAt ? Math.ceil((new Date(d.expiresAt) - Date.now()) / DAY) : null;
    if (d.state === 'error') todo.push(['bad', 'Облако', `Сервер ${esc(d.name)} не запустился`, esc(d.error), '#cloud', 'Открыть облако']);
    if (d.mail.error) todo.push(['bad', 'Почта', `${esc(d.customer ?? d.name)} не получил письмо`, esc(d.mail.error), '#settings/mail', 'Проверить почту']);
    if (d.phase === 'grace' || d.phase === 'over') todo.push(['warn', 'Демо', `${esc(d.customer ?? d.name)}: демо закончилось`, `Было до ${day(d.expiresAt)}`, d.customerId ? `#customers/${d.customerId}` : '#cloud', 'Включить тариф']);
    else if (d.phase === 'demo' && left <= 7) todo.push(['info', 'Демо', `${esc(d.customer ?? d.name)}: демо закончится через ${daysText(left)}`, `До ${day(d.expiresAt)}`, d.customerId ? `#customers/${d.customerId}` : '#cloud', 'Открыть']);
  }
  const order = { bad: 0, warn: 1, info: 2 };
  todo.sort((a, b) => order[a[0]] - order[b[0]]);
  view.innerHTML = `
    ${head('Обзор', '', '<button class="secondary" id="add-customer">Новый клиент</button><button id="add-key">Выдать ключ</button>')}
    <section class="card"><h2>Требует внимания</h2>
      ${todo.length ? `<ul class="todo">${todo.map(([kind, tag, text, details, href, label]) => `<li>${badge(kind, tag)}<div><b>${text}</b>${sub(details)}</div><a class="button secondary small" href="${href}">${label}</a></li>`).join('')}</ul>`
        : '<p class="muted">Всё в порядке: тарифы оплачены, счетов в ожидании нет, серверы на связи.</p>'}</section>
    <section class="card stats">
      <div><span class="muted small">Клиентов</span><b>${sum.customers}</b></div>
      <div><span class="muted small">Облачных тарифов</span><b>${sum.cloud.servers}</b><span class="muted small">${screens(sum.cloud.displays)}</span></div>
      <div><span class="muted small">Продано ключами</span><b>${sum.sold.displays}</b><span class="muted small">экранов, за месяц ${sum.month.displays}</span></div>
      <div><span class="muted small">Ждут активации</span><b>${sum.notActivated}</b><span class="muted small">из ${plural(sum.sold.codes, 'ключа', 'ключей', 'ключей')}</span></div>
    </section>
    <section class="card"><div class="card-head"><h2>Последние события</h2><a class="muted small" href="#log">Весь журнал</a></div>
      ${events.length ? logTable(events) : '<p class="muted">Событий пока нет.</p>'}</section>`;
  $('#add-customer', view).onclick = () => customerDialog();
  $('#add-key', view).onclick = safe(() => keyDialog());
}

// ---------- Ключи ----------
const KEY_STATUS = { new: ['info', 'Не активирован'], active: ['ok', 'Активирован'], revoked: ['', 'Отозван'] };
const LATER = 'Сервер узнает об этом при ближайшей сверке (в течение часа, а без интернета — когда закончится срок его файла лицензии). Подключённые экраны ещё 14 дней работают как обычно, затем перестают обновляться.';

/** Новый ключ. customerId — клиент, из карточки которого открыто окно. */
async function keyDialog(customerId) {
  const [customers, { storageKeys }] = await Promise.all([api('/customers'), api('/settings')]);
  const label = (c) => `${c.name} · № ${c.number}`;
  /** Клиент по тому, что введено: строка из подсказки, номер, e-mail или название. */
  const findCustomer = (input) => {
    const v = input.trim().toLowerCase();
    const number = /^№?\s*(\d+)$/.exec(v)?.[1];
    return customers.find((c) => label(c).toLowerCase() === v) ?? customers.find((c) => String(c.number) === number)
      ?? customers.find((c) => c.email && c.email === v) ?? customers.find((c) => c.name.toLowerCase() === v);
  };
  /** Опечатка в номере или почте не должна завести нового клиента с таким названием. */
  const badCustomer = (v) => (/^№?\s*\d{6}$|· № \d+$/.test(v) ? 'Клиента с таким номером нет' : /^[^\s@]+@[^\s@]+$/.test(v) ? 'Клиента с таким e-mail нет. Добавьте его в разделе «Клиенты»' : '');
  const chosen = customers.find((c) => c.id === customerId);
  modal({
    title: 'Выдать ключ', ok: 'Создать ключ',
    html: `<div class="grid" style="gap:6px"><label>Клиент<input name="customer" list="customer-list" value="${chosen ? esc(label(chosen)) : ''}" placeholder="Номер, название или e-mail" autocomplete="off">
        <datalist id="customer-list">${customers.map((c) => `<option value="${esc(label(c))}">${esc(c.email ?? '')}</option>`).join('')}</datalist></label>
        <p class="small muted" data-who></p></div>
      <label>Что добавляет ключ<select name="kind"><option value="screens">Экраны и аккаунты</option><option value="storage">Место для файлов в облаке</option></select></label>
      <div class="cols" data-kind="screens"><label>Экраны<input name="displays" type="number" min="0" value="1"></label><label>Аккаунты<input name="users" type="number" min="0" value="0"></label></div>
      <label data-kind="storage" hidden>Место<select name="storage">${storageKeys.map((n) => `<option value="${n}">${n} ГБ</option>`).join('')}</select>
        <small>Действует только на облачном сервере с оплаченным тарифом. На своём сервере клиента место не ограничено.</small></label>
      <div class="cols"><label>Сколько ключей<input name="count" type="number" min="1" max="500" value="1" required></label>
        <label>Основание<input name="basis" placeholder="Счёт № 42, подарок"></label></div>
      <p class="muted small">Ключи складываются. 1 экран и 1 аккаунт сервер даёт бесплатно.</p>`,
    init: (f) => {
      f.customer.oninput = () => {
        const v = f.customer.value.trim();
        const c = findCustomer(v);
        $('[data-who]', f).textContent = !v ? 'Можно оставить пустым: ключ будет без клиента.' : c ? `Ключ получит ${c.name}, № ${c.number}${c.email ? `, ${c.email}` : ''}` : badCustomer(v) || `Будет создан новый клиент «${v}»`;
      };
      f.customer.oninput();
      f.kind.onchange = () => f.querySelectorAll('[data-kind]').forEach((el) => (el.hidden = el.dataset.kind !== f.kind.value));
    },
    run: async (f) => {
      const name = f.customer.value.trim();
      const existing = findCustomer(name);
      if (!existing && badCustomer(name)) throw new Error(badCustomer(name));
      const storage = f.kind.value === 'storage';
      const rows = await api('/codes', { method: 'POST', body: {
        customerId: existing?.id, customerName: existing ? undefined : name, displays: storage ? 0 : Number(f.displays.value), users: storage ? 0 : Number(f.users.value),
        storageGb: storage ? Number(f.storage.value) : 0, count: Number(f.count.value), basis: f.basis.value } });
      const text = rows.map((r) => r.code).join('\n');
      modal({
        title: rows.length === 1 ? 'Ключ создан' : `Создано ключей: ${rows.length}`, cancel: 'Готово',
        html: `<p>${contents(rows[0])}${rows.length > 1 ? ' в каждом' : ''}${rows[0].customerId ? `. Клиент: ${esc(rows[0].customer)}, № ${rows[0].customerNumber}` : ''}.</p>
          ${rows.length === 1 ? `<code class="key-box">${esc(text)}</code>` : `<textarea readonly aria-label="Ключи">${esc(text)}</textarea>`}
          <div class="row"><button type="button" class="secondary" data-copy>Копировать</button><button type="button" class="secondary" data-csv>Скачать CSV</button></div>
          <p class="muted small">Ключи останутся в разделе «Ключи».</p>`,
        init: (el) => {
          on(el, 'copy', () => copy(text, rows.length === 1 ? 'Ключ скопирован' : 'Ключи скопированы'));
          on(el, 'csv', () => download(`keys-${today()}.csv`, `\ufeff${csv(rows)}`));
        },
      });
      route();
    },
  });
}
/** Таблица ключей: общая и в карточке клиента, где столбец «Клиент» не нужен. */
const keyTable = (rows, own) => {
  const cols = [['Ключ', (r) => `<code class="nowrap">${esc(r.code)}</code>${sub(`создан ${date(r.createdAt)}`)}`], !own && ['Клиент', custLink], ['Что даёт', contents],
    ['Состояние', (r) => `${badge(...KEY_STATUS[r.status])}${r.activatedAt ? sub(date(r.activatedAt)) : ''}`], ['Сервер', (r) => (r.serverId ? `<code class="nowrap">${esc(r.serverId)}</code>` : '')],
    ['Основание', (r) => esc(r.basis ?? '')], ['', (r) => more(r.id, r.code)]].filter(Boolean);
  return table(cols.map((c) => c[0]), rows.map((r) => cols.map((c) => c[1](r))));
};
const bindKeys = (el, rows) => bindMore(el, (id) => {
  const r = rows.find((x) => String(x.id) === id);
  const act = (path, method, msg) => async () => {
    await api(`/codes/${r.id}${path}`, { method });
    toast(msg);
    route();
  };
  return [
    ['Копировать ключ', () => copy(r.code, 'Ключ скопирован')],
    r.status === 'active' && ['Отвязать от сервера', () => confirmBox({ title: 'Отвязать ключ от сервера?', ok: 'Отвязать', text: `Ключ можно будет активировать на другом сервере, а этот потеряет его экраны. ${LATER}`, run: act('/unbind', 'POST', 'Ключ отвязан') })],
    r.status !== 'revoked' ? ['Отозвать', () => confirmBox({ title: 'Отозвать ключ?', ok: 'Отозвать', danger: true, text: `Активировать его больше нельзя.${r.status === 'active' ? ` ${LATER}` : ''}`, run: act('/revoke', 'POST', 'Ключ отозван') }), true]
      : ['Удалить из списка', () => confirmBox({ title: 'Удалить отозванный ключ?', ok: 'Удалить', danger: true, text: 'Это нельзя отменить. На лицензии серверов не влияет: отозванный ключ в них уже не учитывается.', run: act('', 'DELETE', 'Ключ удалён') }), true],
  ];
});
async function viewKeys(view) {
  const sum = await api('/summary');
  view.innerHTML = `
    ${head('Ключи', 'Ключ добавляет экраны, аккаунты или место к серверу клиента.', '<button id="add-key">Выдать ключ</button>')}
    <section class="card stats">
      ${[['Продано экранов', sum.sold.displays, sum.month.displays, ''], ['Продано аккаунтов', sum.sold.users, sum.month.users, ''], ['Продано места', sum.sold.storageGb, sum.month.storageGb, ' ГБ']]
        .map(([name, all, month, unit]) => `<div><span class="muted small">${name}</span><b>${all}${unit}</b><span class="muted small">за месяц ${month}${unit}</span></div>`).join('')}
      <div><span class="muted small">Ждут активации</span><b>${sum.notActivated}</b><span class="muted small">из ${plural(sum.sold.codes, 'ключа', 'ключей', 'ключей')}</span></div>
    </section>
    <section class="card">${toolbar('Ключ, клиент, e-mail, сервер или основание', { '': 'Все', new: 'Не активированы', active: 'Активированы', revoked: 'Отозваны' })}<div data-list></div></section>`;
  $('#add-key', view).onclick = safe(() => keyDialog());
  let last = 0;
  await bindToolbar(view, async (q, status) => {
    const n = ++last;
    const rows = await api(`/codes?q=${encodeURIComponent(q)}&status=${status}`);
    if (n !== last) return;
    $('[data-list]', view).innerHTML = rows.length ? keyTable(rows) : `<p class="empty">${q || status ? 'Ничего не нашлось.' : 'Ключей пока нет.'}</p>`;
    bindKeys(view, rows);
  }, 250);
}

// ---------- Клиенты ----------
/** Новый клиент или правка имеющегося. */
const customerDialog = (c) => modal({
  title: c ? 'Изменить клиента' : 'Новый клиент', ok: c ? 'Сохранить' : 'Добавить клиента',
  html: `<label>Название<input name="name" value="${esc(c?.name)}" placeholder="Кофейня «Ромашка»" required></label>
    <label>E-mail<input name="email" type="email" value="${esc(c?.email)}"><small>С этой почтой клиент входит в админку своего сервера.</small></label>
    <label>Заметка<input name="note" value="${esc(c?.note)}"><small>Видна только вам.</small></label>`,
  run: async (f) => {
    const r = await api(`/customers${c ? `/${c.id}` : ''}`, { method: c ? 'PUT' : 'POST', body: { name: f.elements.name.value, email: f.email.value, note: f.note.value } });
    toast(c ? 'Клиент сохранён' : `Клиент добавлен, номер ${r.number}`);
    if (c) route();
    else location.hash = `#customers/${r.id}`;
  },
});
async function viewCustomers(view, id) {
  if (id) return viewCustomer(view, id);
  const [rows, { demos }] = await Promise.all([api('/customers'), api('/demos')]);
  const renew = rows.filter((c) => c.tariffs.some(needsRenewal));
  view.innerHTML = `
    ${head('Клиенты', 'Экраны и аккаунты посчитаны по всем серверам клиента: ключи, облачный тариф и бесплатные.', '<button id="add-customer">Новый клиент</button>')}
    <section class="card">${toolbar('Название, номер, e-mail или заметка', { all: `Все, ${rows.length}`, cloud: `С тарифом, ${rows.filter((c) => c.tariffs.length).length}`, renew: `Пора продлить, ${renew.length}` })}<div data-list></div></section>`;
  $('#add-customer', view).onclick = () => customerDialog();
  const waiting = (n) => sub(n ? `+${n} в новых ключах` : '');
  bindToolbar(view, (q, filter) => {
    const found = rows.filter((c) => (filter === 'all' || (filter === 'cloud' ? c.tariffs.length : renew.includes(c))) && matches(q, c.number, c.name, c.email ?? '', c.note ?? ''));
    $('[data-list]', view).innerHTML = found.length ? table(['Клиент', 'Экраны', 'Аккаунты', 'Облако', 'Ключи', 'Заметка', ''], found.map((c) => [
      `<a href="#customers/${c.id}">${esc(c.name)}</a>${sub(`№ ${c.number}${c.email && !c.emailVerified ? ', ещё не входил' : ''}`)}${c.email && c.email !== c.name ? sub(esc(c.email)) : ''}`,
      `${c.displays}${waiting(c.newDisplays)}`, `${c.users}${waiting(c.newUsers)}`, c.tariffs.map((t) => `${tariffState(t)}${sub(t.displays ? screens(t.displays) : `${t.gb} ГБ`)}`).join('') || demoState(demos.find((d) => d.customerId === c.id)),
      String(c.codes), esc(c.note ?? ''), more(c.id, c.name)])) : `<p class="empty">${rows.length ? 'Никого не нашлось.' : 'Клиентов пока нет. Клиент создаётся и при выпуске ключа.'}</p>`;
    bindMore(view, (cid) => {
      const c = rows.find((x) => String(x.id) === cid);
      return [['Открыть карточку', () => { location.hash = `#customers/${c.id}`; }], ['Выдать ключ', () => keyDialog(c.id)], ['Изменить', () => customerDialog(c)]];
    });
  });
}

async function viewCustomer(view, id) {
  const [c, codes, settings, payments, { demos }] = await Promise.all([api(`/customers/${id}`), api('/codes'), api('/settings'), api('/payments'), api('/demos')]);
  const paid = payments.filter((p) => c.servers.some((s) => s.serverId === p.serverId));
  const mine = codes.filter((r) => r.customerId === c.id);
  const active = mine.filter((r) => r.status === 'active').length;
  const serverCard = (s) => {
    const fromKeys = contents(s);
    return `<article class="server">
      <div class="card-head"><div><h3>${s.name ? esc(s.name) : s.cloud ? 'Облачный сервер' : 'Свой сервер клиента'}</h3>${sub(s.url ? `<a href="${esc(s.url)}" target="_blank" rel="noreferrer">${esc(s.url)}</a>` : `№ <code>${esc(s.serverId)}</code>`)}</div>
        <div class="row">${s.copy ? `<a class="status bad" href="#servers">Работает в двух местах</a>` : ''}
          ${s.cloud ? `<button class="${s.tariffDisplays ? 'secondary ' : ''}small" data-tariff="${esc(s.serverId)}">${s.tariffDisplays ? 'Продлить или изменить' : 'Включить тариф'}</button>` : ''}${more(s.serverId, 'сервер')}</div></div>
      <dl class="facts">
        <div><dt>Доступно всего</dt><dd>${contents({ displays: s.maxDisplays, users: s.maxUsers, storageGb: s.cloud ? s.maxStorageGb : 0 })}</dd></div>
        ${s.cloud ? `<div><dt>Облачный тариф</dt><dd>${s.tariff ? tariffState(s.tariff) : demoState(demos.find((d) => d.serverId === s.serverId))}</dd></div>
        ${s.tariff ? `<div><dt>Экраны в тарифе</dt><dd>${s.tariffDisplays ? `${s.tariffDisplays}${sub(cloudPriceText(settings.cloud, s.tariffDisplays, s.storageGb))}` : `${sub(`прежний тариф: ${s.tariffGb} ГБ`)}`}</dd></div>` : ''}` : ''}
        <div><dt>Добавлено ключами</dt><dd>${fromKeys || 'ничего'}</dd></div>
        <div><dt>Был на связи</dt><dd>${date(s.lastSeen)}${s.offline ? sub('разрешена работа без интернета') : ''}</dd></div>
      </dl></article>`;
  };
  view.innerHTML = `
    <a class="back" href="#customers">Все клиенты</a>
    ${head(esc(c.name), `№ ${c.number}${c.email ? ` · ${esc(c.email)}` : ''}${c.note ? ` · ${esc(c.note)}` : ''}`, `<button class="secondary" id="edit">Изменить</button><button id="add-key">Выдать ключ</button>${more('customer', c.name)}`)}
    <section class="card" data-servers><h2>Серверы</h2>${c.servers.map(serverCard).join('') || '<p class="muted">Клиент ещё не подключал серверы.</p>'}</section>
    ${paid.length ? `<section class="card" data-payments><h2>Платежи и счета</h2>${invoiceList(paid)}${paidTable(paid, true)}</section>` : ''}
    <section class="card" data-keys><h2>Ключи</h2>${mine.length ? keyTable(mine, true) : '<p class="muted">Ключей нет. Для облачного сервера с тарифом они не обязательны.</p>'}</section>
    <section class="card"><div class="card-head"><h2>Вход клиента</h2>${!c.email ? badge('warn', 'Нет e-mail') : c.emailVerified ? badge('ok', 'Почта подтверждена') : badge('info', 'Ещё не входил')}</div>
      <p class="muted">${!c.email ? 'Укажите e-mail, чтобы клиент мог входить на своих серверах.' : c.emailVerified ? 'Клиент входит в админку сервера с этой почтой и своим паролем. Новые ключи привязываются к серверу сами.'
        : 'Аккаунт подключится, когда клиент установит сервер с этим e-mail в качестве логина и подтвердит почту кодом из письма.'}</p>
      ${c.email ? help('Клиент не может войти?', '<p>Если пароль на портале и в админке разошёлся, например после сброса, отправьте клиенту ссылку: по ней он задаст пароль заново. Ссылка действует 7 дней.</p><p><button class="secondary small" id="invite">Создать ссылку для смены пароля</button></p>') : ''}</section>`;
  const removeCustomer = () => confirmBox({
    title: `Удалить клиента «${c.name}»?`, ok: 'Удалить клиента', danger: true,
    text: active ? `У клиента активированных ключей: ${active}. Сначала отвяжите или отзовите их.`
      : `${mine.length ? `Его ключи (${mine.length}) останутся в списке без клиента: новые по-прежнему можно активировать. ` : ''}Аккаунт на портале удалится: войти с его e-mail на сервере можно будет только как новый клиент.`,
    run: async () => {
      await api(`/customers/${c.id}`, { method: 'DELETE' });
      toast('Клиент удалён');
      location.hash = '#customers';
    },
  });
  bindMore($('.page-head', view), () => [['Удалить клиента', removeCustomer, true]]);
  $('#edit', view).onclick = () => customerDialog(c);
  $('#add-key', view).onclick = safe(() => keyDialog(c.id));
  if (c.email) $('#invite', view).onclick = safe(async () => {
    const { url } = await api(`/customers/${c.id}/invite`, { method: 'POST' });
    modal({ title: 'Ссылка для смены пароля', cancel: 'Готово', html: `<p>Отправьте её клиенту. Ссылка действует 7 дней.</p><code class="key-box">${esc(url)}</code><div><button type="button" class="secondary" data-copy>Копировать</button></div>`,
      init: (el) => on(el, 'copy', () => copy(url, 'Ссылка скопирована')) });
  });
  const serverOf = (sid) => c.servers.find((s) => s.serverId === sid);
  on(view, 'tariff', (sid) => tariffDialog(serverOf(sid), settings));
  bindMore($('[data-servers]', view), (sid) => [
    ['Скачать файл лицензии', () => downloadLicense(sid)], ['Копировать номер сервера', () => copy(sid, 'Номер сервера скопирован')],
    serverOf(sid).tariffGb > 0 && ['Снять тариф', () => confirmBox({ title: 'Снять облачный тариф?', ok: 'Снять тариф', danger: true, text: `Останутся экраны из ключей, 1 бесплатный экран и ${settings.freeStorageGb} ГБ.`, run: () => saveTariff(sid, 0, '') }), true],
  ]);
  if (paid.length) bindPayments($('[data-payments]', view), paid);
  bindKeys($('[data-keys]', view), mine);
}

// ---------- Платежи ----------
const payer = (p, own) => `${own ? '' : custLink(p)}${sub(`${p.buyer ? `${esc(p.buyer)}, ИНН ${esc(p.inn)}<br>` : ''}${esc(p.email)}`)}`;
const payTerm = (p) => (p.added ? `+${screens(p.added)} (всего ${p.displays}) до ${ruDay(p.addUntil)}` : !p.months ? `${screens(p.displays)} на свой сервер` : `${screens(p.displays)} на ${p.months === 12 ? 'год' : 'месяц'}`);
const invoiceLink = (p) => `<a href="/pay/${esc(p.id)}/invoice.pdf" target="_blank">счёт № ${p.number}</a>`;
/** Счета, по которым ждём деньги. */
const invoiceList = (rows) => {
  const open = rows.filter((p) => p.status === 'new');
  return open.length ? `<ul class="todo">${open.map((p) => `<li>${badge('info', 'Ждёт оплаты')}<div><b>${rub(p.amount / 100)}, ${esc(p.buyer)}</b>${sub(`${invoiceLink(p)} от ${date(p.createdAt)}, ${payTerm(p)}${p.customerId ? `, <a href="#customers/${p.customerId}">${esc(p.customer)}</a>` : ''}`)}</div>
    <div class="row"><button class="small" data-paid="${esc(p.id)}">Деньги пришли</button>${more(p.id, `счёт № ${p.number}`)}</div></li>`).join('')}</ul>` : '';
};
const paidTable = (rows, own) => {
  const done = rows.filter((p) => p.status !== 'new');
  return done.length ? table(['Когда', own ? 'Плательщик' : 'Клиент', 'Сумма', 'За что', 'Оплачено до'], done.map((p) => [date(p.paidAt ?? p.createdAt), payer(p, own),
    `<b class="nowrap">${rub(p.amount / 100)}</b>${sub(p.number ? invoiceLink(p) : 'карта или СБП')}${p.status === 'refunded' ? badge('bad', 'Возврат') : ''}`, payTerm(p), p.months ? (p.until ? ruDay(p.until) : '') : 'бессрочно'])) : '';
};
function bindPayments(el, rows) {
  const row = (id) => rows.find((p) => p.id === id);
  on(el, 'paid', (id) => {
    const p = row(id);
    confirmBox({ title: `Счёт № ${p.number} оплачен?`, ok: 'Да, деньги пришли', text: `${rub(p.amount / 100)} от ${esc(p.buyer)} пришли на расчётный счёт. ${!p.months ? `Серверу клиента добавятся экраны навсегда: ${p.displays}. Код отправлять не нужно: сервер с интернетом получит экраны в течение часа. Если интернета у него нет, скачайте файл лицензии в карточке клиента и отправьте ему.` : p.added ? `К подписке сразу добавится ${screens(p.added)}, срок останется прежним.` : 'Подписка продлится сразу.'}`, run: async () => {
      const { until, displays } = await api(`/payments/${p.id}/paid`, { method: 'POST' });
      toast(!p.months ? `Экраны добавлены: на сервере теперь ${screens(displays)}` : `${p.added ? 'Экраны добавлены' : 'Подписка продлена'}: оплачено ${screens(displays)} до ${ruDay(until)}`);
      route();
    } });
  });
  bindMore(el, (id) => {
    const p = row(id);
    return [['Отменить счёт', () => confirmBox({ title: `Отменить счёт № ${p.number}?`, ok: 'Отменить счёт', cancel: 'Не отменять', danger: true, text: `Покупатель: ${esc(p.buyer)}. Отметить счёт оплаченным после этого нельзя.`, run: async () => {
      await api(`/payments/${p.id}/cancel`, { method: 'POST' });
      toast('Счёт отменён');
      route();
    } }), true]];
  });
}
async function viewPayments(view) {
  const [rows, { payments: pay }, seller] = await Promise.all([api('/payments'), api('/settings'), api('/seller')]);
  const open = invoiceList(rows);
  view.innerHTML = `
    ${head('Платежи', 'Оплата облачных тарифов и экранов для своих серверов: картой и по счетам.', '<a class="button secondary" href="#settings/billing">Способы оплаты</a>')}
    ${open ? `<section class="card"><h2>Ждут оплаты</h2>${open}</section>` : ''}
    <section class="card"><h2>История</h2>${paidTable(rows) || `<p class="muted">Платежей пока нет.${pay.enabled || seller.account ? '' : ' Клиенты не могут платить сами: включите оплату картой или счета в настройках.'}</p>`}</section>`;
  bindPayments(view, rows);
}

// ---------- Серверы ----------
async function viewServers(view) {
  const [rows, { checkDays, offlineDays }] = await Promise.all([api('/servers'), api('/settings')]);
  const copyText = (s) => {
    if (!s.copy) return s.claimed ? '<span class="muted">закреплена за одним из серверов</span>' : '';
    const places = s.places.filter((p) => !p.retired).map((p) => `<code>${esc(p.ip ?? '—')}</code>, ${date(p.lastSeen)}`).join('<br>');
    return `${badge(s.copy.limited ? 'bad' : 'warn', s.copy.limited ? 'Приостановлена' : 'Работает в двух местах')}${sub(places)}
      ${sub(s.copy.limited ? 'Клиент может закрепить лицензию за одним сервером в своей админке.' : `Если оба работают после ${date(s.copy.deadline)}, купленные экраны приостановятся.`)}`;
  };
  view.innerHTML = `
    ${head('Серверы', 'Все серверы TVEasy, которые получают лицензию: облачные и те, что стоят у клиентов.')}
    <section class="card">${toolbar('Номер сервера, клиент или адрес', { all: `Все, ${rows.length}`, cloud: 'Облачные', own: 'У клиентов', copy: `С копиями, ${rows.filter((s) => s.copy).length}` })}<div data-list></div>
      ${help('Как сервер получает лицензию', `<p>Сервер сверяет лицензию раз в час. Без сверки она действует ${daysText(checkDays)}. Серверу, у которого интернета не будет совсем, разрешите работу без интернета: его файл лицензии действует ${daysText(offlineDays)}, потом клиент скачивает новый.</p>`)}</section>`;
  bindToolbar(view, (q, filter) => {
    const found = rows.filter((s) => (filter === 'all' || (filter === 'copy' ? s.copy : filter === 'cloud' ? s.cloud : !s.cloud)) && matches(q, s.serverId, s.name ?? '', s.customerNumber ?? '', s.customer ?? '', s.ip ?? ''));
    $('[data-list]', view).innerHTML = found.length ? table(['Сервер', 'Клиент', 'Лицензия', 'Облачный тариф', 'Был на связи', 'Копии', ''], found.map((s) => [
      `${s.name ? `<b>${esc(s.name)}</b>` : `<b>${s.cloud ? 'Облачный' : 'У клиента'}</b>`}${sub(`<code>${esc(s.serverId)}</code>`)}${s.offline ? badge('', 'Без интернета') : ''}`, custLink(s), contents({ displays: s.maxDisplays, users: s.maxUsers }),
      s.cloud ? tariffState(s.tariff) : '<span class="muted">не нужен</span>', `<span class="nowrap">${date(s.lastSeen)}</span>${sub(esc(s.ip ?? ''))}`, copyText(s), more(s.serverId, 'сервер')])) : `<p class="empty">${rows.length ? 'Ничего не нашлось.' : 'Серверов пока нет.'}</p>`;
    bindMore(view, (id) => {
      const s = rows.find((x) => x.serverId === id);
      const setOffline = (offline) => async () => {
        await api(`/servers/${id}/offline`, { method: 'PUT', body: { offline } });
        toast(offline ? 'Работа без интернета разрешена. Отправьте клиенту новый файл лицензии' : 'Работа без интернета выключена');
        route();
      };
      return [
        (s.copy || s.claimed) && ['Это не копия', () => confirmBox({ title: 'Снять подозрение?', ok: 'Это не копия', text: 'Купленные экраны снова заработают на всех серверах с этим номером. Если копия всё ещё работает, портал заметит её снова.', run: async () => {
          await api(`/servers/${id}/not-copy`, { method: 'POST' });
          toast('Подозрение снято');
          route();
        } })],
        ['Копировать номер сервера', () => copy(id, 'Номер сервера скопирован')],
        s.offline && [`Скачать файл на ${daysText(offlineDays)}`, () => downloadLicense(id)],
        !s.cloud && (s.offline ? ['Выключить работу без интернета', () => confirmBox({ title: 'Выключить работу без интернета?', ok: 'Выключить', text: `Уже скачанный файл действует до своего срока (до ${daysText(offlineDays)}), новые будут на ${daysText(checkDays)}.`, run: setOffline(false) })]
          : ['Разрешить без интернета', () => confirmBox({ title: 'Разрешить работу без интернета?', ok: 'Разрешить', text: `Файл лицензии будет действовать ${daysText(offlineDays)}, и отозвать его раньше нельзя. Копии такого сервера портал не увидит. Перенести его ключи на другой сервер сможете только вы.`, run: setOffline(true) })]),
        ['Удалить из списка', () => confirmBox({ title: 'Удалить сервер из списка?', ok: 'Удалить', danger: true, text: 'Сам сервер и его файлы останутся. Если он ещё работает, то при следующей сверке появится в списке снова: без клиента и с бесплатной лицензией.', run: async () => {
          await api(`/servers/${id}`, { method: 'DELETE' });
          toast('Сервер удалён из списка');
          route();
        } }), true],
      ];
    });
  });
}

// ---------- Облако ----------
const PHASES = { new: ['info', 'Создаётся'], demo: ['info', 'Демо'], grace: ['warn', 'Демо закончилось'], over: ['bad', 'Остановлен по сроку'], paid: ['ok', 'Платный'], stopped: ['warn', 'Остановлен вами'], deleting: ['bad', 'В корзине'] };
async function viewCloud(view) {
  const s = await api('/demos');
  const { rules, helper } = s;
  const terms = (d) => {
    if (d.purgeAt) return helper.online ? 'данные и копии стираются…' : 'сотрётся, когда помощник выйдет на связь';
    if (d.phase === 'deleting') return d.state === 'trash' ? `данные сотрутся через ${daysText(rules.trashDays)} после ${day(d.deletedAt)}` : 'удаляется…';
    if (d.paidAt) return tariffState(d.tariff);
    if (!d.expiresAt) return 'срок пойдёт, когда сервер заработает';
    const lines = d.phase === 'demo' || (d.phase === 'stopped' && new Date(d.expiresAt) > new Date()) ? [`демо до ${day(d.expiresAt)}`] : d.phase === 'over' ? [] : [`показ до ${day(d.stopsAt)}`];
    if (d.phase === 'over' || d.phase === 'grace') {
      lines.push(d.deletesAt ? (s.mailReady ? `данные до ${day(d.deletesAt)}` : 'данные не удаляются: почта не настроена') : d.keep ? 'данные не удаляются' : 'данные не удаляются: куплены ключи');
    } else if (d.keep) lines.push('данные не удаляются');
    return lines.join('<br>');
  };
  const mailLine = (d) => (d.mail.error ? `<div class="error small">Письмо не ушло. ${esc(d.mail.error)}. <a href="#settings/mail">Проверить почту</a></div>` : sub(d.mail.readyAt ? `письмо отправлено ${day(d.mail.readyAt)}` : ''));
  const newCode = safe(async () => {
    const { token: code } = await api('/demo-helper', { method: 'POST' });
    modal({ title: 'Код помощника', cancel: 'Я сохранил код', once: true, html: `<p><b>Код показывается один раз.</b> Впишите его в <code>HELPER_TOKEN</code> в docker-compose.yml помощника.</p><code class="key-box">${esc(code)}</code>
      <div><button type="button" class="secondary" data-copy>Копировать</button></div>`, init: (el) => on(el, 'copy', () => copy(code, 'Код скопирован')) });
    route();
  });
  view.innerHTML = `
    ${head('Облако', 'Серверы, которые портал создаёт для клиентов сам: демо и платные.', `<button id="add-demo" ${helper.token ? '' : 'disabled title="Сначала подключите помощника"'}>Создать демо</button>`)}
    <section class="card"><ul class="todo">
      <li>${!helper.token ? badge('warn', 'Не подключён') : helper.online ? badge('ok', 'На связи') : badge('bad', 'Нет связи')}<div><b>Помощник</b>${sub(!helper.token ? 'Работает рядом с Docker и создаёт серверы по списку с портала.'
        : helper.online ? 'Создаёт и останавливает серверы по командам с портала.' : helper.id ? `Последний раз был на связи ${date(helper.seenAt)}. Созданные серверы работают и без него.` : 'Впишите код в docker-compose.yml помощника и запустите его.')}</div>
        <button class="${helper.token ? 'secondary ' : ''}small" id="helper-code">${helper.token ? 'Заменить' : 'Получить код'}</button></li>
      <li>${s.open ? badge('ok', 'Открыта') : badge('', 'Закрыта')}<div><b>Регистрация демо на сайте</b>${sub(s.open ? 'Клиенты создают демо сами.' : s.settings.signup && !s.blockers.length ? 'Достигнут предел демо или писем за сутки.' : 'Сейчас демо создаёте только вы.')}</div>
        <a class="button secondary small" href="#settings/signup">Настроить</a></li></ul></section>
    <section class="card"><h2>Облачные серверы</h2>
      ${s.demos.length ? table(['Сервер', 'Клиент', 'Состояние', 'Оплата и сроки', ''], s.demos.map((d) => [
        `<b>${esc(d.name)}</b>${d.url ? sub(`<a href="${esc(d.url)}" target="_blank" rel="noreferrer">${esc(d.url.replace(/^https?:\/\//, ''))}</a>`) : ''}`,
        `${d.customerId ? `<a href="#customers/${d.customerId}">${esc(d.customer)}</a>` : ''}${sub(`${esc(d.login)}${d.source === 'site' ? ', с сайта' : ''}`)}${mailLine(d)}`,
        `${badge(...PHASES[d.phase])}${d.state === 'error' ? `<div class="error small">${esc(d.error)}</div>` : ''}`, terms(d), d.purgeAt ? '' : more(d.id, d.name)])) : '<p class="muted">Серверов пока нет.</p>'}
      ${help('Что будет, когда демо закончится', `<p>Демо длится ${daysText(rules.days)}: ${rules.gb} ГБ и ${screens(rules.displays)}. Потом ещё ${daysText(rules.showDays)} идёт показ, и сервер останавливается. Через ${daysText(rules.keepDays)} данные удаляются, но только после письма клиенту.</p>
        <p>Чтобы демо стало платным, включите тариф в карточке клиента. После этого сроки демо на сервер не действуют.</p>`)}</section>`;

  $('#helper-code', view).onclick = () => (helper.token ? confirmBox({ title: 'Заменить помощника?', ok: 'Создать новый код', text: 'Прежний помощник отключится. Его серверы продолжат работать, но управлять ими с портала нельзя, пока в него не вписан новый код.', run: newCode }) : newCode());
  $('#add-demo', view).onclick = () => modal({
    title: 'Создать демо', ok: 'Создать демо',
    html: `<label>Клиент<input name="company" required placeholder="Кофейня «Ромашка»"></label><label>E-mail<input name="email" type="email" required><small>Это логин клиента. На него придёт письмо с адресом сервера.</small></label>
      <label>Первый пароль<input name="password" minlength="8" autocomplete="off"><small>Не короче 8 символов. Оставьте пустым, и портал придумает его сам.</small></label>
      <p class="muted small">${daysText(rules.days)} бесплатно, ${rules.gb} ГБ и ${screens(rules.displays)}.</p>`,
    run: async (f) => {
      const r = await api('/demos', { method: 'POST', body: { company: f.company.value, email: f.email.value, password: f.password.value } });
      modal({ title: `Сервер ${r.name} создаётся`, cancel: 'Готово', once: !!r.password, html: `<p>Это займёт минуту или две.</p><dl class="facts"><div><dt>Логин</dt><dd>${esc(r.login)}</dd></div>
        <div><dt>Пароль</dt><dd>${r.password ? `<code>${esc(r.password)}</code>${sub('показывается один раз')}` : 'тот же, что у аккаунта клиента'}</dd></div></dl>
        ${r.password ? '<div><button type="button" class="secondary" data-copy>Копировать логин и пароль</button></div>' : ''}`, init: (el) => on(el, 'copy', () => copy(`Логин: ${r.login}\nПароль: ${r.password}`)) });
      route();
    },
  });
  bindMore(view, (id) => {
    const d = s.demos.find((x) => x.id === id);
    const done = () => {
      toast(helper.online ? 'Готово, помощник выполнит это в течение минуты' : 'Записано. Помощник выполнит это, когда выйдет на связь');
      route();
    };
    const post = (path, body = {}) => async () => {
      await api(`/demos/${id}/${path}`, { method: 'POST', body });
      done();
    };
    if (d.phase === 'deleting') {
      return [['Вернуть сервер', post('restore')], ['Стереть сейчас', () => confirmBox({ title: `Стереть ${d.name} навсегда?`, ok: 'Стереть данные', danger: true, typed: d.name, text: 'Файлы, настройки и все резервные копии сотрутся сразу. Вернуть их будет нельзя.', run: (typed) => post('purge', { confirm: typed })() }), true]];
    }
    return [
      d.url && ['Открыть сервер', () => window.open(d.url, '_blank', 'noreferrer')],
      d.customerId && [d.paidAt ? 'Изменить тариф' : 'Сделать платным', () => { location.hash = `#customers/${d.customerId}`; }],
      d.expiresAt && !d.paidAt && ['Продлить демо', () => modal({ title: 'Продлить демо', ok: 'Продлить', html: '<label>На сколько дней<input name="days" type="number" min="1" max="365" value="30" required></label>', run: (f) => post('extend', { days: Number(f.days.value) })() })],
      d.phase === 'stopped' ? ['Запустить', post('start')] : d.phase !== 'over' && ['Остановить', () => confirmBox({ title: `Остановить ${d.name}?`, ok: 'Остановить', text: 'Уже скачанное экраны показывают дальше, управлять ими будет нельзя.', run: post('stop') })],
      !d.paidAt && (d.phase === 'over' || d.phase === 'grace' || d.keep) && [d.keep ? 'Удалить данные по сроку' : 'Не удалять данные', post('keep', { keep: !d.keep })],
      ['Удалить', () => confirmBox({ title: `Удалить сервер ${d.name}?`, ok: 'Удалить сервер', danger: true, typed: d.name, text: `Сервер остановится и попадёт в корзину. Через ${daysText(rules.trashDays)} данные сотрутся без возможности вернуть.`, run: async (typed) => {
        await api(`/demos/${id}`, { method: 'DELETE', body: { confirm: typed } });
        done();
      } }), true],
    ];
  });
  // Пока сервер создаётся или удаляется, раздел обновляется чаще.
  const busy = s.demos.some((d) => d.phase === 'new' || d.state === 'starting' || (d.phase === 'deleting' && (d.state !== 'trash' || (d.purgeAt && helper.online))));
  return busy ? 5000 : undefined;
}

// ---------- Журнал ----------
const ACTIONS = { demo: 'Новый облачный сервер', 'demo-ready': 'Облачный сервер готов', 'demo-paid': 'Демо стало платным', 'demo-extend': 'Демо продлено', 'demo-stop': 'Сервер остановлен', 'demo-start': 'Сервер запущен', 'demo-keep': 'Удаление по сроку', 'demo-delete': 'Сервер удалён', 'demo-restore': 'Сервер возвращён', 'demo-purge': 'Стереть сейчас', 'demo-gone': 'Данные стёрты', 'demo-mail': 'Письмо клиенту', 'mail-fail': 'Письмо не ушло', 'mail-test': 'Пробное письмо', 'demo-helper': 'Помощник', 'demo-settings': 'Настройки демо', tariff: 'Облачный тариф', payment: 'Оплата', 'payment-refund': 'Возврат', invoice: 'Выписан счёт', 'invoice-cancel': 'Счёт отменён', seller: 'Реквизиты для счетов', login: 'Вход', create: 'Созданы ключи', activate: 'Активация', unbind: 'Отвязка', revoke: 'Отзыв', transfer: 'Перенос на другой сервер', invite: 'Ссылка для смены пароля', password: 'Пароль аккаунта', register: 'Новый аккаунт с сервера', email: 'Смена e-mail', customer: 'Новый клиент', 'customer-delete': 'Удалён клиент', 'code-delete': 'Удалён ключ', verify: 'Почта подтверждена', code: 'Код подтверждения', download: 'Скачан файл лицензии', copy: 'Найдена копия сервера', 'copy-limit': 'Лицензия приостановлена', 'copy-claim': 'Лицензия закреплена', 'copy-reset': 'Отмечено: не копия', 'server-delete': 'Удалён сервер из списка', offline: 'Работа без интернета', pair: 'Подключение экрана' };
const actor = (r) => (r.actor === 'admin' ? 'вы' : r.actor === 'system' ? 'портал' : r.actor.replace(/^account:/, '').replace(/^server:/, 'сервер '));
const logTable = (rows) => table(['Событие', 'Подробности', 'Кто', 'Когда'], rows.map((r) => [esc(ACTIONS[r.action] ?? r.action), esc(r.details ?? ''), esc(actor(r)), `<span class="nowrap">${date(r.at)}</span>`]));
async function viewLog(view) {
  const rows = await api('/log');
  view.innerHTML = `${head('Журнал', 'Последние 300 событий портала.')}<section class="card">${toolbar('Событие, клиент, ключ или сервер')}<div data-list></div></section>`;
  bindToolbar(view, (q) => {
    const found = rows.filter((r) => matches(q, ACTIONS[r.action] ?? r.action, r.details ?? '', actor(r), date(r.at)));
    $('[data-list]', view).innerHTML = found.length ? logTable(found) : `<p class="empty">${rows.length ? 'Ничего не нашлось.' : 'Событий пока нет.'}</p>`;
  });
}

// ---------- Настройки ----------
const TABS = { mail: ['Почта', settingsMail], billing: ['Оплата и счета', settingsBilling], signup: ['Регистрация на сайте', settingsSignup], license: ['Подключение серверов', settingsLicense] };
async function viewSettings(view, tab) {
  const open = Object.hasOwn(TABS, tab ?? '') ? tab : 'mail';
  view.innerHTML = `${head('Настройки')}<nav class="tabs" aria-label="Настройки">${Object.entries(TABS).map(([k, [name]]) => `<a href="#settings/${k}"${k === open ? ' aria-current="page"' : ''}>${name}</a>`).join('')}</nav><div class="page" data-tab></div>`;
  await TABS[open][1]($('[data-tab]', view));
}
async function settingsMail(el) {
  const { mail } = await api('/settings');
  const [kind, state, text] = mail.problem ? ['bad', 'Не работает', `${esc(mail.problem)}.`] : mail.error ? ['bad', 'Последнее письмо не ушло', `${date(mail.errorAt)}. ${esc(mail.error)}`]
    : mail.okAt ? ['ok', 'Работает', `Последнее письмо отправлено ${date(mail.okAt)}.`] : ['warn', 'Не проверена', 'После запуска портала писем ещё не было.'];
  el.innerHTML = `<section class="card"><div class="card-head"><h2>Почта портала</h2>${badge(kind, state)}</div><p>${text}</p>
      ${mail.server ? `<dl class="facts"><div><dt>Почтовый сервер</dt><dd>${esc(mail.server)}</dd></div><div><dt>Отправитель</dt><dd>${esc(mail.from ?? 'не задан: впишите MAIL_FROM')}</dd></div></dl>` : ''}
      ${help('Где это изменить', '<p>В настройках контейнера портала: <code>SMTP_URL</code> и <code>MAIL_FROM</code>. После правки перезапустите портал с новыми настройками.</p>')}</section>
    <section class="card"><h2>Проверить почту</h2><form class="toolbar" id="mail-form"><input name="to" type="email" required placeholder="Ваша почта" aria-label="Кому отправить пробное письмо" style="flex:1 1 240px;width:auto;max-width:380px"><button>Отправить пробное письмо</button></form><p id="mail-result" role="status" hidden></p></section>`;
  $('#mail-form', el).onsubmit = async (e) => {
    e.preventDefault();
    const { to } = e.target;
    const btn = $('button', e.target);
    const out = $('#mail-result', el);
    btn.disabled = true;
    out.hidden = false;
    out.className = 'muted';
    out.textContent = 'Отправляем…';
    try {
      await api('/mail-test', { method: 'POST', body: { to: to.value } });
      out.textContent = `Почтовый сервер принял письмо для ${to.value}. Если его нет во входящих, проверьте «Спам». Письма клиентам, которые раньше не ушли, портал отправит сейчас.`;
    } catch (ex) {
      out.className = 'error';
      out.textContent = ex.message;
    }
    btn.disabled = false;
  };
}
async function settingsBilling(el) {
  const [{ payments: pay }, seller] = await Promise.all([api('/settings'), api('/seller')]);
  el.innerHTML = `<section class="card"><div class="card-head"><h2>Оплата картой и СБП через Т-Банк</h2>${pay.enabled ? pay.test ? badge('warn', 'Тестовый режим') : badge('ok', 'Подключена') : badge('', 'Не подключена')}</div>
      <p>${pay.enabled ? pay.test ? 'Деньги не списываются, а подписка продлевается и экраны добавляются. Для настоящих оплат впишите ключ рабочего терминала.' : 'Клиенты оплачивают тариф и экраны в настройках своего сервера.' : 'Клиенты не видят оплату картой: только счёт, если заполнены реквизиты ниже, или вашу почту и телефон.'}</p>
      ${pay.enabled ? `<p class="muted">Чеки ${pay.receipt ? `передаются в кассу. Система налогообложения <code>${esc(pay.taxation)}</code>, НДС <code>${esc(pay.tax)}</code>.` : 'не передаются.'}</p>` : ''}
      ${help('Где это изменить', '<p>В настройках контейнера портала: <code>TBANK_TERMINAL_KEY</code> и <code>TBANK_PASSWORD</code>.</p>')}</section>
    <section class="card"><div class="card-head"><h2>Счета для организаций и ИП</h2>${seller.account ? badge('ok', 'Включены') : badge('', 'Выключены')}</div>
      <p class="muted">${seller.account ? 'Клиент скачивает счёт в настройках своего сервера. Когда деньги придут, нажмите «Деньги пришли» в разделе «Платежи».' : 'Заполните реквизиты, и клиенты смогут получать счета в настройках своего сервера.'}</p>
      <form id="seller-form" class="grid" style="max-width:640px">
        ${[['name', 'Получатель', 'ИП Иванов Иван Иванович'], ['inn', 'ИНН'], ['ogrnip', 'ОГРНИП'], ['address', 'Адрес'], ['bank', 'Банк', 'АО «ТБанк», г. Москва'], ['bik', 'БИК'], ['account', 'Расчётный счёт'],
          ['corr', 'Корреспондентский счёт'], ['contacts', 'Телефон или почта для счёта']].map(([k, label, hint = '']) => `<label>${label}<input name="${k}" value="${esc(seller[k])}" placeholder="${esc(hint)}"></label>`).join('')}
        <p class="muted small">В счёте стоит «Без НДС». Чтобы выключить счета, очистите все поля.</p><div><button>Сохранить реквизиты</button></div></form></section>`;
  $('#seller-form', el).onsubmit = safe(async (e) => {
    e.preventDefault();
    await api('/seller', { method: 'PUT', body: Object.fromEntries(new FormData(e.target)) });
    toast('Реквизиты сохранены');
    route();
  });
}
async function settingsSignup(el) {
  const s = await api('/demos');
  const o = s.settings;
  el.innerHTML = `<section class="card"><div class="card-head"><h2>Регистрация демо на сайте</h2>${s.open ? badge('ok', 'Открыта') : badge('', 'Закрыта')}</div>
      <p class="muted">Клиент сам создаёт демо на странице <a href="/demo" target="_blank">${esc(location.host)}/demo</a>.${o.signup && !s.blockers.length && !s.open ? ' Сейчас достигнут предел демо или писем за сутки.' : ''}</p>
      ${s.blockers.length ? `<div><b>Чтобы открыть регистрацию, исправьте:</b><ul>${s.blockers.map((b) => `<li>${esc(b)}</li>`).join('')}</ul></div>` : ''}
      <form id="set-form" class="grid" style="max-width:640px">
        <label>Кто обрабатывает данные: ИП или организация<input name="op_name" value="${esc(o.operator.name)}" placeholder="ИП Иванов Иван Иванович"></label>
        <label>ИНН<input name="op_inn" value="${esc(o.operator.inn)}"></label>
        <label>Адрес<input name="op_address" value="${esc(o.operator.address)}"></label>
        <label>Почта для обращений<input name="op_email" type="email" value="${esc(o.operator.email)}"></label>
        ${o.operator.name ? '<p class="small">Тексты для клиентов: <a href="/legal/consent" target="_blank">согласие</a>, <a href="/legal/privacy" target="_blank">политика</a>, <a href="/legal/terms" target="_blank">условия</a></p>' : ''}
        <label>Не больше демо одновременно<input name="max" type="number" min="0" max="500" value="${o.maxDemos}" style="max-width:140px"></label>
        <label>Занятые имена<input name="names" value="${esc(o.reservedNames)}" placeholder="romashka, vasilek"><small>Имена серверов, которые вы завели вручную: демо их не займёт.</small></label>
        <label class="check"><input type="checkbox" name="legal" ${o.legalOk ? 'checked' : ''}><span>Юрист проверил согласие, политику и условия</span></label>
        <label class="check"><input type="checkbox" name="signup" ${o.signup ? 'checked' : ''}><span>Открыть регистрацию на сайте</span></label>
        <div><button>Сохранить</button></div></form></section>`;
  $('#set-form', el).onsubmit = safe(async (e) => {
    e.preventDefault();
    const f = e.target;
    await api('/demo-settings', { method: 'PUT', body: { signup: f.signup.checked, legalOk: f.legal.checked, maxDemos: Number(f.max.value), reservedNames: f.names.value,
      operator: { name: f.op_name.value, inn: f.op_inn.value, address: f.op_address.value, email: f.op_email.value } } });
    toast('Сохранено');
    route();
  });
}
async function settingsLicense(el) {
  const s = await api('/settings');
  el.innerHTML = `<section class="card"><h2>Адрес портала для серверов</h2><p class="muted">Укажите его на серверах клиентов или впишите в сборку сервера.</p>
      <code class="key-box">LICENSE_PORTAL_URL=${esc(location.origin)}</code><div><button class="secondary" data-copy="url">Копировать</button></div>
      <p class="muted">Если у сервера нет интернета, клиент получает файл лицензии на странице <a href="/activate" target="_blank">${esc(location.host)}/activate</a>.</p></section>
    <section class="card"><h2>Открытый ключ проверки лицензий</h2><p class="muted">Впишите его в сервер TVEasy (<code>server/src/license-keys.js</code>), иначе сервер не примет лицензии с этого портала.</p>
      <code class="key-box">${esc(s.publicKey)}</code><div><button class="secondary" data-copy="key">Копировать</button></div>
      <p><b>Сделайте резервную копию закрытого ключа</b> и никому его не передавайте. Он лежит в папке данных портала: <code>signing-key.pem</code>.</p></section>`;
  on(el, 'copy', (what) => (what === 'key' ? copy(s.publicKey, 'Ключ скопирован') : copy(`LICENSE_PORTAL_URL=${location.origin}`)));
}

// ---------- Каркас ----------
const views = { home: viewHome, customers: viewCustomers, cloud: viewCloud, servers: viewServers, keys: viewKeys, payments: viewPayments, log: viewLog, settings: viewSettings };
const REFRESH = 30_000; // как часто открытый раздел обновляется сам; view может вернуть свой срок
const RETRY = 5000; // через сколько попробовать снова, если обновление помешало бы
let routeNo = 0;
let shown = null;
let pace = REFRESH;
let loadedAt = 0;
let refreshTimer;
let offline = false;
/** Обновление помешает: открыто окно или меню, заполняется форма, выделен текст, нажата кнопка мыши. */
function inUse() {
  const view = $('#view');
  const field = (el) => el.matches('input:not([type=search]), textarea, select');
  const selection = getSelection();
  return !!$('dialog') || $('#menu').matches(':popover-open') || view.matches(':active') || (view.contains(document.activeElement) && field(document.activeElement))
    || (!selection.isCollapsed && view.contains(selection.anchorNode)) || [...view.querySelectorAll('input:not([type=search]), textarea')].some((el) => el.value !== el.defaultValue || el.checked !== el.defaultChecked);
}
function schedule(ms) {
  clearTimeout(refreshTimer);
  refreshTimer = setTimeout(refresh, ms);
}
/** Обновить открытый раздел незаметно. Скрытая вкладка ждёт, пока её откроют. */
async function refresh() {
  if (!token || document.hidden) return;
  if (shown !== location.hash || inUse()) return schedule(RETRY);
  const n = routeNo;
  loadedAt = Date.now();
  schedule(pace);
  try {
    const page = await load(shown);
    offline = false;
    if (n !== routeNo || !token) return;
    // Пока данные загружались, на странице могли начать что-то делать.
    if (inUse() || !sameToolbar(page)) return schedule(RETRY);
    show(page, true);
    schedule(pace);
  } catch (e) {
    if (n !== routeNo || !token) return;
    if (!offline) toast(`Данные не обновляются: ${e instanceof TypeError ? 'нет связи с порталом' : e.message}`);
    offline = true;
  }
}
document.addEventListener('visibilitychange', () => !document.hidden && token && schedule(Math.max(0, loadedAt + pace - Date.now())));

const viewOf = (hash) => {
  const [name, arg] = hash.slice(1).split('/');
  return [Object.hasOwn(views, name) ? name : 'home', arg];
};
/** Готовая страница раздела. На той же странице поиск и отбор остаются. */
async function load(hash) {
  const [v, arg] = viewOf(hash);
  const page = document.createElement('div');
  page.className = 'page';
  if (shown === hash) {
    const { q, filter } = toolbarState($('#view'));
    page.dataset.keptQ = q;
    page.dataset.keptFilter = filter;
  }
  page.pace = (await views[v](page, arg)) ?? REFRESH;
  return page;
}
/** Поиск и отбор не изменились, пока страница загружалась. */
const sameToolbar = (page) => {
  const { q, filter } = toolbarState($('#view'));
  return q === page.dataset.keptQ && filter === page.dataset.keptFilter;
};
/** Показать страницу. На той же странице остаются раскрытые подсказки, фокус и прокрутка. quiet — если ничего не изменилось, не трогать её. */
function show(page, quiet) {
  const hash = location.hash;
  const old = $('#view').firstElementChild;
  pace = page.pace ?? REFRESH;
  if (shown === hash && old) {
    const opened = [...old.querySelectorAll('details[open] > summary')].map((x) => x.textContent);
    page.querySelectorAll('details > summary').forEach((x) => opened.includes(x.textContent) && (x.parentElement.open = true));
    if (quiet && old.innerHTML === page.innerHTML) return;
    const at = old.contains(document.activeElement) ? document.activeElement : null;
    const caret = at?.type === 'search' && [at.selectionStart, at.selectionEnd];
    const scrolled = [...old.querySelectorAll('.table-wrap')].map((x) => x.scrollLeft);
    $('#view').replaceChildren(page);
    page.querySelectorAll('.table-wrap').forEach((x, i) => (x.scrollLeft = scrolled[i] ?? 0));
    const same = at && [...page.querySelectorAll(at.tagName)].find((x) => x.outerHTML === at.outerHTML);
    same?.focus({ preventScroll: true });
    if (same && caret) same.setSelectionRange(...caret);
  } else {
    $('#view').replaceChildren(page);
    scrollTo(0, 0);
  }
  shown = hash;
  document.title = `${$('h1', page)?.textContent ?? 'Портал'} · TVEasy`;
}
async function route() {
  if (!token) return;
  const n = ++routeNo;
  const hash = location.hash;
  if (hash.slice(1).split('/')[0] === 'demo') return location.replace('#cloud'); // прежний адрес раздела
  const [v] = viewOf(hash);
  document.querySelectorAll('.side nav a').forEach((a) => (a.getAttribute('href') === `#${v}` ? a.setAttribute('aria-current', 'page') : a.removeAttribute('aria-current')));
  $('.side').classList.remove('open');
  $('#menu-toggle').setAttribute('aria-expanded', 'false');
  loadedAt = Date.now();
  let page;
  try {
    page = await load(hash);
  } catch (e) {
    if (!token || n !== routeNo) return;
    schedule(REFRESH);
    if (shown === hash) return toast(e.message);
    page = document.createElement('div');
    page.className = 'page';
    page.innerHTML = `${head('Не удалось открыть раздел', esc(e.message))}<div><button data-retry>Повторить</button></div>`;
    on(page, 'retry', route);
  }
  if (n !== routeNo) return; // пока раздел загружался, открыли другой
  if (shown === hash && page.dataset.keptQ !== undefined && !sameToolbar(page)) return route();
  show(page);
  schedule(pace);
}
window.onhashchange = route;
$('#menu-toggle').onclick = (e) => e.target.setAttribute('aria-expanded', $('.side').classList.toggle('open'));
function logout() {
  token = null;
  shown = null;
  clearTimeout(refreshTimer);
  localStorage.removeItem('portalToken');
  document.querySelectorAll('dialog').forEach((d) => d.close());
  $('#view').replaceChildren();
  $('#app').hidden = true;
  $('#login').hidden = false;
}
$('#login-form').onsubmit = async (e) => {
  e.preventDefault();
  try {
    const r = await api('/login', { method: 'POST', body: { login: e.target.login.value, password: e.target.password.value } });
    token = r.token;
    localStorage.setItem('portalToken', token);
    e.target.password.value = '';
    $('#login-error').textContent = '';
    $('#login').hidden = true;
    $('#app').hidden = false;
    route();
  } catch (ex) {
    $('#login-error').textContent = ex.message;
  }
};
$('#logout').onclick = logout;
if (token) {
  $('#app').hidden = false;
  route();
} else logout();
