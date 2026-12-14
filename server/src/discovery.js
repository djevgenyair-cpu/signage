import dgram from 'node:dgram';
import os from 'node:os';

/** UDP-порт автопоиска. Плееры ищут сервер на этом порту — менять его нельзя. */
export const DISCOVERY_PORT = 41980;
const REQUEST = 'SIGNAGE_DISCOVER';

/**
 * Автопоиск сервера в локальной сети. Плеер рассылает широковещательный запрос
 * «SIGNAGE_DISCOVER 1» на UDP-порт 41980, сервер отвечает ему напрямую:
 * {"signage":1,"id":…,"name":…,"port":8080,"version":…}. Адрес сервера плеер берёт
 * из отправителя ответа, порт — из поля port.
 * Отключить: DISCOVERY=off.
 */
export function startDiscovery({ port, serverId, version, log }) {
  if (/^(off|0|false|no)$/i.test(process.env.DISCOVERY ?? '')) {
    log.info('Автопоиск сервера плеерами выключен (DISCOVERY=off)');
    return null;
  }
  const sock = dgram.createSocket({ type: 'udp4', reuseAddr: true });
  const reply = Buffer.from(JSON.stringify({ signage: 1, id: serverId, name: os.hostname(), port, version }));
  // Не больше 20 ответов в секунду: защита от использования сервера для отражённого трафика.
  let windowStart = 0;
  let count = 0;
  sock.on('message', (msg, rinfo) => {
    if (msg.length > 64 || !msg.toString('latin1').startsWith(REQUEST)) return;
    const now = Date.now();
    if (now - windowStart > 1000) {
      windowStart = now;
      count = 0;
    }
    if (++count > 20) return;
    sock.send(reply, rinfo.port, rinfo.address);
  });
  sock.on('error', (e) => {
    log.warn(`Автопоиск недоступен (UDP ${DISCOVERY_PORT}): ${e.message}. Плееры подключатся по адресу, введённому вручную`);
    sock.close();
  });
  sock.bind(DISCOVERY_PORT, () => log.info(`Автопоиск: отвечаю плеерам на UDP ${DISCOVERY_PORT}`));
  return sock;
}
