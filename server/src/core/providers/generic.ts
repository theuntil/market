import { ManagedSocket } from './socket';
import { chunk, num } from './http';
import type { AdapterContext, Bar, CatalogItem, ProviderAdapter, RawTick } from './types';
import { ProviderError } from './types';
import type { BaseRes } from '../time';

/**
 * Bildirimsel (JSON) sağlayıcı motoru. Yeni bir REST/WebSocket sağlayıcı kod yazmadan,
 * panelden bir "tarif" girilerek eklenebilir. Hazır şablonların çoğu da bu motorla çalışır.
 *
 * Şablon değişkenleri: {symbol} {symbols} {interval} {limit} {fromMs} {toMs} {fromS} {toS} {fromIso} {toIso}
 * {fromDate} {toDate} {cred.ALAN} ve WebSocket için {items} {symbolsJson}.
 * Yol sözdizimi: a.b[0].c  ya da  a["05. price"]
 */
export type TimeUnit = 's' | 'ms' | 'ns' | 'iso' | 'date';

export interface FieldMap {
  symbol?: string;
  price?: string;
  /** işlem miktarı (işlem akışlarında) */
  size?: string;
  bid?: string;
  ask?: string;
  volume?: string;
  time?: string;
  timeUnit?: TimeUnit;
}

export interface GenericSpec {
  baseUrl: string;
  headers?: Record<string, string>;
  query?: Record<string, string>;
  quotes?: {
    path: string;
    batch?: number;
    sep?: string;
    list?: string;
    keyed?: boolean;
    map: FieldMap;
    symbolTransform?: 'upper' | 'lower';
  };
  bars?: {
    path: string;
    intervals: Partial<Record<BaseRes, string>>;
    limit: number;
    list?: string;
    keyed?: boolean;
    columnar?: boolean;
    /** düğüm, anahtarları zaman olan bir nesne ise (Alpha Vantage gibi) */
    timeKeyed?: boolean;
    map: { t: string; o: string; h: string; l: string; c: string; v?: string; timeUnit: TimeUnit };
  };
  stream?: {
    url: string;
    onOpen?: string[];
    subscribe: string;
    unsubscribe?: string;
    item?: string;
    sep?: string;
    batch?: number;
    ping?: { intervalSec: number; message: string };
    filter?: { path: string; equals: string | string[] };
    list?: string;
    map: FieldMap;
    symbolFrom?: { path: string; regex?: string };
  };
  search?: { path: string; list?: string; map: { symbol: string; name?: string; type?: string; exchange?: string; currency?: string } };
  catalog?: { path: string; list?: string; filter?: { path: string; equals: string | string[] }; map: { symbol: string; name?: string; base?: string; quote?: string; type?: string; exchange?: string; class?: string } };
}

const TOKEN = /\[(\d+)\]|\["([^"]+)"\]|\['([^']+)'\]|([^.[\]]+)/g;
const pathCache = new Map<string, (string | number)[]>();

export function getPath(obj: any, path?: string): any {
  if (path == null || path === '' || path === '$') return obj;
  let parts = pathCache.get(path);
  if (!parts) {
    parts = [];
    for (const m of path.replace(/^\$\.?/, '').matchAll(TOKEN)) parts.push(m[1] !== undefined ? Number(m[1]) : (m[2] ?? m[3] ?? m[4]));
    pathCache.set(path, parts);
  }
  let o = obj;
  for (const p of parts) {
    if (o == null) return undefined;
    o = o[p as any];
  }
  return o;
}

export function toMs(v: unknown, unit: TimeUnit | undefined): number {
  if (v == null || v === '') return Date.now();
  if (unit === 'iso' || unit === 'date' || (typeof v === 'string' && !/^\d+(\.\d+)?$/.test(v))) {
    const s = String(v);
    const t = Date.parse(/^\d{4}-\d{2}-\d{2}$/.test(s) ? `${s}T00:00:00Z` : /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}(:\d{2})?$/.test(s) ? `${s.replace(' ', 'T')}Z` : s);
    return Number.isFinite(t) ? t : Date.now();
  }
  const n = Number(v);
  if (unit === 's') return n * 1000;
  if (unit === 'ns') return Math.floor(n / 1e6);
  if (unit === 'ms') return n;
  return n < 1e11 ? n * 1000 : n > 1e15 ? Math.floor(n / 1e6) : n;
}

export function renderTpl(tpl: string, vars: Record<string, string | number>, encode = true): string {
  return tpl.replace(/\{([a-zA-Z0-9_.]+)\}/g, (m, k: string) => {
    let raw = false;
    if (k.startsWith('raw.')) { raw = true; k = k.slice(4); }
    if (!(k in vars)) return m;
    const v = String(vars[k]);
    return encode && !raw ? encodeURIComponent(v) : v;
  });
}

