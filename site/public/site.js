// Телевизор на первом экране: слайды плейлиста сменяют друг друга, кнопки переключают время суток.
{
  const LISTS = {
    morning: [['breakfast', 'меню завтраков с ценами'], ['coffee', 'акция «Кофе и круассан»'], ['open', 'часы работы']],
    noon: [['lunch', 'обед за 390 рублей'], ['lemonade', 'домашний лимонад'], ['coffee', 'акция «Кофе и круассан»']],
    evening: [['lemonade', 'домашний лимонад'], ['coffee', 'акция «Кофе и круассан»'], ['open', 'часы работы']],
  };
  const screen = document.getElementById('screen');
  const buttons = [...document.querySelectorAll('.day button')];
  const still = matchMedia('(prefers-reduced-motion: reduce)');
  const images = { breakfast: screen.querySelector('img') };
  let list = 'morning';
  let index = 0;
  let timer;

  const image = ([name, text]) => {
    if (!images[name]) {
      const img = new Image(1280, 720);
      img.src = `img/slide-${name}.webp`;
      img.alt = `Экран кофейни: ${text}`;
      screen.append(img);
      images[name] = img;
    }
    return images[name];
  };
  const show = async () => {
    const next = image(LISTS[list][index]);
    await next.decode().catch(() => {});
    if (next !== images[LISTS[list][index][0]]) return; // пока грузилось, выбрали другое
    if (next.classList.contains('on')) return;
    window.fx?.slide(next, still.matches);
    for (const img of Object.values(images)) {
      img.classList.toggle('on', img === next);
      img.setAttribute('aria-hidden', String(img !== next));
    }
  };
  const play = () => {
    clearInterval(timer);
    // Полоска под временем суток идёт столько же, сколько плейлист.
    for (const { lastElementChild: bar } of buttons) for (const a of bar.getAnimations()) a.currentTime = 0;
    if (still.matches) return;
    timer = setInterval(() => {
      if (document.hidden) return;
      index = (index + 1) % LISTS[list].length;
      show();
    }, 4500);
  };
  for (const button of buttons) {
    button.addEventListener('click', () => {
      list = button.dataset.list;
      index = 0;
      for (const b of buttons) b.setAttribute('aria-pressed', String(b === button));
      show();
      play();
    });
  }
  still.addEventListener('change', play);
  play();
}

// Калькулятор цен. Облачные цены те же, что в CLOUD на портале (portal/src/store.js).
{
  const OWN = { free: 1, price: 2000 };
  const CLOUD = { price: 490, volumeFrom: 20, volumePrice: 390, minDisplays: 2, gbPerDisplay: 2, minGb: 5, extraGb: 10, extraPrice: 500, yearDiscount: 20 };
  const el = (id) => document.getElementById(id);
  const form = el('calc-form');
  const displays = el('calc-displays');
  const gb = el('calc-gb');
  const range = (input) => document.querySelector(`[data-for="${input.id}"]`);
  const value = (input) => Math.min(input.max, Math.max(input.min, Math.ceil(input.valueAsNumber) || 0));
  const rub = (n) => `${n >= 10000 ? n.toLocaleString('ru-RU') : n}\u00a0₽`;
  const screens = (n) => {
    const kind = new Intl.PluralRules('ru').select(n);
    return `${n}\u00a0${{ one: 'экран', few: 'экрана' }[kind] ?? 'экранов'}`;
  };

  const price = (node, n) => { if (window.fx) window.fx.count(node, n, rub); else node.textContent = rub(n); };

  const show = () => {
    const n = value(displays);
    const need = value(gb);

    const paid = Math.max(0, n - OWN.free);
    price(el('own-price'), paid * OWN.price);
    el('own-per').textContent = paid ? 'один раз' : 'бесплатно';
    el('own-why').textContent = `1\u00a0экран бесплатно${paid ? `, ${paid} по ${rub(OWN.price)}` : ''}. Место ограничено только вашим диском.`;

    const billed = Math.max(CLOUD.minDisplays, n);
    const base = Math.min(billed, CLOUD.volumeFrom);
    const volume = billed - base;
    const included = Math.max(CLOUD.minGb, billed * CLOUD.gbPerDisplay);
    const extra = Math.ceil(Math.max(0, need - included) / CLOUD.extraGb);
    const month = base * CLOUD.price + volume * CLOUD.volumePrice + extra * CLOUD.extraPrice;
    const yearly = form.elements.term.value === '12';
    const year = Math.round((month * 12 * (100 - CLOUD.yearDiscount)) / 100);
    price(el('cloud-price'), yearly ? year : month);
    el('cloud-per').textContent = yearly ? `в год вместо ${rub(month * 12)}` : 'в месяц';
    el('cloud-why').textContent = [
      `${screens(base)} по ${rub(CLOUD.price)}${volume ? `, ещё ${volume} по ${rub(CLOUD.volumePrice)}` : ''}${n < billed ? ' (это минимум)' : ''}.`,
      `В цену входит ${included}\u00a0ГБ${extra ? `, ещё ${extra * CLOUD.extraGb}\u00a0ГБ стоят ${rub(extra * CLOUD.extraPrice)} в\u00a0месяц` : ''}.`,
    ].join(' ');
  };
  for (const input of [displays, gb]) {
    const slider = range(input);
    input.addEventListener('input', () => { slider.value = value(input); show(); });
    input.addEventListener('change', () => { input.value = value(input); });
    slider.addEventListener('input', () => { input.value = slider.value; show(); });
    slider.value = value(input); // браузер мог восстановить поле после перезагрузки
  }
  for (const input of form.elements.term) input.addEventListener('change', show);
  form.addEventListener('submit', (e) => e.preventDefault());
  show();
}

// Ссылки на скачивание ведут на последний выпуск. Если GitHub не ответил, остаются ссылки из HTML.
{
  // Номер репозитория, а не имя: он не меняется при переименовании.
  fetch('https://api.github.com/repositories/1489800380/releases/latest')
    .then((r) => (r.ok ? r.json() : Promise.reject(new Error(r.status))))
    .then(({ tag_name: tag, assets }) => {
      const version = /^v(\d+\.\d+\.\d+)$/.exec(tag)?.[1];
      if (!version) return;
      const links = [...document.querySelectorAll('[data-file]')];
      const urls = new Map(assets.map((a) => [a.name, a.browser_download_url]));
      const files = links.map((a) => a.dataset.file.replace('{v}', version));
      if (!files.every((f) => urls.has(f))) return;
      links.forEach((a, i) => { a.href = urls.get(files[i]); });
      document.getElementById('version').textContent = version;
    })
    .catch(() => {});
}

// Демо облака: кнопка появляется, только когда регистрация на портале открыта. Иначе остаётся заявка.
{
  fetch('https://portal.tveasy.ru/api/demo/status')
    .then((r) => (r.ok ? r.json() : Promise.reject(new Error(r.status))))
    .then(({ open }) => {
      if (open !== true) return;
      for (const el of document.querySelectorAll('[data-demo]')) el.hidden = el.dataset.demo !== 'open';
    })
    .catch(() => {});
}
