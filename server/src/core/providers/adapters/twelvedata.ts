import { ManagedSocket } from '../socket';
import { chunk, num } from '../http';
import type { Bar, CatalogItem, ProviderAdapter, ProviderTemplate, RawTick } from '../types';
import { ProviderError } from '../types';

const INTERVAL: Record<string, string> = { '1m': '1min', '1h': '1h', '1d': '1day' };
const STEP: Record<string, number> = { '1m': 60_000, '1h': 3_600_000, '1d': 86_400_000 };

function fmt(ms: number) { return new Date(ms).toISOString().slice(0, 19).replace('T', ' '); }
function parseDt(s: string) {
  if (/^\d{4}-\d{2}-\d{2}$/.test(s)) return Date.parse(`${s}T00:00:00Z`);
  return Date.parse(`${s.replace(' ', 'T')}Z`);
}

export const twelveDataTemplate: ProviderTemplate = {
  kind: 'twelvedata',
  name: 'Twelve Data',
  description: 'Hisse, forex, kripto, ETF ve emtia için REST + WebSocket. Ücretsiz planda dakikada 8 istek; WebSocket Pro planda.',
  website: 'https://twelvedata.com',
  docsUrl: 'https://twelvedata.com/docs',
  categories: ['stock', 'forex', 'crypto', 'etf', 'metal', 'index'],
  pricing: 'freemium',
  keyless: false,
  verified: true,
  color: '#1E62F5',
  credentialFields: [{ key: 'apiKey', label: 'API anahtarı', type: 'secret', required: true }],
  configFields: [
    { key: 'useStream', label: 'WebSocket kullan', type: 'boolean', default: false, help: 'Pro ve üzeri planlarda tüm semboller; Basic/Grow planda 8 sembol' },
    { key: 'batch', label: 'Toplu istek boyutu', type: 'number', default: 8, help: 'Her sembol 1 kredi harcar' },
  ],
  defaults: { mode: 'fallback', pollSeconds: 60, rate: { perMinute: 8, perDay: 800 } },
  capabilities: { quotes: true, stream: true, candles: ['1m', '1h', '1d'], search: true, catalog: true },
  maxHistoryDays: { '1m': 365 * 2, '1h': 365 * 10, '1d': 365 * 40 },
  symbolHint: 'EUR/USD',
  symbolHelp: 'Twelve Data sembolü: AAPL, EUR/USD, BTC/USD, XAU/USD. Borsa için AAPL:NASDAQ',
  autoMap: (s) => {
    if (['forex', 'metal'].includes(s.assetClass) && s.base && s.quote) return `${s.base}/${s.quote}`;
    if (s.assetClass === 'crypto' && s.base && ['USD', 'EUR', 'BTC', 'USDT'].includes(s.quote)) return `${s.base}/${s.quote}`;
    if ((s.assetClass === 'stock' || s.assetClass === 'etf') && ['NASDAQ', 'NYSE', 'AMEX', ''].includes(s.exchange)) return s.code;
    return null;
  },
  create(ctx): ProviderAdapter {
    const key = ctx.credentials.apiKey;
    const base = 'https://api.twelvedata.com';
    const batch = Math.max(1, Math.min(120, Number(ctx.config.batch) || 8));
    let sock: ManagedSocket | null = null;
    let subscribed = new Set<string>();

    const q = (path: string) => {
      if (!key) throw new ProviderError('Twelve Data API anahtarı girilmemiş', 'auth');
      return `${base}${path}${path.includes('?') ? '&' : '?'}apikey=${encodeURIComponent(key)}`;
    };
    const check = (data: any) => {
      if (data?.status === 'error') {
        const code = Number(data.code);
        throw new ProviderError(data.message ?? 'Twelve Data hatası', code === 401 || code === 403 ? 'auth' : code === 429 ? 'rate' : code === 404 ? 'not_found' : 'other', code === 429 ? 60_000 : undefined);
      }
      return data;
    };

    return {
      async stop() { sock?.stop(); sock = null; subscribed = new Set(); },
      setStreamSymbols(symbols) {
        if (!ctx.config.useStream) return;
        const next = new Set(symbols);
        if (!sock) {
          sock = new ManagedSocket({
            url: () => `wss://ws.twelvedata.com/v1/quotes/price?apikey=${encodeURIComponent(key)}`,
            pingIntervalMs: 10_000,
            pingMessage: JSON.stringify({ action: 'heartbeat' }),
            idleTimeoutMs: 120_000,
            onOpen: (send) => {
              subscribed = new Set();
              const list = [...next];
              if (list.length) send(JSON.stringify({ action: 'subscribe', params: { symbols: list.join(',') } }));
              subscribed = new Set(list);
            },
            onMessage: (raw) => {
              const m = JSON.parse(raw);
              if (m.event === 'price') {
                const p = num(m.price);
                if (p > 0) ctx.emit([{ s: m.symbol, p, b: m.bid != null ? num(m.bid) : undefined, a: m.ask != null ? num(m.ask) : undefined, dv: m.day_volume != null ? num(m.day_volume) : undefined, t: (m.timestamp ?? Date.now() / 1000) * 1000 }]);
              } else if (m.event === 'subscribe-status' && m.fails?.length) {
                ctx.log('warn', `Abone olunamayan semboller: ${m.fails.map((f: any) => f.symbol).join(', ')}`);
              }
            },
            onState: (c, info) => ctx.status({ connected: c, state: c ? 'running' : 'connecting', message: c ? `${subscribed.size} sembol akışta` : info }),
            log: (lv, m) => ctx.log(lv, m),
          });
          sock.start();
          return;
        }
        const add = [...next].filter((s) => !subscribed.has(s));
        const del = [...subscribed].filter((s) => !next.has(s));
        if (add.length) sock.send(JSON.stringify({ action: 'subscribe', params: { symbols: add.join(',') } }));
        if (del.length) sock.send(JSON.stringify({ action: 'unsubscribe', params: { symbols: del.join(',') } }));
        subscribed = next;
      },
      async fetchQuotes(symbols) {
        const out: RawTick[] = [];
        for (const group of chunk(symbols, batch)) {
          const data = check(await ctx.http.json<any>(q(`/price?symbol=${group.map(encodeURIComponent).join(',')}`)));
          const now = Date.now();
          if (group.length === 1) {
            const p = num(data?.price);
            if (p > 0) out.push({ s: group[0], p, t: now });
          } else {
            for (const s of group) {
              const p = num(data?.[s]?.price);
              if (p > 0) out.push({ s, p, t: now });
            }
          }
        }
        return out;
      },
      async fetchBars(symbol, res, fromMs, toMs) {
        const out: Bar[] = [];
        let start = fromMs;
        while (start <= toMs) {
          const end = Math.min(toMs, start + STEP[res] * 4999);
          const data = check(await ctx.http.json<any>(q(`/time_series?symbol=${encodeURIComponent(symbol)}&interval=${INTERVAL[res]}&start_date=${encodeURIComponent(fmt(start))}&end_date=${encodeURIComponent(fmt(end))}&timezone=UTC&order=asc&outputsize=5000`)));
          for (const v of data?.values ?? []) {
            const t = parseDt(v.datetime);
            if (Number.isFinite(t)) out.push({ t, o: num(v.open), h: num(v.high), l: num(v.low), c: num(v.close), v: num(v.volume) || 0 });
          }
          start = end + STEP[res];
        }
        return out;
      },
      async search(text): Promise<CatalogItem[]> {
        const data = check(await ctx.http.json<any>(q(`/symbol_search?symbol=${encodeURIComponent(text)}&outputsize=30`)));
        return (data?.data ?? []).map((x: any) => ({
          symbol: x.symbol, name: x.instrument_name, exchange: x.exchange, currency: x.currency, type: x.instrument_type, country: x.country,
          assetClass: /forex|physical/i.test(x.instrument_type) ? 'forex' : /digital/i.test(x.instrument_type) ? 'crypto' : /etf/i.test(x.instrument_type) ? 'etf' : /index/i.test(x.instrument_type) ? 'index' : 'stock',
        }));
      },
      async listSymbols(): Promise<CatalogItem[]> {
        const fx = check(await ctx.http.json<any>(q('/forex_pairs')));
        return (fx?.data ?? []).map((x: any) => {
          const [b, qq] = String(x.symbol).split('/');
          return { symbol: x.symbol, name: `${x.currency_base} / ${x.currency_quote}`, base: b, quote: qq, assetClass: ['XAU', 'XAG', 'XPT', 'XPD'].includes(b) ? 'metal' : 'forex', exchange: 'FX' };
        });
      },
    };
  },
};
