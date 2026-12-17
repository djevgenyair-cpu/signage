// Точка входа для хостинга с Phusion Passenger (например, обычный хостинг Джино), где приложение
// запускается из app.js в папке сайта. Настройки берутся из файла portal.env рядом (KEY=значение),
// порт назначает Passenger. Без верхнеуровневого await: файл можно и require(), и import.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const envFile = path.join(here, 'portal.env');
if (fs.existsSync(envFile)) process.loadEnvFile(envFile);
process.env.DATA_DIR ||= path.join(here, 'data');

import('./src/index.js').catch((e) => {
  console.error(e);
  process.exit(1);
});
