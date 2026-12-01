import { BROWSER_HEADERS } from '../../net';
import { chunk, num } from '../http';
import type { Bar, ProviderAdapter, ProviderTemplate, RawTick } from '../types';
import { ProviderError } from '../types';
import { tzOffset } from '../../time';

function ymd(ms: number) { return new Date(ms).toISOString().slice(0, 10).replace(/-/g, ''); }

function parseCsv(text: string): string[][] {
  if (/get your apikey|<html/i.test(text)) throw new ProviderError('Stooq API anahtarı gerekli veya geçersiz (stooq.com → get_apikey)', 'auth');
  if (/exceeded the daily hits limit/i.test(text)) throw new ProviderError('Stooq günlük limit aşıldı', 'quota');
  return text.trim().split(/\r?\n/).map((l) => l.split(','));
}

export const stooqTemplate: ProviderTemplate = {
  kind: 'stooq',
  name: 'Stooq',
  description: 'Dünya borsaları, endeksler, döviz ve emtia için ücretsiz günlük geçmiş (CSV). 2026 itibarıyla CAPTCHA ile alınan apikey gerekir.',
  website: 'https://stooq.com',
  docsUrl: 'https://stooq.com/db/h/',
  categories: ['stock', 'index', 'forex', 'commodity'],
  pricing: 'free',
  keyless: false,
  verified: true,
  color: '#2E7D32',
  credentialFields: [{ key: 'apiKey', label: 'apikey', type: 'secret', required: true, help: 'stooq.com/q/d/?s=spy.us&get_apikey adresinde CAPTCHA sonrası indirme bağlantısındaki apikey değeri' }],
  configFields: [],
  defaults: { mode: 'fallback', pollSeconds: 300, rate: { perSecond: 1, perMinute: 30 } },
  capabilities: { quotes: true, stream: false, candles: ['1d'], search: false, catalog: false },
  maxHistoryDays: { '1d': 36500 },
  symbolHint: 'aapl.us',
  symbolHelp: 'Stooq sembolü: aapl.us, ^spx, eurusd, xauusd',
  autoMap: (s) => {
    if ((s.assetClass === 'stock' || s.assetClass === 'etf') && ['NASDAQ', 'NYSE', 'AMEX', ''].includes(s.exchange)) return `${s.code.toLowerCase()}.us`;
    if (['forex', 'metal'].includes(s.assetClass) && s.base && s.quote) return `${s.base}${s.quote}`.toLowerCase();
    return null;
  },
  create(ctx): ProviderAdapter {
    const key = ctx.credentials.apiKey;
    const withKey = (u: string) => (key ? `${u}&apikey=${encodeURIComponent(key)}` : u);
    return {
      async fetchQuotes(symbols) {
        const out: RawTick[] = [];
        for (const group of chunk(symbols, 20)) {
          const text = await ctx.http.text(withKey(`https://stooq.com/q/l/?s=${group.map((s) => encodeURIComponent(s.toLowerCase())).join('+')}&f=sd2t2ohlcv&h&e=csv`), { headers: BROWSER_HEADERS });
          const rows = parseCsv(text);
          for (const r of rows.slice(1)) {
            const [sym, d, t, , , , c] = r;
            const p = num(c);
            if (!(p > 0) || d === 'N/D') continue;
            const local = Date.parse(`${d}T${t || '00:00:00'}Z`);
            const ts = local - tzOffset(local, 'Europe/Warsaw');
            const orig = group.find((g) => g.toLowerCase() === sym.toLowerCase()) ?? sym;
            out.push({ s: orig, p, dv: num(r[7]) || undefined, t: Number.isFinite(ts) ? ts : Date.now() });
          }
        }
        return out;
      },
      async fetchBars(symbol, res, fromMs, toMs) {
        if (res !== '1d') return [];
        const text = await ctx.http.text(withKey(`https://stooq.com/q/d/l/?s=${encodeURIComponent(symbol.toLowerCase())}&i=d&d1=${ymd(fromMs)}&d2=${ymd(toMs)}`), { headers: BROWSER_HEADERS });
        const rows = parseCsv(text);
        if (rows[0]?.[0] !== 'Date') {
          if (/no data/i.test(text)) return [];
          throw new ProviderError(`Beklenmeyen Stooq yanıtı: ${text.slice(0, 100)}`, 'parse');
        }
        return rows.slice(1).map((r): Bar => ({ t: Date.parse(`${r[0]}T00:00:00Z`), o: num(r[1]), h: num(r[2]), l: num(r[3]), c: num(r[4]), v: num(r[5]) || 0 })).filter((b) => Number.isFinite(b.t) && b.c > 0);
      },
    };
  },
};
