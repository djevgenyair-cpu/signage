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
    for (const img of Object.values(images)) {
      img.classList.toggle('on', img === next);
      img.setAttribute('aria-hidden', String(img !== next));
    }
  };
  const play = () => {
    clearInterval(timer);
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
  fetch('https://portal.tvizion.ru/api/demo/status')
    .then((r) => (r.ok ? r.json() : Promise.reject(new Error(r.status))))
    .then(({ open }) => {
      if (open !== true) return;
      for (const el of document.querySelectorAll('[data-demo]')) el.hidden = el.dataset.demo !== 'open';
    })
    .catch(() => {});
}
