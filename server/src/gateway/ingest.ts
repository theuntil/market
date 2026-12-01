import type { FastifyInstance, FastifyRequest } from 'fastify';
import { createHash } from 'node:crypto';
import { db } from '../core/db';
import { decryptJson, safeEqual } from '../core/crypto';
import { K, redis } from '../core/redis';
import { invalidateNewsMatcher, storeNews } from '../worker/news-runner';
import type { RawTick } from '../core/providers/types';
import { ApiError } from './auth';
import { offend } from './protection';
import { onBus } from '../core/bus';

/**
 * Kendi botlarımızın veri gönderme uçları:
 *  POST /v1/ingest            → fiyatlar (push sağlayıcı belirteci)
 *  POST /v1/ingest/news       → haberler (push haber kaynağı belirteci)
 *  WS   /v1/ingest/stream     → yüksek frekanslı fiyat akışı
 */
let pushProviders: { at: number; list: { id: number; token: string }[] } | null = null;
let pushNews: { at: number; list: { id: number; name: string; token: string; language: string }[] } | null = null;

async function loadPush() {
  if (pushProviders && Date.now() - pushProviders.at < 30_000) return pushProviders.list;
  const rows = await db()<any[]>`select id, credentials_enc from providers where kind = 'push' and enabled`;
  pushProviders = { at: Date.now(), list: rows.map((r) => ({ id: r.id, token: decryptJson<Record<string, string>>(r.credentials_enc, {}).token ?? '' })).filter((x) => x.token) };
  return pushProviders.list;
}

async function loadPushNews() {
  if (pushNews && Date.now() - pushNews.at < 30_000) return pushNews.list;
  const rows = await db()<any[]>`select id, name, credentials_enc, language from news_sources where kind = 'push' and enabled`;
  pushNews = { at: Date.now(), list: rows.map((r) => ({ id: r.id, name: r.name as string, language: r.language, token: decryptJson<Record<string, string>>(r.credentials_enc, {}).token ?? '' })).filter((x) => x.token) };
  return pushNews.list;
}

function bearer(req: FastifyRequest): string {
  const a = req.headers.authorization ?? '';
  const t = /^Bearer\s+(.+)$/i.exec(a)?.[1]?.trim() ?? String((req.query as any)?.token ?? '');
  if (!t) throw new ApiError(401, 'MISSING_TOKEN', 'Gönderim belirteci gerekli');
  return t;
}

export async function providerForToken(token: string): Promise<number | null> {
  for (const p of await loadPush()) if (p.token.length === token.length && safeEqual(p.token, token)) return p.id;
  return null;
}

export function normalizeTicks(input: unknown): RawTick[] {
  const arr = Array.isArray(input) ? input : Array.isArray((input as any)?.ticks) ? (input as any).ticks : input ? [input] : [];
  const out: RawTick[] = [];
  for (const x of arr.slice(0, 5000)) {
    const s = String(x?.s ?? x?.symbol ?? '').trim();
    const p = Number(x?.p ?? x?.price);
    if (!s || s.length > 120 || !(p > 0) || !Number.isFinite(p)) continue;
    const tRaw = Number(x?.t ?? x?.time ?? Date.now());
    const t = tRaw < 1e11 ? tRaw * 1000 : tRaw;
    out.push({ s, p, b: Number(x?.b ?? x?.bid) || undefined, a: Number(x?.a ?? x?.ask) || undefined, q: Number(x?.q ?? x?.size) || undefined, dv: Number(x?.v ?? x?.volume) || undefined, t: Number.isFinite(t) ? t : Date.now() });
  }
  return out;
}

export async function publishTicks(pid: number, ticks: RawTick[]) {
  if (ticks.length) await redis().publish(K.ingest, JSON.stringify({ pid, ticks }));
}

export default async function ingestRoutes(app: FastifyInstance) {
  // Panelde yeni kaynak eklenince/belirteç yenilenince önbellek hemen boşaltılır (30 sn beklemeden çalışır)
  await onBus((ev) => {
    if (ev.t === 'providers.changed') pushProviders = null;
    else if (ev.t === 'news.changed') pushNews = null;
    // Parite eklenince/silinince ya da anahtar kelimeler değişince haber eşleştirici yeniden kurulur
    else if (ev.t === 'symbols.changed') invalidateNewsMatcher();
  });
  app.post('/v1/ingest', { bodyLimit: 4 * 1024 * 1024 }, async (req) => {
    const token = bearer(req);
    const pid = await providerForToken(token);
    if (!pid) { await offend(req.mcIp, 'bad_key', { path: req.url }); throw new ApiError(401, 'INVALID_TOKEN', 'Geçersiz gönderim belirteci'); }
    const ticks = normalizeTicks(req.body);
    if (!ticks.length) throw new ApiError(400, 'NO_TICKS', 'Geçerli fiyat yok. Biçim: {"ticks":[{"s":"SEMBOL","p":1.23,"t":1732680000000}]}');
    await publishTicks(pid, ticks);
    return { ok: true, accepted: ticks.length };
  });

  app.post('/v1/ingest/news', { bodyLimit: 4 * 1024 * 1024 }, async (req) => {
    const token = bearer(req);
    const src = (await loadPushNews()).find((s) => s.token.length === token.length && safeEqual(s.token, token));
    if (!src) { await offend(req.mcIp, 'bad_key', { path: req.url }); throw new ApiError(401, 'INVALID_TOKEN', 'Geçersiz gönderim belirteci'); }
    const body = req.body as any;
    const arr: any[] = Array.isArray(body) ? body : Array.isArray(body?.items) ? body.items : [body];
    const items = arr.slice(0, 1000).filter((x) => x?.title).map((x) => ({
      externalId: String(x.id ?? x.url ?? createHash('sha1').update(String(x.title)).digest('hex')).slice(0, 300),
      title: String(x.title).slice(0, 500), summary: x.summary ? String(x.summary).slice(0, 2000) : undefined, url: x.url ? String(x.url).slice(0, 2000) : undefined,
      image: x.image ? String(x.image).slice(0, 2000) : undefined, author: x.author ? String(x.author).slice(0, 200) : undefined,
      publishedAt: Number.isFinite(Date.parse(x.publishedAt)) ? Date.parse(x.publishedAt) : Number(x.publishedAt) || Date.now(),
      tickers: Array.isArray(x.symbols) ? x.symbols.map(String).slice(0, 30) : [],
      categories: Array.isArray(x.categories) ? x.categories.map(String).slice(0, 10) : [],
    }));
    if (!items.length) throw new ApiError(400, 'NO_ITEMS', 'Geçerli haber yok. Biçim: {"items":[{"id":"1","title":"...","publishedAt":"2026-11-27T10:00:00Z","symbols":["USDTRY"]}]}');
    const inserted = await storeNews(src.id, items, src.language, src.name);
    return { ok: true, received: items.length, inserted };
  });
}
