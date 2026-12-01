import type { FastifyInstance } from 'fastify';
import { db } from '../core/db';
import { K, redis } from '../core/redis';
import { CHART_RANGES, lastBarBefore, lastBarTime, normalizeRange, queryCandles } from '../core/candles';
import { parseResolution, parseTimeInput, RESOLUTIONS } from '../core/time';
import { getQuote, getQuotes, type StoredQuote } from '../core/quotes';
import { MARKETS, MARKET_BY_ID, holidaysBetween, marketState, publicMarket, todaySchedule, weekSchedule } from '../core/markets';
import { newsEvents } from '../core/news-timeline';
import { state, type SymbolMeta } from './state';
import { ApiError, authenticate } from './auth';
import { crossRate, DEFAULT_BOARD, ratesBoard, type PricePoint } from '../core/rates';

/** Dışarıya açık sembol nesnesi */
export function publicSymbol(s: SymbolMeta) {
  return {
    symbol: s.code, name: s.name, shortName: s.short_name || s.code, description: s.description || undefined, type: s.asset_class,
    exchange: s.exchange || undefined, country: s.country || undefined, base: s.base_asset || undefined, quote: s.quote_asset || undefined,
    currency: s.currency || undefined, pricePrecision: s.price_precision, volumePrecision: s.volume_precision, minTick: s.min_tick ?? Number((10 ** -s.price_precision).toFixed(s.price_precision)),
    timezone: s.timezone, session: s.session, logo: s.logo_light || undefined, logoDark: s.logo_dark || s.logo_light || undefined, color: s.color || undefined,
    tags: s.tags?.length ? s.tags : undefined, synthetic: s.is_synthetic || undefined,
    market: s.mkt.kind === 'custom' ? undefined : s.mkt.id, marketName: s.mkt.kind === 'custom' ? undefined : s.mkt.name,
  };
}

function marketFields(s: SymbolMeta) {
  const st = marketState(s.mkt);
  return { marketOpen: st.open, marketStatus: st.status, market: s.mkt.kind === 'custom' ? null : s.mkt.id };
}

export function publicQuote(s: SymbolMeta, q: StoredQuote | any) {
  if (!q) return { symbol: s.code, price: null, ...marketFields(s) };
  const r = (v: number | null | undefined, p = s.price_precision + 2) => (v == null ? null : Number(Number(v).toFixed(Math.min(12, p))));
  return {
    symbol: s.code, price: r(q.p), bid: r(q.b), ask: r(q.a), time: q.t,
    open: r(q.o), high: r(q.h), low: r(q.l), volume: q.v != null ? Number(Number(q.v).toFixed(4)) : null,
    prevClose: r(q.pc), change: r(q.ch), changePercent: q.chp != null ? Number(Number(q.chp).toFixed(4)) : null,
    ...marketFields(s),
    /** live: canlı akış; last: son bilinen fiyat (kalıcı kayıt); history: kayıtlı mumlardan */
    priceSource: q.from ?? 'live',
  };
}

function findSymbol(code: string) {
  return state.symbols.get(String(code ?? '').toUpperCase());
}

