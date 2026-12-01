import type { FastifyInstance } from 'fastify';
import type { Redis } from 'ioredis';
import { z } from 'zod';
import { db } from '../../core/db';
import { K, createSubscriber } from '../../core/redis';
import { ratesBoard, DEFAULT_BOARD, type PricePoint } from '../../core/rates';
import { assetInfo } from '../../core/assets';
import { perm } from '../auth';
import { getQuotes } from '../../core/quotes';
import { parse } from '../http';

/**
 * Panel için canlı fiyat akışı (Server-Sent Events). Veri motorunun yayınladığı fiyatlar Redis'ten
 * dinlenir; her pariteye saniyede en fazla 4 güncelleme gönderilir. Tek abonelik bağlantısı paylaşılır.
 */
type Listener = (code: string, json: string) => void;
type NewsListener = (codes: string[], json: string) => void;
let sub: Redis | null = null;
const listeners = new Map<string, Set<Listener>>();
const newsListeners = new Set<NewsListener>();

/** Kod → kimlik eşlemesi (son fiyat yedeği için), 60 sn önbellekli */
let idCache: { at: number; map: Map<string, number> } | null = null;
async function idsFor(codes: string[]) {
  if (!idCache || Date.now() - idCache.at > 60_000) {
    const rows = await db()<{ id: number; code: string }[]>`select id, code from symbols`;
    idCache = { at: Date.now(), map: new Map(rows.map((r) => [r.code.toUpperCase(), r.id])) };
  }
  return codes.map((c) => ({ code: c, id: idCache!.map.get(c) })).filter((x): x is { code: string; id: number } => x.id != null);
}

async function subscriber() {
  if (sub) return sub;
  sub = createSubscriber();
  await sub.subscribe(K.newsChannel).catch(() => {});
  sub.on('message', (ch: string, msg: string) => {
    if (ch === K.newsChannel) {
      try { const n = JSON.parse(msg); if (Array.isArray(n?.symbols)) for (const l of newsListeners) l(n.symbols, msg); } catch { /* yok say */ }
      return;
    }
    const code = ch.slice(K.tickChannel('').length);
    const set = listeners.get(code);
    if (set) for (const l of set) l(code, msg);
  });
  return sub;
}

async function listen(codes: string[], fn: Listener) {
  const s = await subscriber();
  for (const c of codes) {
    if (!listeners.has(c)) { listeners.set(c, new Set()); await s.subscribe(K.tickChannel(c)).catch(() => {}); }
    listeners.get(c)!.add(fn);
  }
  return async () => {
    for (const c of codes) {
      const set = listeners.get(c);
      if (!set) continue;
      set.delete(fn);
      if (!set.size) { listeners.delete(c); await s.unsubscribe(K.tickChannel(c)).catch(() => {}); }
    }
  };
}

const MAX_STREAMS = 200;
let openStreams = 0;

export default async function liveRoutes(app: FastifyInstance) {
  app.get('/api/live', { preHandler: perm('symbols.view') }, async (req, reply) => {
    const q = parse(z.object({ codes: z.string().max(4000), news: z.enum(['0', '1']).default('0') }), req.query);
    const codes = [...new Set(q.codes.split(',').map((x) => x.trim().toUpperCase()).filter((x) => /^[A-Z0-9][A-Z0-9._:!\-/]{0,39}$/.test(x)))].slice(0, 100);
    if (!codes.length || openStreams >= MAX_STREAMS) return reply.status(codes.length ? 503 : 400).send({ error: { code: codes.length ? 'BUSY' : 'BAD_REQUEST', message: codes.length ? 'Çok fazla açık canlı bağlantı' : 'Parite kodu gerekli' } });
    openStreams++;
    reply.hijack();
    const res = reply.raw;
    res.writeHead(200, { 'content-type': 'text/event-stream; charset=utf-8', 'cache-control': 'no-cache, no-transform', connection: 'keep-alive', 'x-accel-buffering': 'no', 'x-content-type-options': 'nosniff' });
    // İlk durum: son bilinen fiyatlar
    const known = await idsFor(codes).catch(() => []);
    const snap = await getQuotes(known).catch(() => []);
    for (const v of snap) if (v) res.write(`data: ${JSON.stringify(v)}\n\n`);
    const last = new Map<string, number>();
    const pending = new Map<string, string>();
    const flush = setInterval(() => {
      if (!pending.size) return;
      for (const [code, json] of pending) { res.write(`data: ${json}\n\n`); last.set(code, Date.now()); }
      pending.clear();
    }, 250);
    const stop = await listen(codes, (code, json) => {
      const t = last.get(code) ?? 0;
      if (Date.now() - t >= 250) { res.write(`data: ${json}\n\n`); last.set(code, Date.now()); } else pending.set(code, json);
    });
    // Haber işaretleri: bu paritelerle eşleşen yeni haberler anında
    const wanted = new Set(codes);
    const onNews: NewsListener = (syms, json) => { if (syms.some((c) => wanted.has(c))) res.write(`event: news\ndata: ${json}\n\n`); };
    if (q.news === '1') newsListeners.add(onNews);
    const ping = setInterval(() => res.write(`: canlı\n\n`), 15_000);
    let closed = false;
    const close = () => {
      if (closed) return;
      closed = true;
      openStreams--;
      clearInterval(ping);
      clearInterval(flush);
      newsListeners.delete(onNews);
      void stop();
    };
    req.raw.on('close', close);
    res.on('error', close);
  });

  /** Kur tablosu: her birimin seçilen birim karşılığı (panelde "Kurlar" sayfası). */
  app.get('/api/rates', { preHandler: perm('symbols.view') }, async (req) => {
    const q = parse(z.object({ quote: z.string().trim().toUpperCase().regex(/^[A-Z0-9]{2,10}$/).default('TRY') }), req.query);
    // Aktif paritelerden bilinen birimler + varsayılan liste
    const rows = await db()<{ base_asset: string; quote_asset: string }[]>`select distinct base_asset, quote_asset from symbols where is_active and (base_asset <> '' or quote_asset <> '')`;
    const assets = new Set<string>(DEFAULT_BOARD);
    for (const r of rows) for (const a of [r.base_asset, r.quote_asset]) if (a && assetInfo(a)) assets.add(a.toUpperCase());
    const price = async (code: string): Promise<PricePoint | null> => {
      const [known] = await idsFor([code.toUpperCase()]);
      if (!known) return null;
      const [x] = await getQuotes([known]);
      return x && x.p > 0 ? { p: x.p, pc: x.pc ?? null, t: x.t } : null;
    };
    const board = await ratesBoard(q.quote, [...assets], price);
    return { quote: q.quote, items: board };
  });
}
