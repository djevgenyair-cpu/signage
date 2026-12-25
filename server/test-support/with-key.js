// Сервер для тестов, который доверяет ещё и ключу TEST_LICENSE_KEY. В выпускаемые версии папка test-support не входит,
// а сам сервер берёт ключи только из src/license-keys.js.
import { TRUSTED_LICENSE_KEYS } from '../src/license-keys.js';

TRUSTED_LICENSE_KEYS.push(process.env.TEST_LICENSE_KEY);
await import('../src/index.js');
