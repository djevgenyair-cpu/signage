import nodemailer from 'nodemailer';

/**
 * Письма портала. SMTP задаётся переменной SMTP_URL (например smtps://user:pass@smtp.yandex.ru:465),
 * отправитель — MAIL_FROM. Без SMTP_URL письма не уходят: их текст пишется в журнал портала (для проверки без почты).
 */
export function createMailer({ smtpUrl = process.env.SMTP_URL, from = process.env.MAIL_FROM, log = console } = {}) {
  const transport = smtpUrl ? nodemailer.createTransport(smtpUrl) : null;
  /** true — письмо передано почтовому серверу, false — почта не настроена. Ошибка отправки — исключение. */
  async function send(to, subject, text) {
    if (!transport) return false;
    await transport.sendMail({ from: from || 'TVIZION <no-reply@localhost>', to, subject, text });
    return true;
  }
  async function sendCode(email, code) {
    const sent = await send(email, `Код подтверждения: ${code}`, `Код подтверждения почты для лицензий TVIZION: ${code}\n\n` +
      'Введите его в админке сервера TVIZION, в «Настройки → Лицензия». Код действует 30 минут.\n' +
      'Если вы не устанавливали сервер TVIZION, просто удалите это письмо.');
    if (!sent) log.warn?.(`SMTP_URL не задан, письмо не отправлено. Код для ${email}: ${code}`);
  }
  return { enabled: !!transport, send, sendCode };
}
