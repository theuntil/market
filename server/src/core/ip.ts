import ipaddr from 'ipaddr.js';

/** Cloudflare IP aralıkları (worker günlük olarak cloudflare.com/ips adresinden günceller). */
export const CLOUDFLARE_RANGES = [
  '173.245.48.0/20', '103.21.244.0/22', '103.22.200.0/22', '103.31.4.0/22', '141.101.64.0/18', '108.162.192.0/18',
  '190.93.240.0/20', '188.114.96.0/20', '197.234.240.0/22', '198.41.128.0/17', '162.158.0.0/15', '104.16.0.0/13',
  '104.24.0.0/14', '172.64.0.0/13', '131.0.72.0/22',
  '2400:cb00::/32', '2606:4700::/32', '2803:f800::/32', '2405:b500::/32', '2405:8100::/32', '2a06:98c0::/29', '2c0f:f248::/32',
];

/** Asla engellenmemesi gereken özel ve ayrılmış aralıklar (IP API dokümanı, Bölüm 9 kural 1). */
export const PRIVATE_RANGES = [
  '10.0.0.0/8', '172.16.0.0/12', '192.168.0.0/16', '127.0.0.0/8', '100.64.0.0/10', '169.254.0.0/16', '0.0.0.0/8',
  '::1/128', 'fc00::/7', 'fe80::/10', '::/128',
];

/**
 * Yönetici tarafından girilen adresler (sağlayıcılar, comms hub, IP API) için: kendi ağınızdaki servislere
 * (ör. aynı sunucudaki botlar, Docker ağı) izin verilir; ancak konteynerin kendisi (loopback) ve bulut meta veri
 * adresleri (169.254.169.254 vb.) hiçbir zaman hedeflenemez.
 */
export const LOCAL_ONLY_RANGES = [
  '127.0.0.0/8', '0.0.0.0/8', '169.254.0.0/16', '100.100.100.200/32',
  '::1/128', '::/128', 'fe80::/10', 'fd00:ec2::254/128',
];

export function normalizeIp(input: string | undefined | null): string | null {
  if (!input) return null;
  let s = input.trim();
  if (s.startsWith('[') && s.includes(']')) s = s.slice(1, s.indexOf(']'));
  if (/^\d+\.\d+\.\d+\.\d+:\d+$/.test(s)) s = s.split(':')[0];
  if (!ipaddr.isValid(s)) return null;
  let addr = ipaddr.parse(s);
  if (addr.kind() === 'ipv6' && (addr as ipaddr.IPv6).isIPv4MappedAddress()) addr = (addr as ipaddr.IPv6).toIPv4Address();
  return addr.toString();
}

type Range = [ipaddr.IPv4 | ipaddr.IPv6, number];
const rangeCache = new Map<string, Range | null>();

function parseRange(cidr: string): Range | null {
  if (rangeCache.has(cidr)) return rangeCache.get(cidr)!;
  let r: Range | null = null;
  try {
    if (cidr.includes('/')) r = ipaddr.parseCIDR(cidr) as Range;
    else {
      const ip = normalizeIp(cidr);
      if (ip) {
        const a = ipaddr.parse(ip);
        r = [a, a.kind() === 'ipv4' ? 32 : 128];
      }
    }
  } catch { r = null; }
  rangeCache.set(cidr, r);
  return r;
}

export function ipInRanges(ip: string, ranges: readonly string[]): boolean {
  const n = normalizeIp(ip);
  if (!n) return false;
  const addr = ipaddr.parse(n);
  for (const c of ranges) {
    const r = parseRange(c);
    if (!r) continue;
    if (r[0].kind() !== addr.kind()) continue;
    if ((addr as any).match(r)) return true;
  }
  return false;
}

export function isValidIpOrCidr(value: string): boolean {
  return parseRange(value.trim()) !== null;
}

export function isPublicUnicast(ip: string): boolean {
  const n = normalizeIp(ip);
  if (!n) return false;
  return ipaddr.parse(n).range() === 'unicast';
}

export interface ClientIpOptions {
  trustedProxies: readonly string[];
  behindCloudflare: boolean;
  cloudflareRanges: readonly string[];
}

/**
 * Gerçek istemci IP'sini güvenli şekilde bulur.
 * - Doğrudan bağlantı güvenilir bir vekil (Traefik/Docker ağı) değilse başlıklar YOK sayılır (taklit engellenir).
 * - X-Forwarded-For zinciri sağdan sola okunur; güvenilir vekiller atlanır.
 * - İlk güvenilmeyen adres bir Cloudflare adresiyse ve Cloudflare modu açıksa CF-Connecting-IP kullanılır.
 */
export function resolveClientIp(peer: string | undefined, headers: Record<string, string | string[] | undefined>, o: ClientIpOptions): string {
  const peerIp = normalizeIp(peer) ?? '0.0.0.0';
  const trusted = [...PRIVATE_RANGES, ...o.trustedProxies];
  if (!ipInRanges(peerIp, trusted)) return peerIp;
  const xffRaw = headers['x-forwarded-for'];
  const xff = (Array.isArray(xffRaw) ? xffRaw.join(',') : xffRaw ?? '').split(',').map((s) => normalizeIp(s)).filter(Boolean) as string[];
  let candidate = peerIp;
  for (let i = xff.length - 1; i >= 0; i--) {
    candidate = xff[i];
    if (!ipInRanges(candidate, trusted)) break;
  }
  if (o.behindCloudflare && ipInRanges(candidate, o.cloudflareRanges)) {
    const cf = headers['cf-connecting-ip'];
    const cfIp = normalizeIp(Array.isArray(cf) ? cf[0] : cf);
    if (cfIp) return cfIp;
  }
  if (!xff.length) {
    const real = headers['x-real-ip'];
    const realIp = normalizeIp(Array.isArray(real) ? real[0] : real);
    if (realIp) return realIp;
  }
  return candidate;
}
