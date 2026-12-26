'use strict';

const $ = (s, el = document) => el.querySelector(s);
const esc = (v) => String(v ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
const DAY_NAMES = ['', 'Пн', 'Вт', 'Ср', 'Чт', 'Пт', 'Сб', 'Вс'];
let token = localStorage.getItem('token');

async function api(path, { method = 'GET', body } = {}) {
  const headers = {};
  if (token) headers.Authorization = `Bearer ${token}`;
  if (body && !(body instanceof FormData)) {
    headers['Content-Type'] = 'application/json';
    body = JSON.stringify(body);
  }
  const r = await fetch(`/api/admin${path}`, { method, headers, body });
  const data = (r.headers.get('content-type') || '').includes('json') ? await r.json() : null;
  if (r.status === 401 && path !== '/login') {
    logout();
    throw new Error('Требуется вход');
  }
  if (!r.ok) throw Object.assign(new Error(data?.error || r.statusText), { data });
  return data;
}

function toast(msg) {
  const t = $('#toast');
  t.textContent = msg;
  t.hidden = false;
  // popover показывает сообщение поверх открытых окон; старым браузерам хватит z-index.
  t.hidePopover?.();
  t.showPopover?.();
  clearTimeout(toast.timer);
  toast.timer = setTimeout(() => { t.hidePopover?.(); t.hidden = true; }, 3500);
}

/** Оборачивает обработчик: ошибки показываются всплывашкой. */
const safe = (fn) => async (...args) => {
  try {
    await fn(...args);
  } catch (e) {
    toast(e.message);
  }
};

const fmtSize = (b) => (b >= 1 << 30 ? `${(b / (1 << 30)).toFixed(1)} ГБ` : b > 1 << 20 ? `${(b / (1 << 20)).toFixed(1)} МБ` : `${Math.ceil(b / 1024)} КБ`);
const fmtDays = (d) => (d === '1234567' ? 'ежедневно' : d === '12345' ? 'будни' : d === '67' ? 'выходные' : d.split('').map((x) => DAY_NAMES[x]).join(', '));
const fileUrl = (id) => `/api/admin/media/${id}/file?t=${encodeURIComponent(token)}`;
/** Скачивает сам браузер: виден его прогресс, большие видео не держатся в памяти страницы. */
function startDownload(url) {
  const a = document.createElement('a');
  a.href = url;
  a.download = '';
  document.body.append(a);
  a.click();
  a.remove();
}
const downloadFile = (id) => startDownload(`${fileUrl(id)}&download=1`);
const options = (list, selected, empty) =>
  (empty ? `<option value="">${esc(empty)}</option>` : '') +
  list.map((x) => `<option value="${x.id}" ${x.id === selected ? 'selected' : ''}>${esc(x.name)}</option>`).join('');

// ---------------- Папки (общие помощники) ----------------
/** Поле ввода прямо в списке. place(li) вставляет его в нужное место; Enter — onSubmit(value), Esc — отмена. */
function inlineInput(place, { placeholder, className = '', onSubmit }) {
  document.querySelectorAll('li.inline-new').forEach((x) => x.remove());
  const li = document.createElement('li');
  li.className = `inline-new ${className}`;
  li.innerHTML = `
    <div class="row nowrap" style="gap:4px">
      <input class="grow" placeholder="${esc(placeholder)}">
      <button class="icon" data-ok title="Создать">${ic('check')}</button>
      <button class="secondary icon" data-cancel title="Отмена">${ic('close')}</button>
    </div>
    <div class="error small"></div>`;
  place(li);
  const input = $('input', li);
  const submit = async () => {
    const v = input.value.trim();
    if (!v) return input.focus();
    try {
      await onSubmit(v);
    } catch (e) {
      $('.error', li).textContent = e.message;
      input.focus();
    }
  };
  li.onclick = (e) => e.stopPropagation();
  $('[data-ok]', li).onclick = submit;
  $('[data-cancel]', li).onclick = () => li.remove();
  input.onkeydown = (e) => {
    if (e.key === 'Enter') { e.preventDefault(); submit(); }
    if (e.key === 'Escape') li.remove();
  };
  input.focus();
}

// Линейные иконки (stroke = currentColor).
const ICONS = {
  folder: '<path d="M3.5 7.5A2 2 0 0 1 5.5 5.5h3.6l2 2.2h7.4a2 2 0 0 1 2 2v7.8a2 2 0 0 1-2 2h-13a2 2 0 0 1-2-2z"/>',
  folderOpen: '<path d="M3.5 17.5V7.5a2 2 0 0 1 2-2h3.6l2 2.2h6.4a2 2 0 0 1 2 2v1"/><path d="M3.6 18.2 6.2 11.8a1.6 1.6 0 0 1 1.5-1h12.2a1 1 0 0 1 .9 1.4l-2.4 5.8a1.6 1.6 0 0 1-1.5 1H4.5a1 1 0 0 1-.9-.8z"/>',
  all: '<rect x="4" y="4" width="6.5" height="6.5" rx="1.6"/><rect x="13.5" y="4" width="6.5" height="6.5" rx="1.6"/><rect x="4" y="13.5" width="6.5" height="6.5" rx="1.6"/><rect x="13.5" y="13.5" width="6.5" height="6.5" rx="1.6"/>',
  none: '<path d="M4 13.5 6.4 6.3a1.6 1.6 0 0 1 1.5-1.1h8.2a1.6 1.6 0 0 1 1.5 1.1L20 13.5v4.3a1.7 1.7 0 0 1-1.7 1.7H5.7A1.7 1.7 0 0 1 4 17.8z"/><path d="M4 13.5h4.4l1.3 2.2h4.6l1.3-2.2H20"/>',
  chevron: '<path d="m9 6 6 6-6 6"/>',
  edit: '<path d="M14.5 5.5l4 4M4.5 19.5l1-4.2 10.8-10.8a1.4 1.4 0 0 1 2 0l1.2 1.2a1.4 1.4 0 0 1 0 2L8.7 18.5z"/>',
  download: '<path d="M12 4v11m-4.5-4.5L12 15l4.5-4.5M4.5 19.5h15"/>',
  trash: '<path d="M4.5 7h15M9.5 7V4.8h5V7m-7.8 0 .9 12.2h8.8L17.3 7"/>',
  plus: '<path d="M12 5.5v13M5.5 12h13"/>',
  folderPlus: '<path d="M3.5 7.5A2 2 0 0 1 5.5 5.5h3.6l2 2.2h7.4a2 2 0 0 1 2 2v7.8a2 2 0 0 1-2 2h-13a2 2 0 0 1-2-2z"/><path d="M12 11v5M9.5 13.5h5"/>',
  sound: '<path d="M4 9.5v5h3.5L12 18.5v-13L7.5 9.5z"/><path d="M15.5 9a4 4 0 0 1 0 6M18 6.5a7.5 7.5 0 0 1 0 11"/>',
  mute: '<path d="M4 9.5v5h3.5L12 18.5v-13L7.5 9.5z"/><path d="m16 9.5 5 5M21 9.5l-5 5"/>',
  calendar: '<rect x="4" y="5.5" width="16" height="14.5" rx="2.5"/><path d="M4 10h16M8.5 3.5v4M15.5 3.5v4"/>',
  infinity: '<path d="M7.2 9c-1.9 0-3.2 1.4-3.2 3s1.3 3 3.2 3c3.2 0 6.4-6 9.6-6 1.9 0 3.2 1.4 3.2 3s-1.3 3-3.2 3c-3.2 0-6.4-6-9.6-6z"/>',
  alert: '<path d="M12 8.5v4.5m0 3v.3M10.3 4.6 3.4 17a2 2 0 0 0 1.7 3h13.8a2 2 0 0 0 1.7-3L13.7 4.6a2 2 0 0 0-3.4 0z"/>',
  left: '<path d="m15 6-6 6 6 6"/>',
  right: '<path d="m9 6 6 6-6 6"/>',
  up: '<path d="M12 19V5.5m-5.5 5.5L12 5.5l5.5 5.5"/>',
  down: '<path d="M12 5v13.5m-5.5-5.5 5.5 5.5 5.5-5.5"/>',
  copy: '<rect x="8.5" y="8.5" width="11" height="11" rx="2"/><path d="M15.5 5.5v-.5a1.5 1.5 0 0 0-1.5-1.5H6A1.5 1.5 0 0 0 4.5 5v8A1.5 1.5 0 0 0 6 14.5h-.5"/>',
  close: '<path d="m6.5 6.5 11 11m0-11-11 11"/>',
  check: '<path d="m5 12.5 4.5 4.5L19 7.5"/>',
  grip: '<path d="M9 6h.01M15 6h.01M9 12h.01M15 12h.01M9 18h.01M15 18h.01" stroke-width="2.6"/>',
  clock: '<circle cx="12" cy="12" r="8.5"/><path d="M12 7.5V12l3 2"/>',
  upload: '<path d="M12 15V4.5M7.5 9 12 4.5 16.5 9M4.5 19.5h15"/>',
};
const ic = (name, cls = '') => `<svg class="ic ${cls}" viewBox="0 0 24 24" aria-hidden="true">${ICONS[name]}</svg>`;

// Окна подтверждения и ввода в стиле панели (вместо системных confirm/prompt).
function askDialog({ title, text = '', details = '', ok = 'OK', danger = false, input = null }) {
  const dlg = $('#ask');
  const icon = danger
    ? '<svg viewBox="0 0 24 24"><path d="M4 7h16M9 7V4.5h6V7m-8.5 0 1 12.5h9l1-12.5"/></svg>'
    : '<svg viewBox="0 0 24 24"><path d="M12 8v5m0 3.5v.5M12 3a9 9 0 1 0 0 18 9 9 0 0 0 0-18z"/></svg>';
  dlg.innerHTML = `<form method="dialog" class="ask">
    ${input ? '' : `<div class="ask-icon${danger ? ' danger' : ''}">${icon}</div>`}
    <div class="ask-body">
      <h3>${esc(title)}</h3>
      ${text ? `<p class="ask-text">${esc(text)}</p>` : ''}
      ${details ? `<div class="ask-details">${esc(details)}</div>` : ''}
      ${input ? `<input name="v" type="${input.type === 'password' ? 'password' : 'text'}" autocomplete="off" required>` : ''}
    </div>
    <div class="ask-actions">
      <button type="button" class="secondary" data-cancel>Отмена</button>
      <button value="ok" class="${danger ? 'danger-solid' : ''}">${esc(ok)}</button>
    </div>
  </form>`;
  const field = $('input[name=v]', dlg);
  if (field) { field.value = input.value || ''; field.placeholder = input.placeholder || ''; }
  return new Promise((resolve) => {
    $('[data-cancel]', dlg).onclick = () => dlg.close('');
    dlg.onclose = () => {
      dlg.onclose = null;
      if (dlg.returnValue !== 'ok') return resolve(input ? null : false);
      resolve(input ? (input.type === 'password' ? field.value : field.value.trim()) : true);
    };
    dlg.returnValue = '';
    dlg.showModal();
    if (field) { field.focus(); field.select(); } else $('button[value=ok]', dlg).focus();
  });
}
const askConfirm = (title, opts = {}) => askDialog({ title, ok: 'Удалить', danger: true, ...opts });
const askText = (title, value, opts = {}) => askDialog({ title, ok: 'Сохранить', input: { value, ...opts } });

async function renameFolder(prefix, f) {
  const name = await askText(`Переименовать папку «${f.name}»`, f.name, { placeholder: 'Новое название' });
  if (name == null || !name.trim() || name.trim() === f.name) return;
  if (!(await canLeave())) return;
  await api(`${prefix}/${f.id}`, { method: 'PUT', body: { name } });
  route();
}

async function deleteFolder(prefix, f, what) {
  const up = f.parentId != null ? 'в папку уровнем выше' : 'в «Без папки»';
  if (!(await askConfirm(`Удалить папку «${f.name}»?`, { text: `${what} и подпапки из неё не удалятся, а переедут ${up}.` }))) return;
  if (!(await canLeave())) return;
  await api(`${prefix}/${f.id}`, { method: 'DELETE' });
  route();
}

/** Дерево папок (у папки есть parentId). */
function folderTree(folders) {
  const byId = new Map(folders.map((f) => [f.id, f]));
  const kids = (pid) => folders.filter((f) => (f.parentId ?? null) === pid);
  const path = (id) => {
    const out = [];
    for (let f = byId.get(id); f; f = byId.get(f.parentId)) out.unshift(f.name);
    return out.join(' / ');
  };
  /** id папки и всех вложенных. */
  const subtree = (id) => [id, ...kids(id).flatMap((c) => subtree(c.id))];
  /** Все папки по порядку дерева: [{ f, depth }]. */
  const flat = (pid = null, depth = 0) => kids(pid).flatMap((f) => [{ f, depth }, ...flat(f.id, depth + 1)]);
  return { byId, kids, path, subtree, flat };
}
/** <option> со всеми папками по дереву, с отступами. */
function folderOptions(folders, selected) {
  return folderTree(folders).flat()
    .map(({ f, depth }) => `<option value="${f.id}" ${f.id === selected ? 'selected' : ''}>${'\u2003'.repeat(depth)}${esc(f.name)}</option>`).join('');
}
async function addSubfolder(prefix, parent) {
  const name = await askText(`Новая папка в «${parent.name}»`, '', { placeholder: 'Название подпапки' });
  if (!name) return null;
  if (!(await canLeave())) return null;
  const { id } = await api(prefix, { method: 'POST', body: { name, parentId: parent.id } });
  toast(`Папка «${name}» создана в «${parent.name}»`);
  return id;
}
/** Перенос папки в другую (null — на верхний уровень). */
async function moveFolder(prefix, folders, fid, parentId) {
  const t = folderTree(folders);
  const f = t.byId.get(fid);
  if (!f || (f.parentId ?? null) === parentId) return false;
  if (parentId != null && t.subtree(fid).includes(parentId)) { toast('Нельзя положить папку саму в себя'); return false; }
  if (!(await canLeave())) return false;
  await api(`${prefix}/${fid}`, { method: 'PUT', body: { parentId } });
  toast(parentId == null ? `Папка «${f.name}» вынесена на верхний уровень` : `Папка «${f.name}» → «${t.path(parentId)}»`);
  return true;
}
const FOLDER_DND = 'application/x-folder';

/** Делает элемент списка местом, куда можно перетащить объект с типом type. */
function dropTarget(el, type, onDrop) {
  el.addEventListener('dragover', (e) => {
    if (!e.dataTransfer.types.includes(type)) return;
    e.preventDefault();
    e.dataTransfer.dropEffect = 'move';
    el.classList.add('drop-target');
  });
  el.addEventListener('dragleave', () => el.classList.remove('drop-target'));
  el.addEventListener('drop', (e) => {
    if (!e.dataTransfer.types.includes(type)) return;
    e.preventDefault();
    el.classList.remove('drop-target');
    safe(onDrop)(e.dataTransfer.getData(type));
  });
}

/** <option>, сгруппированные по папкам (<optgroup>); «Без папки» — в конце. */
function groupedOptions(list, folders, selected, empty) {
  const byFolder = (fid) => list.filter((x) => (x.folderId ?? null) === fid);
  const opts = (xs) => xs.map((x) => `<option value="${x.id}" ${x.id === selected ? 'selected' : ''}>${esc(x.name)}</option>`).join('');
  const tree = folderTree(folders);
  const body = folders.length
    ? tree.flat()
        .map(({ f }) => [tree.path(f.id), byFolder(f.id)])
        .concat([['Без папки', byFolder(null)]])
        .filter(([, xs]) => xs.length)
        .map(([name, xs]) => `<optgroup label="${esc(name)}">${opts(xs)}</optgroup>`)
        .join('')
    : opts(list);
  return (empty ? `<option value="">${esc(empty)}</option>` : '') + body;
}
const playlistOptions = groupedOptions;

/** Окно просмотра файла. m: { id, name, type, size?, createdAt?, expiresAt?, expired? } */
function openPreview(m) {
  const dlg = $('#preview');
  $('#preview-title').textContent = m.name;
  $('#preview-body').innerHTML =
    m.type === 'video'
      ? `<video src="${fileUrl(m.id)}" controls autoplay></video>`
      : `<img src="${fileUrl(m.id)}" alt="">`;
  const meta = [
    m.type === 'video' ? 'видео' : 'картинка',
    m.size != null ? fmtSize(m.size) : null,
    m.createdAt ? `добавлен ${fmtDateTime(fromSqlUtc(m.createdAt))}` : null,
    m.expiresAt ? `${m.expired ? 'срок истёк' : 'показывать до'} ${fmtDateTime(m.expiresAt)}` : null,
  ].filter(Boolean);
  $('#preview-meta').textContent = meta.join(' · ');
  const img = $('#preview-body img');
  if (img) img.onload = () => ($('#preview-meta').textContent = `${meta.join(' · ')} · ${img.naturalWidth}×${img.naturalHeight}`);
  const vid = $('#preview-body video');
  if (vid) vid.onloadedmetadata = () => ($('#preview-meta').textContent = `${meta.join(' · ')} · ${vid.videoWidth}×${vid.videoHeight}, ${Math.round(vid.duration)} с`);
  dlg.onclose = () => ($('#preview-body').innerHTML = ''); // остановить видео
  $('#preview-close').onclick = () => dlg.close();
  dlg.onclick = (e) => { if (e.target === dlg) dlg.close(); }; // клик по фону
  dlg.showModal();
}

// ---------------- Несохранённые изменения ----------------
/**
 * Текущая страница может зарегистрировать охранника: async () => true, если уходить можно.
 * isDirty — синхронная проверка для закрытия вкладки браузера.
 */
let leaveGuard = null;
/** Опрос «Ожидают подключения» на странице экранов. */
let pendingTimer = null;
const stopPending = () => {
  clearInterval(pendingTimer);
  pendingTimer = null;
};
let isDirty = () => false;
const canLeave = async () => (leaveGuard ? leaveGuard() : true);

/** Диалог: 'save' | 'discard' | 'cancel'. */
function askUnsaved(text) {
  const dlg = $('#unsaved');
  $('#unsaved-text').textContent = text;
  return new Promise((resolve) => {
    const buttons = dlg.querySelectorAll('button');
    const done = (v) => {
      buttons.forEach((b) => (b.onclick = null));
      dlg.oncancel = null;
      dlg.close();
      resolve(v);
    };
    buttons.forEach((b) => (b.onclick = () => done(b.value)));
    dlg.oncancel = (e) => { e.preventDefault(); done('cancel'); }; // Esc
    dlg.showModal();
  });
}

/** Разбивает «имя.ext» на основу и расширение. */
function splitExt(name) {
  const dot = name.lastIndexOf('.');
  return dot > 0 ? [name.slice(0, dot), name.slice(dot)] : [name, ''];
}

/** Свободное имя вида «баннер (2).png». */
function suggestName(name, taken) {
  const [base, ext] = splitExt(name);
  const clean = base.replace(/ \(\d+\)$/, '');
  for (let n = 2; ; n++) {
    const candidate = `${clean} (${n})${ext}`;
    if (!taken.has(candidate.trim().toLocaleLowerCase('ru'))) return candidate;
  }
}

/** Диалог дубликата: { action: 'rename', name } | { action: 'skip' } | { action: 'skip-all' }. */
function askDuplicate(name, taken, serverError = '') {
  const dlg = $('#dup');
  const [, ext] = splitExt(name);
  const input = $('#dup-name');
  const err = $('#dup-error');
  $('#dup-text').textContent = `Файл «${name}» уже есть в библиотеке. Переименуйте загружаемый файл или пропустите его.`;
  $('#dup-ext').textContent = ext;
  input.value = splitExt(suggestName(name, taken))[0];
  err.textContent = serverError;
  return new Promise((resolve) => {
    const buttons = dlg.querySelectorAll('button');
    const done = (v) => {
      buttons.forEach((b) => (b.onclick = null));
      dlg.oncancel = null;
      input.onkeydown = null;
      dlg.close();
      resolve(v);
    };
    const rename = () => {
      const base = input.value.trim();
      const full = base + ext;
      if (!base) return (err.textContent = 'Введите имя');
      if (/[\\/]/.test(base)) return (err.textContent = 'Имя не может содержать / и \\');
      if (taken.has(full.toLocaleLowerCase('ru'))) return (err.textContent = `«${full}» тоже уже есть`);
      done({ action: 'rename', name: full });
    };
    buttons.forEach((b) => (b.onclick = () => (b.value === 'rename' ? rename() : done({ action: b.value }))));
    input.onkeydown = (e) => {
      if (e.key === 'Enter') {
        e.preventDefault();
        rename();
      }
    };
    dlg.oncancel = (e) => { e.preventDefault(); done({ action: 'skip' }); }; // Esc
    dlg.showModal();
    input.focus();
    input.select();
  });
}

window.addEventListener('beforeunload', (e) => {
  if (isDirty() || uploadingNow) {
    e.preventDefault();
    e.returnValue = '';
  }
});

// ---------------- Экраны ----------------
let displayGroup = localStorage.getItem('displayGroup') || 'all'; // 'all' | 'none' | id группы
const DISPLAY_DND = 'application/x-display';

async function viewDisplays(view) {
  const [allDisplays, groups, playlists, folders, schedules] = await Promise.all([
    api('/displays'), api('/groups'), api('/playlists'), api('/folders'), api('/schedules'),
  ]);
  /** Что экран играет сейчас — та же логика, что в плеере (время — по часам этого компьютера). */
  const nowPlaying = (d) => {
    const byId = (id) => playlists.find((p) => p.id === id);
    if (d.playlistId && byId(d.playlistId)) return { pl: byId(d.playlistId), own: true };
    if (!d.groupId) return null;
    const now = new Date();
    const wd = now.getDay() || 7; // 1 = пн … 7 = вс
    const m = now.getHours() * 60 + now.getMinutes();
    const mins = (t) => Number(t.slice(0, 2)) * 60 + Number(t.slice(3));
    const active = (s) => {
      const a = mins(s.start), b = mins(s.end);
      if (a < b) return m >= a && m < b && s.days.includes(String(wd));
      if (m >= a) return s.days.includes(String(wd));
      if (m < b) return s.days.includes(String(wd === 1 ? 7 : wd - 1));
      return false;
    };
    let best = null; // больший приоритет, при равенстве — добавленное позже
    for (const s of schedules.filter((x) => x.groupId === d.groupId).sort((x, y) => x.id - y.id)) {
      if (active(s) && (!best || s.priority >= best.priority)) best = s;
    }
    return best && byId(best.playlistId) ? { pl: byId(best.playlistId), own: false } : null;
  };
  const soundBtn = (d) => `<button type="button" class="snd-btn${d.muted ? ' muted' : ''}" data-snd
    title="${d.muted ? 'Звук выключен — нажмите, чтобы включить' : 'Звук включён — нажмите, чтобы выключить'}"
    aria-pressed="${d.muted ? 'true' : 'false'}">${ic(d.muted ? 'mute' : 'sound')}</button>`;
  const playingCell = (d) => {
    const np = nowPlaying(d);
    if (!np) return `<div class="d-now"><span class="muted small">Ничего не играет · <a href="#schedule">расписание</a></span></div>`;
    return `<div class="d-now">
      <button class="np-chip" data-open="${np.pl.id}" title="Открыть плейлист «${esc(np.pl.name)}»">
        <svg viewBox="0 0 24 24"><path d="M8 6.5v11l9-5.5z"/></svg><span>${esc(np.pl.name)}</span></button>
      <div class="muted small">${np.own ? 'свой плейлист' : 'по расписанию'}</div>
    </div>`;
  };
  if (!['all', 'none'].includes(displayGroup) && !groups.some((g) => String(g.id) === displayGroup)) displayGroup = 'all';
  const curGroup = groups.find((g) => String(g.id) === displayGroup) || null;
  const inView = (d) => displayGroup === 'all' || (displayGroup === 'none' ? d.groupId == null : String(d.groupId) === displayGroup);
  const displays = allDisplays.filter(inView);
  const over = allDisplays.filter((d) => d.over);
  const overNote = over.length ? `<p class="warn-text">${overText(over.length, { frozen: over[0].over === 'frozen', freezeAt: over[0].freezeAt })}</p>` : '';
  const isOnline = (d) => d.seenAgo != null && d.seenAgo < 90;
  const NO_PLAYLIST = '— по расписанию группы —';
  const title = displayGroup === 'all' ? 'Все экраны' : displayGroup === 'none' ? 'Без группы' : curGroup.name;
  // Группа для нового экрана: открытая папка, иначе первая группа.
  const pairGroup = displayGroup === 'none' ? null : curGroup ? curGroup.id : groups[0]?.id ?? null;

  const sideItem = (key, label, list, g) => {
    const online = list.filter(isOnline).length;
    return `
      <li data-dgroup="${key}" class="${key === displayGroup ? 'active' : ''}">
        ${ic(g ? (key === displayGroup ? 'folderOpen' : 'folder') : key, 'fi')}<span class="grow">${esc(label)}</span>
        ${g ? `<span class="folder-actions">
          <button class="link" data-grename="${g.id}" title="Переименовать группу">${ic('edit')}</button>
          <button class="link" data-gdel="${g.id}" title="Удалить группу">${ic('trash')}</button></span>` : ''}
        <span class="muted count" title="онлайн / всего">${list.length ? `${online}/${list.length}` : '0'}</span>
      </li>`;
  };

  view.innerHTML = `
    <div class="split">
      <section class="card">
        <h2>Группы экранов</h2>
        <div class="row nowrap side-buttons">
          <button class="secondary grow" id="add-group" title="Новая группа">+ Группа</button>
        </div>
        <ul class="list" id="dgroups">
          ${sideItem('all', 'Все экраны', allDisplays)}
          ${groups.map((g) => sideItem(String(g.id), g.name, allDisplays.filter((d) => d.groupId === g.id), g)).join('')}
          ${sideItem('none', 'Без группы', allDisplays.filter((d) => d.groupId == null))}
        </ul>
        <p class="muted small">Счётчик — онлайн / всего. Экран можно перетащить в другую группу.
        Расписание назначается группе.</p>
      </section>
      <div class="stack">
        <div id="pending"></div>
        <section class="card">
          <h2>${esc(title)} (${displays.length})</h2>
          ${displays.length === 0 ? `<p class="muted">${allDisplays.length ? 'В этой группе нет экранов.' : 'Экранов пока нет. Запустите плеер: через несколько секунд он покажет код. Потом нажмите «Добавить экран».'}</p>` : `
          ${overNote}
          <div class="dlist">
            <div class="dhead"><span></span><span>Экран</span><span>Группа</span><span>Плейлист</span><span>Сейчас играет</span><span title="Звук">Звук</span><span></span></div>
            ${displays.map((d) => `
              <div class="drow" data-id="${d.id}">
                <div class="handle" title="Перетащите в другую группу">${ic('grip')}</div>
                <div class="d-name">
                  <div class="d-avatar ${isOnline(d) ? 'on' : ''}" title="${isOnline(d) ? 'Онлайн' : 'Не в сети'}"><svg viewBox="0 0 24 24"><rect x="3" y="4" width="18" height="12" rx="2"/><path d="M8 20h8M12 16v4"/></svg><span class="d-dot"></span></div>
                  <div class="d-text">
                    <input class="inline-edit" value="${esc(d.name)}" data-f="name" title="Название экрана — нажмите, чтобы изменить">
                    <div class="muted small d-meta">${isOnline(d) ? '<span class="ok-text">онлайн</span>' : `<span title="Последняя связь">${d.lastSeen ? `был ${esc(fmtDateTime(fromSqlUtc(d.lastSeen)))}` : 'не в сети'}</span>`}
                      · ${esc([d.platform, d.appVersion].filter(Boolean).join(' ') || '—')}${d.ip ? ` · ${esc(d.ip)}` : ''}</div>
                    ${d.over ? `<div class="small warn-text">${d.over === 'frozen' ? 'нет лицензии, без обновлений' : 'не хватает лицензии'}</div>` : ''}
                  </div>
                </div>
                <select data-f="groupId" title="Группа">${options(groups, d.groupId, '— без группы —')}</select>
                <select data-f="playlistId" title="Плейлист">${playlistOptions(playlists, folders, d.playlistId, NO_PLAYLIST)}</select>
                ${playingCell(d)}
                ${soundBtn(d)}
                <button class="danger icon" data-del title="Удалить экран"><svg viewBox="0 0 24 24"><path d="M4 7h16M10 11v6M14 11v6M6 7l1 12a2 2 0 0 0 2 2h6a2 2 0 0 0 2-2l1-12M9 7V4h6v3"/></svg></button>
              </div>`).join('')}
          </div>
          <p class="muted small">Если экрану выбран плейлист, он играет всегда, вместо расписания группы.</p>`}
        </section>
      </div>
    </div>
    <dialog id="pair-dlg">
      <form id="pair" class="rule-form">
        <div class="ep-head"><h3>Добавить экран${curGroup ? ` в группу «${esc(curGroup.name)}»` : ''}</h3>
          <button type="button" class="ep-x" data-x title="Закрыть">${ic('close')}</button></div>
        <label class="fld"><span>Код с экрана</span><input name="code" class="code-input" autocomplete="off" spellcheck="false" required></label>
        <label class="fld"><span>Название</span><input name="name" placeholder="Например, «Холл 1»"></label>
        <label class="fld"><span>Группа</span><select name="groupId">${options(groups, pairGroup, '— без группы —')}</select></label>
        <label class="fld"><span>Плейлист</span><select name="playlistId">${playlistOptions(playlists, folders, null, NO_PLAYLIST)}</select></label>
        <details class="help"><summary>Где взять код</summary>
          <p>Запустите плеер: через несколько секунд он покажет код. В одной сети с сервером экран сам появится
          в разделе «Экраны», в «Ожидают подключения». В другой сети код состоит из 8 символов: введите его здесь.
          Для таких экранов у сервера должен быть <a href="#settings/address">внешний адрес</a>.</p></details>
        <p class="error" role="alert"></p>
        <div class="ask-actions"><button type="button" class="secondary" data-x>Отмена</button><button>Добавить</button></div>
      </form>
    </dialog>`;
  const pairDlg = $('#pair-dlg', view);
  const openPair = (code = '') => {
    pairForm.code.value = code;
    $('.error', pairForm).textContent = '';
    pairDlg.showModal();
    pairForm.elements[code ? 'name' : 'code'].focus();
  };
  pageActions(`<button id="add-display">Добавить экран</button>`);
  $('#add-display').onclick = () => openPair();
  pairDlg.querySelectorAll('[data-x]').forEach((b) => (b.onclick = () => pairDlg.close()));

  // ----- группы -----
  view.querySelectorAll('#dgroups li[data-dgroup]').forEach((li) => {
    li.onclick = () => {
      displayGroup = li.dataset.dgroup;
      localStorage.setItem('displayGroup', displayGroup);
      route();
    };
    if (li.dataset.dgroup !== 'all') {
      dropTarget(li, DISPLAY_DND, async (did) => {
        const groupId = li.dataset.dgroup === 'none' ? null : Number(li.dataset.dgroup);
        await api(`/displays/${did}`, { method: 'PUT', body: { groupId } });
        const g = groups.find((x) => x.id === groupId);
        toast(g ? `Перемещено в «${g.name}»` : 'Перемещено в «Без группы»');
        route();
      });
    }
  });
  $('#add-group', view).onclick = () =>
    inlineInput((li) => $('#dgroups', view).prepend(li), {
      placeholder: 'Название группы',
      onSubmit: async (name) => {
        const { id } = await api('/groups', { method: 'POST', body: { name } });
        displayGroup = String(id); // сразу открываем — можно привязывать экраны в неё
        localStorage.setItem('displayGroup', displayGroup);
        route();
      },
    });
  view.querySelectorAll('[data-grename]').forEach((b) => (b.onclick = safe(async (e) => {
    e.stopPropagation();
    await renameFolder('/groups', groups.find((x) => x.id === Number(b.dataset.grename)));
  })));
  view.querySelectorAll('[data-gdel]').forEach((b) => (b.onclick = safe(async (e) => {
    e.stopPropagation();
    const g = groups.find((x) => x.id === Number(b.dataset.gdel));
    const parts = [];
    if (g.displays) parts.push(`экраны (${g.displays}) попадут в «Без группы»`);
    if (g.schedules) parts.push(`правила расписания этой группы (${g.schedules}) будут удалены`);
    if (!(await askConfirm(`Удалить группу «${g.name}»?`, { text: parts.length ? `Вместе с ней: ${parts.join('; ')}.` : 'Группа пустая.' }))) return;
    await api(`/groups/${g.id}`, { method: 'DELETE' });
    route();
  })));

  // ----- ожидающие подключения: обновляются, пока открыта страница -----
  const pendingBox = $('#pending', view);
  const pairForm = $('#pair', view);
  const renderPending = (list) => {
    pendingBox.innerHTML = list.length ? `
      <div class="pending">
        <div class="pending-title"><span class="pulse"></span>Ожидают подключения (${list.length})</div>
        ${list.map((p) => p.connecting ? `
          <div class="pending-row">
            <code class="pending-code">${esc(p.code)}</code>
            <span class="muted small grow">«${esc(p.name)}» подключается по внешнему адресу сервера. Если экран не появился
              за минуту, проверьте этот адрес <a href="#settings/address">в настройках</a></span>
          </div>` : `
          <div class="pending-row">
            <code class="pending-code">${esc(p.code)}</code>
            <span class="muted small grow">${esc([p.platform, p.appVersion].filter(Boolean).join(' ') || 'плеер')}${p.ip ? ` · ${esc(p.ip)}` : ''}</span>
            <button data-pending="${esc(p.code)}">Добавить</button>
          </div>`).join('')}
        ${list.some((p) => !p.connecting) ? '<p class="muted small" style="margin:6px 0 0">Сверьте код с кодом на экране.</p>' : ''}
      </div>` : '';
    pendingBox.querySelectorAll('[data-pending]').forEach((b) => (b.onclick = () => openPair(b.dataset.pending)));
  };
  let pendingKey = '';
  let connecting = 0;
  const loadPending = async () => {
    if (!pendingBox.isConnected) return stopPending();
    try {
      const list = await api('/displays/pending');
      const wasConnecting = connecting;
      connecting = list.filter((p) => p.connecting).length;
      // Экран подключился: обновляем список, если окно добавления закрыто.
      if (connecting < wasConnecting && !pairDlg.open) return route();
      const key = JSON.stringify(list.map((p) => [p.id, p.code, p.ip]));
      if (key !== pendingKey) {
        pendingKey = key;
        renderPending(list);
      }
    } catch {}
  };
  stopPending();
  pendingTimer = setInterval(loadPending, 5000);
  loadPending();

  const sendPair = async () => {
    const f = Object.fromEntries(new FormData(pairForm));
    const send = () => api('/displays/pair', { method: 'POST', body: f });
    let r;
    try {
      r = await send();
    } catch (ex) {
      if (!ex.data?.askPublicUrl) throw ex;
      const url = await askDialog({
        title: 'Внешний адрес сервера',
        input: { value: suggestPublicUrl(), placeholder: 'https://tveasy.example.ru' },
        text: 'Этот экран в другой сети. По какому адресу сервер открывается из интернета?',
        ok: 'Сохранить и подключить',
      });
      if (!url) return;
      await api('/public-url', { method: 'PUT', body: { url } });
      r = await send();
    }
    toast(r.connecting ? 'Код принят, экран подключается' : 'Экран добавлен');
    route();
  };
  pairForm.onsubmit = async (e) => {
    e.preventDefault();
    $('.error', pairForm).textContent = '';
    try {
      await sendPair();
    } catch (ex) {
      $('.error', pairForm).textContent = ex.message;
    }
  };

  view.querySelectorAll('.drow[data-id]').forEach((tr) => {
    const save = safe(async () => {
      await api(`/displays/${tr.dataset.id}`, {
        method: 'PUT',
        body: {
          name: $('[data-f=name]', tr).value,
          groupId: $('[data-f=groupId]', tr).value || null,
          playlistId: $('[data-f=playlistId]', tr).value || null,
        },
      });
      toast('Сохранено');
      route(); // счётчики групп и фильтр могли измениться
    });
    $('[data-f=name]', tr).onchange = save;
    $('[data-f=groupId]', tr).onchange = save;
    $('[data-f=playlistId]', tr).onchange = save;
    const open = $('[data-open]', tr);
    if (open) {
      open.onclick = () => {
        currentPlaylist = Number(open.dataset.open);
        location.hash = '#playlists';
      };
    }
    const snd = $('[data-snd]', tr);
    snd.onclick = safe(async () => {
      const d = allDisplays.find((x) => x.id === Number(tr.dataset.id));
      const muted = !d.muted;
      snd.disabled = true;
      try {
        await api(`/displays/${d.id}`, { method: 'PUT', body: { muted } });
      } finally {
        snd.disabled = false;
      }
      d.muted = muted ? 1 : 0;
      const fresh = document.createElement('div');
      fresh.innerHTML = soundBtn(d);
      const b = fresh.firstElementChild;
      snd.className = b.className;
      snd.title = b.title;
      snd.setAttribute('aria-pressed', b.getAttribute('aria-pressed'));
      snd.innerHTML = b.innerHTML;
      toast(`«${d.name}»: ${muted ? 'звук выключен' : 'звук включён'} — экран применит в течение 30 секунд`);
    });
    $('[data-del]', tr).onclick = safe(async () => {
      if (!(await askConfirm('Удалить экран?', { text: 'Устройство покажет новый код привязки — его можно будет добавить заново.' }))) return;
      await api(`/displays/${tr.dataset.id}`, { method: 'DELETE' });
      route();
    });
    const handle = $('.handle', tr);
    handle.onmousedown = () => (tr.draggable = true);
    handle.onmouseup = () => (tr.draggable = false);
    tr.ondragstart = (e) => {
      e.dataTransfer.setData(DISPLAY_DND, tr.dataset.id);
      e.dataTransfer.effectAllowed = 'move';
      tr.classList.add('dragging');
    };
    tr.ondragend = () => {
      tr.draggable = false;
      tr.classList.remove('dragging');
    };
  });
}

// ---------------- Медиа ----------------
const MEDIA_SORTS = {
  'date-desc': { label: 'Сначала новые', cmp: (a, b) => b.id - a.id },
  'date-asc': { label: 'Сначала старые', cmp: (a, b) => a.id - b.id },
  'name-asc': { label: 'По имени: А → Я', cmp: (a, b) => a.name.localeCompare(b.name, 'ru', { numeric: true }) },
  'name-desc': { label: 'По имени: Я → А', cmp: (a, b) => b.name.localeCompare(a.name, 'ru', { numeric: true }) },
  // Сначала истёкшие (недавно истёкшие выше), затем со сроком — кто раньше истечёт, в конце бессрочные.
  expired: {
    label: 'Сначала с истёкшим сроком',
    cmp: (a, b) => {
      const rank = (m) => (m.expired ? 0 : m.expiresAt ? 1 : 2);
      const t = (m) => new Date(m.expiresAt).getTime();
      return rank(a) - rank(b)
        || (a.expired ? t(b) - t(a) : a.expiresAt ? t(a) - t(b) : 0)
        || b.id - a.id;
    },
  },
};
let mediaSort = MEDIA_SORTS[localStorage.getItem('mediaSort')] ? localStorage.getItem('mediaSort') : 'date-desc';

// ---------- Срок действия: «чип» и всплывающий календарь ----------
const MONTHS = ['январь', 'февраль', 'март', 'апрель', 'май', 'июнь', 'июль', 'август', 'сентябрь', 'октябрь', 'ноябрь', 'декабрь'];
const DAY = 86400000;
const startOfDay = (d) => new Date(d.getFullYear(), d.getMonth(), d.getDate());
const sameDay = (a, b) => a && b && startOfDay(a).getTime() === startOfDay(b).getTime();
const fmtShort = (d) => {
  const opt = { day: 'numeric', month: 'short' };
  if (d.getFullYear() !== new Date().getFullYear()) opt.year = 'numeric';
  return `${d.toLocaleDateString('ru-RU', opt).replace(/\.|\s?г\.?$/g, '')}, ${d.toLocaleTimeString('ru-RU', { hour: '2-digit', minute: '2-digit' })}`;
};
function plural(n, one, few, many) {
  const a = Math.abs(n) % 100, b = a % 10;
  return a > 10 && a < 20 ? many : b === 1 ? one : b >= 2 && b <= 4 ? few : many;
}
/** «через 3 дня» / «через 5 ч» / «сегодня». */
function fmtLeft(d) {
  const ms = d - new Date();
  if (ms <= 0) return 'истёк';
  const days = Math.round((startOfDay(d) - startOfDay(new Date())) / DAY);
  if (days === 0) { const h = Math.max(1, Math.round(ms / 3600000)); return `через ${h} ч`; }
  if (days === 1) return 'завтра';
  return `через ${days} ${plural(days, 'день', 'дня', 'дней')}`;
}
/** Кнопка в строке файла: бессрочно / до … / истёк. */
function expiryChip(m) {
  if (!m.expiresAt) return `<button type="button" class="exp-btn none" data-exp title="Задать срок показа">${ic('infinity')}<span>Бессрочно</span></button>`;
  const d = new Date(m.expiresAt);
  if (m.expired) return `<button type="button" class="exp-btn over" data-exp title="Срок истёк ${esc(fmtDateTime(d))}">${ic('alert')}<span><b>истёк</b><small>${esc(fmtShort(d))}</small></span></button>`;
  const soon = d - new Date() < 3 * DAY;
  return `<button type="button" class="exp-btn ${soon ? 'soon' : 'set'}" data-exp title="Показывать до ${esc(fmtDateTime(d))}">${ic('calendar')}<span><b>до ${esc(fmtShort(d))}</b><small>${fmtLeft(d)}</small></span></button>`;
}

/**
 * Всплывающий выбор срока у кнопки anchor.
 * → Promise: Date (новый срок), null (бессрочно) или undefined (отмена).
 */
function pickExpiry(anchor, currentIso, { title = 'Показывать до' } = {}) {
  document.querySelector('.exp-pop')?.dispatchEvent(new Event('cancel'));
  const now = new Date();
  let sel = currentIso ? new Date(currentIso) : null;
  let time = sel ? `${String(sel.getHours()).padStart(2, '0')}:${String(sel.getMinutes()).padStart(2, '0')}` : '23:59';
  let month = startOfDay(sel || now); month.setDate(1);
  const endOf = (d) => { const [h, mi] = time.split(':').map(Number); const r = new Date(d); r.setHours(h, mi, 0, 0); return r; };
  const addDays = (n) => { const d = startOfDay(now); d.setDate(d.getDate() + n); return d; };
  const addMonths = (n) => { const d = startOfDay(now); d.setMonth(d.getMonth() + n); return d; };
  const presets = [
    ['Сегодня', () => addDays(0)], ['Завтра', () => addDays(1)], ['Неделя', () => addDays(7)],
    ['2 недели', () => addDays(14)], ['Месяц', () => addMonths(1)], ['3 месяца', () => addMonths(3)],
  ];

  const pop = document.createElement('div');
  pop.className = 'exp-pop';
  pop.setAttribute('role', 'dialog');
  document.body.append(pop);

  const render = () => {
    const first = new Date(month);
    const lead = (first.getDay() + 6) % 7; // понедельник — первый
    const daysIn = new Date(month.getFullYear(), month.getMonth() + 1, 0).getDate();
    const cells = [];
    for (let i = 0; i < lead; i++) cells.push('<span></span>');
    for (let d = 1; d <= daysIn; d++) {
      const day = new Date(month.getFullYear(), month.getMonth(), d);
      const past = day < startOfDay(now);
      const cls = [sameDay(day, now) && 'today', sameDay(day, sel) && 'sel', past && 'past', [5, 6].includes((day.getDay() + 6) % 7) && 'we'].filter(Boolean).join(' ');
      cells.push(`<button type="button" class="${cls}" data-day="${d}" ${past ? 'disabled' : ''}>${d}</button>`);
    }
    const result = sel ? endOf(sel) : null;
    const prevDisabled = month <= new Date(now.getFullYear(), now.getMonth(), 1);
    pop.innerHTML = `
      <div class="ep-head"><b>${esc(title)}</b>
        <button type="button" class="ep-x" data-close title="Закрыть">${ic('close')}</button></div>
      <div class="ep-presets">${presets.map(([l, f], i) => `<button type="button" data-preset="${i}" class="${sel && sameDay(f(), sel) ? 'on' : ''}">${l}</button>`).join('')}</div>
      <div class="ep-cal">
        <div class="ep-month">
          <button type="button" data-nav="-1" ${prevDisabled ? 'disabled' : ''} title="Предыдущий месяц">${ic('left')}</button>
          <span>${MONTHS[month.getMonth()]} ${month.getFullYear()}</span>
          <button type="button" data-nav="1" title="Следующий месяц">${ic('right')}</button>
        </div>
        <div class="ep-week">${['Пн', 'Вт', 'Ср', 'Чт', 'Пт', 'Сб', 'Вс'].map((w) => `<span>${w}</span>`).join('')}</div>
        <div class="ep-days">${cells.join('')}</div>
      </div>
      <div class="ep-time">
        <input type="time" data-time value="${time}" step="60" title="Время окончания показа">
        <div class="ep-times">${['09:00', '18:00', '23:59'].map((t) => `<button type="button" data-t="${t}" class="${t === time ? 'on' : ''}">${t}</button>`).join('')}</div>
      </div>
      <div class="ep-summary ${result && result <= now ? 'bad' : ''}">${result
        ? `${ic('calendar')}<span>до <b>${esc(fmtShort(result))}</b> · ${result <= now ? 'это время уже прошло' : fmtLeft(result)}</span>`
        : `${ic('infinity')}<span>Сейчас: <b>бессрочно</b> — выберите дату</span>`}</div>
      <div class="ep-foot">
        ${currentIso ? `<button type="button" class="link" data-forever title="Убрать срок — показывать всегда">${ic('infinity')} Бессрочно</button>` : ''}
        <span class="grow"></span>
        <button type="button" class="secondary" data-close>Отмена</button>
        <button type="button" data-apply ${result ? '' : 'disabled'}>Применить</button>
      </div>`;
  };

  const place = () => {
    const r = anchor.getBoundingClientRect();
    const w = pop.offsetWidth, h = pop.offsetHeight;
    let left = Math.min(Math.max(8, r.right - w), innerWidth - w - 8);
    let top = r.bottom + 8;
    if (top + h > innerHeight - 8) top = Math.max(8, r.top - h - 8);
    pop.style.left = `${left}px`;
    pop.style.top = `${top}px`;
  };

  return new Promise((resolve) => {
    const done = (v) => {
      pop.remove();
      document.removeEventListener('mousedown', outside, true);
      document.removeEventListener('keydown', onKey, true);
      removeEventListener('resize', place);
      removeEventListener('scroll', place, true);
      anchor.classList.remove('open');
      resolve(v);
    };
    const outside = (e) => { if (!pop.contains(e.target) && !anchor.contains(e.target)) done(undefined); };
    const onKey = (e) => {
      if (e.key === 'Escape') { e.preventDefault(); done(undefined); }
      if (e.key === 'Enter' && sel && e.target.tagName !== 'BUTTON') { e.preventDefault(); done(endOf(sel)); }
    };
    pop.addEventListener('cancel', () => done(undefined));
    pop.addEventListener('click', (e) => {
      const b = e.target.closest('button');
      if (!b || b.disabled) return;
      if (b.dataset.close != null) return done(undefined);
      if (b.dataset.forever != null) return done(null);
      if (b.dataset.apply != null) return done(endOf(sel));
      if (b.dataset.nav) month = new Date(month.getFullYear(), month.getMonth() + Number(b.dataset.nav), 1);
      if (b.dataset.day) sel = new Date(month.getFullYear(), month.getMonth(), Number(b.dataset.day));
      if (b.dataset.preset) { sel = presets[b.dataset.preset][1](); month = new Date(sel.getFullYear(), sel.getMonth(), 1); }
      if (b.dataset.t) time = b.dataset.t;
      render(); place();
    });
    pop.addEventListener('change', (e) => {
      if (e.target.dataset.time != null && e.target.value) { time = e.target.value; render(); place(); }
    });
    document.addEventListener('mousedown', outside, true);
    document.addEventListener('keydown', onKey, true);
    addEventListener('resize', place);
    addEventListener('scroll', place, true);
    anchor.classList.add('open');
    render(); place();
    $('[data-apply]:not([disabled])', pop)?.focus();
  });
}

const fmtDateTime = (v) => (v ? new Date(v).toLocaleString('ru-RU', { dateStyle: 'short', timeStyle: 'short' }) : '');
/** created_at из SQLite хранится в UTC без суффикса. */
const fromSqlUtc = (v) => (v ? `${v.replace(' ', 'T')}Z` : null);

// ---------------- Загрузка файлов с прогрессом ----------------
let uploadingNow = false; // идёт загрузка — предупреждаем при закрытии вкладки
let uploadReport = null; // итог последней загрузки: виден, пока его не скроют или не выберут новые файлы

/** POST /media через XMLHttpRequest: у fetch нет событий прогресса отправки. */
function uploadMedia(fd, onProgress, onSent) {
  return new Promise((resolve, reject) => {
    const xhr = new XMLHttpRequest();
    xhr.open('POST', '/api/admin/media');
    if (token) xhr.setRequestHeader('Authorization', `Bearer ${token}`);
    xhr.upload.onprogress = (e) => e.lengthComputable && onProgress(e.loaded / e.total);
    xhr.upload.onload = onSent;
    xhr.onload = () => {
      let data = null;
      try { data = JSON.parse(xhr.responseText); } catch { /* не JSON */ }
      if (xhr.status === 401) {
        logout();
        reject(new Error('Требуется вход'));
      } else if (xhr.status >= 200 && xhr.status < 300) resolve(data);
      else reject(Object.assign(new Error(data?.error || xhr.statusText || 'Ошибка загрузки'), { data }));
    };
    xhr.onerror = () => reject(new Error('Нет связи с сервером'));
    xhr.send(fd);
  });
}

const UP_ICON = {
  image: '<svg viewBox="0 0 24 24"><rect x="3" y="4" width="18" height="16" rx="2"/><circle cx="9" cy="10" r="2"/><path d="m21 16-5-5-9 9"/></svg>',
  video: '<svg viewBox="0 0 24 24"><rect x="3" y="5" width="14" height="14" rx="2"/><path d="m17 10 4-2v8l-4-2"/></svg>',
};
const upPct = (e) => (e.status === 'done' || e.status === 'processing' ? 100 : e.status === 'wait' || e.status === 'skipped' ? 0 : Math.round(e.progress * 100));
function upEntryInner(e) {
  const pct = upPct(e);
  const status = {
    wait: 'Ожидает',
    upload: `${pct}%`,
    processing: 'Обработка…',
    done: '✓ Готово',
    skipped: 'Пропущен',
    error: 'Ошибка',
  }[e.status];
  const size = e.file.size;
  const sub = e.status === 'upload'
    ? `${fmtSize(size * e.progress)} из ${fmtSize(size)}`
    : `${fmtSize(size)}${e.note ? ` · ${esc(e.note)}` : ''}`;
  return `
    <div class="up-icon">${e.file.type.startsWith('video/') ? UP_ICON.video : UP_ICON.image}</div>
    <div class="up-main">
      <div class="row nowrap up-top">
        <span class="up-name grow" title="${esc(e.name)}">${esc(e.name)}${e.name !== e.file.name ? ` <span class="muted">(было: ${esc(e.file.name)})</span>` : ''}</span>
        <span class="up-status">${status}</span>
      </div>
      <div class="bar"><div class="bar-fill" style="width:${pct}%"></div></div>
      <div class="muted small">${sub}</div>
    </div>`;
}
/** Общий итог: сколько файлов обработано и сколько байт отправлено. */
function upTotals(entries) {
  const total = entries.reduce((a, e) => a + e.file.size, 0) || 1;
  let sent = 0;
  for (const e of entries) {
    if (['done', 'processing', 'skipped', 'error'].includes(e.status)) sent += e.file.size;
    else if (e.status === 'upload') sent += e.file.size * e.progress;
  }
  const finished = entries.filter((e) => ['done', 'skipped', 'error'].includes(e.status)).length;
  return { pct: Math.round((sent / total) * 100), finished, total };
}
function upPanelHtml(entries, { final = false } = {}) {
  return `
    <div class="upload-panel ${final ? 'final' : ''}">
      <div class="row nowrap up-head">
        <span class="grow" data-up-total></span>
        ${final ? '<button class="link" data-up-hide>Скрыть</button>' : ''}
      </div>
      <div class="bar bar-lg"><div class="bar-fill" data-up-bar></div></div>
      <ul class="up-list">${entries.map((e, i) => `<li class="up-item up-${e.status}" data-up="${i}">${upEntryInner(e)}</li>`).join('')}</ul>
    </div>`;
}
function upPaintTotal(panel, entries, { final = false } = {}) {
  const t = upTotals(entries);
  const n = (s) => entries.filter((e) => e.status === s).length;
  let text;
  if (final) {
    text = `Загружено: <b>${n('done')}</b> из ${entries.length}` +
      (n('skipped') ? ` · пропущено: ${n('skipped')}` : '') + (n('error') ? ` · <span class="error">ошибок: ${n('error')}</span>` : '');
  } else text = `Загрузка: <b>${t.finished}</b> из ${entries.length} файлов · <b>${t.pct}%</b>`;
  const el = $('[data-up-total]', panel);
  if (el) el.innerHTML = text;
  const bar = $('[data-up-bar]', panel);
  if (bar) bar.style.width = `${final ? 100 : t.pct}%`;
}

// ---------------- Место на сервере ----------------
/** Занято и свободно: s — ответ /storage. Лимит есть только у облачного сервера. */
function storageBar(s) {
  if (s.limit == null) return '';
  const pct = s.limit ? Math.min(100, (s.used / s.limit) * 100) : 100;
  return `<div class="bar bar-lg storage-bar ${pct >= 90 ? 'full' : ''}" role="img" aria-label="Занято ${Math.round(pct)}%"><div class="bar-fill" style="width:${pct}%"></div></div>`;
}
function storageCard(s, isOwner) {
  const over = s.limit != null && s.used > s.limit;
  return `
    <section class="card" id="storage-card">
      <h2>Место для файлов</h2>
      <div class="license-stats">
        <div><span class="muted small">Занято</span><b>${fmtSize(s.used)}${s.limit != null ? ` из ${fmtSize(s.limit)}` : ''}</b></div>
        ${s.free != null ? `<div><span class="muted small">${s.limit != null ? 'Свободно' : 'Свободно на диске'}</span><b>${fmtSize(s.free)}</b></div>` : ''}
      </div>
      ${storageBar(s)}
      ${over ? `<p class="warn-text">Файлов больше, чем места. Показ на экранах продолжается, но новые файлы не загрузить,
        пока вы не удалите лишние или не добавите место.</p>` : ''}
      <p class="muted small">${s.limit == null ? 'Сервер работает на вашем оборудовании: лимита нет, место ограничено только диском.'
        : isOwner ? 'Добавить место можно ключом: введите его в карточке «Лицензия».' : 'Добавить место может главный администратор.'}</p>
      ${s.used ? '<div class="row"><button class="secondary" id="storage-clean">Выбрать файлы для удаления</button></div>' : ''}
    </section>`;
}
/**
 * Выбор файлов для удаления. need — сколько байт не хватает (0 — просто освободить место), name — файл,
 * который не поместился. Заранее ничего не отмечено: что удалить, решает пользователь.
 * → true, если файлы удалены.
 */
async function askCleanup({ need = 0, name = '' } = {}) {
  const files = await api('/storage/candidates');
  if (!files.length) {
    toast('Удалять нечего: файлов на сервере нет');
    return false;
  }
  const dlg = $('#ask');
  const why = (m) => (m.expired ? 'срок показа истёк' : m.playlists ? `в плейлистах: ${m.playlists}` : 'нет ни в одном плейлисте');
  dlg.innerHTML = `<form method="dialog" class="ask">
    <div class="ask-body">
      <h3>${need ? 'Не хватает места' : 'Освободить место'}</h3>
      <p class="ask-text">${need ? `${name ? `Файл «${esc(name)}» не помещается: ` : ''}нужно освободить ещё ${fmtSize(need)}. ` : ''}Отметьте файлы,
        которые можно удалить. Сначала идут файлы с истёкшим сроком и те, что не используются, затем самые старые.</p>
      <ul class="clean-list">${files.map((m) => `<li><label><input type="checkbox" value="${m.id}" data-size="${m.size}">
        <span class="clean-name">${esc(m.name)}<small class="muted">${why(m)} · загружен ${esc(new Date(fromSqlUtc(m.createdAt)).toLocaleDateString('ru-RU'))}</small></span>
        <span class="muted small">${fmtSize(m.size)}</span></label></li>`).join('')}</ul>
      <p class="small" data-sum></p>
    </div>
    <div class="ask-actions">
      <button type="button" class="secondary" data-cancel>Отмена</button>
      <button value="ok" class="danger-solid" data-ok>Удалить</button>
    </div>
  </form>`;
  dlg.classList.add('wide');
  const chosen = () => [...dlg.querySelectorAll('.clean-list input:checked')];
  const paint = () => {
    const c = chosen();
    const sum = c.reduce((a, x) => a + Number(x.dataset.size), 0);
    $('[data-ok]', dlg).disabled = !c.length;
    $('[data-sum]', dlg).innerHTML = `Выбрано: <b>${c.length}</b>, освободится <b>${c.length ? fmtSize(sum) : '0'}</b>${need ? (sum >= need ? '. Этого хватит' : `. Нужно ещё ${fmtSize(need - sum)}`) : ''}.`;
  };
  $('.clean-list', dlg).onchange = paint;
  paint();
  const ok = await new Promise((resolve) => {
    $('[data-cancel]', dlg).onclick = () => dlg.close('');
    dlg.onclose = () => {
      dlg.onclose = null;
      resolve(dlg.returnValue === 'ok');
    };
    dlg.returnValue = '';
    dlg.showModal();
  });
  const ids = chosen().map((x) => Number(x.value));
  dlg.classList.remove('wide');
  if (!ok || !ids.length) return false;
  const used = files.filter((m) => ids.includes(m.id) && m.playlists).length;
  if (used && !(await askConfirm(`Удалить файлы (${ids.length})?`, { text: `Из них ${used} ${plural(used, 'стоит', 'стоят', 'стоят')} в плейлистах и ${plural(used, 'пропадёт', 'пропадут', 'пропадут')} с экранов. Отменить это нельзя.` }))) return false;
  const r = await api('/media/delete', { method: 'POST', body: { ids } });
  toast(`Удалено файлов: ${r.deleted}${r.playlistsAffected ? ` · изменено плейлистов: ${r.playlistsAffected}` : ''}`);
  return true;
}

let mediaFolder = localStorage.getItem('mediaFolder') || 'all'; // 'all' | 'none' | id папки
const mediaSelected = new Set(); // выбранные галочками файлы (id)
let mediaOnlyExpired = false; // фильтр «только с истёкшим сроком»
const MEDIA_DND = 'application/x-media';

async function viewMedia(view) {
  const [all, folders, space] = await Promise.all([api('/media'), api('/media-folders'), api('/storage').catch(() => null)]);
  if (!['all', 'none'].includes(mediaFolder) && !folders.some((f) => String(f.id) === mediaFolder)) mediaFolder = 'all';
  const curFolder = folders.find((f) => String(f.id) === mediaFolder) || null;
  const tree = folderTree(folders);
  // Папка показывает и файлы своих подпапок.
  const viewIds = curFolder ? new Set(tree.subtree(curFolder.id)) : null;
  const inView = (m) => mediaFolder === 'all' || (mediaFolder === 'none' ? m.folderId == null : viewIds.has(m.folderId));
  const total = (fid) => { const ids = new Set(tree.subtree(fid)); return all.filter((m) => ids.has(m.folderId)).length; };
  const mCollapsed = new Set(JSON.parse(localStorage.getItem('collapsedMediaFolders') || '[]'));
  // Ветка с открытой папкой всегда раскрыта.
  for (let f = curFolder && tree.byId.get(curFolder.parentId); f; f = tree.byId.get(f.parentId)) mCollapsed.delete(String(f.id));
  const inFolder = all.filter(inView);
  const expiredCount = inFolder.filter((m) => m.expired).length;
  if (!expiredCount) mediaOnlyExpired = false;
  const media = inFolder.filter((m) => !mediaOnlyExpired || m.expired).sort(MEDIA_SORTS[mediaSort].cmp);
  const title = mediaFolder === 'all' ? 'Все файлы' : mediaFolder === 'none' ? 'Без папки' : curFolder.name;

  const sideItem = (key, label, count, f, depth = 0) => {
    const hasKids = f && tree.kids(f.id).length > 0;
    const open = hasKids && !mCollapsed.has(key);
    return `
    <li data-mfolder="${key}" class="tree-item${key === mediaFolder ? ' active' : ''}${f ? ' tree-folder' : ''}${depth ? ' nested' : ''}" style="--depth:${depth}" ${f ? 'draggable="true"' : ''}>
      <span class="twisty" ${hasKids ? 'data-twisty' : ''}>${hasKids ? ic('chevron', 'chev' + (open ? ' open' : '')) : ''}</span>
      ${ic(f ? (key === mediaFolder ? 'folderOpen' : 'folder') : key, 'fi')}<span class="grow">${esc(label)}</span>
      ${f ? `<span class="folder-actions">
        <button class="link" data-fsub="${f.id}" title="Новая подпапка">${ic('folderPlus')}</button>
        <button class="link" data-frename="${f.id}" title="Переименовать папку">${ic('edit')}</button>
        <button class="link" data-fdel="${f.id}" title="Удалить папку">${ic('trash')}</button></span>` : ''}
      <span class="muted count">${count}</span>
    </li>`;
  };
  const branch = (pid, depth) => tree.kids(pid).map((f) =>
    sideItem(String(f.id), f.name, total(f.id), f, depth) + (mCollapsed.has(String(f.id)) ? '' : branch(f.id, depth + 1))).join('');

  view.innerHTML = `
    <div class="split">
      <section class="card">
        <h2>Папки</h2>
        <div class="row nowrap side-buttons">
          <button class="secondary grow" id="add-folder" title="Новая папка">+ Папка</button>
        </div>
        <ul class="list" id="mfolders">
          ${sideItem('all', 'Все файлы', all.length)}
          ${branch(null, 0)}
          ${sideItem('none', 'Без папки', all.filter((m) => m.folderId == null).length)}
        </ul>
        <p class="muted small">Перетащите файл в папку мышкой — отмеченные галочками переедут все сразу.
          Папку можно перетащить в другую папку или на «Все файлы» (наверх).</p>
        ${space?.limit != null ? `<div class="side-storage"><p class="muted small">Занято ${fmtSize(space.used)} из ${fmtSize(space.limit)}</p>${storageBar(space)}</div>` : ''}
      </section>
      <div class="stack">
        <div id="upload-list">${uploadReport ? upPanelHtml(uploadReport, { final: true }) : ''}</div>
        <section class="card">
          <div class="row" style="margin-bottom:14px">
            <h2 style="margin:0" class="grow">${esc(title)} (${media.length})</h2>
            ${expiredCount ? `<button type="button" class="exp-chip${mediaOnlyExpired ? ' active' : ''}" id="only-expired"
              title="${mediaOnlyExpired ? 'Показать все файлы' : 'Показать только файлы с истёкшим сроком'}">
              <span class="dot expired"></span>истёк срок: ${expiredCount}${mediaOnlyExpired ? ' <span class="x">✕</span>' : ''}</button>` : ''}
            <select id="sort">${Object.entries(MEDIA_SORTS).map(([k, v]) => `<option value="${k}" ${k === mediaSort ? 'selected' : ''}>${v.label}</option>`).join('')}</select>
          </div>
          ${mediaOnlyExpired ? `<div class="exp-banner">
            <span class="exp-text">Только файлы с истёкшим сроком — из плейлистов они уже убраны. Отметьте ненужные или удалите все сразу.</span>
            <button class="danger-solid" id="del-expired">${ic('trash')} Удалить все истёкшие (${expiredCount})</button>
          </div>` : ''}
          ${media.length === 0 ? '<p class="muted">Здесь пока пусто. Нажмите «Загрузить файлы» или перетащите их сюда с компьютера.</p>' : `
          <div class="bulk-bar" id="bulk">
            <span class="grow" id="bulk-text"></span>
            <button class="secondary" id="bulk-dl" title="Скачать выбранные файлы: несколько — одним архивом ZIP">${ic('download')} Скачать</button>
            <button class="secondary" id="bulk-exp" title="Задать срок показа выбранным файлам">${ic('calendar')} Срок…</button>
            <button class="danger" id="bulk-del" title="Удалить выбранные файлы"><svg viewBox="0 0 24 24"><path d="M4 7h16M10 11v6M14 11v6M6 7l1 12a2 2 0 0 0 2 2h6a2 2 0 0 0 2-2l1-12M9 7V4h6v3"/></svg> Удалить</button>
            <button class="link" id="bulk-clear">Снять выбор</button>
            ${folders.length ? `<div class="move-chips">
              <span class="muted small">Переместить в:</span>
              ${[...tree.flat().map(({ f }) => [String(f.id), tree.path(f.id), 'folder']), ['none', 'Без папки', 'none']]
                .filter(([k]) => k !== mediaFolder)
                .map(([k, name, icon]) => `<button type="button" class="move-chip" data-moveto="${k}" title="Переместить выбранные в «${esc(name)}»">${ic(icon)}<span>${esc(name)}</span></button>`).join('')}
            </div>` : ''}
          </div>
          <div class="table-scroll"><table class="media">
            <tr class="thead"><th class="check"><input type="checkbox" id="check-all" title="Выбрать все в списке"></th><th></th><th></th><th>Название</th><th>Показывать до</th><th></th></tr>
            ${media.map((m) => `
              <tr data-id="${m.id}" class="${m.expired ? 'expired' : ''}">
                <td class="check"><input type="checkbox" data-check></td>
                <td class="mark" title="${m.expired ? 'Срок действия истёк — файл убран из плейлистов' : ''}"><span class="dot ${m.expired ? 'expired' : 'none'}"></span></td>
                <td class="drag-cell">${m.type === 'image' ? `<img class="thumb clickable" data-preview loading="lazy" src="${fileUrl(m.id)}" title="Открыть">` : `<video class="thumb clickable" data-preview preload="metadata" muted src="${fileUrl(m.id)}#t=1" title="Открыть"></video>`}</td>
                <td class="name-cell">
                  <div class="row" style="gap:4px;flex-wrap:nowrap">
                    <button class="link file-name" data-preview title="Открыть">${esc(m.name)}</button>
                    <button class="link" data-rename title="Переименовать">${ic('edit')}</button>
                  </div>
                  <div class="muted small">${m.type === 'video' ? 'видео' : 'картинка'} · ${fmtSize(m.size)} · ${fmtDateTime(fromSqlUtc(m.createdAt))}</div>
                  ${m.folderId != null && m.folderId !== curFolder?.id && mediaFolder !== 'none' ? `<div class="folder-tag">${ic('folder')}${esc(tree.path(m.folderId))}</div>` : ''}
                  ${m.expired ? '<div class="expired-note">срок действия истёк</div>' : ''}
                </td>
                <td class="exp-cell">${expiryChip(m)}</td>
                <td class="row-actions"><button class="secondary icon" data-dl title="Скачать файл">${ic('download')}</button>
                  <button class="danger icon" data-del title="Удалить файл"><svg viewBox="0 0 24 24"><path d="M4 7h16M10 11v6M14 11v6M6 7l1 12a2 2 0 0 0 2 2h6a2 2 0 0 0 2-2l1-12M9 7V4h6v3"/></svg></button></td>
              </tr>`).join('')}
          </table></div>
          <p class="muted">Когда срок действия истекает, файл автоматически убирается из всех плейлистов и помечается красной точкой.
          Если потом продлить срок, файл нужно снова добавить в плейлист.</p>`}
        </section>
      </div>
    </div>`;

  // ----- папки -----
  /** Переносит файлы (id или массив id) в папку folderId (null — «Без папки»). */
  const moveTo = async (mediaIds, folderId) => {
    const list = [].concat(mediaIds).filter((id) => (all.find((m) => m.id === id)?.folderId ?? null) !== folderId);
    const where = `«${folderId != null ? tree.path(folderId) : 'Без папки'}»`;
    if (!list.length) return toast(`Уже в ${where}`);
    for (const id of list) await api(`/media/${id}`, { method: 'PUT', body: { folderId } });
    toast(list.length === 1 ? `Перемещено в ${where}` : `Перемещено файлов: ${list.length} → ${where}`);
    mediaSelected.clear();
    route();
  };
  view.querySelectorAll('#mfolders li[data-mfolder]').forEach((li) => {
    li.onclick = () => {
      mediaFolder = li.dataset.mfolder;
      localStorage.setItem('mediaFolder', mediaFolder);
      mediaSelected.clear();
      route();
    };
    if (li.dataset.mfolder !== 'all') {
      dropTarget(li, MEDIA_DND, (ids) => moveTo(ids.split(',').map(Number), li.dataset.mfolder === 'none' ? null : Number(li.dataset.mfolder)));
    }
    // Папку можно перетащить в другую папку или на «Все файлы» — наверх.
    if (li.dataset.mfolder !== 'none') {
      dropTarget(li, FOLDER_DND, async (fid) => {
        const parentId = li.dataset.mfolder === 'all' ? null : Number(li.dataset.mfolder);
        if (await moveFolder('/media-folders', folders, Number(fid), parentId)) {
          if (parentId != null) mCollapsed.delete(String(parentId));
          saveMCollapsed();
          route();
        }
      });
    }
    if (li.draggable) {
      li.ondragstart = (e) => { e.dataTransfer.setData(FOLDER_DND, li.dataset.mfolder); e.dataTransfer.effectAllowed = 'move'; };
    }
    const tw = $('[data-twisty]', li);
    if (tw) tw.onclick = (e) => {
      e.stopPropagation();
      const k = li.dataset.mfolder;
      if (mCollapsed.has(k)) mCollapsed.delete(k); else mCollapsed.add(k);
      saveMCollapsed();
      route();
    };
  });
  function saveMCollapsed() { localStorage.setItem('collapsedMediaFolders', JSON.stringify([...mCollapsed])); }
  view.querySelectorAll('#mfolders [data-fsub]').forEach((b) => (b.onclick = safe(async (e) => {
    e.stopPropagation();
    const id = await addSubfolder('/media-folders', tree.byId.get(Number(b.dataset.fsub)));
    if (id == null) return;
    mediaFolder = String(id);
    localStorage.setItem('mediaFolder', mediaFolder);
    route();
  })));
  view.querySelectorAll('[data-frename]').forEach((b) => (b.onclick = safe(async (e) => {
    e.stopPropagation();
    await renameFolder('/media-folders', folders.find((x) => x.id === Number(b.dataset.frename)));
  })));
  view.querySelectorAll('[data-fdel]').forEach((b) => (b.onclick = safe(async (e) => {
    e.stopPropagation();
    await deleteFolder('/media-folders', folders.find((x) => x.id === Number(b.dataset.fdel)), 'Файлы');
  })));
  $('#add-folder', view).onclick = () =>
    inlineInput((li) => $('#mfolders', view).prepend(li), {
      placeholder: 'Название папки',
      onSubmit: async (name) => {
        const { id } = await api('/media-folders', { method: 'POST', body: { name } });
        mediaFolder = String(id); // сразу открываем новую папку — можно загружать в неё
        localStorage.setItem('mediaFolder', mediaFolder);
        route();
      },
    });

  const onlyExp = $('#only-expired', view);
  if (onlyExp) onlyExp.onclick = () => { mediaOnlyExpired = !mediaOnlyExpired; mediaSelected.clear(); route(); };
  $('#sort', view).onchange = (e) => {
    mediaSort = e.target.value;
    localStorage.setItem('mediaSort', mediaSort);
    route();
  };
  // ----- загрузка -----
  const upBox = $('#upload-list', view);
  const bindHide = () => {
    const hide = $('[data-up-hide]', upBox);
    if (hide) hide.onclick = () => { uploadReport = null; upBox.innerHTML = ''; };
  };
  if (uploadReport) { upPaintTotal(upBox, uploadReport, { final: true }); bindHide(); }
  const newEntries = (files) => files.map((f) => ({ file: f, name: f.name, status: 'wait', progress: 0, note: '' }));
  pageActions(`<input type="file" id="files" multiple accept="image/*,video/*" hidden>
    <button id="upload" title="${esc(curFolder ? `В папку «${tree.path(curFolder.id)}»` : 'В библиотеку, без папки')}">${ic('upload')} Загрузить файлы</button>`);
  const picker = $('#files');
  $('#upload').onclick = () => (uploadingNow ? toast('Дождитесь конца загрузки') : picker.click());
  picker.onchange = () => {
    const files = [...picker.files];
    picker.value = '';
    uploadFiles(files);
  };
  // Файлы с компьютера можно бросить в любое место страницы.
  const zone = $('.split', view);
  const hasFiles = (e) => e.dataTransfer.types.includes('Files');
  zone.ondragover = (e) => {
    if (!hasFiles(e)) return;
    e.preventDefault();
    e.dataTransfer.dropEffect = 'copy';
    zone.classList.add('file-drop');
  };
  zone.ondragleave = (e) => { if (!zone.contains(e.relatedTarget)) zone.classList.remove('file-drop'); };
  zone.ondrop = (e) => {
    if (!hasFiles(e)) return;
    e.preventDefault();
    zone.classList.remove('file-drop');
    if (uploadingNow) return toast('Дождитесь конца загрузки');
    const files = [...e.dataTransfer.files].filter((f) => /^(image|video)\//.test(f.type));
    if (!files.length) return toast('Подходят только картинки и видео');
    uploadFiles(files);
  };
  const uploadFiles = safe(async (files) => {
    if (!files.length) return;
    const entries = newEntries(files);
    uploadReport = null;
    uploadingNow = true;
    upBox.innerHTML = upPanelHtml(entries);
    const paint = (i) => {
      const li = upBox.querySelector(`[data-up="${i}"]`);
      if (li) {
        li.className = `up-item up-${entries[i].status}`;
        li.innerHTML = upEntryInner(entries[i]);
      }
      upPaintTotal(upBox, entries);
    };
    upPaintTotal(upBox, entries);
    const key = (n) => n.trim().toLocaleLowerCase('ru');
    const existing = new Set(all.map((m) => key(m.name))); // имена уникальны во всей библиотеке
    let skipAllDuplicates = false;
    try {
      for (const [i, f] of files.entries()) {
        const e = entries[i];
        let error = '';
        for (;;) {
          if (existing.has(key(e.name))) {
            if (skipAllDuplicates) {
              Object.assign(e, { status: 'skipped', note: 'такой файл уже есть' });
              break;
            }
            const answer = await askDuplicate(e.name, existing, error);
            error = '';
            if (answer.action === 'skip-all') skipAllDuplicates = true;
            if (answer.action !== 'rename') {
              Object.assign(e, { status: 'skipped', note: 'такой файл уже есть' });
              break;
            }
            e.name = answer.name;
          }
          const fd = new FormData();
          // Поля должны идти до файла.
          if (e.name !== f.name) fd.append('name', e.name);
          if (curFolder) fd.append('folderId', String(curFolder.id));
          fd.append('file', f);
          Object.assign(e, { status: 'upload', progress: 0 });
          paint(i);
          try {
            // Проверяем место до отправки, чтобы не ждать загрузку большого файла впустую.
            const now = space?.limit != null ? await api('/storage') : null;
            if (now && f.size > now.free) {
              throw Object.assign(new Error('Не хватает места'), { data: { shortage: now.used + f.size - now.limit } });
            }
            await uploadMedia(
              fd,
              (p) => { e.progress = p; paint(i); },
              () => { e.status = 'processing'; paint(i); },
            );
            existing.add(key(e.name));
            e.status = 'done';
            break;
          } catch (err) {
            if (/уже есть/.test(err.message)) {
              existing.add(key(e.name)); // кто-то успел загрузить такой же — спросим снова
              error = err.message;
              e.status = 'wait';
              continue;
            }
            if (err.data?.shortage) {
              e.status = 'wait';
              paint(i);
              if (await askCleanup({ need: err.data.shortage, name: e.name })) continue;
            }
            Object.assign(e, { status: 'error', note: err.message });
            break;
          }
        }
        paint(i);
      }
    } finally {
      uploadingNow = false;
      uploadReport = entries;
      const done = entries.filter((e) => e.status === 'done').length;
      await route(); // список файлов обновится, итог загрузки останется на месте
      toast(done === entries.length ? `Загружено: ${done}` : `Загружено: ${done} из ${entries.length}`);
    }
  });

  const setExpiry = async (id, expiresAt) => {
    const r = await api(`/media/${id}`, { method: 'PUT', body: { expiresAt } });
    toast(r.removedFromPlaylists ? `Срок истёк — убрано из плейлистов: ${r.removedFromPlaylists}` : 'Сохранено');
    route();
  };
  // ----- выбор нескольких файлов -----
  const ids = media.map((m) => m.id);
  for (const id of [...mediaSelected]) if (!ids.includes(id)) mediaSelected.delete(id); // только видимые
  const rowsById = new Map([...view.querySelectorAll('tr[data-id]')].map((tr) => [Number(tr.dataset.id), tr]));
  const syncSelection = () => {
    rowsById.forEach((tr, id) => {
      const on = mediaSelected.has(id);
      $('[data-check]', tr).checked = on;
      tr.classList.toggle('selected', on);
    });
    view.querySelector('.table-scroll table')?.classList.toggle('has-selection', mediaSelected.size > 0);
    const all = $('#check-all', view);
    if (all) {
      all.checked = mediaSelected.size > 0 && mediaSelected.size === ids.length;
      all.indeterminate = mediaSelected.size > 0 && mediaSelected.size < ids.length;
    }
    const bar = $('#bulk', view);
    if (bar) {
      const n = mediaSelected.size;
      bar.classList.toggle('active', n > 0);
      $('#bulk-text', view).innerHTML = n
        ? `Выбрано: <b>${n}</b>`
        : '<span class="muted" title="Shift+клик по галочке — выбрать диапазон">Отметьте файлы</span>';
      bar.querySelectorAll('button, select').forEach((el) => (el.disabled = n === 0));
    }
  };
  let lastChecked = null;
  rowsById.forEach((tr, id) => {
    $('[data-check]', tr).onclick = (e) => {
      const on = e.target.checked;
      // Shift+клик — выбрать (или снять) всё между прошлым и этим файлом.
      if (e.shiftKey && lastChecked != null) {
        const [a, b] = [ids.indexOf(lastChecked), ids.indexOf(id)].sort((x, y) => x - y);
        ids.slice(a, b + 1).forEach((x) => (on ? mediaSelected.add(x) : mediaSelected.delete(x)));
      } else if (on) mediaSelected.add(id);
      else mediaSelected.delete(id);
      lastChecked = id;
      syncSelection();
    };
  });
  const checkAll = $('#check-all', view);
  if (checkAll) {
    checkAll.onclick = () => {
      if (mediaSelected.size === ids.length) mediaSelected.clear();
      else ids.forEach((x) => mediaSelected.add(x));
      syncSelection();
    };
    $('#bulk-clear', view).onclick = () => { mediaSelected.clear(); syncSelection(); };
    const delExpired = $('#del-expired', view);
    if (delExpired) delExpired.onclick = () => {
      media.filter((m) => m.expired).forEach((m) => mediaSelected.add(m.id));
      syncSelection();
      $('#bulk-del', view).click();
    };
    $('#bulk-del', view).onclick = safe(async () => {
      const n = mediaSelected.size;
      const names = media.filter((m) => mediaSelected.has(m.id)).map((m) => m.name);
      const list = names.slice(0, 8).join('\n') + (names.length > 8 ? `\n… и ещё ${names.length - 8}` : '');
      if (!(await askConfirm(`Удалить файлы (${n})?`, { text: 'Они пропадут из всех плейлистов. Отменить это нельзя.', details: list, ok: `Удалить ${n}` }))) return;
      const r = await api('/media/delete', { method: 'POST', body: { ids: [...mediaSelected] } });
      mediaSelected.clear();
      toast(`Удалено файлов: ${r.deleted}${r.playlistsAffected ? ` · изменено плейлистов: ${r.playlistsAffected}` : ''}`);
      route();
    });
    $('#bulk-dl', view).onclick = safe(async () => {
      const chosen = ids.filter((x) => mediaSelected.has(x));
      if (chosen.length === 1) return downloadFile(chosen[0]);
      const r = await api('/media/zip', { method: 'POST', body: { ids: chosen } });
      startDownload(`/api/admin/media/zip/${r.key}?t=${encodeURIComponent(token)}`);
      const lost = chosen.length - r.files;
      toast(`Скачивается архив · файлов: ${r.files} · ${fmtSize(r.size)}${lost ? ` · не найдено на сервере: ${lost}` : ''}`);
    });
    const bulkExp = $('#bulk-exp', view);
    bulkExp.onclick = safe(async () => {
      const chosen = [...mediaSelected];
      const date = await pickExpiry(bulkExp, null, { title: `Срок для выбранных (${chosen.length})` });
      if (date === undefined) return;
      if (date && date <= new Date() && !(await askConfirm('Это время уже прошло', { text: 'Выбранные файлы сразу будут убраны из всех плейлистов. Продолжить?', ok: 'Продолжить' }))) return;
      let removed = 0;
      for (const id of chosen) removed += (await api(`/media/${id}`, { method: 'PUT', body: { expiresAt: date ? date.toISOString() : null } })).removedFromPlaylists || 0;
      toast(`${date ? `Срок «до ${fmtShort(date)}»` : 'Бессрочно'} — файлов: ${chosen.length}${removed ? ` · убрано из плейлистов: ${removed}` : ''}`);
      mediaSelected.clear();
      route();
    });
    view.querySelectorAll('[data-moveto]').forEach((b) => (b.onclick = safe(() =>
      moveTo([...mediaSelected], b.dataset.moveto === 'none' ? null : Number(b.dataset.moveto)))));
  }
  syncSelection();

  view.querySelectorAll('tr[data-id]').forEach((tr) => {
    const m = media.find((x) => x.id === Number(tr.dataset.id));
    const expBtn = $('[data-exp]', tr);
    expBtn.onclick = safe(async () => {
      if (expBtn.classList.contains('open')) return;
      const date = await pickExpiry(expBtn, m.expiresAt);
      if (date === undefined) return;
      if (date && date <= new Date() && !(await askConfirm('Это время уже прошло', { text: 'Файл сразу будет убран из всех плейлистов. Продолжить?', ok: 'Продолжить' }))) return;
      await setExpiry(m.id, date ? date.toISOString() : null);
    });
    tr.querySelectorAll('[data-preview]').forEach((el) => (el.onclick = () => openPreview(m)));
    $('[data-rename]', tr).onclick = () => startRename(tr, m);
    // Перетаскивание в папку слева — за любое место строки. Если строка отмечена, едут все отмеченные.
    tr.draggable = true;
    tr.ondragstart = (e) => {
      if (e.target.closest?.('input, select, button:not([data-preview])') && e.target !== tr) { e.preventDefault(); return; }
      const ids = mediaSelected.has(m.id) ? [...mediaSelected] : [m.id];
      e.dataTransfer.setData(MEDIA_DND, ids.join(','));
      e.dataTransfer.effectAllowed = 'move';
      const ghost = document.createElement('div');
      ghost.className = 'drag-ghost';
      ghost.innerHTML = `${ic('folder')}<span>${ids.length === 1 ? esc(m.name) : `${ids.length} ${plural(ids.length, 'файл', 'файла', 'файлов')}`}</span>`;
      document.body.append(ghost);
      e.dataTransfer.setDragImage(ghost, 14, 18);
      setTimeout(() => ghost.remove());
      ids.forEach((id) => rowsById.get(id)?.classList.add('dragging'));
      $('#mfolders', view).classList.add('drop-hint');
    };
    tr.ondragend = () => {
      rowsById.forEach((r) => r.classList.remove('dragging'));
      $('#mfolders', view).classList.remove('drop-hint');
    };
    $('[data-dl]', tr).onclick = () => downloadFile(m.id);
    $('[data-del]', tr).onclick = safe(async () => {
      if (!(await askConfirm('Удалить файл?', { text: 'Он пропадёт из всех плейлистов.' }))) return;
      await api(`/media/${tr.dataset.id}`, { method: 'DELETE' });
      route();
    });
  });
}

/** Переименование файла прямо в строке таблицы; расширение не меняется. */
function startRename(tr, m) {
  const cell = $('.name-cell', tr);
  const [base, ext] = splitExt(m.name);
  cell.innerHTML = `
    <div class="row" style="gap:4px;flex-wrap:nowrap">
      <input class="grow" value="${esc(base)}" data-new-name>
      <span class="muted">${esc(ext)}</span>
      <button class="icon" data-ok title="Сохранить">${ic('check')}</button>
      <button class="secondary icon" data-cancel title="Отмена">${ic('close')}</button>
    </div>
    <div class="error small" data-err></div>`;
  const input = $('[data-new-name]', cell);
  input.focus();
  input.select();
  const save = async () => {
    const name = input.value.trim() + ext;
    if (name === m.name) return route();
    try {
      await api(`/media/${m.id}`, { method: 'PUT', body: { name } });
      toast('Переименовано');
      route();
    } catch (e) {
      $('[data-err]', cell).textContent = e.message;
      input.focus();
    }
  };
  $('[data-ok]', cell).onclick = save;
  $('[data-cancel]', cell).onclick = () => route();
  input.onkeydown = (e) => {
    if (e.key === 'Enter') save();
    if (e.key === 'Escape') route();
  };
}

// ---------------- Длительности и выбор файлов ----------------
const IMAGE_DEFAULT_SEC = 10;
const videoDurations = new Map(); // mediaId → длина видео, с (узнаём из метаданных файла)
const videoProbes = new Map(); // mediaId → Promise
/** Длина видео в секундах; кэшируется на всё время работы админки. */
function probeVideo(id) {
  if (videoDurations.has(id)) return Promise.resolve(videoDurations.get(id));
  if (!videoProbes.has(id)) {
    videoProbes.set(id, new Promise((resolve) => {
      const v = document.createElement('video');
      v.preload = 'metadata';
      v.muted = true;
      const done = (d) => {
        if (d) videoDurations.set(id, d);
        v.removeAttribute('src');
        v.load();
        resolve(d);
      };
      v.onloadedmetadata = () => done(Number.isFinite(v.duration) ? v.duration : null);
      v.onerror = () => done(null);
      v.src = fileUrl(id);
    }));
  }
  return videoProbes.get(id);
}
/** 0:05, 1:30, 1:02:03 — для таймлайна. */
const fmtClock = (sec) => {
  const t = Math.round(sec);
  const h = Math.floor(t / 3600), m = Math.floor((t % 3600) / 60), s = t % 60;
  const pad = (n) => String(n).padStart(2, '0');
  return h ? `${h}:${pad(m)}:${pad(s)}` : `${m}:${pad(s)}`;
};
/** «2 мин 35 с», «1 ч 05 мин». */
const fmtLong = (sec) => {
  const t = Math.round(sec);
  const h = Math.floor(t / 3600), m = Math.floor((t % 3600) / 60), s = t % 60;
  if (h) return `${h} ч ${String(m).padStart(2, '0')} мин`;
  if (m) return s ? `${m} мин ${s} с` : `${m} мин`;
  return `${s} с`;
};

let pickerFolder = localStorage.getItem('pickerFolder') || 'all';
const PICKER_SORTS = ['date-desc', 'date-asc', 'name-asc', 'name-desc'];
let pickerSort = PICKER_SORTS.includes(localStorage.getItem('pickerSort')) ? localStorage.getItem('pickerSort') : 'date-desc';
/**
 * Окно выбора файлов: папки, поиск, сортировка (сначала новые), выбор нескольких кликом (номер — порядок добавления).
 * Возвращает { ids, imageDuration } или null при отмене.
 */
function pickMedia({ media, folders, title }) {
  const dlg = $('#picker');
  if (!['all', 'none'].includes(pickerFolder) && !folders.some((f) => String(f.id) === pickerFolder)) pickerFolder = 'all';
  let pickerIds = new Set();
  const syncPickerIds = () => (pickerIds = new Set(/^\d+$/.test(pickerFolder) ? folderTree(folders).subtree(Number(pickerFolder)) : []));
  syncPickerIds();
  const selected = []; // id в порядке выбора
  let search = '';
  let result = null;
  const finish = () => {
    if (!selected.length) return;
    const d = Number($('[data-imgdur]', dlg).value);
    result = { ids: [...selected], imageDuration: Number.isInteger(d) && d > 0 ? d : null };
    dlg.close();
  };
  dlg.innerHTML = `
    <div class="row nowrap" style="margin-bottom:12px">
      <h3 class="grow" style="margin:0">${esc(title)}</h3>
      <button type="button" class="ep-x" data-close title="Закрыть">${ic('close')}</button>
    </div>
    <div class="row nowrap" style="margin-bottom:12px">
      <select data-folder title="Папка">
        <option value="all">Все файлы</option>
        ${folderOptions(folders)}
        <option value="none">Без папки</option>
      </select>
      <input type="search" class="grow" placeholder="Поиск по имени" data-search>
      <select data-sort title="Сортировка">${PICKER_SORTS.map((k) => `<option value="${k}" ${k === pickerSort ? 'selected' : ''}>${MEDIA_SORTS[k].label}</option>`).join('')}</select>
      <button class="secondary" data-all>Выбрать все</button>
      <button class="secondary" data-none>Снять выбор</button>
    </div>
    <div class="picker-grid" data-grid></div>
    <div class="row" style="margin-top:14px">
      <span class="grow muted" data-summary></span>
      <label class="muted small">Показ картинок, с
        <input type="number" min="1" placeholder="${IMAGE_DEFAULT_SEC}" data-imgdur style="width:70px"></label>
      <button class="secondary" data-close>Отмена</button>
      <button data-add disabled>Добавить</button>
    </div>
    <p class="muted small" style="margin:8px 0 0">Клик — выбрать или снять (цифра — порядок, в котором файлы встанут в плейлист).
    Двойной клик — сразу добавить один файл.</p>`;
  const sel = $('[data-folder]', dlg);
  sel.value = pickerFolder;
  const grid = $('[data-grid]', dlg);

  const visible = () => media.filter((m) =>
    (pickerFolder === 'all' || (pickerFolder === 'none' ? m.folderId == null : pickerIds.has(m.folderId))) &&
    (!search || m.name.toLocaleLowerCase('ru').includes(search))).sort(MEDIA_SORTS[pickerSort].cmp);
  const lenLabel = (m) => (m.type === 'image' ? 'картинка' : videoDurations.has(m.id) ? `видео · ${fmtClock(videoDurations.get(m.id))}` : 'видео');
  const summary = () => {
    const n = selected.length;
    let total = 0, unknown = false;
    const imgDur = Number($('[data-imgdur]', dlg).value) || IMAGE_DEFAULT_SEC;
    for (const id of selected) {
      const m = media.find((x) => x.id === id);
      if (m.type === 'image') total += imgDur;
      else if (videoDurations.has(id)) total += videoDurations.get(id);
      else unknown = true;
    }
    $('[data-summary]', dlg).textContent = n ? `Выбрано: ${n} · ${unknown ? '≈ ' : ''}${fmtLong(total)}` : 'Ничего не выбрано';
    const add = $('[data-add]', dlg);
    add.disabled = !n;
    add.textContent = n ? `Добавить (${n})` : 'Добавить';
  };
  const marks = () => {
    grid.querySelectorAll('.pick').forEach((card) => {
      const k = selected.indexOf(Number(card.dataset.id));
      card.classList.toggle('selected', k >= 0);
      $('.pick-num', card).textContent = k >= 0 ? k + 1 : '';
    });
    summary();
  };
  const render = () => {
    const list = visible();
    grid.innerHTML = list.length ? list.map((m) => `
      <div class="pick" data-id="${m.id}" title="${esc(m.name)} · добавлен ${fmtDateTime(fromSqlUtc(m.createdAt))}">
        <div class="pick-thumb">
          ${m.type === 'image' ? `<img loading="lazy" src="${fileUrl(m.id)}" draggable="false">` : `<video preload="metadata" muted src="${fileUrl(m.id)}#t=1"></video>`}
          <span class="pick-num"></span>
        </div>
        <div class="pick-name">${esc(m.name)}</div>
        <div class="muted small" data-len>${lenLabel(m)}</div>
      </div>`).join('') : '<p class="muted">Нет файлов.</p>';
    grid.querySelectorAll('.pick').forEach((card) => {
      const id = Number(card.dataset.id);
      const m = media.find((x) => x.id === id);
      if (m.type === 'video') probeVideo(id).then(() => { $('[data-len]', card).textContent = lenLabel(m); summary(); });
      card.onclick = () => {
        const k = selected.indexOf(id);
        if (k >= 0) selected.splice(k, 1);
        else selected.push(id);
        marks();
      };
      card.ondblclick = () => {
        if (!selected.includes(id)) selected.push(id);
        finish();
      };
    });
    marks();
  };

  return new Promise((resolve) => {
    sel.onchange = () => {
      pickerFolder = sel.value;
      syncPickerIds();
      localStorage.setItem('pickerFolder', pickerFolder);
      render();
    };
    $('[data-sort]', dlg).onchange = (e) => {
      pickerSort = e.target.value;
      localStorage.setItem('pickerSort', pickerSort);
      render();
      grid.scrollTop = 0;
    };
    $('[data-search]', dlg).oninput = (e) => { search = e.target.value.trim().toLocaleLowerCase('ru'); render(); };
    $('[data-imgdur]', dlg).oninput = summary;
    $('[data-all]', dlg).onclick = () => { visible().forEach((m) => !selected.includes(m.id) && selected.push(m.id)); marks(); };
    $('[data-none]', dlg).onclick = () => { selected.length = 0; marks(); };
    $('[data-add]', dlg).onclick = finish;
    dlg.querySelectorAll('[data-close]').forEach((b) => (b.onclick = () => dlg.close()));
    dlg.onclick = (e) => { if (e.target === dlg) dlg.close(); }; // клик по фону
    dlg.onclose = () => {
      grid.innerHTML = ''; // останавливаем загрузку превью
      resolve(result);
    };
    render();
    dlg.showModal();
    $('[data-search]', dlg).focus();
  });
}

// ---------------- Плейлисты ----------------
let currentPlaylist = null;
const PLAYLIST_DND = 'application/x-playlist';

async function viewPlaylists(view) {
  const [playlists, allMedia, folders, mediaFolders] = await Promise.all([api('/playlists'), api('/media'), api('/folders'), api('/media-folders')]);
  const media = allMedia.filter((m) => !m.expired);
  if (!playlists.some((p) => p.id === currentPlaylist)) currentPlaylist = playlists[0]?.id ?? null;
  const pl = currentPlaylist ? await api(`/playlists/${currentPlaylist}`) : null;
  const items = pl ? pl.items.map((i) => ({ ...i })) : [];
  let dirty = false;
  const collapsed = new Set(JSON.parse(localStorage.getItem('collapsedFolders') || '[]'));
  const keyOf = (fid) => String(fid ?? 'none');
  const inFolder = (fid) => playlists.filter((p) => (p.folderId ?? null) === fid);
  const tree = folderTree(folders);
  const inSubtree = (fid) => { const ids = new Set(tree.subtree(fid)); return playlists.filter((p) => ids.has(p.folderId)); };
  const plRow = (p, depth) => `
          <li data-id="${p.id}" class="in-folder ${p.id === currentPlaylist ? 'active' : ''}" style="--depth:${depth}" draggable="true">${esc(p.name)}<span class="muted">${p.items}</span></li>`;
  const folderBlock = (f, depth) => {
    const fid = f ? f.id : null;
    const key = keyOf(fid);
    const own = inFolder(fid);
    const subs = f ? tree.kids(fid) : [];
    const all = f ? inSubtree(fid) : own;
    const open = !collapsed.has(key) || all.some((p) => p.id === currentPlaylist);
    return `
      <li class="folder" data-folder="${key}" style="--depth:${depth}" ${f ? 'draggable="true"' : ''}>
        <span class="folder-toggle">${ic('chevron', 'chev' + (open ? ' open' : ''))}${ic(f ? (open ? 'folderOpen' : 'folder') : 'none', 'fi')}<span class="ft-name">${esc(f ? f.name : 'Без папки')}</span> <span class="muted count">${all.length}</span></span>
        <span class="folder-actions">
          <button class="link" data-padd="${key}" title="Новый плейлист в этой папке">${ic('plus')}</button>
          ${f ? `<button class="link" data-fsub="${fid}" title="Новая подпапка">${ic('folderPlus')}</button>
          <button class="link" data-frename="${fid}" title="Переименовать папку">${ic('edit')}</button>
          <button class="link" data-fdel="${fid}" title="Удалить папку">${ic('trash')}</button>` : ''}
        </span>
      </li>
      ${open ? subs.map((c) => folderBlock(c, depth + 1)).join('') + (own.length
        ? own.map((p) => plRow(p, depth + 1)).join('')
        : subs.length ? '' : `<li class="in-folder empty muted" style="--depth:${depth + 1}">пусто — нажмите ＋</li>`) : ''}`;
  };
  const listHtml = tree.kids(null).map((f) => folderBlock(f, 0)).join('') + folderBlock(null, 0);
  const folderSelect = (selected, attrs) =>
    `<select ${attrs}><option value="">Без папки</option>${folderOptions(folders, selected)}</select>`;

  view.innerHTML = `
    <div class="split">
      <section class="card">
        <h2>Плейлисты</h2>
        <div class="row nowrap side-buttons">
          <button class="secondary grow" id="add-folder" title="Новая папка">+ Папка</button>
          <button class="secondary grow" id="add-playlist" title="Новый плейлист в папке открытого плейлиста">+ Плейлист</button>
        </div>
        <ul class="list tree" id="pl-tree">${listHtml}</ul>
        <p class="muted small">＋ у папки — новый плейлист в ней, значок папки с плюсом — подпапка.
          Плейлисты и папки можно перетаскивать мышью; папка, брошенная на «Без папки», уходит наверх.</p>
      </section>
      <section class="card" id="editor">${pl ? '' : '<p class="muted">Создайте плейлист слева.</p>'}</section>
    </div>`;

  const saveChanges = async () => {
    pl.name = $('#pl-name', view).value;
    await api(`/playlists/${pl.id}`, {
      method: 'PUT',
      body: {
        name: pl.name,
        folderId: pl.folderId ?? null,
        items: items.map(({ mediaId, duration }) => ({ mediaId, duration })),
      },
    });
    dirty = false;
  };
  if (pl) {
    isDirty = () => dirty;
    leaveGuard = async () => {
      if (!dirty) return true;
      const answer = await askUnsaved(`В плейлисте «${$('#pl-name', view).value || pl.name}» есть несохранённые изменения.`);
      if (answer === 'cancel') return false;
      if (answer === 'save') {
        try {
          await saveChanges();
          toast('Плейлист сохранён');
        } catch (e) {
          toast(e.message);
          return false; // например, имя занято — остаёмся, чтобы исправить
        }
      }
      dirty = false;
      return true;
    };
  }

  const plTree = $('#pl-tree', view);
  const saveCollapsed = () => localStorage.setItem('collapsedFolders', JSON.stringify([...collapsed]));
  plTree.querySelectorAll('li.folder').forEach((li) => {
    $('.folder-toggle', li).onclick = () => {
      const key = li.dataset.folder;
      if (collapsed.has(key)) collapsed.delete(key);
      else collapsed.add(key);
      saveCollapsed();
      route();
    };
    // Папку — в другую папку или на «Без папки» (наверх).
    if (li.draggable) li.ondragstart = (e) => { e.stopPropagation(); e.dataTransfer.setData(FOLDER_DND, li.dataset.folder); e.dataTransfer.effectAllowed = 'move'; };
    dropTarget(li, FOLDER_DND, async (fid) => {
      const parentId = li.dataset.folder === 'none' ? null : Number(li.dataset.folder);
      if (await moveFolder('/folders', folders, Number(fid), parentId)) {
        if (parentId != null) collapsed.delete(li.dataset.folder);
        saveCollapsed();
        route();
      }
    });
    // Перетаскивание плейлиста на папку — перенос.
    dropTarget(li, PLAYLIST_DND, async (pid) => {
      const folderId = li.dataset.folder === 'none' ? null : Number(li.dataset.folder);
      if (!(await canLeave())) return;
      await api(`/playlists/${pid}`, { method: 'PUT', body: { folderId } });
      collapsed.delete(li.dataset.folder);
      saveCollapsed();
      route();
    });
  });
  const newPlaylistIn = (key) => {
    const folderLi = plTree.querySelector(`li.folder[data-folder="${key}"]`);
    inlineInput((li) => folderLi.after(li), {
      placeholder: 'Название плейлиста',
      className: 'in-folder',
      onSubmit: async (name) => {
        if (!(await canLeave())) return;
        const { id } = await api('/playlists', { method: 'POST', body: { name, folderId: key === 'none' ? null : Number(key) } });
        currentPlaylist = id;
        collapsed.delete(key);
        saveCollapsed();
        route();
      },
    });
  };
  plTree.querySelectorAll('[data-padd]').forEach((b) => (b.onclick = () => newPlaylistIn(b.dataset.padd)));
  plTree.querySelectorAll('[data-fsub]').forEach((b) => (b.onclick = safe(async () => {
    const id = await addSubfolder('/folders', tree.byId.get(Number(b.dataset.fsub)));
    if (id == null) return;
    collapsed.delete(b.dataset.fsub);
    collapsed.delete(String(id));
    saveCollapsed();
    route();
  })));
  $('#add-playlist', view).onclick = () => newPlaylistIn(keyOf(pl?.folderId ?? null));
  $('#add-folder', view).onclick = () =>
    inlineInput((li) => plTree.prepend(li), {
      placeholder: 'Название папки',
      onSubmit: async (name) => {
        if (!(await canLeave())) return;
        const { id } = await api('/folders', { method: 'POST', body: { name } });
        collapsed.delete(String(id)); // новая папка — сразу раскрыта
        saveCollapsed();
        toast(`Папка «${name.trim()}» создана — нажмите ＋ у неё, чтобы добавить плейлист`);
        route();
      },
    });
  plTree.querySelectorAll('[data-frename]').forEach((b) => (b.onclick = safe(() =>
    renameFolder('/folders', folders.find((x) => x.id === Number(b.dataset.frename))))));
  plTree.querySelectorAll('[data-fdel]').forEach((b) => (b.onclick = safe(() =>
    deleteFolder('/folders', folders.find((x) => x.id === Number(b.dataset.fdel)), 'Плейлисты'))));

  plTree.querySelectorAll('li[data-id]').forEach((li) => {
    li.onclick = safe(async () => {
      if (Number(li.dataset.id) === currentPlaylist || !(await canLeave())) return;
      currentPlaylist = Number(li.dataset.id);
      route();
    });
    li.ondragstart = (e) => {
      e.dataTransfer.setData(PLAYLIST_DND, li.dataset.id);
      e.dataTransfer.effectAllowed = 'move';
      li.classList.add('dragging');
    };
    li.ondragend = () => li.classList.remove('dragging');
  });
  if (!pl) return;

  const editor = $('#editor', view);
  const move = (from, to) => {
    if (from === to) return;
    const [it] = items.splice(from, 1);
    items.splice(to, 0, it);
    dirty = true;
    draw();
  };

  const draw = () => {
    editor.innerHTML = `
      <div class="row pl-head">
        <input id="pl-name" value="${esc(pl.name)}" class="grow">
        ${folders.length ? folderSelect(pl.folderId ?? null, 'id="pl-folder" title="Папка"') : ''}
        <span class="muted" id="dirty">${dirty ? 'есть несохранённые изменения' : ''}</span>
        <button id="save">Сохранить</button>
        <button class="danger" id="del">Удалить</button>
      </div>
      <div class="row pl-summary" ${items.length ? '' : 'hidden'}>
        <span class="grow" id="pl-total"></span>
        <button class="secondary" data-addfiles>+ Добавить файлы</button>
      </div>
      <table class="playlist">
        <tr class="thead"><th></th><th>#</th><th title="Когда начнётся показ от начала цикла">Старт</th><th></th><th>Файл</th><th>Показ, с</th><th></th></tr>
        ${items.map((it, i) => `
          <tr data-i="${i}">
            <td class="handle" title="Перетащите, чтобы изменить порядок">${ic('grip')}</td>
            <td class="muted num">${i + 1}</td>
            <td class="muted small" data-start></td>
            <td class="pic">${it.type === 'image' ? `<img class="thumb clickable" data-preview src="${fileUrl(it.mediaId)}" draggable="false" title="Открыть">` : `<video class="thumb clickable" data-preview preload="metadata" muted src="${fileUrl(it.mediaId)}#t=1" title="Открыть"></video>`}</td>
            <td class="name-cell">${esc(it.name)}<div class="muted small" data-len></div>${it.expiresAt ? `<div class="muted small">до ${fmtDateTime(it.expiresAt)}</div>` : ''}</td>
            <td class="dur"><input type="number" min="1" value="${it.duration ?? ''}" placeholder="${it.type === 'video' ? 'до конца' : IMAGE_DEFAULT_SEC}" data-dur></td>
            <td class="row-actions">
              <button class="secondary icon" data-up ${i === 0 ? 'disabled' : ''} title="Выше">${ic('up')}</button>
              <button class="secondary icon" data-down ${i === items.length - 1 ? 'disabled' : ''} title="Ниже">${ic('down')}</button>
              <button class="secondary icon" data-copy title="Копировать: копия встанет сразу под этим файлом">${ic('copy')}</button>
              <button class="danger icon" data-rm title="Убрать из плейлиста">${ic('close')}</button>
            </td>
          </tr>`).join('')}
      </table>
      ${items.length === 0
        ? `<div class="empty-pl"><p class="muted">В плейлисте пока нет файлов.</p><button data-addfiles>+ Добавить файлы</button></div>`
        : '<p class="muted">Порядок меняется перетаскиванием или стрелками. Файл можно скопировать, чтобы он повторялся несколько раз за цикл.</p>'}`;

    let dragFrom = null;
    const rows = [...editor.querySelectorAll('tr[data-i]')];
    const clearMarks = () => rows.forEach((r) => r.classList.remove('drop-before', 'drop-after'));
    const isAfter = (tr, e) => {
      const r = tr.getBoundingClientRect();
      return e.clientY > r.top + r.height / 2;
    };

    rows.forEach((tr) => {
      const i = Number(tr.dataset.i);
      $('[data-dur]', tr).oninput = (e) => {
        items[i].duration = e.target.value ? Number(e.target.value) : null;
        dirty = true;
        $('#dirty', editor).textContent = 'есть несохранённые изменения';
        timing();
      };
      $('[data-copy]', tr).onclick = () => { items.splice(i + 1, 0, { ...items[i] }); dirty = true; draw(); };
      $('[data-up]', tr).onclick = () => move(i, i - 1);
      $('[data-down]', tr).onclick = () => move(i, i + 1);
      $('[data-rm]', tr).onclick = () => { items.splice(i, 1); dirty = true; draw(); };
      $('[data-preview]', tr).onclick = () =>
        openPreview({ ...(allMedia.find((x) => x.id === items[i].mediaId) || {}), id: items[i].mediaId, name: items[i].name, type: items[i].type });

      // Тянуть можно только за ручку, чтобы не мешать вводу длительности.
      const handle = $('.handle', tr);
      handle.onmousedown = () => (tr.draggable = true);
      handle.onmouseup = () => (tr.draggable = false);
      tr.ondragstart = (e) => {
        dragFrom = i;
        tr.classList.add('dragging');
        e.dataTransfer.effectAllowed = 'move';
        e.dataTransfer.setData('text/plain', String(i));
      };
      tr.ondragend = () => {
        tr.draggable = false;
        tr.classList.remove('dragging');
        clearMarks();
        dragFrom = null;
      };
      tr.ondragover = (e) => {
        if (dragFrom === null) return;
        e.preventDefault();
        e.dataTransfer.dropEffect = 'move';
        clearMarks();
        tr.classList.add(isAfter(tr, e) ? 'drop-after' : 'drop-before');
      };
      tr.ondrop = (e) => {
        if (dragFrom === null) return;
        e.preventDefault();
        let to = i + (isAfter(tr, e) ? 1 : 0);
        if (dragFrom < to) to--;
        const from = dragFrom;
        dragFrom = null;
        move(from, to);
      };
    });

    const folderSel = $('#pl-folder', editor);
    if (folderSel) {
      folderSel.onchange = () => {
        pl.folderId = folderSel.value ? Number(folderSel.value) : null;
        dirty = true;
        $('#dirty', editor).textContent = 'есть несохранённые изменения';
      };
    }
    $('#pl-name', editor).oninput = () => {
      dirty = true;
      $('#dirty', editor).textContent = 'есть несохранённые изменения';
    };
    editor.querySelectorAll('[data-addfiles]').forEach((b) => (b.onclick = safe(async () => {
      if (!media.length) return toast('В библиотеке нет доступных файлов — загрузите их в «Медиа»');
      const r = await pickMedia({ media, folders: mediaFolders, title: `Добавить файлы в «${$('#pl-name', editor).value || pl.name}»` });
      if (!r) return;
      pl.name = $('#pl-name', editor).value;
      for (const id of r.ids) {
        const m = media.find((x) => x.id === id);
        items.push({ mediaId: m.id, name: m.name, type: m.type, expiresAt: m.expiresAt, duration: m.type === 'image' ? r.imageDuration : null });
      }
      dirty = true;
      draw();
      toast(`Добавлено: ${r.ids.length}`);
      editor.querySelector('tr[data-i]:last-child')?.scrollIntoView({ block: 'nearest' });
    })));
    $('#save', editor).onclick = safe(async () => {
      await saveChanges();
      toast('Плейлист сохранён — экраны обновятся в течение 30 секунд');
      route();
    });
    $('#del', editor).onclick = safe(async () => {
      if (!(await askConfirm(`Удалить плейлист «${pl.name}»?`, { text: 'Экраны и расписание, где он выбран, останутся без него.' }))) return;
      await api(`/playlists/${pl.id}`, { method: 'DELETE' });
      dirty = false;
      route();
    });
    timing();
    // Узнаём длину видео, у которых показ «до конца», и пересчитываем таймлайн.
    items.filter((it) => it.type === 'video').forEach((it) => probeVideo(it.mediaId).then(timing));
  };

  /** Старт каждого файла от начала цикла и общая длительность плейлиста. */
  const timing = () => {
    let t = 0;
    let unknown = false;
    editor.querySelectorAll('tr[data-i]').forEach((tr) => {
      const it = items[Number(tr.dataset.i)];
      if (!it) return;
      $('[data-start]', tr).textContent = unknown ? '—' : fmtClock(t);
      const len = it.type === 'video' ? videoDurations.get(it.mediaId) : null;
      $('[data-len]', tr).textContent = it.type === 'video' ? `видео${len ? ` · ${fmtClock(len)}` : ''}` : '';
      const d = it.duration ?? (it.type === 'image' ? IMAGE_DEFAULT_SEC : len);
      if (d == null) unknown = true;
      else t += d;
    });
    const total = $('#pl-total', editor);
    if (total) {
      total.innerHTML = items.length
        ? `${ic('clock')} Длительность цикла: <b>${unknown ? '≈ ' : ''}${fmtLong(t)}</b> <span class="muted">· файлов: ${items.length}</span>`
        : '';
    }
  };
  draw();
}

// ---------------- Расписание ----------------
// ---------------- Расписание: недельная сетка ----------------
let schedGroup = localStorage.getItem('schedGroup');
const HOUR_PX = 30;
const toMin = (t) => { const [h, m] = t.split(':').map(Number); return h * 60 + m; };
const fromMin = (m) => `${String(Math.floor(m / 60)).padStart(2, '0')}:${String(m % 60).padStart(2, '0')}`;
/** Цвет плейлиста: стабильный оттенок по id. */
const plHue = (id) => (id * 137.5 + 210) % 360;

/**
 * Что реально играет в каждый день недели: правила раскладываются на отрезки,
 * на каждом побеждает больший приоритет, при равенстве — правило, добавленное позже
 * (как в плеере). → { 1..7: [{ start, end, rule }] }, плюс множество правил-победителей.
 */
function effectiveWeek(rules) {
  const byId = [...rules].sort((a, b) => a.id - b.id);
  const week = {};
  const winners = new Set();
  for (let d = 1; d <= 7; d++) {
    const prev = d === 1 ? 7 : d - 1;
    const parts = [];
    for (const r of byId) {
      const s = toMin(r.start), e = toMin(r.end);
      const has = (x) => r.days.includes(String(x));
      if (s < e) { if (has(d)) parts.push({ s, e, r }); }
      else {
        if (has(d)) parts.push({ s, e: 1440, r });
        if (has(prev) && e > 0) parts.push({ s: 0, e, r });
      }
    }
    const cuts = [...new Set([0, 1440, ...parts.flatMap((p) => [p.s, p.e])])].sort((a, b) => a - b);
    const segs = [];
    for (let i = 0; i < cuts.length - 1; i++) {
      const a = cuts[i], b = cuts[i + 1];
      let best = null;
      for (const p of parts) if (p.s <= a && p.e >= b && (!best || p.r.priority >= best.priority)) best = p.r;
      if (!best) continue;
      winners.add(best.id);
      const last = segs[segs.length - 1];
      if (last && last.rule === best && last.end === a) last.end = b;
      else segs.push({ start: a, end: b, rule: best, under: parts.filter((p) => p.r !== best && p.s < b && p.e > a).length });
    }
    week[d] = segs;
  }
  return { week, winners };
}

/** Окно правила: создание (rule без id) или редактирование. → true, если что-то изменилось. */
function editRule({ rule, groups, playlists, folders }) {
  const dlg = $('#rule-dlg') || document.body.appendChild(Object.assign(document.createElement('dialog'), { id: 'rule-dlg' }));
  const isNew = !rule.id;
  const allDay = rule.start === '00:00' && rule.end === '24:00';
  dlg.innerHTML = `
    <form method="dialog" class="rule-form">
      <div class="ep-head"><h3 style="margin:0">${isNew ? 'Новое правило' : 'Правило расписания'}</h3>
        <button type="button" class="ep-x" data-x title="Закрыть">${ic('close')}</button></div>
      <label class="fld"><span>Плейлист</span><select name="playlistId" required>${playlistOptions(playlists, folders, rule.playlistId)}</select></label>
      <label class="fld"><span>Группа экранов</span><select name="groupId">${options(groups, rule.groupId)}</select></label>
      <div class="fld"><span>Дни</span>
        <div class="day-chips">${[1, 2, 3, 4, 5, 6, 7].map((d) => `<button type="button" data-day="${d}" class="${rule.days.includes(String(d)) ? 'on' : ''} ${d > 5 ? 'we' : ''}">${DAY_NAMES[d]}</button>`).join('')}</div>
        <div class="day-quick"><button type="button" class="link" data-days="1234567">каждый день</button>
          <button type="button" class="link" data-days="12345">будни</button><button type="button" class="link" data-days="67">выходные</button></div>
      </div>
      <div class="fld"><span>Время</span>
        <div class="time-row">
          <input type="time" name="start" value="${rule.start}" ${allDay ? 'disabled' : ''}>
          <span class="muted">—</span>
          <input type="time" name="end" value="${rule.end === '24:00' ? '00:00' : rule.end}" ${allDay ? 'disabled' : ''}>
          <label class="check-lbl"><input type="checkbox" name="allDay" ${allDay ? 'checked' : ''}> весь день</label>
        </div>
        <div class="muted small" data-hint></div>
      </div>
      <label class="fld"><span>Приоритет</span>
        <div class="time-row"><input type="number" name="priority" value="${rule.priority}" style="width:90px">
        <span class="muted small">больше — важнее: перекрывает другие правила в это время</span></div></label>
      <div class="error small" data-err></div>
      <div class="ask-actions" style="margin-top:6px">
        ${isNew ? '' : '<button type="button" class="link danger-link" data-del>Удалить правило</button><span class="grow"></span>'}
        <button type="button" class="secondary" data-x>Отмена</button>
        <button value="ok">${isNew ? 'Добавить' : 'Сохранить'}</button>
      </div>
    </form>`;
  const f = $('form', dlg);
  const days = new Set(rule.days.split(''));
  const paintDays = () => dlg.querySelectorAll('[data-day]').forEach((b) => b.classList.toggle('on', days.has(b.dataset.day)));
  const hint = () => {
    const ad = f.allDay.checked;
    f.start.disabled = f.end.disabled = ad;
    const s = f.start.value, e = f.end.value;
    $('[data-hint]', dlg).textContent = ad ? 'Круглые сутки' : !s || !e ? '' : s === e ? 'Начало и конец совпадают'
      : toMin(e || '00:00') !== 0 && toMin(e) < toMin(s) ? `Через полночь: с ${s} до ${e} следующего дня` : '';
  };
  dlg.querySelectorAll('[data-day]').forEach((b) => (b.onclick = () => { days.has(b.dataset.day) ? days.delete(b.dataset.day) : days.add(b.dataset.day); paintDays(); }));
  dlg.querySelectorAll('[data-days]').forEach((b) => (b.onclick = () => { days.clear(); b.dataset.days.split('').forEach((d) => days.add(d)); paintDays(); }));
  f.allDay.onchange = f.start.oninput = f.end.oninput = hint;
  hint();
  return new Promise((resolve) => {
    let changed = false;
    dlg.querySelectorAll('[data-x]').forEach((b) => (b.onclick = () => dlg.close()));
    const del = $('[data-del]', dlg);
    if (del) del.onclick = safe(async () => {
      await api(`/schedules/${rule.id}`, { method: 'DELETE' });
      changed = true;
      toast('Правило удалено');
      dlg.close();
    });
    f.onsubmit = async (e) => {
      e.preventDefault();
      const ad = f.allDay.checked;
      let end = ad ? '24:00' : f.end.value;
      if (end === '00:00') end = '24:00';
      const body = {
        playlistId: f.playlistId.value, groupId: f.groupId.value, priority: f.priority.value,
        days: [...days].sort().join(''), start: ad ? '00:00' : f.start.value, end,
      };
      try {
        await api(isNew ? '/schedules' : `/schedules/${rule.id}`, { method: isNew ? 'POST' : 'PUT', body });
        changed = true;
        toast(isNew ? 'Правило добавлено' : 'Правило сохранено');
        dlg.close();
      } catch (err) {
        $('[data-err]', dlg).textContent = err.message;
      }
    };
    dlg.onclose = () => resolve(changed);
    dlg.showModal();
  });
}

async function viewSchedule(view) {
  const [schedules, groups, playlists, folders, displays] = await Promise.all([
    api('/schedules'), api('/groups'), api('/playlists'), api('/folders'), api('/displays'),
  ]);
  if (!groups.some((g) => String(g.id) === schedGroup)) schedGroup = groups[0] ? String(groups[0].id) : null;
  const group = groups.find((g) => String(g.id) === schedGroup);
  const rules = schedules.filter((r) => String(r.groupId) === schedGroup);
  const { week, winners } = effectiveWeek(rules);
  const now = new Date();
  const today = now.getDay() || 7;
  const nowMin = now.getHours() * 60 + now.getMinutes();
  const ownCount = displays.filter((d) => String(d.groupId) === schedGroup && d.playlistId).length;
  const groupDisplays = displays.filter((d) => String(d.groupId) === schedGroup).length;
  const usedPl = [...new Map(rules.map((r) => [r.playlistId, r.playlistName])).entries()];
  const color = (id) => `--h:${plHue(id)}`;
  const fmtRange = (a, b) => (a === 0 && b === 1440 ? 'весь день' : `${fromMin(a)}–${fromMin(b === 1440 ? 0 : b)}`);
  const ruleTime = (r) => (r.start === '00:00' && r.end === '24:00' ? 'весь день' : `${r.start}–${r.end === '24:00' ? '24:00' : r.end}`);
  const daysText = (d) => (d === '1234567' ? 'каждый день' : d === '12345' ? 'будни' : d === '67' ? 'выходные' : d.split('').map((x) => DAY_NAMES[x]).join(', '));

  view.innerHTML = `
    <div class="split">
      <section class="card">
        <h2>Группы экранов</h2>
        <ul class="list" id="sgroups">
          ${groups.map((g) => `<li data-sg="${g.id}" class="tree-item ${String(g.id) === schedGroup ? 'active' : ''}">
            ${ic(String(g.id) === schedGroup ? 'folderOpen' : 'folder', 'fi')}<span class="grow">${esc(g.name)}</span>
            <span class="muted count" title="Правил">${schedules.filter((r) => r.groupId === g.id).length}</span></li>`).join('')}
        </ul>
        <p class="muted small">Расписание задаётся для группы: все её экраны показывают одно и то же.
          Цифра — сколько правил у группы.</p>
      </section>
      <div class="stack">
        <section class="card">
          ${group ? `
          <h2 style="margin-bottom:6px">Неделя, ${esc(group.name)}</h2>
          <p class="muted small" style="margin:0 0 14px">Протяните мышью по сетке, чтобы задать время, или нажмите на блок, чтобы изменить правило.
            ${groupDisplays ? `Экранов в группе: ${groupDisplays}.` : 'В группе пока нет экранов.'}
            ${ownCount ? `<b>${ownCount} из них играют свой плейлист и расписание не используют.</b>` : ''}</p>
          ${usedPl.length ? `<div class="sch-legend">${usedPl.map(([id, name]) => `<span style="${color(id)}"><i></i>${esc(name)}</span>`).join('')}
            <span class="empty-lg"><i></i>ничего не играет</span></div>` : ''}
          <div class="sch-wrap">
            <div class="sch-grid" style="--hour:${HOUR_PX}px">
              <div class="sch-corner"></div>
              ${[1, 2, 3, 4, 5, 6, 7].map((d) => `<div class="sch-dayhead ${d === today ? 'today' : ''} ${d > 5 ? 'we' : ''}">${DAY_NAMES[d]}${d === today ? '<small>сегодня</small>' : ''}</div>`).join('')}
              <div class="sch-hours">${Array.from({ length: 24 }, (_, h) => `<span style="top:${h * HOUR_PX}px">${String(h).padStart(2, '0')}:00</span>`).join('')}</div>
              ${[1, 2, 3, 4, 5, 6, 7].map((d) => `
                <div class="sch-col ${d === today ? 'today' : ''}" data-col="${d}">
                  ${week[d].map((sg) => {
                    const h = ((sg.end - sg.start) / 60) * HOUR_PX;
                    return `<button type="button" class="sch-block ${h < 34 ? 'tiny' : ''}" data-rule="${sg.rule.id}" style="${color(sg.rule.playlistId)};top:${(sg.start / 60) * HOUR_PX}px;height:${h}px"
                      title="${esc(sg.rule.playlistName)} · ${fmtRange(sg.start, sg.end)}${sg.rule.priority ? ` · приоритет ${sg.rule.priority}` : ''}${sg.under ? ` · перекрывает правил: ${sg.under}` : ''}">
                      <b>${esc(sg.rule.playlistName)}</b><small>${fmtRange(sg.start, sg.end)}${sg.rule.priority ? ` · ★${sg.rule.priority}` : ''}</small></button>`;
                  }).join('')}
                  ${d === today ? `<div class="sch-now" style="top:${(nowMin / 60) * HOUR_PX}px"><i></i></div>` : ''}
                </div>`).join('')}
            </div>
          </div>` : '<p class="muted">Сначала создайте группу экранов на странице «Экраны».</p>'}
        </section>
        ${group ? `
        <section class="card">
          <h2>Правила группы (${rules.length})</h2>
          ${rules.length === 0 ? '<p class="muted">Правил нет — экраны группы покажут «Нет контента по расписанию». Протяните мышью по сетке выше, чтобы добавить первое.</p>' : `
          <ul class="rule-list">
            ${[...rules].sort((a, b) => b.priority - a.priority || a.start.localeCompare(b.start)).map((r) => `
              <li data-rule="${r.id}" style="${color(r.playlistId)}">
                <i class="sw"></i>
                <div class="grow"><b>${esc(r.playlistName)}</b>
                  <div class="muted small">${daysText(r.days)} · ${ruleTime(r)}${r.priority ? ` · приоритет ${r.priority}` : ''}
                  ${winners.has(r.id) ? '' : ' · <span class="warn-text">полностью перекрыто другими правилами — не играет</span>'}</div></div>
                <button class="secondary icon" data-edit title="Изменить">${ic('edit')}</button>
                <button class="danger icon" data-rdel title="Удалить">${ic('trash')}</button>
              </li>`).join('')}
          </ul>`}
          <p class="muted small" style="margin:12px 0 0">Если в одно время подходит несколько правил, играет правило с большим приоритетом
            (при равном — добавленное позже). Пример: плейлист по умолчанию на весь день с приоритетом 0, акция 12:00–15:00 с приоритетом 10.</p>
        </section>` : ''}
      </div>
    </div>`;

  view.querySelectorAll('[data-sg]').forEach((li) => (li.onclick = () => {
    schedGroup = li.dataset.sg;
    localStorage.setItem('schedGroup', schedGroup);
    route();
  }));
  if (!group) return;
  const open = async (rule) => { if (await editRule({ rule, groups, playlists, folders })) route(); };
  const byId = (id) => rules.find((r) => r.id === Number(id));
  const blank = (extra = {}) => ({ groupId: group.id, playlistId: playlists[0]?.id, days: '1234567', start: '00:00', end: '24:00', priority: rules.length ? 10 : 0, ...extra });
  pageActions('<button id="add-rule">Добавить правило</button>');
  $('#add-rule').onclick = () => {
    if (!playlists.length) return toast('Сначала создайте плейлист');
    open(blank());
  };
  view.querySelectorAll('.sch-block').forEach((b) => (b.onclick = (e) => { e.stopPropagation(); open(byId(b.dataset.rule)); }));
  view.querySelectorAll('.rule-list li').forEach((li) => {
    $('[data-edit]', li).onclick = () => open(byId(li.dataset.rule));
    $('[data-rdel]', li).onclick = safe(async () => {
      const r = byId(li.dataset.rule);
      if (!(await askConfirm('Удалить правило?', { text: `«${r.playlistName}» · ${daysText(r.days)} · ${ruleTime(r)}` }))) return;
      await api(`/schedules/${r.id}`, { method: 'DELETE' });
      route();
    });
  });

  // Протягивание по пустому месту колонки — новое правило на этот день и время (шаг 30 минут).
  const snap = (y) => Math.max(0, Math.min(1440, Math.round(((y / HOUR_PX) * 60) / 30) * 30));
  view.querySelectorAll('.sch-col').forEach((col) => {
    col.onpointerdown = (e) => {
      if (e.button !== 0 || e.target.closest('.sch-block')) return;
      if (!playlists.length) return toast('Сначала создайте плейлист');
      e.preventDefault();
      const top = col.getBoundingClientRect().top;
      const a = Math.min(1410, Math.floor((((e.clientY - top) / HOUR_PX) * 60) / 30) * 30);
      let b = a + 60;
      const ghost = document.createElement('div');
      ghost.className = 'sch-ghost';
      col.append(ghost);
      const paint = () => {
        const [s, en] = [Math.min(a, b), Math.max(a, b)];
        ghost.style.top = `${(s / 60) * HOUR_PX}px`;
        ghost.style.height = `${((en - s) / 60) * HOUR_PX}px`;
        ghost.textContent = `${fromMin(s)}–${fromMin(en === 1440 ? 0 : en)}`;
      };
      paint();
      const move = (ev) => {
        const m = snap(ev.clientY - top);
        b = m === a ? a + 30 : m;
        if (b < a && a - b < 30) b = a - 30;
        paint();
      };
      const up = () => {
        removeEventListener('pointermove', move);
        removeEventListener('pointerup', up);
        const [s, en] = [Math.min(a, b), Math.max(a, b)];
        ghost.remove();
        open(blank({ days: col.dataset.col, start: fromMin(s), end: en === 1440 ? '24:00' : fromMin(en) }));
      };
      addEventListener('pointermove', move);
      addEventListener('pointerup', up);
    };
  });
  // Прокрутить к утру, чтобы не начинать с ночи.
  const wrap = $('.sch-wrap', view);
  if (wrap) wrap.scrollTop = Math.max(0, Math.min(7, now.getHours() - 2)) * HOUR_PX;
}

// ---------------- Настройки и тема ----------------
const THEMES = {
  light: { label: 'Светлая', hint: 'Всегда светлое оформление' },
  dark: { label: 'Тёмная', hint: 'Всегда тёмное оформление' },
  system: { label: 'Как в системе', hint: 'Меняется вместе с настройкой компьютера' },
};
const darkQuery = matchMedia('(prefers-color-scheme: dark)');
const themeSetting = () => (THEMES[localStorage.getItem('theme')] ? localStorage.getItem('theme') : 'system');
function applyTheme() {
  const t = themeSetting();
  document.documentElement.dataset.theme = t === 'system' ? (darkQuery.matches ? 'dark' : 'light') : t;
}
function setTheme(t) {
  localStorage.setItem('theme', t);
  applyTheme();
}
darkQuery.addEventListener('change', applyTheme);
$('#theme-toggle').onclick = () => {
  setTheme(document.documentElement.dataset.theme === 'dark' ? 'light' : 'dark');
  if (location.hash.startsWith('#settings')) route();
};

/** Админка открыта по домену — скорее всего, это и есть внешний адрес сервера. */
const suggestPublicUrl = () => (/\.[a-z][a-z0-9-]*$/i.test(location.hostname) && !/\.(local|lan|home)$/i.test(location.hostname) ? location.origin : 'https://');

async function viewSettings(view) {
  const [info, account, lic, space] = await Promise.all([
    api('/info').catch(() => null),
    api('/account').catch(() => null),
    api('/license').catch(() => null),
    api('/storage').catch(() => null),
  ]);
  const isOwner = account?.owner !== false;
  const admins = isOwner ? await api('/admins').catch(() => null) : null;
  const cur = themeSetting();
  const preview = (k) => k === 'system'
    ? `<div class="theme-preview tp-system"><div class="tp-light"><div class="tp-side"><i class="a"></i><i></i></div><div class="tp-main"><div class="tp-card"></div></div></div>
       <div class="tp-dark"><div class="tp-side"><i class="a"></i><i></i></div><div class="tp-main"><div class="tp-card"></div></div></div></div>`
    : `<div class="theme-preview tp-${k}"><div class="tp-side"><i class="a"></i><i></i><i></i></div>
       <div class="tp-main"><i style="width:60%"></i><div class="tp-card"></div><div class="tp-card"></div></div></div>`;
  const tabs = {
    license: subscription ? (isOwner ? 'Подписка и лицензия' : 'Подписка') : isOwner ? 'Лицензия' : 'Место для файлов',
    accounts: 'Учётные записи',
    address: 'Адрес сервера',
    look: 'Оформление',
  };
  const wanted = location.hash.split('/')[1];
  const tab = Object.hasOwn(tabs, wanted) ? wanted : 'license';
  const cards = {};
  cards.license = `
    ${subscription ? subscriptionCard(subscription, isOwner) : ''}
    ${lic && isOwner ? licenseCard(lic) : ''}
    ${lic && !lic.cloud && isOwner ? '<section class="card" id="buy-card"><h2>Купить экраны</h2><div id="pay"></div></section>' : ''}
    ${space ? storageCard(space, isOwner) : ''}`;
  cards.look = `
    <section class="card">
      <h2>Оформление</h2>
      <div class="theme-options">
        ${Object.entries(THEMES).map(([k, t]) => `
          <button class="theme-opt ${k === cur ? 'selected' : ''}" data-theme-opt="${k}">
            ${preview(k)}
            <span>${t.label}</span>
            <span class="hint">${t.hint}</span>
          </button>`).join('')}
      </div>
      <p class="muted small" style="margin:14px 0 0">Тему можно переключить и в меню. Выбор запоминается в этом браузере.</p>
    </section>
    <section class="card">
      <h2>О системе</h2>
      <p class="muted" style="margin:0">TVEasy ${esc(info?.version ?? '')} · экранов: ${info?.displays ?? '—'} · файлов: ${info?.media ?? '—'} · плейлистов: ${info?.playlists ?? '—'}</p>
    </section>`;
  cards.accounts = `
    ${admins ? adminsCard(admins) : ''}
    <section class="card">
      <h2>Моя учётная запись</h2>
      <form id="account-form" class="account-form" autocomplete="off">
        <label>${isOwner ? 'E-mail (логин)' : 'Логин'}<input name="login" value="${esc(account?.login ?? '')}" autocomplete="username" autocapitalize="none" spellcheck="false" maxlength="64" required></label>
        <label>Новый пароль<input type="password" name="newPassword" autocomplete="new-password" placeholder="не менять" maxlength="128"></label>
        <label>Новый пароль ещё раз<input type="password" name="newPassword2" autocomplete="new-password" maxlength="128"></label>
        <label>Текущий пароль<input type="password" name="currentPassword" autocomplete="current-password" required></label>
        <div class="row"><button>Сохранить</button><p class="error" id="account-error" style="margin:0"></p></div>
      </form>
      <p class="muted small" style="margin:12px 0 0">${isOwner ? `Вы — главный администратор. E-mail и пароль админки — это и аккаунт на портале лицензий:
      пароль там меняется вместе с этим.` : 'Лицензией и администраторами управляет главный администратор.'}
      После смены логина или пароля другие браузеры выйдут из админ-панели.
      ${isOwner ? 'Забытый пароль сбрасывается на сервере: новый пароль в установщике или в файле настроек.' : 'Забыли пароль — попросите главного администратора задать новый.'}</p>
    </section>`;
  cards.address = `
    <section class="card">
      <h2>Адрес сервера для плееров</h2>
      ${info?.addresses?.length ? `
        <ul class="addr-list">${info.addresses.map((a) => `
          <li><code>${esc(a)}</code><button class="secondary" data-copy="${esc(a)}">Копировать</button></li>`).join('')}
        </ul>
        <p class="muted small" style="margin:12px 0 0">${info.cloud
          ? 'Обычно вводить его не нужно: плеер сам покажет код из 8 символов, введите его в «Экраны → Добавить экран».'
          : `Введите один из этих адресов на приставке при первом запуске плеера
        (приставка должна быть в той же сети). В эмуляторе Android — <code>http://10.0.2.2:${info.port}</code>.`}</p>`
      : `<p class="muted">${info?.cloud ? 'Укажите внешний адрес ниже.' : 'Не удалось определить адреса сервера.'}</p>`}
    </section>
    <section class="card">
      <h2>Внешний адрес</h2>
      <p class="muted small">Нужен для экранов в других сетях. Плеер там показывает код из 8 символов, вы вводите его
        в «Экраны → Добавить экран», и портал сообщает плееру этот адрес. Экранам в сети сервера он не нужен.</p>
      ${isOwner ? `
      <form id="public-url" class="row">
        <input name="url" value="${esc(info?.publicUrl ?? '')}" placeholder="https://tveasy.example.ru" autocapitalize="none" spellcheck="false" maxlength="200" style="flex:1;min-width:220px">
        <button>Сохранить</button>
      </form>
      <p class="muted small" id="public-url-note" style="margin:12px 0 0"></p>`
      : `<p style="margin:0">${info?.publicUrl ? `<code>${esc(info.publicUrl)}</code>` : 'Не указан. Его задаёт главный администратор.'}</p>`}
    </section>`;
  view.innerHTML = `
    <nav class="tabs" aria-label="Настройки">${Object.entries(tabs).map(([k, name]) =>
      `<a href="#settings/${k}"${k === tab ? ' aria-current="page"' : ''}>${name}</a>`).join('')}</nav>
    ${cards[tab]}`;
  view.querySelectorAll('[data-theme-opt]').forEach((b) => (b.onclick = () => {
    setTheme(b.dataset.themeOpt);
    view.querySelectorAll('[data-theme-opt]').forEach((x) => x.classList.toggle('selected', x === b));
    toast(`Тема: ${THEMES[b.dataset.themeOpt].label.toLowerCase()}`);
  }));
  const urlForm = $('#public-url', view);
  if (urlForm) urlForm.onsubmit = safe(async (e) => {
    e.preventDefault();
    const note = $('#public-url-note', view);
    note.textContent = 'Проверяем адрес…';
    try {
      const r = await api('/public-url', { method: 'PUT', body: { url: urlForm.url.value } });
      urlForm.url.value = r.publicUrl ?? '';
      note.textContent = r.warning ?? (r.publicUrl ? 'Адрес сохранён и отвечает.' : '');
      toast(r.publicUrl ? 'Внешний адрес сохранён' : 'Внешний адрес убран');
    } catch (ex) {
      note.textContent = '';
      throw ex;
    }
  });
  const accountForm = $('#account-form', view);
  if (accountForm) accountForm.onsubmit = async (e) => {
    e.preventDefault();
    const f = e.target;
    const err = $('#account-error', view);
    err.textContent = '';
    if (f.newPassword.value !== f.newPassword2.value) {
      err.textContent = 'Новые пароли не совпадают';
      return;
    }
    if (f.newPassword.value && f.newPassword.value.length < 4) {
      err.textContent = 'Пароль должен быть не короче 4 символов';
      return;
    }
    try {
      const r = await api('/account', {
        method: 'PUT',
        body: { login: f.login.value, newPassword: f.newPassword.value, currentPassword: f.currentPassword.value },
      });
      token = r.token;
      localStorage.setItem('token', r.token);
      f.login.value = r.login;
      f.newPassword.value = f.newPassword2.value = f.currentPassword.value = '';
      toast('Учётная запись сохранена');
    } catch (ex) {
      err.textContent = ex.message;
    }
  };
  if ($('#license-card', view)) bindLicenseCard(view);
  if (isOwner && lic) bindPay(view, lic);
  const clean = $('#storage-clean', view);
  if (clean) clean.onclick = safe(async () => {
    if (await askCleanup({ need: space.limit == null ? 0 : Math.max(0, space.used - space.limit) })) route();
  });
  if ($('#admins-card', view)) bindAdminsCard(view);
  view.querySelectorAll('[data-copy]').forEach((b) => (b.onclick = async () => {
    try {
      await navigator.clipboard.writeText(b.dataset.copy);
      toast(b.dataset.copyToast || 'Адрес скопирован');
    } catch {
      await askDialog({ title: 'Скопируйте адрес', input: { value: b.dataset.copy }, ok: 'Готово' });
    }
  }));
}

// ---------------- Администраторы ----------------
function adminsCard(a) {
  const full = a.used >= a.max;
  return `
    <section class="card" id="admins-card">
      <h2>Администраторы</h2>
      <p class="muted small">Занято ${a.used} из ${a.max} по лицензии. Администраторы работают с экранами, медиа,
        плейлистами и расписанием; лицензией и списком администраторов управляете только вы.</p>
      <ul class="addr-list">
        <li><code>${esc(a.owner)}</code><span class="muted small" style="flex:1">главный администратор (вы)</span></li>
        ${a.users.map((u) => `<li><code>${esc(u.login)}</code><span class="muted small" style="flex:1">добавлен ${esc(ruDay(u.createdAt.slice(0, 10)))}</span>
          <button class="secondary" data-admin-pass="${u.id}" data-login="${esc(u.login)}">Новый пароль</button>
          <button class="secondary" data-admin-del="${u.id}" data-login="${esc(u.login)}">Удалить</button></li>`).join('')}
      </ul>
      ${full ? `<p class="muted small">Чтобы добавить администратора, нужна лицензия на аккаунты. Ключ с аккаунтами
        вводится <a href="#settings/license">в карточке «Лицензия»</a>.</p>` : `
      <form id="admin-add" class="row" autocomplete="off">
        <input name="login" placeholder="логин или e-mail" maxlength="64" autocapitalize="none" spellcheck="false" style="flex:1;min-width:180px" required>
        <input name="password" type="password" placeholder="пароль" autocomplete="new-password" maxlength="128" style="flex:1;min-width:140px" required>
        <button>Добавить</button>
      </form>`}
      <p class="error" id="admins-error"></p>
    </section>`;
}

function bindAdminsCard(view) {
  const err = $('#admins-error', view);
  const add = $('#admin-add', view);
  if (add) add.onsubmit = async (e) => {
    e.preventDefault();
    err.textContent = '';
    try {
      await api('/admins', { method: 'POST', body: { login: add.login.value, password: add.password.value } });
      toast(`Администратор ${add.login.value} добавлен`);
      route();
    } catch (ex) {
      err.textContent = ex.message;
    }
  };
  view.querySelectorAll('[data-admin-pass]').forEach((b) => (b.onclick = async () => {
    const password = await askDialog({ title: `Новый пароль для ${b.dataset.login}`, text: 'Его сеансы в других браузерах закроются.', ok: 'Сохранить',
      input: { type: 'password', placeholder: 'новый пароль' } });
    if (!password) return;
    try {
      await api(`/admins/${b.dataset.adminPass}`, { method: 'PUT', body: { password } });
      toast('Пароль изменён');
    } catch (ex) {
      err.textContent = ex.message;
    }
  }));
  view.querySelectorAll('[data-admin-del]').forEach((b) => (b.onclick = async () => {
    const ok = await askDialog({ title: `Удалить администратора ${b.dataset.login}?`, text: 'Он сразу потеряет доступ к админ-панели.', ok: 'Удалить', danger: true });
    if (!ok) return;
    try {
      await api(`/admins/${b.dataset.adminDel}`, { method: 'DELETE' });
      route();
    } catch (ex) {
      err.textContent = ex.message;
    }
  }));
}

// ---------------- Подписка облачного сервера ----------------
let subscription = null; // на своём сервере null: лицензия бессрочная
let subscriptionServer = '';
let licenseAlert = false; // лицензия приостановлена: нет сверки с порталом или работает копия сервера

async function loadSubscription() {
  const r = await api('/subscription').catch(() => null);
  if (!r) return; // связь пропала: остаётся прежнее предупреждение
  subscription = r.subscription;
  subscriptionServer = r.serverId;
  const notice = r.license && licenseNotice(r.license);
  licenseAlert = !!notice?.bad;
  const warn = ['ending', 'grace', 'expired'].includes(subscription?.status);
  const el = $('#sub-banner');
  el.hidden = !warn && !notice;
  el.classList.toggle('bad', (warn && subscription.status !== 'ending') || !!notice?.bad);
  const html = [warn && `<b>${subscriptionText(subscription)}</b> <a href="#settings">${subscription.kind === 'tariff' ? 'Продлить' : 'Оплатить'} подписку</a>`,
    notice && `<b>${notice.text}</b> <a href="#settings">Открыть настройки</a>`].filter(Boolean).join('<br>');
  if (el.dataset.html !== html) el.innerHTML = el.dataset.html = html; // без повторного чтения вслух
}

/** Предупреждение о лицензии на всех страницах: копия сервера или давно не было сверки с порталом. */
function licenseNotice(n) {
  if (n.kind === 'copy') {
    return n.state === 'warn' ? { text: `Копия этого сервера работает ещё в одном месте. После ${esc(ruDay(n.deadline))} лицензия приостановится на обоих.` }
      : { bad: true, text: n.state === 'limited' ? 'Лицензия приостановлена: копия этого сервера работает ещё в одном месте.' : 'Лицензия закреплена за другой копией этого сервера.' };
  }
  const until = esc(ruDay(n.until));
  if (n.kind === 'stale') return { bad: true, text: n.offline ? `Файл лицензии действовал до ${until}. Загрузите новый.` : 'Лицензия приостановлена: сервер больше 30 дней не связывался с порталом.' };
  return { text: n.offline ? `Файл лицензии действует до ${until}. Загрузите новый.` : `Сервер давно не связывался с порталом лицензий. Лицензия действует до ${until}, подключите его к интернету.` };
}

const ruDay = (d) => new Date(d.length === 10 ? `${d}T00:00:00` : d).toLocaleDateString('ru-RU');

function subscriptionText(s) {
  const demo = s.kind === 'demo';
  const until = s.until && esc(ruDay(s.until));
  switch (s.status) {
    case 'none': return 'Подписка не оплачена.';
    case 'grace': return `Подписка закончилась ${until}. По ${esc(ruDay(s.graceUntil))} всё работает как обычно, потом на экранах появится строка о неоплаченной подписке.`;
    case 'expired': return `${demo ? 'Демо закончилось' : 'Подписка закончилась'} ${until}. На экранах поверх показа идёт строка о неоплаченной подписке.`;
    default: return `${demo ? 'Бесплатное демо действует' : 'Подписка оплачена'} до ${until}, ${plural(s.daysLeft, 'остался', 'осталось', 'осталось')} ${s.daysLeft} ${plural(s.daysLeft, 'день', 'дня', 'дней')}.`;
  }
}

const payText = () => `Чтобы ${subscription.kind === 'tariff' ? 'продлить подписку или добавить экраны' : 'оплатить подписку'}, напишите на
  <a href="mailto:info@tveasy.ru?subject=${encodeURIComponent(`Оплата подписки TVEasy, сервер ${subscriptionServer}`)}">info@tveasy.ru</a>
  или позвоните: <a href="tel:+79062581714">8&nbsp;906&nbsp;258-17-14</a>.`;

function subscriptionCard(s, isOwner) {
  return `
    <section class="card" id="subscription-card">
      <h2>Подписка</h2>
      ${s.until ? `<div class="license-stats">
        <div><span class="muted small">${s.kind === 'demo' ? 'Демо до' : 'Оплачена до'}</span><b>${esc(ruDay(s.until))}</b></div>
        <div><span class="muted small">Осталось дней</span><b>${s.daysLeft}</b></div>
      </div>` : `<p class="muted">${subscriptionText(s)}</p>`}
      <div id="pay">${isOwner ? '' : '<p class="muted small">Продлить подписку и добавить экраны может главный администратор.</p>'}</div>
    </section>`;
}

const fmtRub = (n) => `${n.toLocaleString('ru-RU')}&nbsp;₽`;

const buyText = (serverId) => `Чтобы купить экраны, напишите на
  <a href="mailto:info@tveasy.ru?subject=${encodeURIComponent(`Экраны TVEasy для сервера ${serverId}`)}">info@tveasy.ru</a>,
  сколько их нужно, или позвоните: <a href="tel:+79062581714">8&nbsp;906&nbsp;258-17-14</a>. Мы пришлём счёт, а после оплаты код активации. Он действует и на сервере без интернета.`;

/**
 * Форма оплаты: картой или по счёту, что подключено на портале. В облаке — продление и доплата за новые экраны, на своём сервере —
 * экраны навсегда. Если ничего не подключено или портал недоступен, остаются почта и телефон.
 */
async function bindPay(view, lic) {
  const box = $('#pay', view);
  if (!box) return;
  const own = !lic.cloud;
  let o = await api('/license/pay/offer', { method: 'POST', body: {} }).catch(() => null);
  const contacts = `<p class="muted small">${!own ? `${payText()} После оплаты новый срок появится здесь в течение часа.`
    : `${o ? '' : 'Сервер не смог получить цену с портала TVEasy, поэтому счёт здесь пока недоступен. '}${buyText(lic.serverId)}`}</p>`;
  if (!o?.enabled && !o?.invoice) {
    box.innerHTML = contacts;
    return;
  }
  const was = o.lastInvoice ?? o.lastAddInvoice ?? {};
  const what = own ? `<label class="fld">Сколько экранов купить
        <input name="add" type="number" min="1" max="${o.add.max}" value="${o.add.added}" required></label>` : `
      ${o.add ? `<fieldset class="pay-terms"><legend>Что оплатить</legend>
        <label><input type="radio" name="what" value="renew" checked><span>Продлить подписку</span></label>
        <label><input type="radio" name="what" value="add"><span>Добавить экраны</span></label>
      </fieldset>
      <label class="fld" data-add>Сколько экранов добавить
        <input name="add" type="number" min="1" max="${o.add.max}" value="1" required></label>` : ''}
      <label class="fld" data-renew>Экраны
        <input name="displays" type="number" min="${o.minDisplays}" max="${o.maxDisplays}" value="${o.displays}" required ${o.fixed ? 'readonly' : ''}></label>
      <fieldset class="pay-terms" data-renew><legend>Срок</legend>
        <label><input type="radio" name="months" value="12" checked><span>Год <em>скидка ${o.yearDiscount}%</em></span><b data-year></b></label>
        <label><input type="radio" name="months" value="1"><span>Месяц</span><b data-month></b></label>
      </fieldset>`;
  box.innerHTML = `
    <form id="pay-form" class="pay-form">
      ${what}
      ${o.enabled && o.invoice ? `<fieldset class="pay-terms"><legend>Как оплатить</legend>
        <label><input type="radio" name="method" value="card" checked><span>Картой или по СБП</span></label>
        <label><input type="radio" name="method" value="invoice"><span>По счёту, для организаций и ИП</span></label>
      </fieldset>` : ''}
      ${o.invoice ? `<fieldset class="pay-buyer" data-buyer><legend>Кто платит</legend>
        <label class="fld">Организация или ИП<input name="buyer" value="${esc(was.buyer)}" maxlength="200" placeholder="ООО «Ромашка»" required></label>
        <label class="fld">ИНН<input name="inn" value="${esc(was.inn)}" inputmode="numeric" maxlength="12" required></label>
        <label class="fld">КПП, если есть<input name="kpp" value="${esc(was.kpp)}" maxlength="9"></label>
      </fieldset>` : ''}
      <label class="fld"><span data-email-label></span>
        <input name="email" type="email" value="${esc(o.email)}" autocomplete="email" required></label>
      <p class="muted small" data-note></p>
      <button data-submit></button>
      <p class="error" data-error></p>
      <div class="pay-invoice" data-invoice role="status" hidden></div>
    </form>`;
  const f = $('#pay-form', box);
  const error = $('[data-error]', f);
  const button = $('[data-submit]', f);
  const byInvoice = () => (f.elements.method ? f.elements.method.value === 'invoice' : !o.enabled);
  const adding = () => own || f.elements.what?.value === 'add';
  const method = () => {
    const buyer = $('[data-buyer]', f);
    if (buyer) buyer.hidden = buyer.disabled = !byInvoice(); // скрытые поля не мешают отправке
    button.textContent = byInvoice() ? 'Получить счёт' : 'Перейти к оплате';
    $('[data-email-label]', f).textContent = byInvoice() ? 'Почта для связи' : 'Почта для чека';
  };
  const showInvoice = (i) => {
    const el = $('[data-invoice]', f);
    el.hidden = false;
    el.innerHTML = `<b>Счёт № ${i.number} на ${fmtRub(i.amount)}</b>
      <a href="${esc(i.url)}" target="_blank" rel="noopener">Скачать PDF</a>
      <span class="muted small">Оплатите его с расчётного счёта организации или ИП. ${adding() ? 'Экраны добавятся' : 'Подписка продлится'}, когда мы получим деньги: обычно это 1–2 рабочих дня.${own ? ' Код вводить не нужно, но сервер должен быть подключён к интернету.' : ''}</span>`;
  };
  const show = () => {
    const test = o.test ? '<b>Тестовый режим: деньги не списываются.</b>' : '';
    if (own) {
      $('[data-note]', f).innerHTML = `<b class="pay-sum">${fmtRub(o.add.price)}</b>
        ${o.add.added} × ${fmtRub(o.add.unit)}, один раз и навсегда. Всего станет экранов: ${o.add.displays}. ${test}`;
      return;
    }
    $('[data-year]', f).innerHTML = fmtRub(o.year);
    $('[data-month]', f).innerHTML = fmtRub(o.month);
    const n = Number(f.displays.value);
    $('[data-note]', f).innerHTML = adding() ? `<b class="pay-sum">Доплата ${fmtRub(o.add.price)}</b>
      За оставшееся время, до ${esc(ruDay(o.add.until))}. Срок подписки не изменится.
      Всего станет экранов: ${o.add.displays}, место для файлов: ${o.add.storageGb} ГБ. ${test}` : `Место для файлов: ${o.storageGb} ГБ. ${o.fixed
      ? `${o.add ? 'Чтобы увеличить число экранов, выберите «Добавить экраны». Чтобы уменьшить' : 'Чтобы изменить число экранов до конца оплаченного срока'}, напишите на <a href="mailto:info@tveasy.ru">info@tveasy.ru</a>.`
      : n < o.usedDisplays ? `<span class="warn-text">Подключено экранов: ${o.usedDisplays}. Лишние через 14 дней перестанут обновляться.</span>` : ''}
      ${test}`;
  };
  let timer;
  let last = 0;
  // Продлить или добавить экраны: свои поля, цена и последний счёт.
  const mode = () => {
    const toggle = (sel, on) => f.querySelectorAll(sel).forEach((el) => {
      el.hidden = !on;
      for (const i of el.querySelectorAll('input')) i.disabled = !on; // скрытые поля не мешают отправке
    });
    toggle('[data-renew]', !adding());
    toggle('[data-add]', adding());
    error.textContent = '';
    $('[data-invoice]', f).hidden = true;
    const invoice = adding() ? o.lastAddInvoice : o.lastInvoice;
    if (invoice?.unpaid) showInvoice(invoice);
    method();
    show();
  };
  mode();
  f.elements.method?.forEach((r) => (r.onchange = method));
  const reprice = () => {
    clearTimeout(timer);
    button.disabled = true; // цена на экране должна совпадать со счётом
    timer = setTimeout(async () => {
      const id = ++last;
      try {
        const next = await api('/license/pay/offer', { method: 'POST', body: { ...(!own && { displays: Number(f.displays.value) }), ...(adding() && { add: Number(f.add.value) }) } });
        if (id !== last) return;
        o = next;
        error.textContent = '';
        show();
        button.disabled = false;
      } catch (e) {
        if (id === last) error.textContent = e.message;
      }
    }, 300);
  };
  if (f.displays) f.displays.oninput = reprice;
  f.elements.what?.forEach((r) => (r.onchange = () => { mode(); reprice(); }));
  if (f.add) f.add.oninput = reprice;
  f.onsubmit = async (e) => {
    e.preventDefault();
    button.disabled = true;
    error.textContent = '';
    try {
      const body = { ...(adding() ? { add: Number(f.add.value) } : { displays: Number(f.displays.value), months: Number(f.months.value) }), email: f.email.value };
      if (byInvoice()) {
        const invoice = await api('/license/pay/invoice', { method: 'POST', body: { ...body, buyer: f.buyer.value, inn: f.inn.value.trim(), kpp: f.kpp.value.trim() } });
        o[adding() ? 'lastAddInvoice' : 'lastInvoice'] = { ...invoice, unpaid: true };
        showInvoice(invoice);
        button.disabled = false;
        return;
      }
      const { url } = await api('/license/pay', { method: 'POST', body });
      location.href = url;
    } catch (ex) {
      error.textContent = ex.message;
      button.disabled = false;
    }
  };
}

// ---------------- Лицензия ----------------
/** Экранов больше, чем лицензий: что с ними будет. o — { frozen, freezeAt }. */
function overText(n, o) {
  return `Экранов больше, чем лицензий, на ${n}. ${o.frozen
    ? 'Экраны, добавленные последними, показывают последний плейлист без обновлений.'
    : `До ${esc(fmtDateTime(new Date(o.freezeAt)))} все работают как обычно, потом экраны, добавленные последними, перестанут получать обновления.`}
    ${licenseAlert ? 'Причина и что сделать: Настройки → Лицензия.'
      : `${subscription ? 'Оплатите подписку или ещё экраны в Настройках → Подписка' : 'Купите ещё экраны в Настройках → Лицензия'} или удалите лишние экраны.`}`;
}

function licenseCard(lic) {
  const over = lic.usedDisplays > lic.maxDisplays;
  const l = lic.license;
  return `
    <section class="card" id="license-card">
      <h2>Лицензия</h2>
      ${l?.accountNumber ? `<ul class="addr-list" style="margin-bottom:12px"><li><span class="muted small">Номер аккаунта</span><code>${l.accountNumber}</code>
        <button class="secondary" data-copy="${l.accountNumber}" data-copy-toast="Номер аккаунта скопирован">Копировать</button>
        <span class="muted small">Назовите его, когда пишете или звоните в TVEasy</span></li></ul>` : ''}
      <div class="license-stats">
        <div><span class="muted small">Экраны</span><b>${lic.usedDisplays} из ${lic.maxDisplays}</b>
          <span class="muted small">свободно: ${Math.max(0, lic.maxDisplays - lic.usedDisplays)}</span></div>
        <div><span class="muted small">Администраторы</span><b>${lic.usedUsers} из ${lic.maxUsers}</b></div>
      </div>
      ${over ? `<p class="warn-text">${overText(lic.usedDisplays - lic.maxDisplays, lic)}</p>` : ''}
      ${l ? `<p class="muted small">Лицензия ${esc(l.licenseId)}${l.customer ? ` · ${esc(l.customer)}` : ''}${l.account ? ` · аккаунт <b>${esc(l.account)}</b>` : ''}
        · обновлена ${esc(ruDay(l.issuedAt))}</p>
        ${l.codes.length ? `<details class="license-codes"><summary>Активированные коды: ${l.codes.length}</summary>
          <ul>${l.codes.map((c) => `<li><code>${esc(c)}</code></li>`).join('')}</ul>
          <p class="muted small">Сохраните коды: по любому из них лицензии переносятся на новый сервер.</p></details>` : ''}`
        : `<p class="muted small">Бесплатный режим: ${lic.maxDisplays} экран без лицензии. Чтобы подключить больше экранов,
          ${lic.cloud ? '' : 'купите их ниже, в карточке «Купить экраны», или '}введите код активации.</p>`}
      ${lic.problem ? `<p class="error">Файл лицензии не принят: ${esc(lic.problem)}</p>` : ''}
      ${copyBlock(lic)}
      ${l ? confirmLine(lic) : ''}
      ${l && lic.portalUrl ? licenseCheckLine(lic.check) : ''}
      ${accountBlock(lic)}
      <p class="muted small" style="margin:6px 0 10px">Код активации:</p>
      <form id="license-form" class="row" autocomplete="off">
        <input name="code" placeholder="TVE-XXXX-XXXX-XXXX-XXXX" maxlength="32" spellcheck="false" autocapitalize="characters"
          style="flex:1;min-width:240px;font-family:ui-monospace,SFMono-Regular,Menlo,monospace" required>
        <button>Активировать</button>
      </form>
      <p class="error" id="license-error"></p>
      <ul class="addr-list"><li><span class="muted small">Номер сервера</span><code>${esc(lic.serverId)}</code>
        <button class="secondary" data-copy="${esc(lic.serverId)}" data-copy-toast="Номер сервера скопирован">Копировать</button></li></ul>
      <details class="license-offline">
        <summary>У сервера нет интернета</summary>
        <ol class="small">
          <li>Введите код в поле выше и нажмите <button type="button" class="secondary" id="license-offline-link">Получить ссылку</button>
            — откройте её на телефоне или компьютере с интернетом.${lic.portalUrl ? '' : ` Или зайдите на портал лицензий и
            укажите код и номер сервера.`}</li>
          <li>Портал выдаст файл лицензии <code>.lic</code>. Загрузите его сюда:
            <label class="secondary file-btn"><input type="file" id="license-file" accept=".lic,.json,text/plain" hidden>Загрузить файл лицензии</label></li>
        </ol>
        <p class="muted small">Файл действует 30 дней: за это время сервер должен хотя бы раз выйти в интернет. Если интернета не будет совсем,
          напишите на <a href="mailto:info@tveasy.ru?subject=${encodeURIComponent(`Сервер без интернета ${lic.serverId}`)}">info@tveasy.ru</a> номер сервера. Мы включим работу без интернета, и файл с портала будет действовать год.</p>
        <p class="muted small" id="license-offline-url"></p>
      </details>
    </section>`;
}

// Аккаунт лицензий: e-mail — логин админки, пароль — пароль админки. Сервер входит в аккаунт сам при входе в админку.
function accountBlock(lic) {
  if (!lic.portalUrl) return '';
  if (!lic.loginIsEmail) {
    return `<p class="muted small">Чтобы лицензии привязывались к аккаунту и переносились на новый сервер без кодов, сделайте
      логином админки свой e-mail <a href="#settings/accounts">в учётной записи</a>.</p>`;
  }
  const a = lic.account;
  if (a?.needCode) {
    return `<div class="pending"><div class="pending-title">Подтвердите почту ${esc(a.email)}</div>
      <p class="muted small">Мы отправили на неё код из 6 цифр. Пока почта не подтверждена, лицензии аккаунта не привязываются
        к этому серверу. Нет письма — проверьте «Спам» или верный ли e-mail <a href="#settings/accounts">в учётной записи</a>.</p>
      <form id="account-confirm" class="row" autocomplete="off">
        <input name="code" inputmode="numeric" maxlength="6" placeholder="123456" style="width:140px;letter-spacing:.2em" required>
        <button>Подтвердить</button>
        <button type="button" class="secondary" id="account-resend">Отправить код ещё раз</button>
      </form></div>`;
  }
  const status = !a
    ? 'вход в аккаунт ещё не выполнялся'
    : a.ok ? `подключён${a.servers.length ? `, других серверов с лицензиями: ${a.servers.length}` : ''}`
    : `<span class="error">${esc(a.error)}</span>`;
  const servers = a?.ok && a.servers.length
    ? `<div class="pending"><div class="pending-title">Другие серверы этого аккаунта</div>
      ${a.servers.map((s) => `<div class="pending-row"><code>${esc(s.serverId)}</code>
        <span class="muted small" style="flex:1">экранов: ${s.displays}, аккаунтов: ${s.users}${s.storageGb ? `, места: ${s.storageGb} ГБ` : ''}${s.lastSeen ? `, был на связи ${esc(ruDay(s.lastSeen))}` : ''}</span>
        <button class="secondary" data-move="${esc(s.serverId)}">Перенести сюда</button></div>`).join('')}</div>`
    : '';
  return `<ul class="addr-list"><li><span class="muted small">Аккаунт лицензий</span><code>${esc(lic.login)}</code>
      <span class="muted small" style="flex:1">${status}</span>
      <button class="secondary" id="account-sync">Обновить</button></li></ul>
    ${servers}`;
}

// Портал заметил, что с этой папкой данных работают два сервера.
function copyBlock(lic) {
  const c = lic.copy;
  if (!c) return '';
  const seen = c.others.map((o) => `${o.ip ? `<code>${esc(o.ip)}</code>, ` : ''}на связи ${esc(fmtDateTime(new Date(o.lastSeen)))}`).join('; ');
  const text = {
    warn: `Обычно это старый сервер после переезда или копия папки данных. Выключите лишний. Если он будет работать и после ${c.deadline ? esc(ruDay(c.deadline)) : 'этого'}, купленные экраны приостановятся на обоих.`,
    limited: 'Купленные экраны приостановлены на обоих серверах. Оставьте лицензию здесь или нажмите такую же кнопку на другом сервере.',
    elsewhere: 'Лицензию оставили на другом сервере, этот работает в бесплатном режиме. Если нужен именно он, верните лицензию сюда.',
  }[c.state];
  return `<div class="pending"><div class="pending-title">${c.state === 'elsewhere' ? 'Лицензия закреплена за другой копией сервера' : 'Копия этого сервера работает ещё в одном месте'}</div>
    <p class="muted small">${text}${seen ? ` Другой сервер: ${seen}.` : ''}</p>
    <p class="muted small">Нужны два сервера? Установите второй заново, без копирования папки данных, и купите для него отдельные лицензии.</p>
    <button type="button" id="license-claim">Оставить лицензию на этом сервере</button></div>`;
}

// До какого дня лицензия действует без новой сверки с порталом.
function confirmLine({ confirm: c, check }) {
  if (!c) return '';
  const until = esc(ruDay(c.until));
  if (c.stale) {
    return `<p class="error">${c.offline ? `Файл лицензии для работы без интернета действовал до ${until}. Скачайте на портале новый и загрузите его ниже.`
      : check?.ok ? 'Сервер сверился с порталом, но лицензия выглядит устаревшей. Проверьте дату и время на сервере.'
      : `Лицензия приостановлена: последнее подтверждение действовало до ${until}. Подключите сервер к интернету и нажмите «Проверить сейчас».`}</p>`;
  }
  return `<p class="muted small">${c.offline ? `Сервер может работать без интернета: файл лицензии действует до ${until}.` : `Без связи с порталом лицензия действует до ${until}. Каждая сверка продлевает этот срок.`}</p>`;
}

// Сверка с порталом: раз в час сервер забирает лицензию — так до него доходит отзыв и перенос ключей.
function licenseCheckLine(c) {
  const t = (iso) => new Date(iso).toLocaleString('ru-RU', { dateStyle: 'short', timeStyle: 'short' });
  const text = !c
    ? 'Сверка с порталом лицензий ещё не выполнялась: сервер делает её через минуту после запуска и затем раз в час.'
    : c.ok
      ? `Сверено с порталом лицензий ${t(c.at)}. Отозванные и перенесённые ключи учитываются при сверке раз в час.`
      : `<span class="warn-text">Портал лицензий недоступен (${esc(c.error)}), попытка ${t(c.at)}${c.okAt ? `, последняя удачная ${t(c.okAt)}` : ''}.</span>
        Пока действует последний файл лицензии.`;
  return `<div class="row" style="align-items:center;gap:10px;margin:4px 0 8px">
    <p class="muted small" style="flex:1;margin:0">${text}</p>
    <button type="button" class="secondary" id="license-refresh">Проверить сейчас</button></div>`;
}

function bindLicenseCard(view) {
  const err = $('#license-error', view);
  const refresh = $('#license-refresh', view);
  if (refresh) refresh.onclick = async () => {
    err.textContent = '';
    refresh.disabled = true;
    try {
      const r = await api('/license/refresh', { method: 'POST' });
      toast(`Лицензия сверена с порталом: экранов ${r.maxDisplays}`);
      route();
    } catch (ex) {
      err.textContent = ex.message;
      refresh.disabled = false;
    }
  };
  const claim = $('#license-claim', view);
  if (claim) claim.onclick = safe(async () => {
    const ok = await askDialog({ title: 'Оставить лицензию на этом сервере?', text: 'Другой сервер с этим номером при ближайшей сверке перейдёт в бесплатный режим.', ok: 'Оставить здесь' });
    if (!ok) return;
    const r = await api('/license/claim', { method: 'POST' });
    toast(`Лицензия закреплена за этим сервером: экранов ${r.maxDisplays}`);
    route();
  });
  const done = (r) => {
    toast(`Лицензия активирована: экранов ${r.maxDisplays}${r.cloud ? `, места ${r.maxStorageGb} ГБ` : ''}`);
    route();
  };
  $('#license-form', view).onsubmit = async (e) => {
    e.preventDefault();
    err.textContent = '';
    const btn = e.target.querySelector('button');
    btn.disabled = true;
    const code = e.target.code.value;
    try {
      done(await api('/license/activate', { method: 'POST', body: { code } }));
    } catch (ex) {
      const t = ex.data?.transfer;
      if (!t) {
        err.textContent = ex.message;
        return;
      }
      const ok = await askDialog({
        title: 'Перенести лицензии на этот сервер?',
        text: `Код уже активирован на сервере ${t.fromServer}. На этот сервер перейдут все его лицензии: ключей ${t.codes}, экранов ${t.displays}${t.storageGb ? `, места ${t.storageGb} ГБ` : ''}. Старый сервер потеряет их при ближайшем обновлении лицензии.`,
        ok: 'Перенести',
      });
      if (!ok) return;
      try {
        done(await api('/license/activate', { method: 'POST', body: { code, transfer: true } }));
      } catch (ex2) {
        err.textContent = ex2.message;
      }
    } finally {
      btn.disabled = false;
    }
  };
  // Пароль админки нужен заново: сервер его не хранит.
  const withPassword = async (title, text, ok, body) => {
    const password = await askDialog({ title, text, ok, input: { type: 'password', placeholder: 'пароль админки' } });
    if (!password) return;
    try {
      const r = await api('/license/account', { method: 'POST', body: { password, ...body } });
      if (r.account?.needCode) route();
      else done(r);
    } catch (ex) {
      err.textContent = ex.message;
    }
  };
  const confirm = $('#account-confirm', view);
  if (confirm) {
    confirm.onsubmit = async (e) => {
      e.preventDefault();
      err.textContent = '';
      try {
        const r = await api('/license/confirm', { method: 'POST', body: { code: confirm.code.value } });
        toast(r.account?.ok ? `Почта подтверждена: экранов ${r.maxDisplays}` : 'Код не принят');
        route();
      } catch (ex) {
        err.textContent = ex.message;
      }
    };
    $('#account-resend', view).onclick = safe(async () => {
      await api('/license/confirm', { method: 'POST', body: { resend: true } });
      toast('Код отправлен ещё раз');
    });
  }
  const sync = $('#account-sync', view);
  if (sync) sync.onclick = () => withPassword('Обновить лицензии по аккаунту', 'Введите пароль админки: он же пароль аккаунта лицензий.', 'Обновить', {});
  view.querySelectorAll('[data-move]').forEach((b) => (b.onclick = () => withPassword(
    'Перенести лицензии на этот сервер?',
    `Все лицензии сервера ${b.dataset.move} перейдут сюда. Старый сервер потеряет их при ближайшем обновлении лицензии. Введите пароль админки.`,
    'Перенести', { fromServer: b.dataset.move })));
  $('#license-offline-link', view).onclick = safe(async () => {
    const code = $('#license-form', view).code.value;
    const { url } = await api('/license/offline', { method: 'POST', body: { code } });
    const out = $('#license-offline-url', view);
    if (!url) {
      out.textContent = code ? 'Проверьте код: он должен быть вида TVE-XXXX-XXXX-XXXX-XXXX. Если адрес портала не задан, активируйте код на портале вручную.' : 'Сначала введите код активации.';
      return;
    }
    out.innerHTML = `<a href="${esc(url)}" target="_blank" rel="noopener">${esc(url)}</a>`;
  });
  $('#license-file', view).onchange = async (e) => {
    const f = e.target.files[0];
    e.target.value = '';
    if (!f) return;
    err.textContent = '';
    try {
      done(await api('/license/file', { method: 'POST', body: { file: await f.text() } }));
    } catch (ex) {
      err.textContent = ex.message;
    }
  };
}

// ---------------- Каркас ----------------
const views = { displays: viewDisplays, media: viewMedia, playlists: viewPlaylists, schedule: viewSchedule, settings: viewSettings };
const TITLES = {
  displays: ['Экраны', 'Приставки, их группы и то, что они показывают'],
  media: ['Медиа', 'Картинки и видео для показа'],
  playlists: ['Плейлисты', 'Порядок и длительность показа файлов'],
  schedule: ['Расписание', 'Какой плейлист играет в группе экранов по дням и часам'],
  settings: ['Настройки', 'Лицензия, учётная запись, оформление и подключение плееров'],
};
/** Раздел из адреса: у настроек после / идёт вкладка. */
const section = () => { const n = location.hash.slice(1).split('/')[0]; return Object.hasOwn(views, n) ? n : 'displays'; };
const markNav = () => document.querySelectorAll('.sidebar nav a').forEach((a) => {
  if (a.getAttribute('href') === `#${section()}`) a.setAttribute('aria-current', 'page');
  else a.removeAttribute('aria-current');
});
/** Кнопки раздела справа от заголовка. */
function pageActions(html) { $('#page-actions').innerHTML = html; }
const menuToggle = $('#menu-toggle');
const openMenu = (open) => {
  $('.sidebar').classList.toggle('open', open);
  menuToggle.setAttribute('aria-expanded', String(open));
};
menuToggle.onclick = () => openMenu(!$('.sidebar').classList.contains('open'));

const route = safe(async () => {
  leaveGuard = null;
  stopPending();
  isDirty = () => false;
  const name = section();
  markNav();
  openMenu(false);
  if ($('#page-title').textContent !== TITLES[name][0]) pageActions(''); // при обновлении раздела кнопки не мигают
  $('#page-title').textContent = TITLES[name][0];
  $('#page-sub').textContent = TITLES[name][1];
  document.title = `${TITLES[name][0]} — TVEasy`;
  await loadSubscription();
  await views[name]($('#view'));
});

let currentHash = location.hash;
window.onhashchange = async () => {
  if (location.hash === currentHash) return;
  if (!(await canLeave())) {
    history.replaceState(null, '', currentHash || '#displays'); // остаёмся на странице
    markNav();
    openMenu(false);
    return;
  }
  currentHash = location.hash;
  route();
};

function logout() {
  token = null;
  localStorage.removeItem('token');
  $('#app').hidden = true;
  $('#login').hidden = false;
}

$('#login-form').onsubmit = async (e) => {
  e.preventDefault();
  try {
    const { token: t } = await api('/login', {
      method: 'POST',
      body: { login: e.target.login.value, password: e.target.password.value },
    });
    e.target.password.value = '';
    $('#login-error').textContent = '';
    token = t;
    localStorage.setItem('token', t);
    $('#login').hidden = true;
    $('#app').hidden = false;
    route();
  } catch (err) {
    $('#login-error').textContent = err.message;
  }
};
$('#logout').onclick = async () => {
  if (await canLeave()) logout();
};

// Админка может быть открыта сутками: предупреждение обновляется и без перехода между разделами.
setInterval(() => { if (token) loadSubscription(); }, 30 * 60_000);

if (token) {
  $('#app').hidden = false;
  route();
} else {
  logout();
}
