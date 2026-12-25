/**
 * Адреса из примеров: домены, которые навсегда отданы под документацию и проверки (RFC 2606 и 6761). Ящиков там нет,
 * а недоставленные письма портят репутацию почты портала. Такой логин остаётся на сервере, если его не заменили в docker-compose.yml.
 */
const EXAMPLE_DOMAIN = /(^|\.)(example\.(com|net|org)|example|test|invalid|localhost)\.?$/i;
export const isExampleEmail = (email) => EXAMPLE_DOMAIN.test(String(email ?? '').trim().split('@').at(-1));
export const exampleEmailError = (email) => `${email} — адрес из примера, письма на него не доходят. Укажите настоящую почту`;
