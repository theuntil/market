import { db } from './db';
import { tableFor, type BaseRes, type ResolutionInfo, startOfDay, zonedParts, tzOffset } from './time';
import type { Bar } from './providers/types';

const TABLES = new Set(['candles_1m', 'candles_1h', 'candles_1d']);

function table(base: BaseRes) {
  const t = tableFor(base);
  if (!TABLES.has(t)) throw new Error('geçersiz tablo');
  return t;
}

/**
 * Günlük mum zamanını sembolün saat dilimindeki gün başlangıcına normalleştirir.
 * "Öğle kuralı": yerel saat 12:00 ve sonrasıysa mum ertesi güne aittir (ör. FX seansı 17:00 NY'de başlar).
 */
export function normalizeDaily(ms: number, tz: string): number {
  const p = zonedParts(ms, tz);
  let day = Date.UTC(p.year, p.month - 1, p.day);
  if (p.hour >= 12) day += 86400_000;
  return day - tzOffset(day, tz);
}

export function normalizeBarTime(ms: number, base: BaseRes, tz: string): number {
  if (base === '1m') return Math.floor(ms / 60_000) * 60_000;
  if (base === '1h') return Math.floor(ms / 3_600_000) * 3_600_000;
  return normalizeDaily(ms, tz);
}

/** Geçmiş doldurma: sağlayıcı verisi yetkilidir, mevcut satırın üzerine yazar. */
export async function upsertBarsOverwrite(symbolId: number, base: BaseRes, bars: Bar[]) {
  if (!bars.length) return 0;
  const t = table(base);
  let total = 0;
  for (let i = 0; i < bars.length; i += 2000) {
    const rows = bars.slice(i, i + 2000).map((b) => ({ symbol_id: symbolId, ts: new Date(b.t), o: b.o, h: b.h, l: b.l, c: b.c, v: b.v || 0 }));
    const res = await db()`insert into ${db()(t)} ${db()(rows, 'symbol_id', 'ts', 'o', 'h', 'l', 'c', 'v')}
      on conflict (symbol_id, ts) do update set o = excluded.o, h = excluded.h, l = excluded.l, c = excluded.c, v = excluded.v`;
    total += res.count;
  }
  return total;
}

export interface LiveBar { symbolId: number; t: number; o: number; h: number; l: number; c: number; v: number }

/** Canlı birleştirici yazımı: açılış korunur, en yüksek/en düşük genişler, kapanış güncellenir. */
export async function upsertBarsLive(base: BaseRes, bars: LiveBar[]) {
  if (!bars.length) return;
  const t = table(base);
  for (let i = 0; i < bars.length; i += 2000) {
    const rows = bars.slice(i, i + 2000).map((b) => ({ symbol_id: b.symbolId, ts: new Date(b.t), o: b.o, h: b.h, l: b.l, c: b.c, v: b.v || 0 }));
    const sql = db();
    await sql`insert into ${sql(t)} ${sql(rows, 'symbol_id', 'ts', 'o', 'h', 'l', 'c', 'v')}
      on conflict (symbol_id, ts) do update set h = greatest(${sql(t)}.h, excluded.h), l = least(${sql(t)}.l, excluded.l), c = excluded.c, v = greatest(${sql(t)}.v, excluded.v)`;
  }
}

function rowsToBars(rows: any[]): Bar[] {
  return rows.map((r) => ({ t: new Date(r.ts).getTime(), o: r.o, h: r.h, l: r.l, c: r.c, v: r.v }));
}

const BIN_ORIGIN = Date.UTC(2000, 0, 3);

/** Bir çıktı mumunu oluşturan en fazla ana mum sayısı (5 dk = 5 adet 1 dk, 1 hafta = 7 gün...) */
function rowsPerBucket(res: ResolutionInfo) {
  if (res.kind === 'week') return 7;
  if (res.kind === 'month') return 31;
  return res.step;
}

/** Dakika/saat birleştirmelerinde alt sınırı mum başlangıcına hizalar (ilk mum yarım kalmasın). */
function alignDown(ms: number, res: ResolutionInfo) {
  if (res.kind !== 'minute' && res.kind !== 'hour') return ms;
  const size = res.seconds * 1000;
  return BIN_ORIGIN + Math.floor((ms - BIN_ORIGIN) / size) * size;
}

