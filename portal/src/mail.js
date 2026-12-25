import nodemailer from 'nodemailer';
import { exampleEmailError, isExampleEmail } from './email.js';

/** Без этого зависший почтовый сервер держал бы все остальные письма до 10 минут. */
const TIMEOUTS = { connectionTimeout: 20_000, greetingTimeout: 20_000, socketTimeout: 30_000 };
const NOT_SET = 'Почта портала не настроена: не задан SMTP_URL';

/** Почему SMTP_URL записан неверно, или null. Знаки / ? # в пароле без кодирования уводят часть пароля в адрес сервера. */
function urlProblem(smtpUrl) {
  const hint = 'Нужно так: smtps://логин%40домен:пароль@сервер:465, а знаки @ : / ? # % в логине и пароле пишутся кодами: %40 %3A %2F %3F %23 %25';
  if (!URL.canParse(smtpUrl)) return `SMTP_URL записан неверно. ${hint}`;
  const u = new URL(smtpUrl);
  const ok = ['smtp:', 'smtps:'].includes(u.protocol) && u.hostname && ['', '/'].includes(u.pathname) && !u.hash && !u.search.includes('@') && (!smtpUrl.includes('@') || u.username);
  return ok ? null : `SMTP_URL записан неверно. ${hint}`;
}

/**
 * Причина сбоя для продавца. Текст самой ошибки не берём: в нём бывают части SMTP_URL. Ответ почтового сервера нужен
 * (в нём сказано, что не так), но пароль из него вырезается.
 */
export function explainMailError(e, smtpUrl = '') {
  if (e?.mailProblem) return e.mailProblem;
  const why = {
    EAUTH: 'Почтовый сервер не принял логин или пароль. Проверьте их в SMTP_URL',
    EDNS: 'Почтовый сервер не найден. Проверьте его адрес в SMTP_URL и интернет у портала',
    ETIMEDOUT: 'Почтовый сервер не отвечает. Возможно, порт закрыт или неверен',
    ECONNECTION: 'Почтовый сервер оборвал соединение',
    ESOCKET: 'Не удалось соединиться с почтовым сервером. Проверьте адрес и порт: 465 — smtps://, 587 — smtp://',
    ETLS: 'Не удалось установить защищённое соединение с почтовым сервером. Проверьте порт: 465 — smtps://, 587 — smtp://',
  }[e?.code] ?? (e?.code !== 'EENVELOPE' ? 'Почтовый сервер не принял письмо'
    : e.command === 'MAIL FROM' ? 'Почтовый сервер не принял отправителя. В MAIL_FROM должен быть тот же ящик, что и в SMTP_URL' : 'Почтовый сервер не принял адрес получателя');
  let answer = String(e?.response ?? '').replace(/[\u0000-\u001f\u007f]+/g, ' ').trim();
  const raw = URL.canParse(smtpUrl) ? new URL(smtpUrl).password : '';
  let pass = raw;
  try {
    pass = decodeURIComponent(raw);
  } catch {
    /* знак % в пароле не закодирован: пароль — как есть */
  }
  for (const secret of [raw, pass, pass && Buffer.from(pass).toString('base64')]) if (secret) answer = answer.replaceAll(secret, '***');
  return answer ? `${why}. Ответ сервера: ${answer.slice(0, 300)}` : why;
}

/**
 * Письма портала. SMTP задаётся переменной SMTP_URL (например smtps://user:pass@smtp.yandex.ru:465),
 * отправитель — MAIL_FROM. Без SMTP_URL письма не уходят: их текст пишется в журнал портала (для проверки без почты).
 * deliver — отправка для тестов вместо SMTP.
 */
export function createMailer({ smtpUrl = process.env.SMTP_URL, from = process.env.MAIL_FROM, log = console, deliver = null } = {}) {
  const url = String(smtpUrl ?? '').trim();
  const problem = deliver ? null : url ? urlProblem(url) : NOT_SET;
  const transport = deliver || problem ? null : nodemailer.createTransport({ url, ...TIMEOUTS });
  // Состояние живёт до перезапуска: исправленные настройки требуют перезапуска, и прежняя ошибка уже ни о чём не говорит.
  const last = { okAt: null, error: null, errorAt: null };
  if (url && problem) log.error?.(problem);

  /** true — письмо передано почтовому серверу, false — почта не настроена. Ошибка отправки — исключение с понятной причиной в mailProblem. */
  async function send(to, subject, text) {
    // До отправки: это ошибка в адресе, а не сбой почты, поэтому в status() она не попадает.
    if (isExampleEmail(to)) throw Object.assign(new Error(exampleEmailError(to)), { mailProblem: exampleEmailError(to) });
    try {
      if (deliver) {
        if (!(await deliver(to, subject, text))) return false;
      } else if (!url) return false;
      else if (problem) throw Object.assign(new Error(problem), { mailProblem: problem });
      else await transport.sendMail({ from: from || 'TVEasy <no-reply@localhost>', to, subject, text });
    } catch (e) {
      const mailProblem = explainMailError(e, url);
      Object.assign(last, { error: mailProblem, errorAt: new Date().toISOString() });
      log.warn?.(`Письмо не отправлено. ${mailProblem}`);
      throw Object.assign(new Error(mailProblem), { mailProblem });
    }
    Object.assign(last, { okAt: new Date().toISOString(), error: null, errorAt: null });
    return true;
  }
  async function sendCode(email, code) {
    const sent = await send(email, `Код подтверждения: ${code}`, `Код подтверждения почты для лицензий TVEasy: ${code}\n\n` +
      'Введите его в админке сервера TVEasy, в «Настройки → Лицензия». Код действует 30 минут.\n' +
      'Если вы не устанавливали сервер TVEasy, просто удалите это письмо.');
    if (!sent) log.warn?.(`SMTP_URL не задан, письмо не отправлено. Код для ${email}: ${code}`);
  }
  /** Для портала: адрес сервера и отправитель без логина и пароля. */
  const status = () => ({ enabled: !problem, problem, server: transport ? new URL(url).host : null, from: from || null, ...last });
  return { enabled: !problem, send, sendCode, status };
}
