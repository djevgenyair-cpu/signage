'use strict';

const $ = (s, el = document) => el.querySelector(s);
const esc = (v) => String(v ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
const date = (s) => (s ? new Date(`${s.replace(' ', 'T')}${s.includes('T') ? '' : 'Z'}`).toLocaleString('ru-RU', { dateStyle: 'short', timeStyle: 'short' }) : '—');
const gb = (n) => (n ? `${n} ГБ` : '—');
/** Что даёт ключ: «5 экр. · 2 акк. · 10 ГБ». */
const contents = (r) => [r.displays && `${r.displays} экр.`, r.users && `${r.users} акк.`, r.storageGb && `${r.storageGb} ГБ`].filter(Boolean).join(' · ');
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
const csv = (rows) =>
  ['Ключ;Клиент;Экраны;Аккаунты;Место, ГБ;Основание', ...rows.map((r) => [r.code, r.customer ?? '', r.displays, r.users, r.storageGb, r.basis ?? ''].map((v) => `"${String(v).replace(/"/g, '""')}"`).join(';'))].join('\r\n');

// ---------- Ключи ----------
async function viewKeys(view) {
  const [customers, { storageKeys }] = await Promise.all([api('/customers'), api('/settings')]);
  const loadStats = safe(async () => {
    const sum = await api('/summary');
    $('#stats', view).innerHTML = `
      <div><span class="muted small">Продано экранов</span><b>${sum.sold.displays}</b><span class="muted small">за месяц: ${sum.month.displays}</span></div>
      <div><span class="muted small">Продано аккаунтов</span><b>${sum.sold.users}</b><span class="muted small">за месяц: ${sum.month.users}</span></div>
      <div><span class="muted small">Продано места</span><b>${sum.sold.storageGb} ГБ</b><span class="muted small">за месяц: ${sum.month.storageGb} ГБ</span></div>
      <div><span class="muted small">Ключей не активировано</span><b>${sum.notActivated}</b><span class="muted small">всего ключей: ${sum.sold.codes}</span></div>
      <div><span class="muted small">Серверов с лицензией</span><b>${sum.servers}</b><span class="muted small">клиентов: ${sum.customers}</span></div>`;
  });
  view.innerHTML = `
    <div class="stats" id="stats"></div>
    <section class="card">
      <h2>Новый ключ</h2>
      <form id="new-form" class="form-row">
        <label style="flex:1;min-width:220px">Клиент
          <input name="customer" list="customer-list" placeholder="выберите или введите нового">
          <datalist id="customer-list">${customers.map((c) => `<option value="${esc(c.name)}">`).join('')}</datalist></label>
        <label>Экраны<input name="displays" type="number" min="0" value="1" style="width:100px"></label>
        <label>Аккаунты<input name="users" type="number" min="0" value="0" style="width:100px"></label>
        <label title="Расширение места для файлов на облачном сервере">Место<select name="storage" style="width:110px"><option value="0">нет</option>${storageKeys.map((n) => `<option value="${n}">${n} ГБ</option>`).join('')}</select></label>
        <label>Ключей<input name="count" type="number" min="1" max="500" value="1" style="width:90px"></label>
        <label style="flex:1;min-width:200px">Основание<input name="basis" placeholder="счёт № 42, оплата картой, подарок"></label>
        <button>Создать</button>
      </form>
      <p class="muted small" style="margin:10px 0 0">Каждый ключ добавляет к серверу клиента указанное число экранов и аккаунтов.
        Ключи складываются; 1 экран и 1 аккаунт сервер даёт бесплатно. Ключ на место выпускается отдельно и действует только
        на облачном сервере с оплаченным тарифом: на своём сервере клиента лимита нет.</p>
      <div id="created"></div>
    </section>
    <section class="card">
      <div class="toolbar">
        <input id="q" placeholder="Поиск: ключ, клиент, номер сервера, основание" style="flex:1;min-width:260px">
        <select id="status"><option value="">Все</option>${Object.entries(STATUS).map(([k, v]) => `<option value="${k}">${v}</option>`).join('')}</select>
      </div>
      <div id="codes"></div>
    </section>`;

  const form = $('#new-form', view);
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
    const existing = customers.find((c) => c.name.toLowerCase() === name.toLowerCase());
    const rows = await api('/codes', {
      method: 'POST',
      body: {
        customerId: existing?.id, customerName: existing ? undefined : name,
        displays: Number(form.displays.value), users: Number(form.users.value), storageGb: Number(form.storage.value), count: Number(form.count.value), basis: form.basis.value,
      },
    });
    const text = rows.map((r) => r.code).join('\n');
    $('#created', view).innerHTML = `
      <div class="created">
        <b>Создано ключей: ${rows.length}</b> (в каждом: ${contents(rows[0])})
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
          <td class="wrap">${r.customerId ? `<a href="#customers/${r.customerId}">${esc(r.customer)}</a>` : '<span class="muted">—</span>'}</td>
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
      if (!confirm('Отвязать ключ от сервера? Его можно будет активировать на другом сервере. Старый сервер потеряет эти экраны при ближайшем обновлении лицензии (в течение часа, если у него есть интернет).')) return;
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
      if (!confirm('Отозвать ключ? Его больше нельзя будет активировать. Сервер, где он уже активирован, потеряет эти экраны при ближайшем обновлении лицензии (в течение часа, если у сервера есть интернет).')) return;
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
      ${rows.length ? `<div class="table-wrap"><table><thead><tr><th>Клиент</th><th>E-mail</th><th>Экраны</th><th>Аккаунты</th><th>Ключей</th><th>Заметка</th></tr></thead><tbody>
        ${rows.map((c) => `<tr><td><a href="#customers/${c.id}">${esc(c.name)}</a></td>
          <td>${esc(c.email ?? '')}${c.email ? `<div class="muted small">${c.emailVerified ? 'почта подтверждена' : 'ещё не входил'}</div>` : ''}</td>
          <td>${c.displays}</td><td>${c.users}</td><td>${c.codes}</td><td class="small">${esc(c.note ?? '')}</td></tr>`).join('')}
      </tbody></table></div>` : '<p class="muted">Клиентов пока нет. Клиент создаётся и при выпуске ключа.</p>'}
    </section>`;
  $('#cust-form', view).onsubmit = safe(async (e) => {
    e.preventDefault();
    const f = e.target;
    await api('/customers', { method: 'POST', body: { name: f.name.value, email: f.email.value, note: f.note.value } });
    toast('Клиент добавлен');
    route();
  });
}

async function viewCustomer(view, id) {
  const [c, codes, { tariffs, freeStorageGb, graceDays }] = await Promise.all([api(`/customers/${id}`), api('/codes'), api('/settings')]);
  const mine = codes.filter((r) => r.customerId === c.id);
  view.innerHTML = `
    <p><a href="#customers">← Клиенты</a></p>
    <section class="card">
      <h2>${esc(c.name)}</h2>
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
      ${c.servers.length ? `<div class="table-wrap"><table><thead><tr><th>Номер сервера</th><th>Куплено экранов</th><th>Аккаунтов</th><th>Место</th><th>Итого в лицензии</th><th>Последняя активация</th><th></th></tr></thead><tbody>
        ${c.servers.map((s) => `<tr><td><code>${esc(s.serverId)}</code><div class="muted small">${s.cloud ? 'облачный' : 'свой сервер клиента'}</div></td><td>${s.displays}</td><td>${s.users}</td><td>${s.cloud ? `
            <form class="toolbar" data-tariff="${esc(s.serverId)}" style="margin:0;align-items:center">
              <select name="gb"><option value="0">без тарифа, ${freeStorageGb} ГБ</option>${tariffs.map((t) => `<option value="${t.gb}" ${t.gb === s.tariffGb ? 'selected' : ''}>${t.gb} ГБ · ${t.price} ₽/мес</option>`).join('')}</select>
              <label class="small tariff-until">до <input name="until" type="date" value="${esc(s.tariffUntil ?? '')}"></label>
              <button class="secondary small">Сохранить</button>
            </form>
            <div class="muted small">${s.storageGb ? `ключами: +${s.storageGb} ГБ` : ''}${s.tariffGb && !s.tariffPaid ? ' <span class="error">оплата закончилась</span>' : ''}</div>` : '<span class="muted small">лимита нет</span>'}</td>
          <td>${s.maxDisplays} экр. · ${s.maxUsers} акк.${s.cloud ? ` · ${s.maxStorageGb} ГБ` : ''}</td><td class="small">${date(s.lastSeen)}</td>
          <td><button class="secondary small" data-lic="${esc(s.serverId)}">Скачать файл лицензии</button></td></tr>`).join('')}
      </tbody></table></div>` : '<p class="muted">Клиент ещё не подключал серверы.</p>'}
      ${c.servers.some((s) => s.cloud) ? `<p class="muted small">Тариф действует до указанного дня и ещё ${graceDays} дн. Затем остаётся ${freeStorageGb} ГБ: файлы и показ
        сохраняются, но новые файлы не загрузить, пока вы не продлите тариф.</p>` : ''}
      <h2 style="margin-top:16px">Ключи</h2>
      ${mine.length ? `<div class="table-wrap"><table><thead><tr><th>Ключ</th><th>Экраны</th><th>Аккаунты</th><th>Место</th><th>Статус</th><th>Сервер</th><th>Основание</th></tr></thead><tbody>
        ${mine.map((r) => `<tr><td><code>${esc(r.code)}</code></td><td>${r.displays}</td><td>${r.users}</td><td>${gb(r.storageGb)}</td>
          <td><span class="status ${r.status}">${STATUS[r.status]}</span></td><td>${r.serverId ? `<code>${esc(r.serverId)}</code>` : '—'}</td>
          <td class="small">${esc(r.basis ?? '')}</td></tr>`).join('')}</tbody></table></div>` : '<p class="muted">Ключей нет.</p>'}
    </section>`;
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
  view.querySelectorAll('[data-tariff]').forEach((f) => (f.onsubmit = safe(async (e) => {
    e.preventDefault();
    await api(`/servers/${f.dataset.tariff}/tariff`, { method: 'PUT', body: { gb: Number(f.gb.value), until: f.until.value } });
    toast('Тариф сохранён: сервер получит его при ближайшей сверке лицензии');
    route();
  })));
  view.querySelectorAll('[data-lic]').forEach((b) => (b.onclick = safe(async () => {
    const r = await fetch(`/api/admin/servers/${b.dataset.lic}/license`, { headers: { Authorization: `Bearer ${token}` } });
    if (!r.ok) throw new Error('Не удалось получить файл');
    download(`license-${b.dataset.lic}.lic`, await r.text());
  })));
}

// ---------- Журнал и настройки ----------
const ACTIONS = { tariff: 'Облачный тариф', login: 'Вход', create: 'Созданы ключи', activate: 'Активация', unbind: 'Отвязка', revoke: 'Отзыв', transfer: 'Перенос на другой сервер', invite: 'Ссылка для смены пароля', password: 'Пароль аккаунта', register: 'Новый аккаунт с сервера', email: 'Смена e-mail', customer: 'Новый клиент', 'customer-delete': 'Удалён клиент', 'code-delete': 'Удалён ключ', verify: 'Почта подтверждена', code: 'Код подтверждения', download: 'Скачан файл лицензии', pair: 'Подключение экрана' };
async function viewLog(view) {
  const rows = await api('/log');
  view.innerHTML = `<section class="card"><div class="table-wrap"><table><thead><tr><th>Когда</th><th>Кто</th><th>Действие</th><th>Подробности</th></tr></thead><tbody>
    ${rows.map((r) => `<tr><td class="small">${date(r.at)}</td><td class="small">${esc(r.actor === 'admin' ? 'вы' : r.actor.replace(/^account:/, '').replace(/^server:/, 'сервер '))}</td>
      <td>${esc(ACTIONS[r.action] ?? r.action)}</td><td class="small">${esc(r.details ?? '')}</td></tr>`).join('')}
  </tbody></table></div></section>`;
}
async function viewSettings(view) {
  const s = await api('/settings');
  view.innerHTML = `
    <section class="card">
      <h2>Открытый ключ проверки лицензий</h2>
      <p class="muted small">Этот ключ нужно вписать в сервер TVIZION (<code>server/src/license-keys.js</code>), иначе сервер не примет лицензии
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
  $('#copy-key', view).onclick = () => copy(s.publicKey, 'Ключ скопирован');
}

// ---------- Каркас ----------
const views = { keys: viewKeys, customers: viewCustomers, log: viewLog, settings: viewSettings };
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
