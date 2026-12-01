import { ManagedSocket } from '../socket';
import { chunk, num } from '../http';
import type { Bar, ProviderAdapter, ProviderTemplate, RawTick } from '../types';
import { ProviderError } from '../types';

/**
 * SiftingIO. Sağlayıcı sembolü "ürün:SEMBOL" biçimindedir: cex:BTCUSD, fx:EURUSD, us:AAPL, com:XAUUSD.
 * REST: X-API-Key + Accept-Encoding: gzip zorunlu. WS: wss://stream.sifting.io/ws/v1?key=...
 */
const HIST: Record<string, string> = { cex: 'crypto', fx: 'forex', us: 'stocks', com: 'commodities', dex: 'dex' };
const SNAP: Record<string, string> = { cex: 'crypto', fx: 'forex', us: 'stocks', dex: 'dex' };
const INTERVAL: Record<string, string> = { '1m': '1m', '1h': '1h', '1d': '1d' };

function split(s: string): { product: string; symbol: string } {
  const i = s.indexOf(':');
  if (i < 0) return { product: 'cex', symbol: s.toUpperCase() };
  return { product: s.slice(0, i).toLowerCase(), symbol: s.slice(i + 1).toUpperCase() };
}

export const siftingTemplate: ProviderTemplate = {
  kind: 'sifting',
  name: 'SiftingIO',
  description: 'Kripto, forex, ABD hisseleri ve emtia için tek WebSocket bağlantısı; OHLCV geçmişi ve anlık görüntüler.',
  website: 'https://sifting.io',
  docsUrl: 'https://sifting.io/docs',
  categories: ['crypto', 'forex', 'stock', 'metal', 'commodity'],
  pricing: 'freemium',
  keyless: false,
  verified: true,
  color: '#0F766E',
  credentialFields: [{ key: 'apiKey', label: 'API anahtarı', type: 'secret', required: true }],
  configFields: [{ key: 'useStream', label: 'WebSocket kullan', type: 'boolean', default: true }],
  defaults: { mode: 'fallback', pollSeconds: 30, rate: { perSecond: 5, perMinute: 120 } },
  capabilities: { quotes: true, stream: true, candles: ['1m', '1h', '1d'], search: false, catalog: false },
  maxHistoryDays: { '1m': 3650, '1h': 3650, '1d': 3650 },
  symbolHint: 'cex:BTCUSD',
  symbolHelp: 'ürün:SEMBOL — cex:BTCUSD, fx:EURUSD, us:AAPL, com:XAUUSD',
  autoMap: (s) => {
    if (s.assetClass === 'crypto' && s.base && s.quote === 'USD') return `cex:${s.base}USD`;
    if (s.assetClass === 'forex' && s.base && s.quote) return `fx:${s.base}${s.quote}`;
    if (s.assetClass === 'metal' && s.base && s.quote === 'USD') return `com:${s.base}USD`;
    if (s.assetClass === 'stock' && ['NASDAQ', 'NYSE', 'AMEX', ''].includes(s.exchange)) return `us:${s.code}`;
    return null;
  },
  create(ctx): ProviderAdapter {
    const key = ctx.credentials.apiKey;
    const headers = () => {
      if (!key) throw new ProviderError('SiftingIO API anahtarı girilmemiş', 'auth');
      return { 'X-API-Key': key, 'Accept-Encoding': 'gzip' };
    };
    let sock: ManagedSocket | null = null;
    let subs = new Map<string, Set<string>>();
    const byProductSymbol = (product: string, symbol: string) => `${product}:${symbol}`;

    function subscribeAll(send: (m: string) => void) {
      for (const [product, set] of subs) if (set.size) send(JSON.stringify({ op: 'subscribe', product, symbols: [...set] }));
    }

    return {
      async stop() { sock?.stop(); sock = null; subs = new Map(); },
      setStreamSymbols(symbols) {
        if (ctx.config.useStream === false) return;
        const next = new Map<string, Set<string>>();
        for (const s of symbols) { const { product, symbol } = split(s); if (!next.has(product)) next.set(product, new Set()); next.get(product)!.add(symbol); }
        if (!sock) {
          subs = next;
          sock = new ManagedSocket({
            url: () => `wss://stream.sifting.io/ws/v1?key=${encodeURIComponent(key)}`,
            pingIntervalMs: 45_000,
            pingMessage: JSON.stringify({ op: 'ping' }),
            idleTimeoutMs: 180_000,
            onOpen: (send) => subscribeAll(send),
            onMessage: (raw) => {
              const m = JSON.parse(raw);
              if (m.f === 'tick') {
                const p = num(m.p) || (num(m.b) + num(m.a)) / 2;
                if (p > 0) ctx.emit([{ s: byProductSymbol(m.class, m.s), p, b: num(m.b) || undefined, a: num(m.a) || undefined, q: num(m.P) || undefined, t: m.t ?? Date.now() }]);
              } else if (m.f === 'error') ctx.log('warn', `SiftingIO: ${m.code} ${m.message ?? ''}`);
              else if (m.f === 'ack' && m.op === 'auth') ctx.log('info', `SiftingIO bağlandı (plan: ${m.tier}, en fazla ${m.max_subs} abonelik)`);
            },
            onState: (c, info) => ctx.status({ connected: c, state: c ? 'running' : 'connecting', message: info }),
            log: (lv, msg) => ctx.log(lv, msg),
          });
          sock.start();
          return;
        }
        for (const [product, set] of next) {
          const old = subs.get(product) ?? new Set();
          const add = [...set].filter((x) => !old.has(x));
          if (add.length) sock.send(JSON.stringify({ op: 'subscribe', product, symbols: add }));
        }
        for (const [product, old] of subs) {
          const cur = next.get(product) ?? new Set();
          const del = [...old].filter((x) => !cur.has(x));
          if (del.length) sock.send(JSON.stringify({ op: 'unsubscribe', product, symbols: del }));
        }
        subs = next;
      },
      async fetchQuotes(symbols) {
        const groups = new Map<string, string[]>();
        for (const s of symbols) { const { product, symbol } = split(s); if (!SNAP[product]) continue; if (!groups.has(product)) groups.set(product, []); groups.get(product)!.push(symbol); }
        const out: RawTick[] = [];
        for (const [product, list] of groups) {
          for (const g of chunk(list, 250)) {
            const data = await ctx.http.json<any>(`https://api.sifting.io/v1/snapshot/${SNAP[product]}?symbols=${g.join(',')}`, { headers: headers() });
            for (const r of data?.data ?? []) {
              const p = num(r.p) || (num(r.b) + num(r.a)) / 2;
              if (p > 0) out.push({ s: byProductSymbol(product, r.s), p, b: num(r.b) || undefined, a: num(r.a) || undefined, t: r.t ?? Date.now() });
            }
          }
        }
        return out;
      },
      async fetchBars(sym, res, fromMs, toMs) {
        const { product, symbol } = split(sym);
        const cls = HIST[product];
        if (!cls) return [];
        const out: Bar[] = [];
        let url: string | null = `https://api.sifting.io/v1/hist/${cls}/${encodeURIComponent(symbol)}/bars?start=${new Date(fromMs).toISOString().slice(0, 19)}Z&end=${new Date(toMs).toISOString().slice(0, 19)}Z&interval=${INTERVAL[res]}&limit=2000`;
        let guard = 0;
        while (url && guard++ < 500) {
          const data: any = await ctx.http.json<any>(url, { headers: headers() });
          for (const b of data?.data ?? []) out.push({ t: b.t, o: b.o, h: b.h, l: b.l, c: b.c, v: b.v ?? 0 });
          const next = data?.meta?.next_cursor;
          url = next ? `https://api.sifting.io/v1/hist/${cls}/${encodeURIComponent(symbol)}/bars?cursor=${encodeURIComponent(next)}` : null;
        }
        return out;
      },
    };
  },
};
