import { fileURLToPath } from 'node:url';
import PDFDocument from 'pdfkit';

/** Счёт на оплату подписки или экранов для организаций и ИП: проверка реквизитов, сумма прописью и PDF. */

const font = (name) => fileURLToPath(new URL(`../assets/GolosText-${name}.ttf`, import.meta.url));

const control = (digits, weights) => (weights.reduce((sum, w, i) => sum + w * Number(digits[i]), 0) % 11) % 10;
/** ИНН с верными контрольными цифрами: 10 цифр у организации, 12 у ИП. */
export function validInn(inn) {
  if (/^\d{10}$/.test(inn)) return control(inn, [2, 4, 10, 3, 5, 9, 4, 6, 8]) === Number(inn[9]);
  if (!/^\d{12}$/.test(inn)) return false;
  return control(inn, [7, 2, 4, 10, 3, 5, 9, 4, 6, 8]) === Number(inn[10]) && control(inn, [3, 7, 2, 4, 10, 3, 5, 9, 4, 6, 8]) === Number(inn[11]);
}

/** Контрольная сумма счёта вместе с БИК: ловит опечатку в любой из двух строк. corr — корреспондентский счёт. */
export function validAccount(account, bik, corr = false) {
  if (!/^\d{20}$/.test(account) || !/^\d{9}$/.test(bik)) return false;
  const digits = (corr ? `0${bik.slice(4, 6)}` : bik.slice(6)) + account;
  return [...digits].reduce((sum, d, i) => sum + Number(d) * [7, 1, 3][i % 3], 0) % 10 === 0;
}

const UNITS = ['', 'один', 'два', 'три', 'четыре', 'пять', 'шесть', 'семь', 'восемь', 'девять', 'десять', 'одиннадцать', 'двенадцать', 'тринадцать', 'четырнадцать',
  'пятнадцать', 'шестнадцать', 'семнадцать', 'восемнадцать', 'девятнадцать'];
const TENS = ['', '', 'двадцать', 'тридцать', 'сорок', 'пятьдесят', 'шестьдесят', 'семьдесят', 'восемьдесят', 'девяносто'];
const HUNDREDS = ['', 'сто', 'двести', 'триста', 'четыреста', 'пятьсот', 'шестьсот', 'семьсот', 'восемьсот', 'девятьсот'];
const plural = (n, one, few, many) => ({ one, few }[new Intl.PluralRules('ru').select(n)] ?? many);

/** 23520 → «Двадцать три тысячи пятьсот двадцать рублей 00 копеек». */
export function rublesInWords(rubles) {
  const triple = (n, female) => {
    const rest = n % 100;
    const unit = rest < 20 ? rest : rest % 10;
    return [HUNDREDS[Math.floor(n / 100)], rest >= 20 ? TENS[Math.floor(rest / 10)] : '', female && unit === 1 ? 'одна' : female && unit === 2 ? 'две' : UNITS[unit]];
  };
  const millions = Math.floor(rubles / 1e6);
  const thousands = Math.floor(rubles / 1000) % 1000;
  const words = [
    ...(millions ? [...triple(millions), plural(millions, 'миллион', 'миллиона', 'миллионов')] : []),
    ...(thousands ? [...triple(thousands, true), plural(thousands, 'тысяча', 'тысячи', 'тысяч')] : []),
    ...triple(rubles % 1000),
  ].filter(Boolean).join(' ') || 'ноль';
  return `${words[0].toUpperCase()}${words.slice(1)} ${plural(rubles, 'рубль', 'рубля', 'рублей')} 00 копеек`;
}

const money = (rubles) => `${rubles.toLocaleString('ru-RU')},00`;

/**
 * PDF счёта. seller: { name, inn, ogrnip, address, bank, bik, account, corr, contacts }; buyer: { name, inn, kpp };
 * invoice: { number, date: Date, title, added: добавляются экраны, amount: рубли }. → Buffer
 */
