import { getSettings } from './settings';
import { httpFetch } from './net';
import { CLOUDFLARE_RANGES, PRIVATE_RANGES, ipInRanges, isPublicUnicast, normalizeIp } from './ip';

/**
 * IP Management API istemcisi (rovandcloud). Doküman kuralları:
 * - x-api-key başlığı; 401/403 TEKRAR DENENMEZ (5 hatalı deneme tüm projeleri kilitler).
 * - 429 → 60 sn bekle; 5xx/zaman aşımı → artan aralıklarla tekrar.
 * - Yalnızca tek IPv4/IPv6; korunan IP'ler, özel aralıklar ve Cloudflare aralıkları asla gönderilmez.
 * - Süre: 30m / 24h / 7d / kalıcı (duration gönderilmez).
 * - DELETE engeli herkes için kaldırır; bu yüzden yalnızca bizim koyduğumuz engeller kaldırılır.
 */
export type RemoteDuration = '30m' | '24h' | '7d' | 'permanent';

export class IpApiError extends Error {
  constructor(message: string, public status: number, public retryable: boolean, public retryAfterMs?: number) { super(message); }
}

export function pickDuration(remainingSeconds: number | null): RemoteDuration {
  if (remainingSeconds == null) return 'permanent';
  if (remainingSeconds <= 30 * 60) return '30m';
  if (remainingSeconds <= 24 * 3600) return '24h';
  if (remainingSeconds <= 7 * 86400) return '7d';
  return 'permanent';
}

export async function assertBlockable(ip: string, extraProtected: string[] = []): Promise<string> {
  const n = normalizeIp(ip);
  if (!n || ip.includes('/')) throw new IpApiError('Geçersiz veya desteklenmeyen IP (CIDR desteklenmez)', 400, false);
  const s = await getSettings('ipApi');
  const protectedList = [...s.protectedIps, ...extraProtected];
  if (protectedList.some((p) => normalizeIp(p) === n || (p.includes('/') && ipInRanges(n, [p])))) throw new IpApiError('Korunan IP engellenemez', 400, false);
  if (ipInRanges(n, PRIVATE_RANGES) || !isPublicUnicast(n)) throw new IpApiError('Özel veya ayrılmış IP engellenemez', 400, false);
  if (ipInRanges(n, CLOUDFLARE_RANGES)) throw new IpApiError('Cloudflare IP aralığı engellenemez', 400, false);
  return n;
}

async function call(method: 'GET' | 'POST' | 'DELETE', path: string, body?: unknown): Promise<any> {
  const s = await getSettings('ipApi');
  if (!s.url || !s.apiKey) throw new IpApiError('IP API adresi veya anahtarı tanımlı değil', 0, false);
  let res;
  try {
    res = await httpFetch(s.url.replace(/\/+$/, '') + path, {
      method,
      headers: { 'x-api-key': s.apiKey, ...(body ? { 'content-type': 'application/json' } : {}) },
      body: body ? JSON.stringify(body) : undefined,
      timeoutMs: 30_000,
      guard: 'internal',
    });
  } catch (e) {
    throw new IpApiError(`Ağ hatası: ${(e as Error).message}`, 0, true);
  }
  const isJson = res.contentType.includes('application/json');
  let data: any = null;
  if (isJson) { try { data = res.json(); } catch { data = null; } }
  if (res.ok && data?.success) return data;
  const msg = data?.error ?? (isJson ? `HTTP ${res.status}` : `HTTP ${res.status} (JSON olmayan yanıt: WAF/Traefik reddi olabilir)`);
  const retryable = res.status === 429 || res.status >= 500;
  throw new IpApiError(msg, res.status, retryable, res.status === 429 ? 60_000 : undefined);
}

export async function ipApiHealth() {
  const s = await getSettings('ipApi');
  const res = await httpFetch(s.url.replace(/\/+$/, '') + '/api/v1/health', { timeoutMs: 15_000, guard: 'internal' });
  return { status: res.status, body: res.text().slice(0, 300) };
}

export async function ipApiBlock(ip: string, duration: RemoteDuration) {
  const target = await assertBlockable(ip);
  return call('POST', '/api/v1/blocks', duration === 'permanent' ? { ip: target } : { ip: target, duration });
}

export async function ipApiUnblock(ip: string) {
  const path = `/api/v1/blocks/${encodeURIComponent(ip)}`;
  try {
    return await call('DELETE', path);
  } catch (err) {
    if (err instanceof IpApiError && err.status === 500) {
      const state = await call('GET', path);
      if (!state.blocked) return { success: true, alreadyRemoved: true };
    }
    throw err;
  }
}

export async function ipApiStatus(ip: string) {
  return call('GET', `/api/v1/blocks/${encodeURIComponent(ip)}`);
}

export async function ipApiList() {
  return call('GET', '/api/v1/blocks');
}
