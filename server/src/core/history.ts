import { db } from './db';
import type { Settings } from './settings';
import type { BaseRes } from './time';

/**
 * Geçmiş veri kapsamı: her parite ve çözünürlük için hedef derinlik, kayıtlı aralık ve doldurma durumu.
 * Geçmiş koruyucu (worker) bu bilgilere göre eksikleri tamamlar; panel özet ekranı buradan beslenir.
 */
export const BASES: BaseRes[] = ['1d', '1h', '1m'];
const DAY = 86_400_000;
const TABLE: Record<BaseRes, string> = { '1m': 'candles_1m', '1h': 'candles_1h', '1d': 'candles_1d' };
/** Eski uçta bu kadar eksik kabul edilir (hafta sonu/tatil ve sağlayıcı farkları) */
export const OLD_TOLERANCE: Record<BaseRes, number> = { '1d': 10 * DAY, '1h': 3 * DAY, '1m': 12 * 3_600_000 };

/**
 * Hedef derinlik, saklama süresini aşamaz (aşarsa gece bakımı siler, koruyucu yeniden indirir; döngü olur).
 * 0 = süresiz saklama.
 */
export function effectiveDepth(d: Settings<'data'>): Settings<'data'>['backfill'] {
  const cap = (v: number, days: number, per = 1) => (days > 0 ? Math.min(v, Math.floor(days / per)) : v);
  return {
    ...d.backfill,
    days1m: cap(d.backfill.days1m, d.retention1mDays),
    days1h: cap(d.backfill.days1h, d.retention1hDays),
    years1d: cap(d.backfill.years1d, d.retention1dDays, 365.25),
  };
}

export function targetFrom(base: BaseRes, b: Settings<'data'>['backfill'], now = Date.now()): number | null {
  if (base === '1d') return b.years1d > 0 ? now - Math.round(b.years1d * 365.25 * DAY) : null;
  if (base === '1h') return b.days1h > 0 ? now - b.days1h * DAY : null;
  return b.days1m > 0 ? now - b.days1m * DAY : null;
}

export async function coverageOf(symbolId: number, base: BaseRes) {
  const sql = db();
  const [r] = await sql<any[]>`select min(ts) as first, max(ts) as last, count(*)::int as n from ${sql(TABLE[base])} where symbol_id = ${symbolId}`;
  return { first: r.first ? new Date(r.first).getTime() : null, last: r.last ? new Date(r.last).getTime() : null, rows: r.n as number };
}

export type HistoryStatus = 'pending' | 'queued' | 'ok' | 'partial' | 'failed' | 'unsupported';

export async function saveState(symbolId: number, base: BaseRes, p: {
  cov?: { first: number | null; last: number | null; rows: number }; status?: HistoryStatus; nextCheckMs?: number; attempts?: number | 'inc' | 'reset';
  floor?: number | null; error?: string | null; jobAt?: boolean; reconciled?: boolean;
}) {
  const sql = db();
  const next = p.nextCheckMs != null ? new Date(Date.now() + p.nextCheckMs) : null;
  await sql`insert into history_state (symbol_id, resolution) values (${symbolId}, ${base}) on conflict do nothing`;
  await sql`update history_state set
      ${p.cov ? sql`first_ts = ${p.cov.first ? new Date(p.cov.first) : null}, last_ts = ${p.cov.last ? new Date(p.cov.last) : null}, rows = ${p.cov.rows},` : sql``}
      ${p.status ? sql`status = ${p.status},` : sql``}
      ${next ? sql`next_check_at = ${next},` : sql``}
      ${p.attempts === 'inc' ? sql`attempts = attempts + 1,` : p.attempts === 'reset' ? sql`attempts = 0,` : typeof p.attempts === 'number' ? sql`attempts = ${p.attempts},` : sql``}
      ${p.floor !== undefined ? sql`floor_ts = ${p.floor ? new Date(p.floor) : null},` : sql``}
      ${p.error !== undefined ? sql`last_error = ${p.error ? p.error.slice(0, 500) : null},` : sql``}
      ${p.jobAt ? sql`last_job_at = now(),` : sql``}
      ${p.reconciled ? sql`reconciled_at = now(),` : sql``}
      updated_at = now()
    where symbol_id = ${symbolId} and resolution = ${base}`;
}

/** Panel özeti: çözünürlük bazında durum sayıları, kuyruk ve sorunlu pariteler. */
export async function historyOverview(b: Settings<'data'>['backfill']) {
  const sql = db();
  const [{ symbols }] = await sql<{ symbols: number }[]>`select count(*)::int as symbols from symbols where is_active`;
  const states = await sql<any[]>`select h.resolution, h.status, count(*)::int as n, sum(h.rows)::bigint as rows, min(h.first_ts) as oldest
    from history_state h join symbols s on s.id = h.symbol_id where s.is_active group by 1, 2`;
  const five = Date.now() - 5 * 365.25 * DAY + OLD_TOLERANCE['1d'];
  const [{ covered5y }] = await sql<{ covered5y: number }[]>`select count(*)::int as covered5y from history_state h join symbols s on s.id = h.symbol_id
    where s.is_active and h.resolution = '1d' and h.first_ts is not null and (h.first_ts <= ${new Date(five)} or (h.floor_ts is not null and h.first_ts <= h.floor_ts + interval '10 days'))`;
  const [queue] = await sql<any[]>`select count(*) filter (where status = 'queued')::int as queued, count(*) filter (where status = 'running')::int as running,
      count(*) filter (where status = 'failed' and finished_at > now() - interval '24 hours')::int as failed24h,
      count(*) filter (where status = 'done' and finished_at > now() - interval '24 hours')::int as done24h,
      coalesce(sum(rows) filter (where status = 'done' and finished_at > now() - interval '24 hours'), 0)::bigint as rows24h
    from backfill_jobs`;
  const problems = await sql<any[]>`select h.symbol_id, s.code, s.name, h.resolution, h.status, h.last_error, h.next_check_at, h.first_ts, h.attempts
    from history_state h join symbols s on s.id = h.symbol_id where s.is_active and h.status in ('failed', 'unsupported')
    order by (h.resolution = '1d') desc, h.status, s.sort, s.code limit 100`;
  const byRes: Record<string, any> = {};
  for (const base of BASES) byRes[base] = { ok: 0, partial: 0, queued: 0, pending: 0, failed: 0, unsupported: 0, rows: 0, oldest: null as string | null, target: targetFrom(base, b) };
  for (const r of states) {
    const x = byRes[r.resolution];
    if (!x) continue;
    x[r.status] = r.n;
    x.rows += Number(r.rows ?? 0);
    if (r.oldest && (!x.oldest || new Date(r.oldest) < new Date(x.oldest))) x.oldest = new Date(r.oldest).toISOString();
  }
  return {
    settings: b, symbols, covered5y, byRes,
    queue: { queued: queue.queued, running: queue.running, failed24h: queue.failed24h, done24h: queue.done24h, rows24h: Number(queue.rows24h) },
    problems: problems.map((p) => ({ ...p, first_ts: p.first_ts ? new Date(p.first_ts).toISOString() : null })),
  };
}
