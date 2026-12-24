// Иконки TVIZION из SVG для всех платформ. Запуск: node branding/render.js
// Нужны playwright (Chromium) и ImageMagick (convert). Результаты лежат в репозитории.
const { chromium } = require('playwright');
const { execFileSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const root = path.join(__dirname, '..');
const read = (n) => fs.readFileSync(path.join(__dirname, n), 'utf8');
const player = read('player.svg');
const server = read('server.svg');
const serverSmall = read('server-small.svg'); // 32 px и меньше: без огоньков стойки
const logoDark = read('logo-dark.svg');
const glyph = player.replace(/<rect width="64"[^>]*>/, ''); // знак без подложки
const PLUM = '#2b2350';

(async () => {
  const browser = await chromium.launch();
  const page = await browser.newPage();
  // svg шириной w по центру холста width × height
  async function png(out, svg, width, height = width, w = width, background = 'transparent') {
    await page.setViewportSize({ width, height });
    await page.setContent(`<style>body{margin:0;height:100vh;display:grid;place-items:center;background:${background}}svg{display:block;width:${w}px;height:auto}</style>${svg}`);
    fs.mkdirSync(path.dirname(out), { recursive: true });
    await page.screenshot({ path: out, omitBackground: true });
  }
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'icons-'));
  async function ico(out, pick) {
    const files = [];
    for (const s of [16, 20, 24, 32, 40, 48, 64, 128, 256]) {
      const f = path.join(tmp, `${path.basename(out)}-${s}.png`);
      await png(f, pick(s), s);
      files.push(f);
    }
    execFileSync('convert', [...files, path.join(root, out)]);
  }

  await ico('player/windows/runner/resources/app_icon.ico', () => player);
  await ico('server/packaging/windows/tvizion-server.ico', (s) => (s <= 32 ? serverSmall : server));

  // macOS: вокруг иконки поля, как у системных
  for (const s of [16, 32, 64, 128, 256, 512, 1024]) {
    await png(path.join(root, `player/macos/Runner/Assets.xcassets/AppIcon.appiconset/app_icon_${s}.png`), player, s, s, s * 0.82);
  }

  // Android: обычная иконка, передний слой адаптивной (108dp, видимая часть 72dp) и баннер Android TV
  const res = path.join(root, 'player/android/app/src/main/res');
  for (const [d, k] of Object.entries({ mdpi: 1, hdpi: 1.5, xhdpi: 2, xxhdpi: 3, xxxhdpi: 4 })) {
    await png(`${res}/mipmap-${d}/ic_launcher.png`, player, 48 * k);
    await png(`${res}/mipmap-${d}/ic_launcher_foreground.png`, glyph, 108 * k, 108 * k, 66 * k);
  }
  await png(`${res}/drawable-xhdpi/tv_banner.png`, logoDark, 320, 180, 264, PLUM);

  await png(path.join(root, 'player/linux/packaging/tvizion-player.png'), player, 256);
  await browser.close();
})();