/**
 * Son `limit` mumu kapsayan alt sınır. "Şimdi"den değil son kayıtlı veriden geriye sayılır;
 * böylece piyasa kapalıyken (hafta sonu, tatil) son seansın verileri döner.
 */
async function anchorFrom(symbolId: number, res: ResolutionInfo, toMs: number, limit: number): Promise<number | null> {
  const t = table(res.base);
  const sql = db();
  const n = Math.max(1, Math.min(limit * rowsPerBucket(res), 1_000_000));
  const [r] = await sql<{ ts: Date }[]>`select ts from ${sql(t)} where symbol_id = ${symbolId} and ts <= ${new Date(toMs)} order by ts desc offset ${n - 1} limit 1`;
  if (r) return alignDown(new Date(r.ts).getTime(), res);
  const [first] = await sql<{ ts: Date }[]>`select ts from ${sql(t)} where symbol_id = ${symbolId} and ts <= ${new Date(toMs)} order by ts asc limit 1`;
  return first ? alignDown(new Date(first.ts).getTime(), res) : null;
}

/** Verilen andan önceki son mumun zamanı (UDF "nextTime" ve boş aralık ipucu için). */
export async function lastBarBefore(symbolId: number, base: BaseRes, beforeMs: number): Promise<number | null> {
  const t = table(base);
  const sql = db();
  const [r] = await sql<{ ts: Date }[]>`select ts from ${sql(t)} where symbol_id = ${symbolId} and ts < ${new Date(beforeMs)} order by ts desc limit 1`;
  return r ? new Date(r.ts).getTime() : null;
}

/** Kayıtlı son mumun zamanı */
export async function lastBarTime(symbolId: number, base: BaseRes): Promise<number | null> {
  const t = table(base);
  const sql = db();
  const [r] = await sql<{ ts: Date }[]>`select ts from ${sql(t)} where symbol_id = ${symbolId} order by ts desc limit 1`;
  return r ? new Date(r.ts).getTime() : null;
}

/**
 * Mum sorgusu. Saklanan çözünürlükler (1m/1h/1d) doğrudan, diğerleri (5m, 4h, 1w, 1M...) SQL ile birleştirilir.
 * Sonuç eskiden yeniye sıralıdır; en fazla `limit` mum döner ve aralığın SONUNA yakın olanlar tercih edilir.
 * `fromMs` verilmezse son kayıtlı veriye göre geriye sayılır (kapalı piyasada da son seans gelir).
 */
export async function queryCandles(symbolId: number, res: ResolutionInfo, fromMs: number | null, toMs: number, limit: number, tz = 'UTC'): Promise<Bar[]> {
  const t = table(res.base);
  const sql = db();
  const to = new Date(toMs);
  let fromN: number | null;
  if (fromMs != null) fromN = alignDown(fromMs, res);
  else if (res.step === 1 && (res.kind === 'minute' || res.kind === 'hour' || res.kind === 'day')) fromN = 0;
  else fromN = await anchorFrom(symbolId, res, toMs, limit);
  if (fromN == null) return [];
  const from = new Date(fromN);
  if (res.step === 1 && (res.kind === 'minute' || res.kind === 'hour' || res.kind === 'day')) {
    const rows = await sql`select ts, o, h, l, c, v from ${sql(t)} where symbol_id = ${symbolId} and ts >= ${from} and ts <= ${to} order by ts desc limit ${limit}`;
    return rowsToBars(rows.reverse());
  }
  if (res.kind === 'minute' || res.kind === 'hour') {
    const unit = res.kind === 'minute' ? 'minutes' : 'hours';
    const interval = `${res.step} ${unit}`;
    const rows = await sql`
      select date_bin(${interval}::interval, ts, timestamptz '2000-01-03 00:00:00+00') as ts,
        (array_agg(o order by ts asc))[1] as o, max(h) as h, min(l) as l, (array_agg(c order by ts desc))[1] as c, sum(v) as v
      from ${sql(t)} where symbol_id = ${symbolId} and ts >= ${from} and ts <= ${to}
      group by 1 order by 1 desc limit ${limit}`;
    return rowsToBars(rows.reverse());
  }
  const part = res.kind === 'week' ? 'week' : 'month';
  const rows = await sql`
    select (date_trunc(${part}, ts at time zone ${tz}) at time zone ${tz}) as ts,
      (array_agg(o order by ts asc))[1] as o, max(h) as h, min(l) as l, (array_agg(c order by ts desc))[1] as c, sum(v) as v
    from ${sql(t)} where symbol_id = ${symbolId} and ts >= (date_trunc(${part}, ${from}::timestamptz at time zone ${tz}) at time zone ${tz}) and ts <= ${to}
    group by 1 order by 1 desc limit ${limit}`;
  return rowsToBars(rows.reverse());
}

