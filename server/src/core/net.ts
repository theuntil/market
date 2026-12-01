import { lookup } from 'node:dns';
import { lookup as lookupAsync } from 'node:dns/promises';
import { isIP } from 'node:net';
import { Agent, fetch as ufetch, type RequestInit as URequestInit } from 'undici';
import { ipInRanges, LOCAL_ONLY_RANGES, PRIVATE_RANGES } from './ip';

export const BROWSER_HEADERS = {
  'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Safari/537.36',
  'Accept-Language': 'tr-TR,tr;q=0.9,en;q=0.8',
};

/** Engellenen adres için anlaşılır mesaj (yönetici girdisinde ne yapılacağını söyler). */
function blockedError(host: string, mode: 'strict' | 'internal') {
  const msg = mode === 'internal'
    ? `Güvenlik: yerel veya meta veri adresine bağlantı engellendi (${host}). Aynı sunucudaki bir servis için Docker servis adını (ör. http://tvbot:8080) veya sunucunun ağ IP'sini girin.`
    : `Güvenlik: iç ağ adresine istek engellendi (${host})`;
  return Object.assign(new Error(msg), { statusCode: 400, code: 'SSRF_BLOCKED' });
}

/** SSRF koruması: verilen aralıklara giden istekleri DNS çözümlemesi sırasında (yeniden bağlamaya karşı) reddeder. */
function guardAgent(ranges: readonly string[], connections: number, mode: 'strict' | 'internal') {
  return new Agent({
    connect: {
      lookup(hostname, options, callback) {
        lookup(hostname, { ...options, all: true }, (err, addresses) => {
          if (err) return callback(err, '', 0);
          const list = (Array.isArray(addresses) ? addresses : [{ address: addresses as unknown as string, family: 4 }]) as { address: string; family: number }[];
          const bad = list.find((a) => ipInRanges(a.address, ranges));
          if (bad) return callback(blockedError(hostname, mode), '', 0);
          const first = list[0];
          if ((options as any).all) return (callback as any)(null, list);
          callback(null, first.address, first.family);
        });
      },
    },
    keepAliveTimeout: 10_000,
    connections,
  });
}
/** Dışarıdan gelen adresler (yükleme, haber RSS): tüm özel ağ yasak. */
const guardedAgent = guardAgent(PRIVATE_RANGES, 64, 'strict');
/** Yöneticinin girdiği servisler: özel ağ serbest, loopback ve meta veri yasak. */
const localGuardAgent = guardAgent(LOCAL_ONLY_RANGES, 128, 'internal');

/** WebSocket gibi undici dışı bağlantılar için önceden adres denetimi. */
export async function assertHostAllowed(url: string, mode: 'strict' | 'internal' = 'internal') {
  const u = new URL(url);
  const host = u.hostname.replace(/^\[|\]$/g, '');
  const ranges = mode === 'strict' ? PRIVATE_RANGES : LOCAL_ONLY_RANGES;
  const list = isIP(host) ? [{ address: host }] : await lookupAsync(host, { all: true });
  const bad = list.find((a) => ipInRanges(a.address, ranges));
  if (bad || /^localhost$/i.test(host)) throw blockedError(u.hostname, mode);
}

const normalAgent = new Agent({ keepAliveTimeout: 30_000, connections: 128, pipelining: 1 });

export class HttpError extends Error {
  constructor(message: string, public status: number, public body?: string, public headers?: Headers) {
    super(message);
  }
}

export interface FetchOptions {
  method?: string;
  headers?: Record<string, string>;
  body?: string | Buffer | Uint8Array;
  timeoutMs?: number;
  /**
   * true / 'strict': tüm iç ağ adresleri engellenir (kullanıcının verdiği dış adresler).
   * 'internal': yalnızca loopback ve meta veri adresleri engellenir (yöneticinin girdiği servisler).
   */
  guard?: boolean | 'strict' | 'internal';
  /** iç kullanım: izlenen yönlendirme sayısı */
  redirects?: number;
  maxBytes?: number;
  signal?: AbortSignal;
}

export interface FetchResult {
  status: number;
  ok: boolean;
  headers: Headers;
  contentType: string;
  buffer: Buffer;
  text(): string;
  json<T = any>(): T;
}

