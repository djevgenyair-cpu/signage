'use strict';

const $ = (s, el = document) => el.querySelector(s);
const esc = (v) => String(v ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
const date = (s) => (s ? new Date(`${s.replace(' ', 'T')}${s.includes('T') ? '' : 'Z'}`).toLocaleString('ru-RU', { dateStyle: 'short', timeStyle: 'short' }) : '—');
const gb = (n) => (n ? `${n} ГБ` : '—');
/** Что даёт ключ: «5 экр. · 2 акк. · 10 ГБ». */
const contents = (r) => [r.displays && `${r.displays} экр.`, r.users && `${r.users} акк.`, r.storageGb && `${r.storageGb} ГБ`].filter(Boolean).join(' · ');
const ruDay = (s) => s.split('-').reverse().join('.');
/** До какого дня оплачен облачный тариф. */
const tariffUntil = (t) => (!t ? 'без тарифа' : !t.overdue ? `оплачен до ${ruDay(t.until)}`
  : `<span class="error">оплата закончилась ${ruDay(t.until)}</span>${t.paid ? `, тариф действует до ${ruDay(t.worksUntil)}` : ''}`);
const tariffText = (t) => `${t.displays ? `${t.displays} экр.` : `${t.gb} ГБ`}<div class="muted small">${tariffUntil(t)}</div>`;
/** Клиент в таблицах: ссылка на карточку и номер аккаунта. */
const custLink = (r) => `<a href="#customers/${r.customerId}">${esc(r.customer)}</a><div class="muted small nowrap">№ ${r.customerNumber}</div>`;
/** Поиск на странице: каждое слово запроса есть в строке; «№ 100001» — то же, что «100001». */
const matches = (q, ...fields) => {
  const text = fields.join(' ').toLowerCase();
  return q.toLowerCase().replace(/№/g, ' ').split(/\s+/).every((w) => text.includes(w));
};
const STATUS = { new: 'Не активирован', active: 'Активирован', revoked: 'Отозван' };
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
  t.hidden = false;
  clearTimeout(toast.t);
  toast.t = setTimeout(() => (t.hidden = true), 3500);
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
    prompt('Скопируйте', text);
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

// ---------- Ключи ----------
async function viewKeys(view, customerId) {
  const [customers, { storageKeys }] = await Promise.all([api('/customers'), api('/settings')]);
  const label = (c) => `${c.name} · № ${c.number}`;
  /** Клиент по тому, что введено: строка из подсказки, номер, e-mail или название. */
  const findCustomer = (input) => {
    const v = input.trim().toLowerCase();
    const number = /^№?\s*(\d+)$/.exec(v)?.[1];
    return customers.find((c) => label(c).toLowerCase() === v) ?? customers.find((c) => String(c.number) === number)
      ?? customers.find((c) => c.email && c.email === v) ?? customers.find((c) => c.name.toLowerCase() === v);
  };
  const loadStats = safe(async () => {
    const sum = await api('/summary');
    $('#stats', view).innerHTML = `
      <div><span class="muted small">Продано экранов</span><b>${sum.sold.displays}</b><span class="muted small">за месяц: ${sum.month.displays}</span></div>
      <div><span class="muted small">Продано аккаунтов</span><b>${sum.sold.users}</b><span class="muted small">за месяц: ${sum.month.users}</span></div>
      <div><span class="muted small">Продано места</span><b>${sum.sold.storageGb} ГБ</b><span class="muted small">за месяц: ${sum.month.storageGb} ГБ</span></div>
      <div><span class="muted small">Ключей не активировано</span><b>${sum.notActivated}</b><span class="muted small">всего ключей: ${sum.sold.codes}</span></div>
      <div><span class="muted small">Серверов с ключами</span><b>${sum.servers}</b><span class="muted small">клиентов: ${sum.customers}</span></div>
      <div><span class="muted small">Облачных тарифов</span><b>${sum.cloud.servers}</b><span class="muted small">экранов в них: ${sum.cloud.displays}</span></div>`;
  });
  view.innerHTML = `
    <div class="stats" id="stats"></div>
    <section class="card">
      <h2>Новый ключ</h2>
      <form id="new-form" class="form-row">
        <label style="flex:1;min-width:220px">Клиент
          <input name="customer" list="customer-list" placeholder="номер, название или e-mail" autocomplete="off">
          <datalist id="customer-list">${customers.map((c) => `<option value="${esc(label(c))}">${esc(c.email ?? '')}</option>`).join('')}</datalist></label>
        <label>Экраны<input name="displays" type="number" min="0" value="1" style="width:100px"></label>
        <label>Аккаунты<input name="users" type="number" min="0" value="0" style="width:100px"></label>
        <label title="Расширение места для файлов на облачном сервере">Место<select name="storage" style="width:110px"><option value="0">нет</option>${storageKeys.map((n) => `<option value="${n}">${n} ГБ</option>`).join('')}</select></label>
        <label>Ключей<input name="count" type="number" min="1" max="500" value="1" style="width:90px"></label>
        <label style="flex:1;min-width:200px">Основание<input name="basis" placeholder="счёт № 42, оплата картой, подарок"></label>
        <button>Создать</button>
      </form>
      <p class="small" id="who" style="margin:10px 0 0"></p>
      <p class="muted small" style="margin:10px 0 0">Каждый ключ добавляет к серверу клиента указанное число экранов и аккаунтов.
        Ключи складываются; 1 экран и 1 аккаунт сервер даёт бесплатно. Ключ на место выпускается отдельно и действует только
        на облачном сервере с оплаченным тарифом: на своём сервере клиента лимита нет.</p>
      <div id="created"></div>
    </section>
    <section class="card">
      <div class="toolbar">
        <input id="q" placeholder="Поиск: ключ, номер или название клиента, e-mail, номер сервера, основание" style="flex:1;min-width:260px">
        <select id="status"><option value="">Все</option>${Object.entries(STATUS).map(([k, v]) => `<option value="${k}">${v}</option>`).join('')}</select>
      </div>
      <div id="codes"></div>
    </section>`;

  const form = $('#new-form', view);
  const showWho = () => {
    const v = form.customer.value.trim();
    const c = findCustomer(v);
    $('#who', view).innerHTML = !v ? '' : c ? `Ключ получит <a href="#customers/${c.id}">${esc(c.name)}</a>, № ${c.number}${c.email ? `, ${esc(c.email)}` : ''}`
      : badCustomer(v) ? `<span class="error">${badCustomer(v)}</span>` : `Будет создан новый клиент «${esc(v)}», номер он получит сам`;
  };
  /** Опечатка в номере или почте не должна завести нового клиента с таким названием. */
  const badCustomer = (v) => (/^№?\s*\d{6}$|· № \d+$/.test(v) ? 'Клиента с таким номером нет' : /^[^\s@]+@[^\s@]+$/.test(v) ? 'Клиента с таким e-mail нет. Добавьте его в разделе «Клиенты»' : '');
  form.customer.oninput = showWho;
  const chosen = customers.find((c) => c.id === Number(customerId));
  if (chosen) form.customer.value = label(chosen);
  showWho();
  // Ключ на место не содержит экранов и аккаунтов.
  form.storage.onchange = () => {
    const on = form.storage.value !== '0';
    form.displays.disabled = form.users.disabled = on;
    form.displays.value = on ? 0 : 1;
    form.users.value = 0;
  };
  form.onsubmit = safe(async (e) => {
    e.preventDefault();
    const name = form.customer.value.trim();
    const existing = findCustomer(name);
    if (!existing && badCustomer(name)) throw new Error(badCustomer(name));
    const rows = await api('/codes', {
      method: 'POST',
      body: {
        customerId: existing?.id, customerName: existing ? undefined : name,
        displays: Number(form.displays.value), users: Number(form.users.value), storageGb: Number(form.storage.value), count: Number(form.count.value), basis: form.basis.value,
      },
    });
    if (rows[0].customerId && !existing) customers.push({ id: rows[0].customerId, number: rows[0].customerNumber, name: rows[0].customer, email: null });
    showWho();
    const text = rows.map((r) => r.code).join('\n');
    $('#created', view).innerHTML = `
      <div class="created">
        <b>Создано ключей: ${rows.length}</b> (в каждом: ${contents(rows[0])})${rows[0].customerId ? `, клиент ${esc(rows[0].customer)}, № ${rows[0].customerNumber}` : ''}
        <textarea readonly>${esc(text)}</textarea>
        <div class="toolbar" style="margin:8px 0 0">
          <button class="secondary" id="c-copy">Копировать</button>
          <button class="secondary" id="c-csv">Скачать CSV</button>
        </div>
      </div>`;
    $('#c-copy', view).onclick = () => copy(text, 'Ключи скопированы');
    $('#c-csv', view).onclick = () => download(`keys-${new Date().toISOString().slice(0, 10)}.csv`, `\ufeff${csv(rows)}`);
    loadCodes();
  });

  const loadCodes = safe(async () => {
    loadStats();
    const q = $('#q', view).value.trim();
    const st = $('#status', view).value;
    const rows = await api(`/codes?q=${encodeURIComponent(q)}&status=${st}`);
    $('#codes', view).innerHTML = rows.length
      ? `<div class="table-wrap"><table><thead><tr><th>Ключ</th><th>Клиент</th><th>Что даёт</th><th>Статус</th><th>Сервер</th><th>Основание</th><th></th></tr></thead><tbody>
        ${rows.map((r) => `<tr>
          <td class="nowrap"><code>${esc(r.code)}</code> <button class="secondary small" data-copy="${esc(r.code)}">⧉</button>
            <div class="muted small">создан ${date(r.createdAt)}</div></td>
          <td class="wrap">${r.customerId ? custLink(r) : '<span class="muted">—</span>'}</td>
          <td class="nowrap">${contents(r)}</td>
          <td><span class="status ${r.status}">${STATUS[r.status]}</span>${r.activatedAt ? `<div class="muted small nowrap">${date(r.activatedAt)}</div>` : ''}</td>
          <td>${r.serverId ? `<code>${esc(r.serverId)}</code>` : '—'}</td>
          <td class="small wrap">${esc(r.basis ?? '')}</td>
          <td class="actions">
            ${r.status === 'active' ? `<button class="secondary small" data-unbind="${r.id}" title="Отвязать от сервера, чтобы активировать на другом">Отвязать</button>` : ''}
            ${r.status !== 'revoked' ? `<button class="secondary small" data-revoke="${r.id}">Отозвать</button>` : `<button class="danger small" data-del-code="${r.id}">Удалить</button>`}
          </td></tr>`).join('')}</tbody></table></div>`
      : '<p class="muted">Ключей нет.</p>';
    view.querySelectorAll('[data-copy]').forEach((b) => (b.onclick = () => copy(b.dataset.copy, 'Ключ скопирован')));
    view.querySelectorAll('[data-unbind]').forEach((b) => (b.onclick = safe(async () => {
      if (!confirm('Отвязать ключ от сервера? Его можно будет активировать на другом сервере. Старый сервер потеряет эти экраны при ближайшей сверке (в течение часа, а без интернета — когда закончится срок его файла лицензии). Подключённые экраны ещё 14 дней работают как обычно, затем перестают обновляться.')) return;
      await api(`/codes/${b.dataset.unbind}/unbind`, { method: 'POST' });
      toast('Ключ отвязан');
      loadCodes();
    })));
    view.querySelectorAll('[data-del-code]').forEach((b) => (b.onclick = safe(async () => {
      if (!confirm('Удалить отозванный ключ из списка? Это нельзя отменить. На лицензии серверов это не влияет: отозванный ключ в них уже не учитывается.')) return;
      await api(`/codes/${b.dataset.delCode}`, { method: 'DELETE' });
      toast('Ключ удалён');
      loadCodes();
    })));
    view.querySelectorAll('[data-revoke]').forEach((b) => (b.onclick = safe(async () => {
      if (!confirm('Отозвать ключ? Его больше нельзя будет активировать. Сервер, где он уже активирован, потеряет эти экраны при ближайшей сверке (в течение часа, а без интернета — когда закончится срок его файла лицензии). Подключённые экраны ещё 14 дней работают как обычно, затем перестают обновляться.')) return;
      await api(`/codes/${b.dataset.revoke}/revoke`, { method: 'POST' });
      toast('Ключ отозван');
      loadCodes();
    })));
  });
  let t;
  $('#q', view).oninput = () => (clearTimeout(t), (t = setTimeout(loadCodes, 250)));
  $('#status', view).onchange = loadCodes;
  loadCodes();
}

// ---------- Клиенты ----------
async function viewCustomers(view, id) {
  if (id) return viewCustomer(view, id);
  const rows = await api('/customers');
  view.innerHTML = `
    <section class="card">
      <h2>Новый клиент</h2>
      <form id="cust-form" class="form-row">
        <label style="flex:1">Название<input name="name" required></label>
        <label style="flex:1">E-mail<input name="email" type="email"></label>
        <label style="flex:1">Заметка<input name="note"></label>
        <button>Добавить</button>
      </form>
    </section>
    <section class="card">
      <div class="toolbar"><input id="cust-q" placeholder="Поиск: номер, название, e-mail, заметка" style="flex:1;min-width:260px"></div>
      <div id="cust-list"></div>
    </section>`;
  const waiting = (n) => (n ? `<div class="muted small nowrap">+${n} в новых ключах</div>` : '');
  const draw = () => {
    const found = rows.filter((c) => matches($('#cust-q', view).value, c.number, c.name, c.email ?? '', c.note ?? ''));
    $('#cust-list', view).innerHTML = found.length ? `<div class="table-wrap"><table><thead><tr><th>Номер</th><th>Клиент</th><th>E-mail</th><th>Экраны</th><th>Аккаунты</th><th>Облачный тариф</th><th>Ключей</th><th>Заметка</th><th></th></tr></thead><tbody>
        ${found.map((c) => `<tr><td class="nowrap"><b>${c.number}</b></td><td class="wrap"><a href="#customers/${c.id}">${esc(c.name)}</a></td>
          <td>${esc(c.email ?? '')}${c.email ? `<div class="muted small">${c.emailVerified ? 'почта подтверждена' : 'ещё не входил'}</div>` : ''}</td>
          <td>${c.displays}${waiting(c.newDisplays)}</td><td>${c.users}${waiting(c.newUsers)}</td><td>${c.tariffs.map(tariffText).join('') || '—'}</td><td>${c.codes}</td><td class="small wrap">${esc(c.note ?? '')}</td>
          <td class="actions"><a class="nowrap" href="#keys/${c.id}">Выдать ключ</a></td></tr>`).join('')}
      </tbody></table></div>` : `<p class="muted">${rows.length ? 'Никого не нашлось.' : 'Клиентов пока нет. Клиент создаётся и при выпуске ключа.'}</p>`;
  };
  $('#cust-q', view).oninput = draw;
  draw();
  $('#cust-form', view).onsubmit = safe(async (e) => {
    e.preventDefault();
    const f = e.target;
    const { number } = await api('/customers', { method: 'POST', body: { name: f.name.value, email: f.email.value, note: f.note.value } });
    toast(`Клиент добавлен, номер ${number}`);
    route();
  });
}

/** Облачный тариф в месяц: экраны (первые volumeFrom по полной цене) и место ключами. */
function cloudPrice(t, displays, storageGb) {
  const n = Math.max(t.minDisplays, displays);
  return Math.min(n, t.volumeFrom) * t.price + Math.max(0, n - t.volumeFrom) * t.volumePrice + Math.ceil(storageGb / t.extraGb) * t.extraPrice;
}
const cloudPriceText = (t, displays, storageGb) => {
  if (!displays) return 'без тарифа';
  const month = cloudPrice(t, displays, storageGb);
  return `${month.toLocaleString('ru-RU')} ₽/мес или ${Math.round((month * 12 * (100 - t.yearDiscount)) / 100).toLocaleString('ru-RU')} ₽/год`;
};
const paidRows = (rows) => `<div class="table-wrap"><table><thead><tr><th>Когда</th><th>Клиент</th><th>Сумма</th><th>За что</th><th>Оплачено до</th></tr></thead><tbody>
  ${rows.map((p) => `<tr><td class="small">${date(p.paidAt ?? p.createdAt)}</td>
    <td>${p.customerId ? custLink(p) : `<code>${esc(p.serverId)}</code>`}
      <div class="muted small">${p.buyer ? `${esc(p.buyer)}, ИНН ${esc(p.inn)}<br>` : ''}${esc(p.email)}</div></td>
    <td>${(p.amount / 100).toLocaleString('ru-RU')} ₽${p.status === 'refunded' ? ' <span class="error">возврат</span>' : ''}
      <div class="muted small">${p.number ? `<a href="/pay/${esc(p.id)}/invoice.pdf" target="_blank">счёт № ${p.number}</a>` : 'карта или СБП'}</div></td>
    <td>${p.displays} экр., ${p.months === 12 ? 'год' : 'месяц'}</td>
    <td>${p.status === 'new' ? `<div class="toolbar" style="margin:0"><button class="small" data-paid="${esc(p.id)}">Деньги пришли</button>
      <button class="secondary small" data-cancel-invoice="${esc(p.id)}">Отменить</button></div>` : esc(p.until.split('-').reverse().join('.'))}</td></tr>`).join('')}</tbody></table></div>`;
function bindPaidRows(view, rows) {
  const row = (id) => rows.find((p) => p.id === id);
  view.querySelectorAll('[data-paid]').forEach((b) => (b.onclick = safe(async () => {
    const p = row(b.dataset.paid);
    if (!confirm(`Счёт № ${p.number}, ${p.buyer}: ${(p.amount / 100).toLocaleString('ru-RU')} ₽ пришли на расчётный счёт? Подписка продлится сразу.`)) return;
    const { until } = await api(`/payments/${p.id}/paid`, { method: 'POST' });
    toast(`Подписка продлена до ${until.split('-').reverse().join('.')}`);
    route();
  })));
  view.querySelectorAll('[data-cancel-invoice]').forEach((b) => (b.onclick = safe(async () => {
    const p = row(b.dataset.cancelInvoice);
    if (!confirm(`Отменить счёт № ${p.number}, ${p.buyer}? Отметить его оплаченным после этого нельзя.`)) return;
    await api(`/payments/${p.id}/cancel`, { method: 'POST' });
    toast('Счёт отменён');
    route();
  })));
}

async function viewCustomer(view, id) {
  const [c, codes, { cloud, freeStorageGb, graceDays }, payments] = await Promise.all([api(`/customers/${id}`), api('/codes'), api('/settings'), api('/payments')]);
  const paid = payments.filter((p) => c.servers.some((s) => s.serverId === p.serverId));
  const mine = codes.filter((r) => r.customerId === c.id);
  view.innerHTML = `
    <p><a href="#customers">← Клиенты</a></p>
    <section class="card">
      <div class="toolbar" style="align-items:center;justify-content:space-between"><h2 style="margin:0">${esc(c.name)} <span class="muted nowrap">№ ${c.number}</span></h2>
        <a class="button" href="#keys/${c.id}">Выдать ключ</a></div>
      <form id="edit-form" class="form-row">
        <label style="flex:1">Название<input name="name" value="${esc(c.name)}" required></label>
        <label style="flex:1">E-mail (логин клиента)<input name="email" type="email" value="${esc(c.email ?? '')}"></label>
        <label style="flex:1">Заметка<input name="note" value="${esc(c.note ?? '')}"></label>
        <button class="secondary">Сохранить</button>
        <button type="button" class="danger" id="del-customer" ${mine.some((r) => r.status === 'active') ? 'disabled title="У клиента есть активированные ключи: сначала отвяжите или отзовите их"' : ''}>Удалить клиента</button>
      </form>
      ${mine.some((r) => r.status === 'active') ? '<p class="muted small" style="margin:8px 0 0">Удалить клиента можно, когда у него не останется активированных ключей: отвяжите или отзовите их.</p>' : ''}
      <div class="created" style="margin-top:14px">
        <b>Аккаунт клиента:</b> ${!c.email ? 'укажите e-mail, чтобы клиент мог входить на своих серверах.'
          : c.emailVerified ? `активен, почта <code>${esc(c.email)}</code> подтверждена.` : 'клиент ещё не входил: аккаунт привяжется, когда он установит сервер с этим e-mail в качестве логина и подтвердит почту кодом из письма.'}
        ${c.email ? `<div class="toolbar" style="margin:8px 0 0"><button class="secondary" id="invite">Ссылка для смены пароля</button></div>
          <p class="muted small" id="invite-url" style="margin:8px 0 0">Клиент указывает этот e-mail и пароль при установке сервера — это вход в админку и аккаунт лицензий.
          Все его новые ключи привязываются к серверу сами, лицензии со старого сервера переносятся кнопкой. Ссылка нужна, только если пароль
          на портале и в админке разошёлся (например, после сброса забытого пароля): по ней клиент задаёт пароль заново, ссылка действует 7 дней.</p>` : ''}
      </div>
      <h2 style="margin-top:16px">Серверы</h2>
      ${c.servers.length ? `<div class="table-wrap"><table><thead><tr><th>Номер сервера</th><th>Экранов ключами</th><th>Аккаунтов</th><th>Облачный тариф</th><th>Итого в лицензии</th><th>Последняя активация</th><th></th></tr></thead><tbody>
        ${c.servers.map((s) => `<tr><td><code>${esc(s.serverId)}</code><div class="muted small">${s.cloud ? 'облачный' : 'свой сервер клиента'}${s.offline ? ', без интернета' : ''}</div>${s.copy ? '<a class="status over" href="#servers">копия</a>' : ''}</td><td>${s.displays}</td><td>${s.users}</td><td>${s.cloud ? `
            <form class="toolbar" data-tariff="${esc(s.serverId)}" style="margin:0;align-items:center">
              <label class="small tariff-until">экранов <input name="displays" type="number" min="0" max="${cloud.maxDisplays}" value="${s.tariffDisplays}" data-storage="${s.storageGb}" style="width:80px" title="0 — без тарифа, иначе от ${cloud.minDisplays}"></label>
              <label class="small tariff-until">до <input name="until" type="date" value="${esc(s.tariffUntil ?? '')}"></label>
              <button class="secondary small">Сохранить</button>
            </form>
            <div class="muted small"><span data-price>${cloudPriceText(cloud, s.tariffDisplays, s.storageGb)}</span>${s.tariffGb && !s.tariffDisplays ? ` · прежний тариф: ${s.tariffGb} ГБ` : ''}${s.storageGb ? ` · ключами: +${s.storageGb} ГБ` : ''}${s.tariffGb && !s.tariffPaid ? ' <span class="error">оплата закончилась</span>' : ''}</div>` : '<span class="muted small">не нужен: свой сервер</span>'}</td>
          <td>${s.maxDisplays} экр. · ${s.maxUsers} акк.${s.cloud ? ` · ${s.maxStorageGb} ГБ` : ''}</td><td class="small">${date(s.lastSeen)}</td>
          <td><button class="secondary small" data-lic="${esc(s.serverId)}">Скачать файл лицензии</button></td></tr>`).join('')}
      </tbody></table></div>` : '<p class="muted">Клиент ещё не подключал серверы.</p>'}
      ${c.servers.some((s) => s.cloud) ? `<p class="muted small">Тариф действует до указанного дня и ещё ${graceDays} дн. Затем остаются 1 экран и ${freeStorageGb} ГБ: новые файлы не загрузить,
        а лишние экраны через 14 дней перестают обновляться, пока вы не продлите тариф. В тариф входит ${cloud.gbPerDisplay} ГБ на экран, не меньше ${cloud.minGb} ГБ.</p>` : ''}
      ${paid.length ? `<h2 style="margin-top:16px">Платежи и счета</h2>${paidRows(paid)}` : ''}
      <h2 style="margin-top:16px">Ключи</h2>
      ${mine.length ? `<div class="table-wrap"><table><thead><tr><th>Ключ</th><th>Экраны</th><th>Аккаунты</th><th>Место</th><th>Статус</th><th>Сервер</th><th>Основание</th></tr></thead><tbody>
        ${mine.map((r) => `<tr><td><code>${esc(r.code)}</code></td><td>${r.displays}</td><td>${r.users}</td><td>${gb(r.storageGb)}</td>
          <td><span class="status ${r.status}">${STATUS[r.status]}</span></td><td>${r.serverId ? `<code>${esc(r.serverId)}</code>` : '—'}</td>
          <td class="small">${esc(r.basis ?? '')}</td></tr>`).join('')}</tbody></table></div>` : '<p class="muted">Ключей нет.</p>'}
    </section>`;
  bindPaidRows(view, paid);
  $('#edit-form', view).onsubmit = safe(async (e) => {
    e.preventDefault();
    const f = e.target;
    await api(`/customers/${c.id}`, { method: 'PUT', body: { name: f.name.value, email: f.email.value, note: f.note.value } });
    toast('Клиент сохранён');
    route();
  });
  $('#del-customer', view).onclick = safe(async () => {
    const left = mine.length ? ` Его ключи (${mine.length}) останутся в списке без клиента: новые ключи по-прежнему можно активировать.` : '';
    if (!confirm(`Удалить клиента «${c.name}»?${left} Аккаунт клиента на портале удаляется: войти с его e-mail на сервере можно будет только как новый клиент.`)) return;
    await api(`/customers/${c.id}`, { method: 'DELETE' });
    toast('Клиент удалён');
    location.hash = '#customers';
  });
  const inv = $('#invite', view);
  if (inv) inv.onclick = safe(async () => {
    const { url } = await api(`/customers/${c.id}/invite`, { method: 'POST' });
    $('#invite-url', view).innerHTML = `Отправьте клиенту ссылку (действует 7 дней): <code>${esc(url)}</code>
      <button class="secondary small" id="copy-inv">Копировать</button>`;
    $('#copy-inv', view).onclick = () => copy(url, 'Ссылка скопирована');
  });
  view.querySelectorAll('[data-tariff]').forEach((f) => {
    f.displays.oninput = () => { f.parentElement.querySelector('[data-price]').textContent = cloudPriceText(cloud, Number(f.displays.value), Number(f.displays.dataset.storage)); };
  });
  view.querySelectorAll('[data-tariff]').forEach((f) => (f.onsubmit = safe(async (e) => {
    e.preventDefault();
    await api(`/servers/${f.dataset.tariff}/tariff`, { method: 'PUT', body: { displays: Number(f.displays.value), until: f.until.value } });
    toast('Тариф сохранён: сервер получит его при ближайшей сверке лицензии');
    route();
  })));
  view.querySelectorAll('[data-lic]').forEach((b) => (b.onclick = safe(() => downloadLicense(b.dataset.lic))));
}

// ---------- Серверы ----------
async function viewServers(view) {
  const [rows, { checkDays, offlineDays }] = await Promise.all([api('/servers'), api('/settings')]);
  const copyText = (s) => {
    if (!s.copy) return s.claimed ? '<div class="muted small">лицензия закреплена за одним из серверов</div>' : '';
    const places = s.places.filter((p) => !p.retired).map((p) => `<li><code>${esc(p.ip ?? '—')}</code> на связи ${date(p.lastSeen)}</li>`).join('');
    return `<span class="status ${s.copy.limited ? 'over' : 'grace'}">${s.copy.limited ? 'Копия: приостановлен' : 'Работает в двух местах'}</span>
      <ul class="small" style="margin:6px 0;padding-left:18px">${places}</ul>
      <div class="muted small">${s.copy.limited ? 'Клиент может закрепить лицензию за одним из них в своей админке.' : `Замечено ${date(s.copy.since)}. Если оба работают после ${date(s.copy.deadline)}, купленные экраны приостановятся.`}</div>`;
  };
  const row = (s) => `<tr><td><code>${esc(s.serverId)}</code><div class="muted small">${s.cloud ? 'облачный' : 'свой сервер клиента'}</div></td>
    <td class="wrap">${s.customerId ? custLink(s) : '—'}</td>
    <td><span class="nowrap">${s.maxDisplays} экр. · ${s.maxUsers} акк.</span>${s.cloud ? `<div class="muted small">${tariffUntil(s.tariff)}</div>` : ''}</td>
    <td class="small">${date(s.lastSeen)}<div class="muted">${esc(s.ip ?? '')}</div></td>
    <td class="wrap">${copyText(s)}</td>
    <td class="actions">
      ${s.copy || s.claimed ? `<button class="secondary small" data-not-copy="${esc(s.serverId)}">Это не копия</button>` : ''}
      ${s.cloud ? '' : `<button class="secondary small" data-offline="${esc(s.serverId)}" data-on="${s.offline ? '' : '1'}">${s.offline ? 'Выключить работу без интернета' : 'Разрешить без интернета'}</button>`}
      ${s.offline ? `<button class="secondary small" data-file="${esc(s.serverId)}">Файл на год</button>` : ''}
      <button class="danger small" data-del-server="${esc(s.serverId)}">Удалить</button>
    </td></tr>`;
  view.innerHTML = `<section class="card">
      <h2>Серверы</h2>
      <p class="muted small">Сервер сверяет лицензию раз в час. Без сверки она действует ${checkDays} дней. Серверу, у которого интернета не будет совсем,
        разрешите работу без интернета: его файл лицензии действует ${offlineDays} дней, потом клиент скачивает новый.</p>
      <div class="toolbar"><input id="srv-q" placeholder="Поиск: номер сервера, номер или название клиента, адрес" style="flex:1;min-width:260px"></div>
      <div id="srv-list"></div>
    </section>`;
  const draw = () => {
    const found = rows.filter((s) => matches($('#srv-q', view).value, s.serverId, s.customerNumber ?? '', s.customer ?? '', s.ip ?? ''));
    $('#srv-list', view).innerHTML = found.length ? `<div class="table-wrap"><table><thead><tr><th>Номер сервера</th><th>Клиент</th><th>Лицензия</th><th>Последняя связь</th><th>Копии</th><th></th></tr></thead><tbody>
      ${found.map(row).join('')}</tbody></table></div>` : '<p class="muted">Серверов нет.</p>';
    view.querySelectorAll('[data-not-copy]').forEach((b) => (b.onclick = safe(async () => {
      if (!confirm('Снять подозрение? Купленные экраны снова заработают на всех серверах с этим номером. Если копия всё ещё работает, портал заметит её снова.')) return;
      await api(`/servers/${b.dataset.notCopy}/not-copy`, { method: 'POST' });
      toast('Подозрение снято');
      route();
    })));
    view.querySelectorAll('[data-del-server]').forEach((b) => (b.onclick = safe(async () => {
      if (!confirm(`Удалить сервер ${b.dataset.delServer} из списка портала? Сам сервер и его файлы останутся. Если он ещё работает, то при следующей сверке появится в списке снова: без клиента и с бесплатной лицензией.`)) return;
      await api(`/servers/${b.dataset.delServer}`, { method: 'DELETE' });
      toast('Сервер удалён из списка');
      route();
    })));
    view.querySelectorAll('[data-offline]').forEach((b) => (b.onclick = safe(async () => {
      const on = !!b.dataset.on;
      if (!confirm(on ? `Разрешить серверу работать без интернета? Файл лицензии будет действовать ${offlineDays} дней, и отозвать его раньше нельзя. Копии такого сервера портал не увидит. Перенести его ключи на другой сервер сможете только вы.`
        : `Выключить? Уже скачанный файл действует до своего срока (до ${offlineDays} дней), новые будут на ${checkDays} дней.`)) return;
      await api(`/servers/${b.dataset.offline}/offline`, { method: 'PUT', body: { offline: on } });
      toast(on ? 'Работа без интернета разрешена. Отправьте клиенту новый файл лицензии' : 'Работа без интернета выключена');
      route();
    })));
    view.querySelectorAll('[data-file]').forEach((b) => (b.onclick = safe(() => downloadLicense(b.dataset.file))));
  };
  $('#srv-q', view).oninput = draw;
  draw();
}

// ---------- Демо облачных серверов ----------
const PHASES = { new: 'Создаётся', demo: 'Демо', grace: 'Демо закончилось', over: 'Остановлен по сроку', paid: 'Платный', stopped: 'Остановлен вами', deleting: 'В корзине' };
const day = (s) => new Date(s).toLocaleDateString('ru-RU');
let demoTimer;
async function viewDemo(view) {
  const s = await api('/demos');
  const { settings: o, rules, helper } = s;
  const what = (d) => {
    if (d.purgeAt) return helper.online ? 'данные и копии стираются…' : 'сотрётся, когда помощник выйдет на связь';
    if (d.phase === 'deleting') return d.state === 'trash' ? `данные сотрутся через ${rules.trashDays} дн. после ${day(d.deletedAt)}` : 'удаляется…';
    if (d.paidAt) return tariffUntil(d.tariff);
    if (!d.expiresAt) return 'срок пойдёт, когда сервер заработает';
    const lines = d.phase === 'demo' || (d.phase === 'stopped' && new Date(d.expiresAt) > new Date()) ? [`демо до ${day(d.expiresAt)}`] : d.phase === 'over' ? [] : [`показ до ${day(d.stopsAt)}`];
    if (d.phase === 'over' || d.phase === 'grace') {
      lines.push(d.deletesAt ? (s.mailReady ? `данные до ${day(d.deletesAt)}` : 'данные не удаляются: почта не настроена') : d.keep ? 'данные не удаляются' : 'данные не удаляются: куплены ключи');
    } else if (d.keep) lines.push('данные не удаляются');
    return lines.join('<br>');
  };
  const mailLine = (d) => {
    if (d.mail.error) return `<div class="error small">Письмо не ушло. ${esc(d.mail.error)}. <a href="#settings">Проверить почту</a></div>`;
    return d.mail.readyAt ? `<div class="muted small">письмо с адресом отправлено ${date(d.mail.readyAt)}</div>` : '';
  };
  view.innerHTML = `
    <section class="card">
      <h2>Помощник</h2>
      <p style="margin:0 0 10px">${!helper.token ? 'Не подключён. Помощник работает рядом с Docker и сам создаёт серверы по списку с портала.'
        : helper.online ? '<span class="status paid">На связи</span>' : `<span class="status over">Нет связи</span> ${helper.id ? `последний раз ${date(helper.seenAt)}. Созданные серверы работают и без него.` : 'Впишите код в docker-compose.yml помощника и запустите его.'}`}</p>
      <button class="secondary" id="helper-code">${helper.token ? 'Новый код (заменить помощника)' : 'Получить код для помощника'}</button>
      <div id="helper-token"></div>
    </section>
    <section class="card">
      <h2>Создать демо</h2>
      <form id="demo-form" class="form-row">
        <label style="flex:1">Клиент<input name="company" required placeholder="Ромашка"></label>
        <label style="flex:1">E-mail (логин)<input name="email" type="email" required></label>
        <label style="flex:1">Первый пароль<input name="password" minlength="8" placeholder="пусто — придумать"></label>
        <button ${helper.token ? '' : 'disabled title="Сначала подключите помощника"'}>Создать</button>
      </form>
      <div id="demo-made"></div>
      <p class="muted small" style="margin:10px 0 0">${rules.days} дней, ${rules.gb} ГБ и ${rules.displays} экрана. Потом ещё ${rules.showDays} дней идёт показ, сервер останавливается, а через ${rules.keepDays} дней
        данные удаляются, но только после письма клиенту. Чтобы демо стало платным, задайте тариф в карточке клиента: после этого сроки демо на сервер не действуют.</p>
    </section>
    <section class="card">
      <h2>Серверы</h2>
      ${s.demos.length ? `<div class="table-wrap"><table><thead><tr><th>Сервер</th><th>Клиент</th><th>Состояние</th><th>Сроки</th><th></th></tr></thead><tbody>
        ${s.demos.map((d) => `<tr data-id="${d.id}" data-name="${esc(d.name)}"><td class="wrap"><b>${esc(d.name)}</b>${d.url ? `<div class="small"><a href="${esc(d.url)}" target="_blank" rel="noreferrer">${esc(d.url)}</a></div>` : ''}</td>
          <td class="wrap">${d.customerId ? custLink(d) : '—'}<div class="muted small">${esc(d.login)}${d.source === 'site' ? ' · с сайта' : ''}</div>${mailLine(d)}</td>
          <td class="wrap">${d.phase === 'paid' && !d.tariff?.paid ? '<span class="status over">Не оплачен</span>' : `<span class="status ${d.phase === 'new' ? 'new-server' : d.phase}">${PHASES[d.phase]}</span>`}${d.state === 'error' ? `<div class="error small">${esc(d.error)}</div>` : ''}</td>
          <td class="small">${what(d)}</td>
          <td class="actions">${d.purgeAt ? '' : d.phase === 'deleting' ? '<button class="secondary small" data-do="restore">Вернуть</button><button class="danger small" data-do="purge">Стереть сейчас</button>' : `
            ${d.expiresAt && d.phase !== 'paid' && !d.paidAt ? '<button class="secondary small" data-do="extend">Продлить</button>' : ''}
            ${d.phase === 'stopped' ? '<button class="secondary small" data-do="start">Запустить</button>' : d.phase !== 'over' ? '<button class="secondary small" data-do="stop">Остановить</button>' : ''}
            ${!d.paidAt && (d.phase === 'over' || d.phase === 'grace' || d.keep) ? `<button class="secondary small" data-do="keep" data-keep="${d.keep ? '' : 1}">${d.keep ? 'Удалить по сроку' : 'Не удалять'}</button>` : ''}
            <button class="danger small" data-do="delete">Удалить</button>`}</td></tr>`).join('')}</tbody></table></div>` : '<p class="muted">Серверов пока нет.</p>'}
    </section>
    <section class="card">
      <h2>Регистрация на сайте</h2>
      <p style="margin:0 0 12px">${s.open ? '<span class="status paid">Открыта</span>' : `<span class="status stopped">Закрыта</span>${o.signup && !s.blockers.length ? ' достигнут предел демо или писем за сутки' : ''}`}</p>
      ${s.blockers.length ? `<p class="muted small">Открыть пока нельзя: ${s.blockers.map(esc).join('; ')}.</p>` : ''}
      <form id="set-form" class="grid" style="max-width:640px">
        <label>Кто обрабатывает данные: ИП или организация<input name="op_name" value="${esc(o.operator.name)}" placeholder="ИП Иванов Иван Иванович"></label>
        <label>ИНН<input name="op_inn" value="${esc(o.operator.inn)}"></label>
        <label>Адрес<input name="op_address" value="${esc(o.operator.address)}"></label>
        <label>Почта для обращений<input name="op_email" type="email" value="${esc(o.operator.email)}"></label>
        ${o.operator.name ? '<p class="small" style="margin:0">Тексты: <a href="/legal/consent" target="_blank">согласие</a>, <a href="/legal/privacy" target="_blank">политика</a>, <a href="/legal/terms" target="_blank">условия</a></p>' : ''}
        <label>Не больше демо одновременно<input name="max" type="number" min="0" max="500" value="${o.maxDemos}" style="width:120px"></label>
        <label>Занятые имена (клиенты, заведённые вручную)<input name="names" value="${esc(o.reservedNames)}" placeholder="romashka, vasilek"></label>
        <label class="check"><input type="checkbox" name="legal" ${o.legalOk ? 'checked' : ''}><span>Юрист проверил согласие, политику и условия</span></label>
        <label class="check"><input type="checkbox" name="signup" ${o.signup ? 'checked' : ''}><span>Открыть регистрацию на сайте</span></label>
        <div><button>Сохранить</button></div>
      </form>
    </section>`;

  $('#helper-code', view).onclick = safe(async () => {
    if (helper.token && !confirm('Создать новый код? Прежний помощник отключится. Его серверы продолжат работать, но управлять ими с портала будет нельзя, пока в него не вписан новый код.')) return;
    const { token: code } = await api('/demo-helper', { method: 'POST' });
    clearTimeout(demoTimer);
    $('#helper-token', view).innerHTML = `<div class="created"><b>Код показывается один раз.</b> Впишите его в <code>HELPER_TOKEN</code> в docker-compose.yml помощника.
      <div class="key-box mono" style="margin:8px 0">${esc(code)}</div><button class="secondary small" id="copy-helper">Копировать</button></div>`;
    $('#copy-helper', view).onclick = () => copy(code, 'Код скопирован');
  });
  $('#demo-form', view).onsubmit = safe(async (e) => {
    e.preventDefault();
    const f = e.target;
    const r = await api('/demos', { method: 'POST', body: { company: f.company.value, email: f.email.value, password: f.password.value } });
    await viewDemo(view);
    clearTimeout(demoTimer);
    $('#demo-made', view).innerHTML = `<div class="created"><b>Сервер ${esc(r.name)} создаётся</b>, это займёт минуту или две.
      Логин: <code>${esc(r.login)}</code>, пароль: ${r.password ? `<code>${esc(r.password)}</code> (показывается один раз)` : 'тот же, что у аккаунта клиента'}.</div>`;
  });
  view.querySelectorAll('[data-do]').forEach((b) => (b.onclick = safe(async () => {
    const { id, name } = b.closest('tr').dataset;
    const post = (p, body = {}) => api(`/demos/${id}/${p}`, { method: 'POST', body });
    if (b.dataset.do === 'delete') {
      const typed = prompt(`Сервер ${name} остановится, а данные через ${rules.trashDays} дн. сотрутся без возможности вернуть. Введите имя сервера, чтобы удалить:`);
      if (typed === null) return;
      await api(`/demos/${id}`, { method: 'DELETE', body: { confirm: typed.trim() } });
    } else if (b.dataset.do === 'purge') {
      const typed = prompt(`Файлы, настройки и все резервные копии сервера ${name} сотрутся сразу. Вернуть их будет нельзя. Введите имя сервера, чтобы стереть:`);
      if (typed === null) return;
      await post('purge', { confirm: typed.trim() });
    } else if (b.dataset.do === 'extend') {
      const days = prompt('На сколько дней продлить демо?', '30');
      if (days === null) return;
      await post('extend', { days: Number(days) });
    } else if (b.dataset.do === 'stop') {
      if (!confirm(`Остановить ${name}? Уже скачанное экраны показывают дальше, управлять ими будет нельзя.`)) return;
      await post('stop');
    } else await post(b.dataset.do, { keep: !!b.dataset.keep });
    toast('Готово, помощник выполнит это при ближайшей сверке');
    route();
  })));
  $('#set-form', view).onsubmit = safe(async (e) => {
    e.preventDefault();
    const f = e.target;
    await api('/demo-settings', { method: 'PUT', body: { signup: f.signup.checked, legalOk: f.legal.checked, maxDemos: Number(f.max.value), reservedNames: f.names.value,
      operator: { name: f.op_name.value, inn: f.op_inn.value, address: f.op_address.value, email: f.op_email.value } } });
    toast('Сохранено');
    route();
  });
  // Пока сервер создаётся или удаляется, страница обновляется сама, если в ней ничего не вводят.
  clearTimeout(demoTimer);
  const busy = s.demos.some((d) => d.phase === 'new' || d.state === 'starting' || (d.phase === 'deleting' && (d.state !== 'trash' || (d.purgeAt && helper.online))));
  if (busy) demoTimer = setTimeout(() => location.hash === '#demo' && !view.contains(document.activeElement) && route(), 5000);
}

// ---------- Журнал и настройки ----------
const ACTIONS = { demo: 'Новый облачный сервер', 'demo-ready': 'Облачный сервер готов', 'demo-paid': 'Демо стало платным', 'demo-extend': 'Демо продлено', 'demo-stop': 'Сервер остановлен', 'demo-start': 'Сервер запущен', 'demo-keep': 'Удаление по сроку', 'demo-delete': 'Сервер удалён', 'demo-restore': 'Сервер возвращён', 'demo-purge': 'Стереть сейчас', 'demo-gone': 'Данные стёрты', 'demo-mail': 'Письмо клиенту', 'mail-fail': 'Письмо не ушло', 'mail-test': 'Пробное письмо', 'demo-helper': 'Помощник', 'demo-settings': 'Настройки демо', tariff: 'Облачный тариф', payment: 'Оплата подписки', 'payment-refund': 'Возврат', invoice: 'Выписан счёт', 'invoice-cancel': 'Счёт отменён', seller: 'Реквизиты для счетов', login: 'Вход', create: 'Созданы ключи', activate: 'Активация', unbind: 'Отвязка', revoke: 'Отзыв', transfer: 'Перенос на другой сервер', invite: 'Ссылка для смены пароля', password: 'Пароль аккаунта', register: 'Новый аккаунт с сервера', email: 'Смена e-mail', customer: 'Новый клиент', 'customer-delete': 'Удалён клиент', 'code-delete': 'Удалён ключ', verify: 'Почта подтверждена', code: 'Код подтверждения', download: 'Скачан файл лицензии', copy: 'Найдена копия сервера', 'copy-limit': 'Лицензия приостановлена', 'copy-claim': 'Лицензия закреплена', 'copy-reset': 'Отмечено: не копия', 'server-delete': 'Удалён сервер из списка', offline: 'Работа без интернета', pair: 'Подключение экрана' };
async function viewLog(view) {
  const rows = await api('/log');
  view.innerHTML = `<section class="card"><div class="table-wrap"><table><thead><tr><th>Когда</th><th>Кто</th><th>Действие</th><th>Подробности</th></tr></thead><tbody>
    ${rows.map((r) => `<tr><td class="small">${date(r.at)}</td><td class="small">${esc(r.actor === 'admin' ? 'вы' : r.actor === 'system' ? 'портал' : r.actor.replace(/^account:/, '').replace(/^server:/, 'сервер '))}</td>
      <td>${esc(ACTIONS[r.action] ?? r.action)}</td><td class="small">${esc(r.details ?? '')}</td></tr>`).join('')}
  </tbody></table></div></section>`;
}
async function viewSettings(view) {
  const [s, payments, seller] = await Promise.all([api('/settings'), api('/payments'), api('/seller')]);
  const pay = s.payments;
  const { mail } = s;
  view.innerHTML = `
    <section class="card">
      <h2>Почта портала</h2>
      <p>${mail.problem ? `<span class="status over">Не работает</span> ${esc(mail.problem)}.`
        : mail.error ? `<span class="status over">Последнее письмо не ушло</span> ${date(mail.errorAt)}. ${esc(mail.error)}`
          : mail.okAt ? `<span class="status paid">Работает</span> последнее письмо отправлено ${date(mail.okAt)}` : '<span class="status stopped">Не проверена</span> после запуска портала писем ещё не было'}</p>
      ${mail.server ? `<p class="muted small">Сервер <code>${esc(mail.server)}</code>, отправитель <code>${esc(mail.from ?? 'не задан: впишите MAIL_FROM')}</code>.
        Они задаются в <code>SMTP_URL</code> и <code>MAIL_FROM</code> контейнера портала. После правки портал нужно пересобрать или перезапустить с новыми настройками.</p>` : ''}
      <form id="mail-form" class="form-row">
        <label style="flex:1;max-width:340px">Кому<input name="to" type="email" required placeholder="ваша почта"></label>
        <button>Отправить пробное письмо</button>
      </form>
      <p class="small" id="mail-result" style="margin:10px 0 0"></p>
    </section>
    <section class="card">
      <h2>Оплата подписки через Т-Банк</h2>
      <p>${pay.enabled ? `Подключена${pay.test ? '. <b>Терминал тестовый: деньги не списываются, а подписка продлевается.</b> Для настоящих оплат впишите ключ рабочего терминала' : ''}.` : 'Не подключена. Клиенты не видят оплату картой: только счёт, если заполнены реквизиты ниже, или вашу почту и телефон.'}</p>
      <p class="muted small">${pay.enabled ? `Чеки: ${pay.receipt ? `передаются в кассу, система налогообложения <code>${esc(pay.taxation)}</code>, НДС <code>${esc(pay.tax)}</code>` : 'не передаются'}. ` : ''}Ключ терминала
        и пароль задаются в настройках контейнера портала: <code>TBANK_TERMINAL_KEY</code> и <code>TBANK_PASSWORD</code>.</p>
    </section>
    <section class="card">
      <h2>Счета для организаций и ИП</h2>
      <p>${seller.account ? 'Включены: клиент облачного сервера скачивает счёт в «Настройки → Подписка». Когда деньги придут, нажмите «Деньги пришли», и подписка продлится.'
        : 'Выключены. Заполните реквизиты, и клиенты смогут получать счета в настройках своего сервера.'}</p>
      <form id="seller-form" class="grid" style="max-width:640px">
        ${[['name', 'Получатель', 'ИП Иванов Иван Иванович'], ['inn', 'ИНН'], ['ogrnip', 'ОГРНИП'], ['address', 'Адрес'], ['bank', 'Банк', 'АО «ТБанк», г. Москва'], ['bik', 'БИК'], ['account', 'Расчётный счёт'],
          ['corr', 'Корреспондентский счёт'], ['contacts', 'Телефон или почта для счёта']].map(([k, label, hint = '']) => `<label>${label}<input name="${k}" value="${esc(seller[k])}" placeholder="${esc(hint)}"></label>`).join('')}
        <p class="muted small" style="margin:0">В счёте стоит «Без НДС». Чтобы выключить счета, очистите все поля.</p>
        <button>Сохранить реквизиты</button>
      </form>
    </section>
    ${payments.length ? `<section class="card"><h2>Платежи и счета</h2>${paidRows(payments)}</section>` : ''}
    <section class="card">
      <h2>Открытый ключ проверки лицензий</h2>
      <p class="muted small">Этот ключ нужно вписать в сервер TVEasy (<code>server/src/license-keys.js</code>), иначе сервер не примет лицензии
        с этого портала. Закрытый ключ лежит в папке данных портала (<code>signing-key.pem</code>): сделайте его резервную копию
        и никому не передавайте.</p>
      <div class="key-box mono">${esc(s.publicKey)}</div>
      <p><button class="secondary" id="copy-key">Копировать</button></p>
    </section>
    <section class="card">
      <h2>Адрес для серверов</h2>
      <p class="muted small">Укажите на серверах клиентов переменную <code>LICENSE_PORTAL_URL=${esc(location.origin)}</code>
        (или впишите адрес в сборку сервера). Страница для активации без интернета: <a href="/activate" target="_blank">${esc(location.origin)}/activate</a>.</p>
    </section>`;
  bindPaidRows(view, payments);
  $('#mail-form', view).onsubmit = async (e) => {
    e.preventDefault();
    const { to } = e.target;
    const btn = $('button', e.target);
    const out = $('#mail-result', view);
    btn.disabled = true;
    out.className = 'muted small';
    out.textContent = 'Отправляем…';
    try {
      await api('/mail-test', { method: 'POST', body: { to: to.value } });
      out.textContent = `Почтовый сервер принял письмо для ${to.value}. Если его нет во входящих, проверьте «Спам». Письма клиентам, которые раньше не ушли, портал отправит сейчас.`;
    } catch (ex) {
      out.className = 'error small';
      out.textContent = ex.message;
    }
    btn.disabled = false;
  };
  $('#seller-form', view).onsubmit = safe(async (e) => {
    e.preventDefault();
    await api('/seller', { method: 'PUT', body: Object.fromEntries(new FormData(e.target)) });
    toast('Реквизиты сохранены');
    route();
  });
  $('#copy-key', view).onclick = () => copy(s.publicKey, 'Ключ скопирован');
}

// ---------- Каркас ----------
const views = { keys: viewKeys, customers: viewCustomers, servers: viewServers, demo: viewDemo, log: viewLog, settings: viewSettings };
const route = safe(async () => {
  const [name, arg] = location.hash.slice(1).split('/');
  const v = views[name] ? name : 'keys';
  document.querySelectorAll('.top nav a').forEach((a) => a.classList.toggle('active', a.getAttribute('href') === `#${v}`));
  await views[v]($('#view'), arg);
});
window.onhashchange = route;
function logout() {
  token = null;
  localStorage.removeItem('portalToken');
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
