import { BROWSER_HEADERS } from '../../net';
import { chunk, num } from '../http';
import type { Bar, CatalogItem, ProviderAdapter, ProviderTemplate, RawTick } from '../types';
import { ProviderError } from '../types';

const TYPE_MAP: Record<string, string> = {
  EQUITY: 'stock', ETF: 'etf', INDEX: 'index', CURRENCY: 'forex', CRYPTOCURRENCY: 'crypto', FUTURE: 'futures', MUTUALFUND: 'fund',
};

function classFor(symbol: string, type?: string) {
  if (symbol.endsWith('.IS')) return 'bist';
  return TYPE_MAP[type ?? ''] ?? 'other';
}

export const yahooTemplate: ProviderTemplate = {
  kind: 'yahoo',
  name: 'Yahoo Finance',
  description: 'Hisse, endeks, döviz, kripto ve vadeli için anahtarsız kaynak. Günlük geçmiş 1970\'lere kadar. Resmi olmayan uç noktalar kullanılır.',
  website: 'https://finance.yahoo.com',
  docsUrl: 'https://finance.yahoo.com',
  categories: ['stock', 'bist', 'index', 'forex', 'crypto', 'commodity'],
  pricing: 'free',
  keyless: true,
  verified: true,
  color: '#6001D2',
  credentialFields: [],
  configFields: [
    { key: 'host', label: 'Sunucu', type: 'select', default: 'query1', options: [{ value: 'query1', label: 'query1.finance.yahoo.com' }, { value: 'query2', label: 'query2.finance.yahoo.com' }] },
    { key: 'concurrency', label: 'Eşzamanlı istek', type: 'number', default: 3 },
  ],
  defaults: { mode: 'always', pollSeconds: 30, rate: { perSecond: 4, perMinute: 120 } },
  capabilities: { quotes: true, stream: false, candles: ['1m', '1h', '1d'], search: true, catalog: false },
  maxHistoryDays: { '1m': 29, '1h': 729, '1d': 36500 },
  symbolHint: 'THYAO.IS',
  symbolHelp: 'Yahoo sembolü: THYAO.IS, AAPL, USDTRY=X, BTC-USD, ^GSPC, GC=F',
  autoMap: (s) => {
    if (s.assetClass === 'bist') return `${s.code}.IS`;
    if (s.assetClass === 'index' && s.exchange === 'BIST') return `${s.code}.IS`;
    if (s.assetClass === 'forex' && s.base && s.quote) return `${s.base}${s.quote}=X`;
    if (s.assetClass === 'crypto' && s.base && ['USD', 'EUR', 'TRY'].includes(s.quote)) return `${s.base}-${s.quote}`;
    if ((s.assetClass === 'stock' || s.assetClass === 'etf') && ['NASDAQ', 'NYSE', 'AMEX', 'ARCA', ''].includes(s.exchange)) return s.code;
    return null;
  },
  create(ctx): ProviderAdapter {
    const host = `https://${ctx.config.host === 'query2' ? 'query2' : 'query1'}.finance.yahoo.com`;
    const conc = Math.min(8, Math.max(1, Number(ctx.config.concurrency) || 3));
    const headers = { ...BROWSER_HEADERS, Accept: 'application/json' };
    let sparkBroken = false;

    async function chart(symbol: string, params: string) {
      const data = await ctx.http.json<any>(`${host}/v8/finance/chart/${encodeURIComponent(symbol)}?${params}`, { headers });
      const err = data?.chart?.error;
      if (err) throw new ProviderError(`${symbol}: ${err.description ?? err.code}`, err.code === 'Not Found' ? 'not_found' : 'other');
      const r = data?.chart?.result?.[0];
      if (!r) throw new ProviderError(`${symbol}: veri yok`, 'not_found');
      return r;
    }

    function metaTick(symbol: string, meta: any): RawTick | null {
      const p = num(meta?.regularMarketPrice);
      if (!(p > 0)) return null;
      return { s: symbol, p, dv: num(meta?.regularMarketVolume) || undefined, t: (meta?.regularMarketTime ?? Date.now() / 1000) * 1000 };
    }

    async function pool<T>(items: string[], fn: (s: string) => Promise<T>): Promise<T[]> {
      const out: T[] = [];
      let i = 0;
      await Promise.all(Array.from({ length: Math.min(conc, items.length) }, async () => {
        while (i < items.length) {
          const s = items[i++];
          try { out.push(await fn(s)); } catch (e) { ctx.log('warn', `${s}: ${(e as Error).message}`); }
        }
      }));
      return out;
    }

    return {
      async fetchQuotes(symbols) {
        const out: RawTick[] = [];
        if (!sparkBroken) {
          try {
            for (const group of chunk(symbols, 20)) {
              const data = await ctx.http.json<any>(`${host}/v7/finance/spark?symbols=${group.map(encodeURIComponent).join(',')}&range=1d&interval=5m`, { headers });
              for (const r of data?.spark?.result ?? []) {
                const meta = r?.response?.[0]?.meta;
                const t = metaTick(r.symbol, meta);
                if (t) out.push(t);
              }
            }
            return out;
          } catch (e) {
            if ((e as ProviderError).code === 'auth' || (e as ProviderError).code === 'not_found' || (e as ProviderError).code === 'parse') {
              sparkBroken = true;
              ctx.log('info', 'Toplu fiyat uç noktası kullanılamıyor, sembol başına sorguya geçildi');
            } else throw e;
          }
        }
        const res = await pool(symbols, async (s) => metaTick(s, (await chart(s, 'range=1d&interval=1d')).meta));
        return res.filter(Boolean) as RawTick[];
      },
      async fetchBars(symbol, res, fromMs, toMs) {
        const interval = res === '1m' ? '1m' : res === '1h' ? '60m' : '1d';
        const maxSpan = res === '1m' ? 7 * 86400_000 : res === '1h' ? 700 * 86400_000 : 100 * 365 * 86400_000;
        const minFrom = res === '1m' ? Date.now() - 29 * 86400_000 : res === '1h' ? Date.now() - 729 * 86400_000 : 0;
        const out: Bar[] = [];
        let start = Math.max(fromMs, minFrom);
        while (start < toMs) {
          const end = Math.min(toMs, start + maxSpan);
          const r = await chart(symbol, `period1=${Math.floor(start / 1000)}&period2=${Math.floor(end / 1000)}&interval=${interval}&includePrePost=false&events=div%2Csplit`);
          const ts: number[] = r.timestamp ?? [];
          const q = r.indicators?.quote?.[0] ?? {};
          for (let i = 0; i < ts.length; i++) {
            const o = q.open?.[i], h = q.high?.[i], l = q.low?.[i], c = q.close?.[i];
            if (o == null || h == null || l == null || c == null) continue;
            out.push({ t: ts[i] * 1000, o, h, l, c, v: q.volume?.[i] ?? 0 });
          }
          start = end;
        }
        const seen = new Set<number>();
        return out.filter((b) => (seen.has(b.t) ? false : (seen.add(b.t), true))).sort((a, b) => a.t - b.t);
      },
      async search(q): Promise<CatalogItem[]> {
        const data = await ctx.http.json<any>(`https://query2.finance.yahoo.com/v1/finance/search?q=${encodeURIComponent(q)}&quotesCount=25&newsCount=0&listsCount=0`, { headers });
        return (data?.quotes ?? []).filter((x: any) => x.symbol).map((x: any) => ({
          symbol: x.symbol,
          name: x.longname || x.shortname || x.symbol,
          type: x.quoteType,
          exchange: x.exchDisp || x.exchange,
          assetClass: classFor(x.symbol, x.quoteType),
        }));
      },
    };
  },
};