export function assertSafeUrl(url: string, mode: 'strict' | 'internal' = 'strict') {
  let u: URL;
  try { u = new URL(url); } catch { throw Object.assign(new Error('Geçersiz adres'), { statusCode: 400 }); }
  if (!['http:', 'https:', 'ws:', 'wss:'].includes(u.protocol) || (mode === 'strict' && !['http:', 'https:'].includes(u.protocol))) throw Object.assign(new Error('Yalnızca http/https adresleri desteklenir'), { statusCode: 400 });
  const host = u.hostname.replace(/^\[|\]$/g, '');
  const ranges = mode === 'strict' ? PRIVATE_RANGES : LOCAL_ONLY_RANGES;
  if (isIP(host) && ipInRanges(host, ranges)) throw blockedError(host, mode);
  if (/^localhost$/i.test(host) || (mode === 'strict' && /^(.*\.local|.*\.internal)$/i.test(host))) throw blockedError(host, mode);
  return u;
}

export async function httpFetch(url: string, o: FetchOptions = {}): Promise<FetchResult> {
  const mode = o.guard === 'internal' ? 'internal' : o.guard ? 'strict' : null;
  if (mode) assertSafeUrl(url, mode);
  const ctrl = new AbortController();
  const timeout = setTimeout(() => ctrl.abort(new Error('Zaman aşımı')), o.timeoutMs ?? 15_000);
  const onAbort = () => ctrl.abort(o.signal?.reason);
  o.signal?.addEventListener('abort', onAbort, { once: true });
  try {
    const init: URequestInit = {
      method: o.method ?? 'GET',
      headers: { 'accept-encoding': 'gzip, deflate, br', ...(o.headers ?? {}) },
      body: o.body as any,
      signal: ctrl.signal,
      dispatcher: mode === 'strict' ? guardedAgent : mode === 'internal' ? localGuardAgent : normalAgent,
      redirect: o.guard ? 'manual' : 'follow',
    };
    const res = await ufetch(url, init);
    if (o.guard && res.status >= 300 && res.status < 400) {
      const loc = res.headers.get('location');
      if (loc) {
        if ((o.redirects ?? 0) >= 5) throw new HttpError('Çok fazla yönlendirme', 508);
        const next = new URL(loc, url).toString();
        return httpFetch(next, { ...o, guard: mode ?? 'internal', redirects: (o.redirects ?? 0) + 1 });
      }
    }
    const max = o.maxBytes ?? 25 * 1024 * 1024;
    const chunks: Buffer[] = [];
    let size = 0;
    if (res.body) {
      for await (const chunk of res.body as any as AsyncIterable<Uint8Array>) {
        size += chunk.byteLength;
        if (size > max) {
          ctrl.abort();
          throw new HttpError(`Yanıt çok büyük (> ${Math.round(max / 1024 / 1024)} MB)`, 413);
        }
        chunks.push(Buffer.from(chunk));
      }
    }
    const buffer = Buffer.concat(chunks);
    const headers = res.headers as unknown as Headers;
    const contentType = res.headers.get('content-type') ?? '';
    return {
      status: res.status,
      ok: res.status >= 200 && res.status < 300,
      headers,
      contentType,
      buffer,
      text: () => buffer.toString('utf8'),
      json: () => JSON.parse(buffer.toString('utf8')),
    };
  } catch (err: any) {
    if (err?.name === 'AbortError' || ctrl.signal.aborted) {
      throw new HttpError(o.signal?.aborted ? 'İstek iptal edildi' : 'Zaman aşımı', 0);
    }
    const cause = err?.cause ?? err;
    if (cause?.code === 'SSRF_BLOCKED') throw Object.assign(new HttpError(cause.message, 0), { code: cause.code });
    const host = (() => { try { return new URL(url).host; } catch { return ''; } })();
    const detail = cause?.code ? `${cause.code}${host ? ` (${host})` : ''}` : cause?.message ?? String(err);
    throw Object.assign(new HttpError(`Bağlantı kurulamadı: ${detail}`, 0), { code: cause?.code });
  } finally {
    clearTimeout(timeout);
    o.signal?.removeEventListener('abort', onAbort);
  }
}

/** JSON bekleyen istek: içerik türü kontrolü dahil (EVDS'in 200 + HTML tuzağına karşı). */
export async function fetchJson<T = any>(url: string, o: FetchOptions = {}): Promise<T> {
  const res = await httpFetch(url, { ...o, headers: { accept: 'application/json', ...(o.headers ?? {}) } });
  const text = res.text();
  if (!res.ok) throw new HttpError(`HTTP ${res.status}: ${text.slice(0, 300)}`, res.status, text, res.headers);
  if (/text\/html/i.test(res.contentType) || /^\s*<(!doctype|html)/i.test(text)) {
    throw new HttpError('JSON yerine HTML döndü (geçit/bot koruması olabilir)', res.status, text.slice(0, 300), res.headers);
  }
  try { return JSON.parse(text) as T; } catch { throw new HttpError(`Geçersiz JSON: ${text.slice(0, 200)}`, res.status, text.slice(0, 300), res.headers); }
}
