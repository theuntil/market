import { chunk } from '../http';
import type { Bar, CatalogItem, ProviderAdapter, ProviderTemplate, RawTick } from '../types';
import { ProviderError } from '../types';

/**
 * TradingView (Mathieu2301/TradingView-API v4). Resmi olmayan topluluk kütüphanesi;
 * anonim erişimde geçmiş sınırlıdır, hesap çerezleri (sessionid/sessionid_sign) ile genişler.
 * Kütüphane yalnızca bu adaptör çalıştığında yüklenir.
 */
type TV = typeof import('@mathieuc/tradingview');
let tvModule: Promise<TV> | null = null;
const loadTv = () => (tvModule ??= import('@mathieuc/tradingview'));

const TF: Record<string, string> = { '1m': '1', '1h': '60', '1d': 'D' };

const CLASS_BY_TYPE: Record<string, string> = { stock: 'stock', crypto: 'crypto', forex: 'forex', futures: 'futures', index: 'index', cfd: 'commodity', fund: 'fund', bond: 'bond', economic: 'macro' };

export const tradingViewTemplate: ProviderTemplate = {
  kind: 'tradingview',
  name: 'TradingView (bot)',
  description: 'Kendi sunucumuzda çalışan TradingView-API botu. Hemen her borsa, döviz, emtia ve endeks; canlı fiyat akışı. Hesap çerezi eklenirse geçmiş derinleşir.',
  website: 'https://www.tradingview.com',
  docsUrl: 'https://github.com/Mathieu2301/TradingView-API',
  categories: ['crypto', 'forex', 'stock', 'bist', 'index', 'metal', 'commodity', 'futures'],
  pricing: 'free',
  keyless: true,
  verified: true,
  color: '#131722',
  credentialFields: [
    { key: 'session', label: 'sessionid çerezi', type: 'secret', help: 'İsteğe bağlı. Tarayıcıda TradingView oturumundaki sessionid' },
    { key: 'signature', label: 'sessionid_sign çerezi', type: 'secret', help: 'İsteğe bağlı' },
  ],
  configFields: [
    { key: 'chunkSize', label: 'Bağlantı başına sembol', type: 'number', default: 150 },
    { key: 'timeoutMs', label: 'Zaman aşımı (ms)', type: 'number', default: 20000 },
  ],
  defaults: { mode: 'always', pollSeconds: 60, rate: { perSecond: 2, perMinute: 60 } },
  capabilities: { quotes: true, stream: true, candles: ['1m', '1h', '1d'], search: true, catalog: false },
  maxHistoryDays: { '1m': 5, '1h': 300, '1d': 36500 },
  symbolHint: 'BIST:THYAO',
  symbolHelp: 'Borsa önekli TradingView sembolü: BINANCE:BTCUSDT, BIST:THYAO, FX_IDC:USDTRY, OANDA:XAUUSD, TVC:UKOIL',
  autoMap: (s) => {
    if (s.assetClass === 'crypto' && s.base && s.quote) return `BINANCE:${s.base}${s.quote}`;
    if (s.assetClass === 'forex' && s.base && s.quote) return `FX_IDC:${s.base}${s.quote}`;
    if (s.assetClass === 'metal' && s.base && s.quote) return `OANDA:${s.base}${s.quote}`;
    if (s.assetClass === 'bist' || (s.assetClass === 'index' && s.exchange === 'BIST')) return `BIST:${s.code}`;
    if ((s.assetClass === 'stock' || s.assetClass === 'etf') && ['NASDAQ', 'NYSE', 'AMEX'].includes(s.exchange)) return `${s.exchange}:${s.code}`;
    return null;
  },
  create(ctx): ProviderAdapter {
    const credentials = ctx.credentials.session ? { session: ctx.credentials.session, signature: ctx.credentials.signature || '' } : undefined;
    const size = Math.max(10, Math.min(500, Number(ctx.config.chunkSize) || 150));
    const timeoutMs = Math.max(5000, Number(ctx.config.timeoutMs) || 20000);
    let watchers: { symbols: string[]; stop: () => Promise<void> }[] = [];
    let wanted: string[] = [];
    let stopped = false;
    let gen = 0;

    const toTick = (symbol: string, q: any): RawTick | null => {
      const p = Number(q?.lp);
      if (!(p > 0)) return null;
      const b = Number(q?.bid), a = Number(q?.ask);
      return { s: symbol, p, b: b > 0 ? b : undefined, a: a > 0 ? a : undefined, dv: Number(q?.volume) || undefined, t: q?.lp_time ? Number(q.lp_time) * 1000 : Date.now() };
    };

    async function startGroup(symbols: string[], myGen: number, attempt = 0): Promise<void> {
      if (stopped || myGen !== gen) return;
      try {
        const tv = await loadTv();
        const w = await tv.watchQuotes({ symbols, fields: ['lp', 'lp_time', 'bid', 'ask', 'volume'], credentials, timeoutMs } as any, {
          onData: (symbol: string, quote: any) => { const t = toTick(symbol, quote); if (t) ctx.emit([t]); },
          onError: (err: any) => ctx.log('warn', `TradingView: ${err?.code ?? ''} ${err?.message ?? err}`),
        } as any);
        const entry = { symbols, stop: () => w.stop() };
        watchers.push(entry);
        ctx.status({ state: 'running', connected: true, streams: watchers.length, lastOkAt: Date.now(), message: `${watchers.length} oturum, ${wanted.length} sembol` });
        w.closed.then(() => {
          watchers = watchers.filter((x) => x !== entry);
          if (stopped || myGen !== gen) return;
          ctx.status({ streams: watchers.length, connected: watchers.length > 0, state: watchers.length ? 'running' : 'connecting' });
          setTimeout(() => void startGroup(symbols, myGen, 0), 3000);
        });
      } catch (err: any) {
        ctx.log('warn', `TradingView oturumu açılamadı: ${err?.code ?? ''} ${err?.message ?? err}`);
        ctx.status({ state: 'error', lastError: String(err?.message ?? err), lastErrorAt: Date.now() });
        const delay = Math.min(120_000, 5000 * 2 ** Math.min(attempt, 5));
        setTimeout(() => void startGroup(symbols, myGen, attempt + 1), delay);
      }
    }

    async function stopAll() {
      const ws = watchers;
      watchers = [];
      await Promise.all(ws.map((w) => w.stop().catch(() => {})));
    }

    return {
      async stop() { stopped = true; gen++; await stopAll(); },
      setStreamSymbols(symbols) {
        const next = [...new Set(symbols)].sort();
        if (next.join(',') === wanted.join(',')) return;
        wanted = next;
        gen++;
        const myGen = gen;
        void stopAll().then(() => {
          if (!next.length) { ctx.status({ state: 'idle', connected: false, streams: 0, message: 'Akış için sembol yok' }); return; }
          chunk(next, size).forEach((g, i) => setTimeout(() => void startGroup(g, myGen), i * 1500));
        });
      },
      async fetchQuotes(symbols) {
        const tv = await loadTv();
        const out: RawTick[] = [];
        for (const g of chunk(symbols, 100)) {
          const res: any = await tv.getQuotes({ symbols: g, fields: ['lp', 'lp_time', 'bid', 'ask', 'volume'], credentials, timeoutMs } as any).catch((e: any) => {
            throw new ProviderError(`TradingView: ${e?.message ?? e}`, e?.code === 'AUTH_ERROR' ? 'auth' : 'network');
          });
          for (const s of g) { const t = toTick(s, res?.[s]); if (t) out.push(t); }
        }
        return out;
      },
      async fetchBars(symbol, res, fromMs, toMs) {
        const tv = await loadTv();
        try {
          const candles: any[] = await tv.getCandles({ symbol, timeframe: TF[res], from: Math.floor(fromMs / 1000), to: Math.floor(toMs / 1000), maxCount: 20000, credentials, timeoutMs: 60_000 } as any);
          return candles.map((c): Bar => ({ t: c.time * 1000, o: c.open, h: c.high, l: c.low, c: c.close, v: c.volume ?? 0 })).filter((b) => b.t >= fromMs - 86400_000 && b.t <= toMs);
        } catch (e: any) {
          if (e?.code === 'NO_DATA') return [];
          throw new ProviderError(`TradingView: ${e?.code ?? ''} ${e?.message ?? e}`, e?.code === 'SYMBOL_ERROR' ? 'not_found' : 'network');
        }
      },
      async search(q): Promise<CatalogItem[]> {
        const tv = await loadTv();
        const res: any[] = await tv.searchMarkets(q);
        return res.slice(0, 50).map((m) => ({
          symbol: m.id, name: m.description, exchange: m.exchange, type: m.type, currency: m.currency, country: m.country,
          assetClass: m.exchange === 'BIST' && m.type === 'stock' ? 'bist' : CLASS_BY_TYPE[m.type] ?? 'other',
        }));
      },
    };
  },
};
