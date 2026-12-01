import { db } from './db';
import { startOfDay, zonedParts, type ResolutionInfo } from './time';

/**
 * Grafik haber işaretleri: bir paritenin belirli zaman aralığındaki haberleri mum zamanlarına göre gruplanır.
 * "Birincil" eşleşmeler (başlıkta geçen ya da kaynağın etiketlediği pariteler) varsayılandır.
 */
export interface NewsEventItem { id: number; title: string; url: string | null; image: string | null; source: string; sourceLogo: string | null; publishedAt: number }
export interface NewsEvent { t: number; count: number; items: NewsEventItem[] }

const BIN_ORIGIN = Date.UTC(2000, 0, 3);
const DAY = 86_400_000;

export async function newsItemsFor(symbolId: number, fromMs: number, toMs: number, opt: { primary?: boolean; limit?: number } = {}): Promise<NewsEventItem[]> {
  const sql = db();
  const col = opt.primary === false ? sql`i.symbols` : sql`i.primary_symbols`;
  const rows = await sql<any[]>`select i.id, i.title, i.url, i.image_url, i.published_at, n.name as source, n.logo_light as source_logo
    from news_items i join news_sources n on n.id = i.source_id
    where not i.hidden and n.enabled and ${col} @> array[${symbolId}]::int[] and i.published_at >= ${new Date(fromMs)} and i.published_at < ${new Date(toMs)}
    order by i.published_at desc limit ${Math.min(2000, opt.limit ?? 300)}`;
  return rows.map((r) => ({ id: Number(r.id), title: r.title, url: r.url, image: r.image_url, source: r.source, sourceLogo: r.source_logo, publishedAt: new Date(r.published_at).getTime() }));
}

/** Haber zamanını çözünürlüğe göre mum başlangıcına indirir (yerel gün/hafta/ay sınırları). */
export function bucketStart(ms: number, res: ResolutionInfo, tz: string): number {
  if (res.kind === 'minute' || res.kind === 'hour') {
    const size = res.seconds * 1000;
    return BIN_ORIGIN + Math.floor((ms - BIN_ORIGIN) / size) * size;
  }
  const day = startOfDay(ms, tz);
  if (res.kind === 'day') return day;
  const p = zonedParts(ms, tz);
  if (res.kind === 'week') {
    const wd = p.weekday; // 1=Pzt
    return startOfDay(day - (wd - 1) * DAY + 12 * 3_600_000, tz);
  }
  return startOfDay(day - (p.day - 1) * DAY + 12 * 3_600_000, tz);
}

function group(items: NewsEventItem[], keyOf: (ms: number) => number | null, perBucket = 5): NewsEvent[] {
  const m = new Map<number, NewsEvent>();
  for (const it of items) {
    const t = keyOf(it.publishedAt);
    if (t == null) continue;
    let e = m.get(t);
    if (!e) { e = { t, count: 0, items: [] }; m.set(t, e); }
    e.count++;
    if (e.items.length < perBucket) e.items.push(it);
  }
  for (const e of m.values()) e.items.sort((a, b) => b.publishedAt - a.publishedAt);
  return [...m.values()].sort((a, b) => a.t - b.t);
}

/** Çözünürlüğe göre gruplanmış haber olayları (API zaman çizelgesi). */
export async function newsEvents(symbolId: number, res: ResolutionInfo, fromMs: number, toMs: number, tz: string, opt: { primary?: boolean; limit?: number; perBucket?: number } = {}) {
  const items = await newsItemsFor(symbolId, fromMs, toMs, opt);
  return group(items, (ms) => bucketStart(ms, res, tz), opt.perBucket ?? 5);
}

/**
 * Olayları mevcut mum zamanlarına oturtur: haber hangi mumun içindeyse o mum; piyasa kapalıyken
 * yayımlandıysa (mum yoksa) bir önceki mum. Böylece işaretler grafikte her zaman bir muma denk gelir.
 */
export function snapToBars(events: NewsEvent[], barTimes: number[], stepMs: number): NewsEvent[] {
  if (!barTimes.length) return [];
  const m = new Map<number, NewsEvent>();
  for (const e of events) {
    const idx = lastIndexAtOrBefore(barTimes, e.t + stepMs - 1);
    if (idx < 0) continue;
    const t = barTimes[idx];
    let x = m.get(t);
    if (!x) { x = { t, count: 0, items: [] }; m.set(t, x); }
    x.count += e.count;
    for (const it of e.items) if (x.items.length < 5) x.items.push(it);
  }
  for (const e of m.values()) e.items.sort((a, b) => b.publishedAt - a.publishedAt);
  return [...m.values()].sort((a, b) => a.t - b.t);
}

function lastIndexAtOrBefore(arr: number[], v: number) {
  let lo = 0, hi = arr.length - 1, ans = -1;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    if (arr[mid] <= v) { ans = mid; lo = mid + 1; } else hi = mid - 1;
  }
  return ans;
}
