import fs from 'node:fs';
import zlib from 'node:zlib';

// ZIP без сжатия: картинки и видео уже сжаты, а размер архива известен заранее — браузер показывает прогресс.
// Контрольная сумма считается до отправки файла и стоит в его заголовке, поэтому архив открывают любые распаковщики.
const MAX32 = 0xffffffff;
const MAX16 = 0xffff;
const UTF8_NAMES = 0x0800;

const u16 = (n) => { const b = Buffer.alloc(2); b.writeUInt16LE(n); return b; };
const u32 = (n) => { const b = Buffer.alloc(4); b.writeUInt32LE(n); return b; };
const u64 = (n) => { const b = Buffer.alloc(8); b.writeBigUInt64LE(BigInt(n)); return b; };

function dosDateTime(d) {
  if (d.getFullYear() < 1980) return [0, 0x21];
  return [
    (d.getHours() << 11) | (d.getMinutes() << 5) | (d.getSeconds() >> 1),
    ((d.getFullYear() - 1980) << 9) | ((d.getMonth() + 1) << 5) | d.getDate(),
  ];
}

/** Поле ZIP64 — только для файлов и смещений от 4 ГБ. */
const zip64Extra = (values) => (values.length ? Buffer.concat([u16(1), u16(values.length * 8), ...values.map(u64)]) : Buffer.alloc(0));

function localHeader({ nameBytes, size, date }, crc) {
  const big = size >= MAX32;
  const extra = zip64Extra(big ? [size, size] : []);
  const [time, day] = dosDateTime(date);
  return Buffer.concat([
    u32(0x04034b50), u16(big ? 45 : 20), u16(UTF8_NAMES), u16(0), u16(time), u16(day), u32(crc),
    u32(big ? MAX32 : size), u32(big ? MAX32 : size), u16(nameBytes.length), u16(extra.length), nameBytes, extra,
  ]);
}

function centralHeader({ nameBytes, size, date }, crc, offset) {
  const big = size >= MAX32;
  const far = offset >= MAX32;
  const extra = zip64Extra([...(big ? [size, size] : []), ...(far ? [offset] : [])]);
  const version = big || far ? 45 : 20;
  const [time, day] = dosDateTime(date);
  return Buffer.concat([
    u32(0x02014b50), u16(version), u16(version), u16(UTF8_NAMES), u16(0), u16(time), u16(day), u32(crc),
    u32(big ? MAX32 : size), u32(big ? MAX32 : size), u16(nameBytes.length), u16(extra.length),
    u16(0), u16(0), u16(0), u32(0), u32(far ? MAX32 : offset), nameBytes, extra,
  ]);
}

function endRecords(count, dirSize, dirOffset) {
  const end = Buffer.concat([
    u32(0x06054b50), u16(0), u16(0), u16(Math.min(count, MAX16)), u16(Math.min(count, MAX16)),
    u32(Math.min(dirSize, MAX32)), u32(Math.min(dirOffset, MAX32)), u16(0),
  ]);
  if (count < MAX16 && dirSize < MAX32 && dirOffset < MAX32) return end;
  return Buffer.concat([
    u32(0x06064b50), u64(44), u16(45), u16(45), u32(0), u32(0), u64(count), u64(count), u64(dirSize), u64(dirOffset),
    u32(0x07064b50), u32(0), u64(dirOffset + dirSize), u32(1),
    end,
  ]);
}

async function fileCrc(file) {
  let crc = 0;
  for await (const chunk of fs.createReadStream(file, { highWaterMark: 1 << 20 })) crc = zlib.crc32(chunk, crc);
  return crc;
}

/** entries: [{ name, path, size, date }]. Возвращает точный размер архива и генератор его содержимого. */
export function createZip(entries) {
  const files = entries.map((e) => ({ ...e, nameBytes: Buffer.from(e.name, 'utf8') }));
  let offset = 0;
  let dirSize = 0;
  for (const f of files) {
    dirSize += centralHeader(f, 0, offset).length;
    offset += localHeader(f, 0).length + f.size;
  }
  const size = offset + dirSize + endRecords(files.length, dirSize, offset).length;

  async function* content() {
    const dir = [];
    let pos = 0;
    for (const f of files) {
      const crc = await fileCrc(f.path);
      const head = localHeader(f, crc);
      dir.push(centralHeader(f, crc, pos));
      yield head;
      let sent = 0;
      for await (const chunk of fs.createReadStream(f.path, { highWaterMark: 1 << 18 })) {
        sent += chunk.length;
        yield chunk;
      }
      if (sent !== f.size) throw new Error(`Файл «${f.name}» изменился во время скачивания`);
      pos += head.length + f.size;
    }
    const central = Buffer.concat(dir);
    yield central;
    yield endRecords(files.length, central.length, pos);
  }
  return { size, content };
}

/** Имя, которое примут Windows, macOS и Linux; совпавшие после замены получают номер. */
export function safeNames(names) {
  const used = new Set();
  return names.map((name) => {
    let clean = name.replace(/[<>:"/\\|?*\u0000-\u001f]/g, '_').replace(/[. ]+$/, '') || 'file';
    if (/^(con|prn|aux|nul|com\d|lpt\d)(\.|$)/i.test(clean)) clean = `_${clean}`;
    const dot = clean.lastIndexOf('.');
    const [base, ext] = dot > 0 ? [clean.slice(0, dot), clean.slice(dot)] : [clean, ''];
    let unique = clean;
    for (let i = 2; used.has(unique.toLocaleLowerCase('ru')); i++) unique = `${base} (${i})${ext}`;
    used.add(unique.toLocaleLowerCase('ru'));
    return unique;
  });
}
