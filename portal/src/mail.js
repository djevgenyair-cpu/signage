import nodemailer from 'nodemailer';

/**
 * Отправка писем с кодом подтверждения почты. SMTP задаётся переменной SMTP_URL
 * (например smtps://user:pass@smtp.yandex.ru:465), отправитель — MAIL_FROM.
 * Без SMTP_URL письмо не уходит: код пишется в журнал портала (для проверки без почты).
 */
export function createMailer({ smtpUrl = process.env.SMTP_URL, from = process.env.MAIL_FROM, log = console } = {}) {
  const transport = smtpUrl ? nodemailer.createTransport(smtpUrl) : null;
  return async function sendCode(email, code) {
    const text = `Код подтверждения почты для лицензий Simple Signage: ${code}\n\n` +
      'Введите его в админке сервера Signage, в «Настройки → Лицензия». Код действует 30 минут.\n' +
      'Если вы не устанавливали сервер Signage, просто удалите это письмо.';
    if (!transport) {
      log.warn?.(`SMTP_URL не задан, письмо не отправлено. Код для ${email}: ${code}`);
      return;
    }
    await transport.sendMail({ from: from || 'Simple Signage <no-reply@localhost>', to: email, subject: `Код подтверждения: ${code}`, text });
  };
}