export function invoicePdf({ seller, buyer, invoice }) {
  const date = invoice.date.toLocaleDateString('ru-RU', { day: 'numeric', month: 'long', year: 'numeric', timeZone: process.env.TZ || 'Europe/Moscow' });
  const title = `Счёт на оплату № ${invoice.number} от ${date}`;
  const doc = new PDFDocument({ size: 'A4', margin: 42, info: { Title: title, Author: seller.name } });
  const done = new Promise((resolve, reject) => {
    const parts = [];
    doc.on('data', (b) => parts.push(b)).on('end', () => resolve(Buffer.concat(parts))).on('error', reject);
  });
  doc.registerFont('r', font('Regular')).registerFont('b', font('Bold'));
  const left = 42;
  const width = 511;
  const text = (s, x, y, w, { size = 9.5, bold = false, align = 'left' } = {}) => {
    doc.font(bold ? 'b' : 'r').fontSize(size).text(s, x, y, { width: w, align });
    return doc.y;
  };
  const pad = 5;
  /** Строка таблицы: ячейки одной высоты, рамка вокруг каждой. cells: [[ширина, текст, настройки]…] → y под строкой. */
  const row = (y, cells) => {
    const heights = cells.map(([w, s, o = {}]) => doc.font(o.bold ? 'b' : 'r').fontSize(o.size ?? 9.5).heightOfString(s, { width: w - 2 * pad }));
    const h = Math.max(...heights) + 2 * pad;
    let x = left;
    for (const [w, s, o] of cells) {
      doc.rect(x, y, w, h).lineWidth(0.7).stroke();
      text(s, x + pad, y + pad, w - 2 * pad, o);
      x += w;
    }
    return y + h;
  };

  let y = row(42, [[311, `${seller.bank}\nБанк получателя`], [50, 'БИК\nК/с'], [150, `${seller.bik}\n${seller.corr}`]]);
  y = row(y, [[311, `ИНН ${seller.inn}\n${seller.name}\nПолучатель`], [50, 'Р/с'], [150, seller.account]]);

  y = text(title, left, y + 26, width, { size: 16, bold: true });
  doc.moveTo(left, y + 6).lineTo(left + width, y + 6).lineWidth(1.5).stroke();
  y += 18;
  const party = (label, value) => {
    text(label, left, y, 80);
    y = text(value, left + 85, y, width - 85, { bold: true }) + 8;
  };
  party('Поставщик', [seller.name, `ИНН ${seller.inn}`, seller.ogrnip && `ОГРНИП ${seller.ogrnip}`, seller.address, seller.contacts].filter(Boolean).join(', '));
  party('Покупатель', [buyer.name, `ИНН ${buyer.inn}`, buyer.kpp && `КПП ${buyer.kpp}`].filter(Boolean).join(', '));

  const sum = money(invoice.amount);
  const right = { align: 'right' };
  y = row(y + 8, [[28, '№', { bold: true }], [253, 'Услуга', { bold: true }], [50, 'Кол-во', { bold: true }], [40, 'Ед.', { bold: true }], [70, 'Цена, ₽', { bold: true, ...right }], [70, 'Сумма, ₽', { bold: true, ...right }]]);
  y = row(y, [[28, '1'], [253, invoice.title], [50, '1'], [40, 'усл.'], [70, sum, right], [70, sum, right]]);
  y += 10;
  for (const [label, value] of [['Итого:', sum], ['НДС:', 'Без НДС'], ['Всего к оплате:', sum]]) {
    text(label, left, y, width - 90, { bold: true, align: 'right' });
    y = text(value, left + width - 85, y, 80, { bold: true, align: 'right' }) + 4;
  }
  y = text(`Всего к оплате: ${rublesInWords(invoice.amount)}, без НДС.`, left, y + 10, width, { bold: true });
  y = text(`Назначение платежа: Оплата по счёту № ${invoice.number} от ${invoice.date.toLocaleDateString('ru-RU', { timeZone: process.env.TZ || 'Europe/Moscow' })}, ${invoice.title}. Без НДС.`, left, y + 14, width);
  y = text('Оплата только с расчётного счёта организации или индивидуального предпринимателя. ' + (invoice.added ? 'Экраны добавляются' : 'Подписка продлевается') + ' после поступления денег.', left, y + 8, width);
  doc.moveTo(left, y + 14).lineTo(left + width, y + 14).lineWidth(1.5).stroke();
  y += 44;
  text('Поставщик', left, y, 80, { bold: true });
  doc.moveTo(left + 85, y + 12).lineTo(left + 255, y + 12).lineWidth(0.7).stroke();
  text(seller.name, left + 265, y, width - 265);
  doc.end();
  return done;
}
