import { HttpError, httpFetch, type FetchOptions, type FetchResult } from '../net';
import { ProviderError } from './types';

/**
 * Sağlayıcı başına HTTP istemcisi: saniye/dakika/gün limitleri (token bucket),
 * 429 sonrası otomatik bekleme, istatistik (istek, hata, gecikme).
 */
export interface RateConfig { perSecond?: number; perMinute?: number; perDay?: number }

class Bucket {
  private tokens: number;
  private last = Date.now();
  constructor(private capacity: number, private refillPerMs: number) { this.tokens = capacity; }
  take(): number {
    const now = Date.now();
    this.tokens = Math.min(this.capacity, this.tokens + (now - this.last) * this.refillPerMs);
    this.last = now;
    if (this.tokens >= 1) { this.tokens -= 1; return 0; }
    return Math.ceil((1 - this.tokens) / this.refillPerMs);
  }
}

export interface HttpStats { requests: number; errors: number; latencyMs: number; lastStatus: number; dayCount: number; pausedUntil: number }

export class ProviderHttp {
  private buckets: Bucket[] = [];
  private chain: Promise<void> = Promise.resolve();
  private pausedUntil = 0;
  private day = new Date().toISOString().slice(0, 10);
  readonly stats: HttpStats = { requests: 0, errors: 0, latencyMs: 0, lastStatus: 0, dayCount: 0, pausedUntil: 0 };

  constructor(private rate: RateConfig, private defaults: { headers?: Record<string, string>; timeoutMs?: number } = {}) {
    if (rate.perSecond) this.buckets.push(new Bucket(Math.max(1, rate.perSecond), rate.perSecond / 1000));
    if (rate.perMinute) this.buckets.push(new Bucket(Math.max(1, Math.ceil(rate.perMinute / 6)), rate.perMinute / 60000));
  }

  private async acquire() {
    const today = new Date().toISOString().slice(0, 10);
    if (today !== this.day) { this.day = today; this.stats.dayCount = 0; }
    if (this.rate.perDay && this.stats.dayCount >= this.rate.perDay) throw new ProviderError('Günlük istek kotası doldu', 'quota');
    // sıralı bekleme: istekler sırayla limitlere uyar
    const run = this.chain.then(async () => {
      for (;;) {
        const pause = this.pausedUntil - Date.now();
        if (pause > 0) { await sleep(Math.min(pause, 60_000)); continue; }
        let wait = 0;
        for (const b of this.buckets) wait = Math.max(wait, b.take());
        if (wait <= 0) break;
        await sleep(Math.min(wait, 10_000));
      }
    });
    this.chain = run.catch(() => {});
    await run;
    this.stats.dayCount++;
  }

  pause(ms: number) {
    this.pausedUntil = Math.max(this.pausedUntil, Date.now() + ms);
    this.stats.pausedUntil = this.pausedUntil;
  }

  async request(url: string, o: FetchOptions = {}): Promise<FetchResult> {
    await this.acquire();
    const started = Date.now();
    this.stats.requests++;
    try {
      const res = await httpFetch(url, { timeoutMs: this.defaults.timeoutMs ?? 20_000, guard: 'internal', ...o, headers: { ...(this.defaults.headers ?? {}), ...(o.headers ?? {}) } });
      this.stats.lastStatus = res.status;
      const lat = Date.now() - started;
      this.stats.latencyMs = this.stats.latencyMs ? this.stats.latencyMs * 0.8 + lat * 0.2 : lat;
      if (res.status === 429) {
        const ra = Number(res.headers.get('retry-after'));
        const ms = Number.isFinite(ra) && ra > 0 ? ra * 1000 : 60_000;
        this.pause(ms);
        this.stats.errors++;
        throw new ProviderError(`Hız limiti aşıldı (429), ${Math.round(ms / 1000)} sn bekleniyor`, 'rate', ms);
      }
      if (res.status === 401 || res.status === 403) {
        this.stats.errors++;
        throw new ProviderError(`Yetkisiz (HTTP ${res.status}): ${res.text().slice(0, 200)}`, 'auth');
      }
      if (res.status === 404) {
        this.stats.errors++;
        throw new ProviderError(`Bulunamadı (404): ${res.text().slice(0, 160)}`, 'not_found');
      }
      if (res.status >= 400) {
        this.stats.errors++;
        throw new ProviderError(`HTTP ${res.status}: ${res.text().slice(0, 240)}`, res.status >= 500 ? 'network' : 'other');
      }
      return res;
    } catch (err) {
      if (err instanceof ProviderError) throw err;
      this.stats.errors++;
      const e = err as HttpError;
      throw new ProviderError(e.message || String(err), 'network');
    }
  }

  async json<T = any>(url: string, o: FetchOptions = {}): Promise<T> {
    const res = await this.request(url, { ...o, headers: { accept: 'application/json', ...(o.headers ?? {}) } });
    const text = res.text();
    if (/text\/html/i.test(res.contentType) || /^\s*<(!doctype|html)/i.test(text)) {
      this.stats.errors++;
      throw new ProviderError('JSON yerine HTML döndü (bot koruması veya hatalı adres)', 'parse');
    }
    try { return JSON.parse(text) as T; } catch {
      this.stats.errors++;
      throw new ProviderError(`Geçersiz JSON: ${text.slice(0, 160)}`, 'parse');
    }
  }

  async text(url: string, o: FetchOptions = {}): Promise<string> {
    return (await this.request(url, o)).text();
  }
}

export const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** Basit sayı dönüştürücü: "1.234,56" gibi Türkçe biçimleri de anlar. */
export function num(v: unknown): number {
  if (typeof v === 'number') return v;
  if (v == null) return NaN;
  let s = String(v).trim();
  if (!s) return NaN;
  if (/^-?[\d.]+,\d+$/.test(s)) s = s.replace(/\./g, '').replace(',', '.');
  else if (/^-?\d+,\d+$/.test(s)) s = s.replace(',', '.');
  return Number(s);
}

export function chunk<T>(arr: T[], size: number): T[][] {
  const out: T[][] = [];
  for (let i = 0; i < arr.length; i += size) out.push(arr.slice(i, i + size));
  return out;
}
