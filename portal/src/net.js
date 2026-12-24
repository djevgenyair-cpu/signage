import net from 'node:net';

const LOCAL = new net.BlockList();
for (const [addr, bits] of [['127.0.0.0', 8], ['10.0.0.0', 8], ['172.16.0.0', 12], ['192.168.0.0', 16], ['169.254.0.0', 16]]) LOCAL.addSubnet(addr, bits, 'ipv4');
for (const [addr, bits] of [['::1', 128], ['fc00::', 7], ['fe80::', 10]]) LOCAL.addSubnet(addr, bits, 'ipv6');

const plain = (ip) => String(ip ?? '').replace(/^::ffff:(?=\d+\.)/i, '').replace(/%.*$/, '');

/**
 * Кому верить в X-Forwarded-For: только обратному прокси на этой же машине или в локальной сети, иначе
 * из интернета можно подставлять любой адрес и обходить ограничения частоты. Без адреса — соединение
 * через unix-сокет (Passenger на обычном хостинге), это тоже свой прокси.
 */
export function trustProxy(addr) {
  if (!addr) return true;
  const ip = plain(addr);
  const v = net.isIP(ip);
  return v !== 0 && LOCAL.check(ip, v === 6 ? 'ipv6' : 'ipv4');
}

/** Ключ для ограничения частоты: у IPv6 — вся сеть /64, потому что одному абоненту выдают её целиком. */
export function clientKey(addr) {
  const ip = plain(addr);
  if (net.isIP(ip) !== 6) return ip;
  const [head, tail] = ip.split('::');
  const h = head ? head.split(':') : [];
  const t = tail ? tail.split(':') : [];
  const full = tail === undefined ? h : [...h, ...Array(Math.max(0, 8 - h.length - t.length)).fill('0'), ...t];
  return `${full.slice(0, 4).map((x) => parseInt(x, 16).toString(16)).join(':')}::/64`;
}

/** Ограничение частоты с одного адреса: не больше limit за windowMs. */
export function rateLimiter(limit, windowMs) {
  const hits = new Map(); // порядок вставки = порядок начала окна: самые старые записи — первые
  const current = (key) => {
    const h = hits.get(key);
    return h && Date.now() - h.at <= windowMs ? h : null;
  };
  const hit = (addr) => {
    const key = clientKey(addr);
    const h = current(key);
    if (h) return ++h.n <= limit;
    hits.delete(key);
    hits.set(key, { at: Date.now(), n: 1 });
    for (const [k, old] of hits) {
      if (hits.size <= 100_000 && Date.now() - old.at <= windowMs) break;
      hits.delete(k);
    }
    return true;
  };
  /** Исчерпан ли лимит, без учёта новой попытки. */
  hit.blocked = (addr) => (current(clientKey(addr))?.n ?? 0) >= limit;
  return hit;
}