function credVars(ctx: AdapterContext) {
  const out: Record<string, string> = {};
  for (const [k, v] of Object.entries(ctx.credentials)) out[`cred.${k}`] = v ?? '';
  for (const [k, v] of Object.entries(ctx.config)) if (typeof v !== 'object') out[`config.${k}`] = String(v);
  return out;
}

export function parseTickItem(item: any, map: FieldMap, fallbackSymbol?: string): RawTick | null {
  const s = map.symbol ? String(getPath(item, map.symbol) ?? '') : fallbackSymbol ?? '';
  if (!s) return null;
  const b = map.bid ? num(getPath(item, map.bid)) : NaN;
  const a = map.ask ? num(getPath(item, map.ask)) : NaN;
  let p = map.price ? num(getPath(item, map.price)) : NaN;
  if (!(p > 0) && b > 0 && a > 0) p = (b + a) / 2;
  if (!(p > 0)) return null;
  const v = map.volume ? num(getPath(item, map.volume)) : NaN;
  const q = map.size ? num(getPath(item, map.size)) : NaN;
  const t = map.time ? toMs(getPath(item, map.time), map.timeUnit) : Date.now();
  return { s, p, b: b > 0 ? b : undefined, a: a > 0 ? a : undefined, dv: v > 0 ? v : undefined, q: q > 0 ? q : undefined, t };
}

const STEP: Record<BaseRes, number> = { '1m': 60_000, '1h': 3_600_000, '1d': 86_400_000 };

function renderMap<T extends Record<string, any>>(m: T, cv: Record<string, string>): T {
  const out: any = {};
  for (const [k, v] of Object.entries(m)) out[k] = typeof v === 'string' && k !== 'timeUnit' ? renderTpl(v, cv, false) : v;
  return out;
}