/** Grafik aralıkları (panel ve API "range" parametresi): son veriye göre geriye bakılır. */
export const CHART_RANGES: Record<string, { res: string; span: number | null; limit: number }> = {
  '1D': { res: '5m', span: 86_400_000, limit: 600 },
  '5D': { res: '30m', span: 5 * 86_400_000, limit: 600 },
  '1W': { res: '1h', span: 7 * 86_400_000, limit: 400 },
  '1M': { res: '4h', span: 31 * 86_400_000, limit: 400 },
  '3M': { res: '1d', span: 92 * 86_400_000, limit: 200 },
  '6M': { res: '1d', span: 183 * 86_400_000, limit: 300 },
  '1Y': { res: '1d', span: 366 * 86_400_000, limit: 400 },
  '5Y': { res: '1w', span: 5 * 366 * 86_400_000, limit: 400 },
  'ALL': { res: '1w', span: null, limit: 5000 },
};
const RANGE_ALIASES: Record<string, string> = { '1d': '1D', '5d': '5D', '1w': '1W', '1mo': '1M', '1m': '1M', '3mo': '3M', '3m': '3M', '6mo': '6M', '6m': '6M', '1y': '1Y', '5y': '5Y', max: 'ALL', all: 'ALL' };
export const normalizeRange = (r: string | undefined | null) => (r ? (CHART_RANGES[r] ? r : RANGE_ALIASES[r.toLowerCase()] ?? null) : null);

/**
 * Aralığa göre grafik verisi: son kayıtlı mumdan geriye `span` kadar.
 * Gün içi veri yoksa (ör. yalnızca günlük kur veren kaynak) daha kaba çözünürlüğe düşer.
 */
export async function rangeCandles(symbolId: number, rangeId: string, tz: string, parse: (r: string) => ResolutionInfo | null) {
  const r = CHART_RANGES[rangeId] ?? CHART_RANGES['1D'];
  const chain = [r.res, ...(['5m', '30m'].includes(r.res) ? ['1h', '1d'] : ['1h', '4h'].includes(r.res) ? ['1d'] : [])];
  const lasts: Record<BaseRes, number | null> = { '1m': await lastBarTime(symbolId, '1m'), '1h': await lastBarTime(symbolId, '1h'), '1d': await lastBarTime(symbolId, '1d') };
  const newest = Math.max(0, ...Object.values(lasts).map((x) => x ?? 0));
  for (let i = 0; i < chain.length; i++) {
    const res = parse(chain[i])!;
    const last = lasts[res.base];
    if (last == null) continue;
    // Bu çözünürlüğün verisi diğerlerinden çok eskiyse (ör. dakikalık kayıt durmuş) daha güncel olana geç
    if (i < chain.length - 1 && newest - last > 3 * 86_400_000) continue;
    const spanFrom = r.span == null ? null : last - r.span;
    // Kaba çözünürlüğe düşüldüyse aralığı mum sayısı anlamlı olacak kadar genişlet
    const from = spanFrom == null ? null : i > 0 && res.base === '1d' ? Math.min(spanFrom, last - 31 * 86_400_000) : spanFrom;
    const bars = await queryCandles(symbolId, res, from, last + res.seconds * 1000, r.limit, tz);
    if (bars.length) return { bars, res: res.id, last, from: bars[0].t, fallback: i > 0 };
  }
  return { bars: [] as Bar[], res: r.res, last: null as number | null, from: null as number | null, fallback: false };
}

/** Bir sembol için kayıtlı kapsama özeti (panel "Veri" sekmesi). */
export async function coverage(symbolId: number) {
  const sql = db();
  const out: Record<string, { first: string | null; last: string | null; count: number }> = {};
  for (const base of ['1m', '1h', '1d'] as BaseRes[]) {
    const t = table(base);
    const [r] = await sql`select min(ts) as first, max(ts) as last, count(*)::int as count from ${sql(t)} where symbol_id = ${symbolId}`;
    out[base] = { first: r.first ? new Date(r.first).toISOString() : null, last: r.last ? new Date(r.last).toISOString() : null, count: r.count };
  }
  return out;
}

export { startOfDay };