export default async function v1Routes(app: FastifyInstance) {
  app.get('/v1/health', async () => ({ ok: true, time: Date.now() }));

  app.get('/v1/me', async (req, reply) => {
    const key = await authenticate(req, reply, '');
    const d = new Date().toISOString().slice(0, 10);
    const used = Number((await redis().get(K.rate('k', key.id, `d${d}`))) ?? 0);
    return { data: { project: key.projectName, type: key.type, scopes: key.scopes, limits: key.limits, usage: { today: used }, expiresAt: key.expiresAt } };
  });

  app.get('/v1/asset-classes', async (req, reply) => {
    const key = await authenticate(req, reply, 'symbols');
    const counts = new Map<string, number>();
    for (const s of state.symbols.values()) if (state.symbolVisible(s, key)) counts.set(s.asset_class, (counts.get(s.asset_class) ?? 0) + 1);
    return { data: state.classes.filter((c) => counts.has(c.id)).map((c) => ({ id: c.id, name: c.name, symbols: counts.get(c.id) })) };
  });

  app.get('/v1/symbols', async (req, reply) => {
    const key = await authenticate(req, reply, 'symbols');
    const q = req.query as any;
    const term = String(q.q ?? '').trim().toLocaleUpperCase('tr-TR');
    const type = q.type ?? q.class;
    const limit = Math.min(1000, Math.max(1, Number(q.limit) || 100));
    const offset = Math.max(0, Number(q.offset) || 0);
    let list = [...state.symbols.values()].filter((s) => state.symbolVisible(s, key));
    if (type) list = list.filter((s) => s.asset_class === type);
    if (q.exchange) list = list.filter((s) => s.exchange === String(q.exchange).toUpperCase());
    if (q.market) list = list.filter((s) => s.mkt.id === String(q.market).toUpperCase());
    if (q.tag) list = list.filter((s) => s.tags?.includes(String(q.tag).toUpperCase()));
    if (term) {
      list = list.filter((s) => s.code.includes(term) || s.name.toLocaleUpperCase('tr-TR').includes(term) || (s.short_name ?? '').toLocaleUpperCase('tr-TR').includes(term))
        .sort((a, b) => (a.code === term ? -1 : b.code === term ? 1 : a.code.startsWith(term) === b.code.startsWith(term) ? 0 : a.code.startsWith(term) ? -1 : 1));
    }
    return { data: list.slice(offset, offset + limit).map(publicSymbol), meta: { total: list.length, limit, offset } };
  });

  app.get('/v1/symbols/:symbol', async (req, reply) => {
    const key = await authenticate(req, reply, 'symbols');
    const s = findSymbol((req.params as any).symbol);
    if (!state.symbolVisible(s, key)) throw new ApiError(404, 'SYMBOL_NOT_FOUND', 'Parite bulunamadı');
    return { data: publicSymbol(s) };
  });

  app.get('/v1/quotes', async (req, reply) => {
    const key = await authenticate(req, reply, 'quotes');
    const raw = String((req.query as any).symbols ?? (req.query as any).symbol ?? '').trim();
    const codes = [...new Set(raw.split(',').map((c) => c.trim().toUpperCase()).filter(Boolean))];
    if (!codes.length) throw new ApiError(400, 'BAD_REQUEST', 'symbols parametresi gerekli (ör. ?symbols=BTCUSDT,USDTRY)');
    if (codes.length > state.api.maxQuoteSymbols) throw new ApiError(400, 'TOO_MANY', `Tek istekte en fazla ${state.api.maxQuoteSymbols} parite`);
    const syms = codes.map((c) => findSymbol(c)).filter((s): s is SymbolMeta => state.symbolVisible(s, key));
    const vals = await getQuotes(syms);
    const data = syms.map((s, i) => publicQuote(s, vals[i]));
    const missing = codes.filter((c) => !syms.some((s) => s.code === c));
    return { data, meta: missing.length ? { notFound: missing } : undefined };
  });

  app.get('/v1/quotes/:symbol', async (req, reply) => {
    const key = await authenticate(req, reply, 'quotes');
    const s = findSymbol((req.params as any).symbol);
    if (!state.symbolVisible(s, key)) throw new ApiError(404, 'SYMBOL_NOT_FOUND', 'Parite bulunamadı');
    return { data: publicQuote(s, await getQuote(s)) };
  });

  app.get('/v1/candles/:symbol', async (req, reply) => {
    const key = await authenticate(req, reply, 'candles');
    const q = req.query as any;
    const s = findSymbol((req.params as any).symbol);
    if (!state.symbolVisible(s, key)) throw new ApiError(404, 'SYMBOL_NOT_FOUND', 'Parite bulunamadı');
    const range = q.range != null ? normalizeRange(String(q.range)) : null;
    if (q.range != null && !range) throw new ApiError(400, 'BAD_RANGE', `Geçersiz aralık. Kullanılabilir: ${Object.keys(CHART_RANGES).join(', ')}`);
    const res = parseResolution(q.resolution ?? q.interval ?? (range ? CHART_RANGES[range].res : '1d'));
    if (!res) throw new ApiError(400, 'BAD_RESOLUTION', `Geçersiz çözünürlük. Kullanılabilir: ${RESOLUTIONS.map((r) => r.id).join(', ')}`);
    const limit = Math.min(state.api.maxCandles, Math.max(1, Number(q.limit) || (range ? CHART_RANGES[range].limit : 500)));
    let to = parseTimeInput(q.to) ?? Date.now();
    let from = parseTimeInput(q.from);
    if (from != null && from >= to) throw new ApiError(400, 'BAD_RANGE', 'from, to değerinden küçük olmalı');
    // range: son kayıtlı mumdan geriye (piyasa kapalıyken de son seans/son günler döner)
    if (range && from == null) {
      const last = await lastBarTime(s.id, res.base);
      if (last != null) {
        const span = CHART_RANGES[range].span;
        to = Math.min(to, last + res.seconds * 1000);
        from = span == null ? null : last - span;
      }
    }
    const bars = await queryCandles(s.id, res, from, to, limit, s.timezone);
    const meta: Record<string, unknown> = { symbol: s.code, resolution: res.id, count: bars.length, ...(range ? { range } : {}), ...marketFields(s) };
    if (!bars.length) meta.nextTime = await lastBarBefore(s.id, res.base, from ?? to);
    return { data: bars.map((b) => ({ t: b.t, o: b.o, h: b.h, l: b.l, c: b.c, v: b.v })), meta };
  });

  app.get('/v1/news', async (req, reply) => {
    const key = await authenticate(req, reply, 'news');
    const q = req.query as any;
    const limit = Math.min(100, Math.max(1, Number(q.limit) || 30));
    const ids = String(q.symbols ?? q.symbol ?? '').split(',').map((c) => findSymbol(c.trim())).filter((s): s is SymbolMeta => state.symbolVisible(s, key)).map((s) => s.id);
    const before = parseTimeInput(q.before);
    const fromT = parseTimeInput(q.from);
    const toT = parseTimeInput(q.to);
    const primaryOnly = q.importance === 'primary';
    const term = typeof q.q === 'string' ? q.q.slice(0, 80) : '';
    const lang = typeof q.lang === 'string' ? q.lang.slice(0, 5) : '';
    const sql = db();
    const rows = await sql<any[]>`select i.id, i.title, i.summary, i.url, i.image_url, i.author, i.published_at, i.language, i.symbols, i.primary_symbols, n.name as source
      from news_items i join news_sources n on n.id = i.source_id where not i.hidden and n.enabled
      ${ids.length ? (primaryOnly ? sql`and i.primary_symbols && ${ids}::int[]` : sql`and i.symbols && ${ids}::int[]`) : primaryOnly ? sql`and i.primary_symbols <> '{}'` : sql``}
      ${before ? sql`and i.published_at < ${new Date(before)}` : sql``}
      ${fromT ? sql`and i.published_at >= ${new Date(fromT)}` : sql``} ${toT ? sql`and i.published_at <= ${new Date(toT)}` : sql``}
      ${term ? sql`and i.title ilike ${'%' + term + '%'}` : sql``} ${lang ? sql`and i.language like ${lang + '%'}` : sql``}
      order by i.published_at desc limit ${limit}`;
    return {
      data: rows.map((r) => ({
        id: r.id, title: r.title, summary: r.summary, url: r.url, image: r.image_url, author: r.author, source: r.source, language: r.language,
        publishedAt: new Date(r.published_at).getTime(), symbols: r.symbols.map((i: number) => state.symbolsById.get(i)?.code).filter(Boolean),
        primarySymbols: (r.primary_symbols ?? []).map((i: number) => state.symbolsById.get(i)?.code).filter(Boolean),
      })),
      meta: { next: rows.length === limit ? new Date(rows[rows.length - 1].published_at).getTime() : null },
    };
  });

  /** Anahtarın görebildiği paritelerden fiyat (çevirici ve kur tablosu için). */
  const priceFor = (key: Awaited<ReturnType<typeof authenticate>>) => async (code: string): Promise<PricePoint | null> => {
    const s = findSymbol(code);
    if (!state.symbolVisible(s, key)) return null;
    const q = await getQuote(s!);
    return q && q.p > 0 ? { p: q.p, pc: q.pc ?? null, t: q.t } : null;
  };

  app.get('/v1/convert', async (req, reply) => {
    const key = await authenticate(req, reply, 'convert');
    const q = req.query as any;
    const from = String(q.from ?? '').toUpperCase().trim();
    const to = String(q.to ?? '').toUpperCase().trim();
    const amount = q.amount == null ? 1 : Number(String(q.amount).replace(',', '.'));
    if (!/^[A-Z0-9]{2,10}$/.test(from) || !/^[A-Z0-9]{2,10}$/.test(to) || !Number.isFinite(amount)) throw new ApiError(400, 'BAD_REQUEST', 'from, to ve amount gerekli (ör. ?from=USD&to=TRY&amount=100)');
    if (from === to) return { data: { from, to, amount, rate: 1, result: amount, path: [] } };
    const r = await crossRate(from, to, priceFor(key));
    if (!r) throw new ApiError(404, 'NO_RATE', `${from} → ${to} için kur bulunamadı`);
    return { data: { from, to, amount, rate: Number(r.rate.toPrecision(10)), result: Number((amount * r.rate).toPrecision(12)), path: r.path, time: r.t } };
  });

  /** Kur tablosu: her birimin seçilen birim karşılığı (ör. dolar, euro, altın, bitcoin kaç TL). */
  app.get('/v1/rates', async (req, reply) => {
    const key = await authenticate(req, reply, 'quotes');
    const q = req.query as any;
    const quote = String(q.quote ?? 'TRY').toUpperCase().trim();
    if (!/^[A-Z0-9]{2,10}$/.test(quote)) throw new ApiError(400, 'BAD_REQUEST', 'quote geçersiz (ör. ?quote=TRY)');
    const assets = q.assets ? String(q.assets).toUpperCase().split(',').map((x) => x.trim()).filter((x) => /^[A-Z0-9]{2,10}$/.test(x)) : DEFAULT_BOARD;
    if (assets.length > 100) throw new ApiError(400, 'BAD_REQUEST', 'En fazla 100 birim');
    const rows = await ratesBoard(quote, assets, priceFor(key));
    return { data: rows.map((r) => ({ asset: r.asset, name: r.name, type: r.kind, rate: r.rate, changePct: r.changePct, path: r.path, time: r.time })), meta: { quote } };
  });

  /** Haber zaman çizelgesi: paritenin haberleri mum zamanlarına göre gruplanmış (grafikte işaret göstermek için). */
  app.get('/v1/news/timeline', async (req, reply) => {
    const key = await authenticate(req, reply, 'news');
    const q = req.query as any;
    const s = findSymbol(q.symbol);
    if (!state.symbolVisible(s, key)) throw new ApiError(404, 'SYMBOL_NOT_FOUND', 'Parite bulunamadı');
    const res = parseResolution(q.resolution ?? q.interval ?? '1h');
    if (!res) throw new ApiError(400, 'BAD_RESOLUTION', `Geçersiz çözünürlük. Kullanılabilir: ${RESOLUTIONS.map((r) => r.id).join(', ')}`);
    const to = parseTimeInput(q.to) ?? Date.now();
    const from = parseTimeInput(q.from) ?? to - 7 * 86_400_000;
    if (from >= to) throw new ApiError(400, 'BAD_RANGE', 'from, to değerinden küçük olmalı');
    if (to - from > 3660 * 86_400_000) throw new ApiError(400, 'BAD_RANGE', 'En fazla 10 yıllık aralık');
    const limit = Math.min(2000, Math.max(1, Number(q.limit) || 500));
    const events = await newsEvents(s!.id, res, from, to, s!.timezone, { primary: q.importance !== 'all', limit, perBucket: Math.min(20, Math.max(1, Number(q.perBucket) || 5)) });
    return { data: events, meta: { symbol: s!.code, resolution: res.id, from, to, count: events.reduce((a, e) => a + e.count, 0) } };
  });

  /** Piyasalar: açılış/kapanış saatleri, anlık durum ve bugünkü seanslar. */
  app.get('/v1/markets', async (req, reply) => {
    const key = await authenticate(req, reply, '');
    const counts = new Map<string, number>();
    for (const sym of state.symbols.values()) if (state.symbolVisible(sym, key)) counts.set(sym.mkt.id, (counts.get(sym.mkt.id) ?? 0) + 1);
    return {
      data: MARKETS.map((m) => ({
        ...publicMarket(m), short: m.short, country: m.country || null, timezone: m.tz, type: m.kind, note: m.note ?? null,
        today: todaySchedule(m), symbols: counts.get(m.id) ?? 0,
      })),
      meta: { time: Date.now() },
    };
  });

  app.get('/v1/markets/:id', async (req, reply) => {
    await authenticate(req, reply, '');
    const m = MARKET_BY_ID.get(String((req.params as any).id ?? '').toUpperCase());
    if (!m) throw new ApiError(404, 'MARKET_NOT_FOUND', `Piyasa bulunamadı. Kullanılabilir: ${MARKETS.map((x) => x.id).join(', ')}`);
    const now = Date.now();
    return {
      data: {
        ...publicMarket(m), short: m.short, country: m.country || null, timezone: m.tz, type: m.kind, note: m.note ?? null,
        today: todaySchedule(m), week: weekSchedule(m),
        holidays: holidaysBetween(m, now - 30 * 86_400_000, now + 400 * 86_400_000).map((h) => ({ date: h.day, type: h.kind, close: h.close ?? null, name: h.name })),
      },
    };
  });
}