export function createGenericAdapter(ctx: AdapterContext, rawSpec: GenericSpec): ProviderAdapter {
  const cv = credVars(ctx);
  const spec: GenericSpec = structuredClone(rawSpec);
  if (spec.quotes) spec.quotes.map = renderMap(spec.quotes.map, cv);
  if (spec.stream) spec.stream.map = renderMap(spec.stream.map, cv);
  const base = renderTpl(spec.baseUrl, cv, false).replace(/\/+$/, '');
  const headers = Object.fromEntries(Object.entries(spec.headers ?? {}).map(([k, v]) => [renderTpl(k, cv, false), renderTpl(v, cv, false)]).filter(([, v]) => v && !/\{cred\./.test(v)));

  function url(path: string, vars: Record<string, string | number>) {
    let u = base + renderTpl(path, { ...cv, ...vars });
    const q = Object.entries(spec.query ?? {}).map(([k, v]) => `${encodeURIComponent(k)}=${encodeURIComponent(renderTpl(v, cv, false))}`).join('&');
    if (q) u += (u.includes('?') ? '&' : '?') + q;
    return u;
  }

  let sock: ManagedSocket | null = null;
  let subscribed = new Set<string>();

  function subMessages(tpl: string, symbols: string[]): string[] {
    const st = spec.stream!;
    const groups = chunk(symbols, st.batch && st.batch > 0 ? st.batch : 100);
    return groups.map((g) => {
      const items = st.item ? g.map((s) => renderTpl(st.item!, { ...cv, symbol: s }, false)).join(st.sep ?? ',') : g.join(st.sep ?? ',');
      return renderTpl(tpl, { ...cv, items, symbols: g.join(st.sep ?? ','), symbolsJson: JSON.stringify(g), symbol: g[0], now: Math.floor(Date.now() / 1000) }, false);
    });
  }

  const adapter: ProviderAdapter = {
    async stop() { sock?.stop(); sock = null; subscribed = new Set(); },
  };

  if (spec.quotes) {
    const qs = spec.quotes;
    adapter.fetchQuotes = async (symbols) => {
      const out: RawTick[] = [];
      const tf = (s: string) => (qs.symbolTransform === 'upper' ? s.toUpperCase() : qs.symbolTransform === 'lower' ? s.toLowerCase() : s);
      const groups = qs.batch && qs.batch > 1 ? chunk(symbols, qs.batch) : symbols.map((s) => [s]);
      for (const g of groups) {
        const vars = { symbol: tf(g[0]), symbols: g.map(tf).join(qs.sep ?? ',') };
        let data: any;
        try { data = await ctx.http.json(url(qs.path, vars), { headers }); } catch (e) {
          if (groups.length > 1 && (e as ProviderError).code === 'not_found') { ctx.log('warn', `${g.join(',')}: bulunamadı`); continue; }
          throw e;
        }
        const node = getPath(data, qs.list);
        const wantSet = new Map(g.map((x) => [x.toLowerCase(), x]));
        const match = (sym: string) => wantSet.get(sym.toLowerCase()) ?? '';
        if (qs.keyed && node && typeof node === 'object' && !Array.isArray(node)) {
          for (const [k, v] of Object.entries(node)) {
            const sym = match(k);
            if (!sym) continue;
            const t = parseTickItem(v, { ...qs.map, symbol: undefined }, sym);
            if (t) out.push(t);
          }
        } else if (Array.isArray(node)) {
          for (const it of node) {
            const t = parseTickItem(it, qs.map, g.length === 1 && !qs.map.symbol ? g[0] : undefined);
            if (t && match(t.s)) out.push({ ...t, s: match(t.s) });
          }
        } else if (node && typeof node === 'object') {
          const t = parseTickItem(node, qs.map, g[0]);
          if (t && (match(t.s) || g.length === 1)) out.push({ ...t, s: match(t.s) || g[0] });
        }
      }
      return out;
    };
  }

  if (spec.bars) {
    const bs = spec.bars;
    adapter.fetchBars = async (symbol, res, fromMs, toMs2) => {
      const interval = bs.intervals[res];
      if (!interval) return [];
      const out: Bar[] = [];
      const span = STEP[res] * Math.max(1, bs.limit - 1);
      for (let start = fromMs; start <= toMs2; start += span + STEP[res]) {
        const end = Math.min(toMs2, start + span);
        const vars = {
          symbol, interval, limit: bs.limit,
          fromMs: start, toMs: end, toMsInc: end + 1, fromS: Math.floor(start / 1000), toS: Math.floor(end / 1000), toSInc: Math.floor(end / 1000) + 1,
          fromIso: new Date(start).toISOString().slice(0, 19) + 'Z', toIso: new Date(end).toISOString().slice(0, 19) + 'Z',
          fromDate: new Date(start).toISOString().slice(0, 10), toDate: new Date(end).toISOString().slice(0, 10),
        };
        const data = await ctx.http.json(url(bs.path, vars), { headers });
        let node = getPath(data, bs.list);
        if (bs.keyed && node && !Array.isArray(node)) node = node[symbol] ?? Object.values(node)[0];
        if (bs.timeKeyed && node && typeof node === 'object' && !Array.isArray(node)) {
          for (const [k, it] of Object.entries<any>(node)) {
            const bar = { t: toMs(k, bs.map.timeUnit), o: num(getPath(it, bs.map.o)), h: num(getPath(it, bs.map.h)), l: num(getPath(it, bs.map.l)), c: num(getPath(it, bs.map.c)), v: bs.map.v ? num(getPath(it, bs.map.v)) || 0 : 0 };
            if (bar.c > 0 && Number.isFinite(bar.t)) out.push(bar);
          }
        } else if (bs.columnar && node) {
          const ts: any[] = getPath(node, bs.map.t) ?? [];
          const o = getPath(node, bs.map.o) ?? [], h = getPath(node, bs.map.h) ?? [], l = getPath(node, bs.map.l) ?? [], c = getPath(node, bs.map.c) ?? [];
          const v = bs.map.v ? getPath(node, bs.map.v) ?? [] : [];
          for (let i = 0; i < ts.length; i++) {
            const bar = { t: toMs(ts[i], bs.map.timeUnit), o: num(o[i]), h: num(h[i]), l: num(l[i]), c: num(c[i]), v: num(v[i]) || 0 };
            if (bar.c > 0) out.push(bar);
          }
        } else if (Array.isArray(node)) {
          for (const it of node) {
            const bar = { t: toMs(getPath(it, bs.map.t), bs.map.timeUnit), o: num(getPath(it, bs.map.o)), h: num(getPath(it, bs.map.h)), l: num(getPath(it, bs.map.l)), c: num(getPath(it, bs.map.c)), v: bs.map.v ? num(getPath(it, bs.map.v)) || 0 : 0 };
            if (bar.c > 0 && Number.isFinite(bar.t)) out.push(bar);
          }
        }
      }
      const seen = new Set<number>();
      return out.filter((b) => b.t >= fromMs - STEP[res] && b.t <= toMs2 && !seen.has(b.t) && (seen.add(b.t), true)).sort((a, b) => a.t - b.t);
    };
  }

  if (spec.search) {
    const ss = spec.search;
    adapter.search = async (q) => {
      const data = await ctx.http.json(url(ss.path, { q, query: q }), { headers });
      const list = getPath(data, ss.list);
      return (Array.isArray(list) ? list : []).slice(0, 50).map((it: any): CatalogItem => ({
        symbol: String(getPath(it, ss.map.symbol) ?? ''), name: ss.map.name ? String(getPath(it, ss.map.name) ?? '') : undefined,
        type: ss.map.type ? String(getPath(it, ss.map.type) ?? '') : undefined, exchange: ss.map.exchange ? String(getPath(it, ss.map.exchange) ?? '') : undefined,
        currency: ss.map.currency ? String(getPath(it, ss.map.currency) ?? '') : undefined,
      })).filter((x) => x.symbol);
    };
  }

  if (spec.catalog) {
    const cs = spec.catalog;
    adapter.listSymbols = async () => {
      const data = await ctx.http.json(url(cs.path, {}), { headers });
      const list = getPath(data, cs.list);
      const eq = cs.filter ? (Array.isArray(cs.filter.equals) ? cs.filter.equals : [cs.filter.equals]) : null;
      return (Array.isArray(list) ? list : [])
        .filter((it: any) => !eq || eq.includes(String(getPath(it, cs.filter!.path))))
        .map((it: any): CatalogItem => ({
          symbol: String(getPath(it, cs.map.symbol) ?? ''),
          name: cs.map.name ? String(getPath(it, cs.map.name) ?? '') : undefined,
          base: cs.map.base ? String(getPath(it, cs.map.base) ?? '').toUpperCase() : undefined,
          quote: cs.map.quote ? String(getPath(it, cs.map.quote) ?? '').toUpperCase() : undefined,
          type: cs.map.type ? String(getPath(it, cs.map.type) ?? '') : undefined,
          exchange: cs.map.exchange ? String(getPath(it, cs.map.exchange) ?? '') : undefined,
          assetClass: cs.map.class ? String(getPath(it, cs.map.class) ?? '').toLowerCase() : undefined,
        }))
        .filter((x) => x.symbol);
    };
    if (!adapter.search) {
      adapter.search = async (q) => {
        const Q = q.toUpperCase();
        return (await adapter.listSymbols!()).filter((x) => x.symbol.toUpperCase().includes(Q) || (x.name ?? '').toUpperCase().includes(Q)).slice(0, 50);
      };
    }
  }

  if (spec.stream) {
    const st = spec.stream;
    const eq = st.filter ? (Array.isArray(st.filter.equals) ? st.filter.equals : [st.filter.equals]) : null;
    const re = st.symbolFrom?.regex ? new RegExp(st.symbolFrom.regex) : null;
    let wanted: string[] = [];
    adapter.setStreamSymbols = (symbols) => {
      const next = [...new Set(symbols)];
      wanted = next;
      if (!sock) {
        sock = new ManagedSocket({
          url: () => renderTpl(st.url, cv, true),
          pingIntervalMs: st.ping ? st.ping.intervalSec * 1000 : undefined,
          pingMessage: st.ping ? renderTpl(st.ping.message, { ...cv, now: Date.now() }, false) : undefined,
          idleTimeoutMs: 120_000,
          onOpen: (send) => {
            for (const m of st.onOpen ?? []) send(renderTpl(m, cv, false));
            subscribed = new Set(wanted);
            if (wanted.length) for (const m of subMessages(st.subscribe, wanted)) send(m);
          },
          onMessage: (raw) => {
            if (raw === 'pong' || raw === 'ping') { if (raw === 'ping') sock?.send('pong'); return; }
            let msg: any;
            try { msg = JSON.parse(raw); } catch { return; }
            const messages = Array.isArray(msg) && !st.list ? msg : [msg];
            const ticks: RawTick[] = [];
            for (const m of messages) {
              if (eq && !eq.includes(String(getPath(m, st.filter!.path)))) continue;
              let fallback: string | undefined;
              if (st.symbolFrom) {
                const v = String(getPath(m, st.symbolFrom.path) ?? '');
                fallback = re ? v.match(re)?.[1] ?? v : v;
              }
              const node = st.list ? getPath(m, st.list) : m;
              const items = Array.isArray(node) ? node : node ? [node] : [];
              for (const it of items) {
                const t = parseTickItem(it, st.map, fallback);
                if (t) ticks.push(t);
              }
            }
            if (ticks.length) ctx.emit(ticks);
          },
          onState: (c, info) => ctx.status({ connected: c, state: c ? 'running' : 'connecting', message: c ? `${subscribed.size} sembol akışta` : info }),
          log: (lv, m) => ctx.log(lv, m),
        });
        sock.start();
        return;
      }
      const add = next.filter((s) => !subscribed.has(s));
      const del = [...subscribed].filter((s) => !next.includes(s));
      if (add.length) for (const m of subMessages(st.subscribe, add)) sock.send(m);
      if (del.length && st.unsubscribe) for (const m of subMessages(st.unsubscribe, del)) sock.send(m);
      else if (del.length && !st.unsubscribe) sock.restart();
      subscribed = new Set(next);
    };
  }

  return adapter;
}
