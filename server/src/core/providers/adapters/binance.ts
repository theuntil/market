import { ManagedSocket } from '../socket';
import { chunk, num } from '../http';
import type { Bar, CatalogItem, ProviderAdapter, ProviderTemplate, RawTick } from '../types';
import { ProviderError } from '../types';

const INTERVAL: Record<string, string> = { '1m': '1m', '1h': '1h', '1d': '1d' };
const MS: Record<string, number> = { '1m': 60_000, '1h': 3_600_000, '1d': 86_400_000 };
const COMMON_QUOTES = ['USDT', 'USDC', 'FDUSD', 'TRY', 'EUR', 'BTC', 'ETH', 'BNB'];

export const binanceTemplate: ProviderTemplate = {
  kind: 'binance',
  name: 'Binance',
  description: 'Dünyanın en büyük kripto borsası. Anahtarsız, milisaniye hassasiyetinde canlı işlem akışı ve uzun mum geçmişi.',
  website: 'https://www.binance.com',
  docsUrl: 'https://developers.binance.com/docs/binance-spot-api-docs',
  categories: ['crypto'],
  pricing: 'free',
  keyless: true,
  verified: true,
  color: '#F0B90B',
  credentialFields: [],
  configFields: [
    { key: 'restBase', label: 'REST adresi', type: 'url', default: 'https://api.binance.com', help: 'Alternatif: https://data-api.binance.vision (yalnızca piyasa verisi)' },
    { key: 'wsBase', label: 'WebSocket adresi', type: 'url', default: 'wss://stream.binance.com:9443', help: 'Alternatif: wss://data-stream.binance.vision' },
    {
      key: 'stream', label: 'Akış tipi', type: 'select', default: 'aggTrade',
      options: [
        { value: 'aggTrade', label: 'Toplu işlem (ms, önerilen)' },
        { value: 'trade', label: 'Her işlem (ms, en yoğun)' },
        { value: 'bookTicker', label: 'En iyi alış/satış' },
        { value: 'miniTicker', label: 'Saniyelik özet (en hafif)' },
      ],
    },
    { key: 'streamsPerSocket', label: 'Bağlantı başına akış', type: 'number', default: 200, help: 'Binance sınırı 1024' },
  ],
  defaults: { mode: 'always', pollSeconds: 10, rate: { perSecond: 10, perMinute: 1000 } },
  capabilities: { quotes: true, stream: true, candles: ['1m', '1h', '1d'], search: true, catalog: true },
  maxHistoryDays: { '1m': 3650, '1h': 3650, '1d': 3650 },
  symbolHint: 'BTCUSDT',
  symbolHelp: 'Binance sembolü, büyük harf ve ayraçsız: BTCUSDT, ETHTRY',
  autoMap: (s) => (s.assetClass === 'crypto' && s.base && COMMON_QUOTES.includes(s.quote) ? `${s.base}${s.quote}` : null),
  create(ctx): ProviderAdapter {
    const rest = String(ctx.config.restBase || 'https://api.binance.com').replace(/\/+$/, '');
    const wsBase = String(ctx.config.wsBase || 'wss://stream.binance.com:9443').replace(/\/+$/, '');
    const streamType = String(ctx.config.stream || 'aggTrade');
    const perSocket = Math.min(1000, Math.max(10, Number(ctx.config.streamsPerSocket) || 200));
    let sockets: { symbols: string[]; sock: ManagedSocket }[] = [];
    let current: string[] = [];

    function handle(raw: string) {
      const msg = JSON.parse(raw);
      const d = msg.data ?? msg;
      const ticks: RawTick[] = [];
      const one = (x: any) => {
        if (!x) return;
        if (x.e === 'aggTrade' || x.e === 'trade') ticks.push({ s: x.s, p: num(x.p), q: num(x.q), t: x.T ?? x.E ?? Date.now() });
        else if (x.e === '24hrMiniTicker') ticks.push({ s: x.s, p: num(x.c), dv: num(x.v), t: x.E ?? Date.now() });
        else if (x.u !== undefined && x.b !== undefined && x.a !== undefined && x.s) {
          const b = num(x.b), a = num(x.a);
          ticks.push({ s: x.s, p: (b + a) / 2, b, a, t: Date.now() });
        }
      };
      if (Array.isArray(d)) d.forEach(one); else one(d);
      if (ticks.length) ctx.emit(ticks);
    }

    function rebuild(symbols: string[]) {
      for (const s of sockets) s.sock.stop();
      sockets = [];
      const groups = chunk(symbols, perSocket);
      groups.forEach((group, i) => {
        const streams = group.map((s) => `${s.toLowerCase()}@${streamType}`).join('/');
        const sock = new ManagedSocket({
          url: () => `${wsBase}/stream?streams=${streams}`,
          onMessage: handle,
          idleTimeoutMs: 120_000,
          log: (lv, m) => ctx.log(lv, `Akış #${i + 1}: ${m}`),
          onState: (c) => {
            const open = sockets.filter((x) => x.sock.connected).length;
            ctx.status({ connected: open > 0, streams: open, state: open > 0 ? 'running' : 'connecting', message: `${open}/${sockets.length} bağlantı açık, ${symbols.length} sembol` });
            if (c) ctx.status({ lastOkAt: Date.now() });
          },
        });
        sockets.push({ symbols: group, sock });
        setTimeout(() => sock.start(), i * 300);
      });
      if (!groups.length) ctx.status({ state: 'idle', connected: false, streams: 0, message: 'Akış için sembol yok' });
    }

    return {
      async stop() { for (const s of sockets) s.sock.stop(); sockets = []; current = []; },
      setStreamSymbols(symbols) {
        const next = [...new Set(symbols.map((s) => s.toUpperCase()))].sort();
        if (next.join(',') === current.join(',')) return;
        current = next;
        rebuild(next);
      },
      async fetchQuotes(symbols) {
        const want = new Set(symbols.map((s) => s.toUpperCase()));
        const data = await ctx.http.json<any[]>(`${rest}/api/v3/ticker/bookTicker`);
        const out: RawTick[] = [];
        const now = Date.now();
        for (const r of data) {
          if (!want.has(r.symbol)) continue;
          const b = num(r.bidPrice), a = num(r.askPrice);
          if (!(b > 0) || !(a > 0)) continue;
          out.push({ s: r.symbol, p: (b + a) / 2, b, a, t: now });
        }
        return out;
      },
      async fetchBars(symbol, res, fromMs, toMs) {
        const out: Bar[] = [];
        let start = fromMs;
        const step = MS[res];
        while (start <= toMs) {
          const url = `${rest}/api/v3/klines?symbol=${encodeURIComponent(symbol.toUpperCase())}&interval=${INTERVAL[res]}&startTime=${start}&endTime=${toMs}&limit=1000`;
          const rows = await ctx.http.json<any[]>(url);
          if (!Array.isArray(rows)) throw new ProviderError('Beklenmeyen kline yanıtı', 'parse');
          for (const k of rows) out.push({ t: k[0], o: num(k[1]), h: num(k[2]), l: num(k[3]), c: num(k[4]), v: num(k[5]) });
          if (rows.length < 1000) break;
          start = rows[rows.length - 1][0] + step;
        }
        return out;
      },
      async search(q) {
        const all = await this.listSymbols!();
        const Q = q.toUpperCase();
        return all.filter((x) => x.symbol.includes(Q) || x.base === Q).slice(0, 50);
      },
      async listSymbols(): Promise<CatalogItem[]> {
        const info = await ctx.http.json<any>(`${rest}/api/v3/exchangeInfo?permissions=SPOT`);
        return (info.symbols ?? [])
          .filter((s: any) => s.status === 'TRADING')
          .map((s: any) => {
            const tick = s.filters?.find((f: any) => f.filterType === 'PRICE_FILTER')?.tickSize;
            const precision = tick ? Math.max(0, Math.round(-Math.log10(Number(tick)))) : undefined;
            return { symbol: s.symbol, name: `${s.baseAsset}/${s.quoteAsset}`, base: s.baseAsset, quote: s.quoteAsset, assetClass: 'crypto', exchange: 'BINANCE', currency: s.quoteAsset, precision };
          });
      },
    };
  },
};
