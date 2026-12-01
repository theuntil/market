import { db } from '../core/db';
import { enqueue } from '../core/queues';
import { logger } from '../core/logger';
import { logEvent } from '../core/events';
import { getSettings } from '../core/settings';
import { BASES, OLD_TOLERANCE, coverageOf, effectiveDepth, saveState, targetFrom } from '../core/history';
import { intervals, lastClose, marketFor, tradingMsBetween, type MarketDef } from '../core/markets';
import type { BaseRes } from '../core/time';

/**
 * Geçmiş koruyucu. Lider worker'da iki dakikada bir çalışır ve her aktif parite için:
 * - hedef derinliğe (varsayılan günlük 30 yıl, saatlik 2 yıl, dakikalık 7 gün) ulaşılmamışsa eski veriyi,
 * - kesinti nedeniyle son seanslar eksikse yakın geçmişi
 * kaynaklardan indirtir. Sağlayıcının veremediği eski tarihler bir kez denendikten sonra tekrar istenmez
 * (floor_ts). Hatalarda artan bekleme ile yeniden dener. Gün sonu mutabakatı açıksa kapanıştan sonra
 * son günlerin günlük mumlarını kaynaktan doğrular.
 */
const MIN = 60_000;
const HOUR = 60 * MIN;
const DAY = 24 * HOUR;
const RECHECK_OK: Record<BaseRes, number> = { '1d': 6 * HOUR, '1h': 2 * HOUR, '1m': 30 * MIN };
const BACKOFF = [15 * MIN, HOUR, 6 * HOUR, 24 * HOUR, 72 * HOUR];
const STEP: Record<BaseRes, number> = { '1m': MIN, '1h': HOUR, '1d': DAY };
/** Kuyrukta bundan fazla bekleyen iş varsa yeni iş eklenmez (sağlayıcı limitleri korunur) */
const MAX_PENDING_JOBS = 40;

export const backoffMs = (attempts: number) => BACKOFF[Math.min(BACKOFF.length - 1, Math.max(0, attempts - 1))];

function tradingDaysBetween(def: MarketDef, a: number, b: number) {
  if (b <= a) return 0;
  if (def.always) return Math.floor((b - a) / DAY);
  const days = new Set<string>();
  for (const i of intervals(def, Math.max(a, b - 60 * DAY), b)) if (i.kind === 'regular' && i.start >= a && i.end <= b) days.add(i.day);
  return days.size;
}

interface DueRow {
  symbol_id: number; resolution: BaseRes; status: string; attempts: number; floor_ts: Date | null; reconciled_at: Date | null;
  code: string; is_synthetic: boolean; formula: string | null; market: string | null; exchange: string; asset_class: string; country: string;
  session: string | null; timezone: string | null; class_session: string; class_tz: string; kinds: string[];
}

export function startHistoryKeeper(isLeader: () => boolean) {
  let running = false;
  let lastSweep = 0;
  const tick = async () => {
    if (!isLeader() || running) return;
    running = true;
    try {
      const n = await keeperTick();
      if (n.queued || n.reconciled) logger.info(n, 'Geçmiş koruyucu işleri kuyruğa ekledi');
      if (Date.now() - lastSweep > 6 * HOUR) { lastSweep = Date.now(); await sweepStuck(); }
    } catch (e) {
      logger.warn({ err: (e as Error).message }, 'Geçmiş koruyucu hatası');
    } finally { running = false; }
  };
  const t = setInterval(() => void tick(), 120_000);
  const first = setTimeout(() => void tick(), 40_000);
  return {
    stop: () => { clearInterval(t); clearTimeout(first); },
    /** Belirli pariteleri (ya da hepsini) hemen yeniden değerlendir */
    trigger: async (ids?: number[]) => {
      await db()`update history_state set next_check_at = now() where ${ids?.length ? db()`symbol_id = any(${ids}::int[])` : db()`status <> 'queued'`}`.catch(() => {});
      setTimeout(() => void tick(), 2000);
    },
    /** Kaynak eklendi/değişti: desteklenmiyor ya da hatalı durumdakileri yeniden dene */
    sourcesChanged: async (ids?: number[]) => {
      await db()`update history_state set next_check_at = now(), attempts = 0 where status in ('unsupported', 'failed') ${ids?.length ? db()`and symbol_id = any(${ids}::int[])` : db()``}`.catch(() => {});
    },
  };
}

export async function keeperTick(now = Date.now()) {
  const data = await getSettings('data');
  if (!data.backfill.keeper) return { queued: 0, reconciled: 0 };
  const d = { backfill: effectiveDepth(data) };
  const sql = db();
  const bases = BASES.filter((b) => targetFrom(b, d.backfill, now) != null);
  if (!bases.length) return { queued: 0, reconciled: 0 };
  await sql`insert into history_state (symbol_id, resolution) select s.id, r from symbols s cross join unnest(${bases}::text[]) as r where s.is_active on conflict do nothing`;
  const [{ n: pending }] = await sql<{ n: number }[]>`select count(*)::int as n from backfill_jobs where status in ('queued', 'running')`;
  let budget = Math.max(0, MAX_PENDING_JOBS - pending);
  const stats = { queued: 0, reconciled: 0 };
  if (!budget) return stats;

  const due = await sql<DueRow[]>`select h.symbol_id, h.resolution, h.status, h.attempts, h.floor_ts, h.reconciled_at,
      s.code, s.is_synthetic, s.formula, s.market, s.exchange, s.asset_class, s.country, s.session, s.timezone, a.session as class_session, a.timezone as class_tz,
      array(select p.kind from symbol_sources ss join providers p on p.id = ss.provider_id where ss.symbol_id = s.id and ss.enabled and p.enabled) as kinds
    from history_state h join symbols s on s.id = h.symbol_id join asset_classes a on a.id = s.asset_class
    where s.is_active and h.resolution = any(${bases}::text[]) and h.next_check_at <= ${new Date(now)}
    order by (h.status = 'pending') desc, s.is_synthetic, (h.resolution = '1d') desc, h.next_check_at
    limit ${Math.min(300, budget * 4)}`;

  for (const h of due) {
    if (budget <= 0) break;
    const base = h.resolution;
    const [active] = await sql`select 1 from backfill_jobs where symbol_id = ${h.symbol_id} and resolution = ${base} and status in ('queued', 'running') limit 1`;
    if (active) { await saveState(h.symbol_id, base, { status: 'queued', nextCheckMs: 10 * MIN }); continue; }
    if (!h.is_synthetic && !h.kinds.length) {
      await saveState(h.symbol_id, base, { status: 'unsupported', error: 'Paritenin etkin bir kaynağı yok', nextCheckMs: 6 * HOUR });
      continue;
    }
    if (h.is_synthetic && !(await depsReady(h, base))) { await saveState(h.symbol_id, base, { nextCheckMs: 30 * MIN }); continue; }
    const cov = await coverageOf(h.symbol_id, base);
    const target = targetFrom(base, d.backfill, now)!;
    const mkt = marketFor({ ...h, own_session: h.session, session: h.class_session, timezone: h.timezone || h.class_tz });
    const floor = h.floor_ts ? new Date(h.floor_ts).getTime() : null;
    const tol = OLD_TOLERANCE[base];
    const reachedFloor = floor != null && cov.first != null && cov.first <= floor + tol;
    const needOld = cov.first == null || (cov.first > target + tol && !reachedFloor);
    let needNew = false;
    if (cov.last != null && !h.is_synthetic) {
      if (base === '1d') needNew = tradingDaysBetween(mkt, cov.last + DAY, now) >= 2;
      else needNew = tradingMsBetween(mkt, cov.last + STEP[base], now - (base === '1m' ? 10 * MIN : 2 * HOUR)) > (base === '1m' ? 30 * MIN : 3 * HOUR);
    }
    if (!needOld && !needNew) {
      const status = cov.first != null && cov.first > target + tol ? 'partial' : 'ok';
      await saveState(h.symbol_id, base, { cov, status, attempts: 'reset', error: null, nextCheckMs: RECHECK_OK[base] });
      // Gün sonu mutabakatı (yalnızca günlük, sentetik olmayan)
      if (base === '1d' && d.backfill.reconcile && !h.is_synthetic && budget > 0 && reconcileDue(mkt, h.reconciled_at, now)) {
        await queueJob(h.symbol_id, base, now - 7 * DAY, now, 'reconcile', 20, stats.queued * 1500);
        await saveState(h.symbol_id, base, { reconciled: true });
        stats.reconciled++;
        budget--;
      }
      continue;
    }
    // Aynı aralık ard arda boş dönüyorsa artan bekleme
    if (h.attempts >= BACKOFF.length + 2) {
      await saveState(h.symbol_id, base, { cov, status: cov.first ? 'partial' : 'failed', error: 'Kaynaklar bu aralık için veri vermedi', nextCheckMs: 7 * DAY });
      continue;
    }
    let from: number, to: number;
    if (needOld && needNew) { from = target; to = now; }
    else if (needOld) { from = floor != null && cov.first == null ? Math.max(target, floor) : target; to = cov.first != null ? cov.first + DAY : now; }
    else { from = cov.last! - STEP[base]; to = now; }
    await queueJob(h.symbol_id, base, from, to, 'keeper', base === '1d' ? 8 : base === '1h' ? 9 : 10, stats.queued * 1500);
    await saveState(h.symbol_id, base, { cov, status: 'queued', attempts: 'inc', jobAt: true, nextCheckMs: 15 * MIN });
    stats.queued++;
    budget--;
  }
  return stats;
}

/** Kapanıştan 45 dk sonra, gün içinde bir kez (kripto: UTC 00:30 sonrası) */
function reconcileDue(mkt: MarketDef, reconciledAt: Date | null, now: number) {
  const close = mkt.always ? Math.floor(now / DAY) * DAY : lastClose(mkt, now);
  if (close == null || now < close + 45 * MIN) return false;
  return !reconciledAt || new Date(reconciledAt).getTime() < close;
}

async function depsReady(h: DueRow, base: BaseRes) {
  const codes = String(h.formula ?? '').toUpperCase().match(/[A-Z][A-Z0-9_.]{1,39}/g) ?? [];
  if (!codes.length) return true;
  const rows = await db()<{ status: string }[]>`select hs.status from history_state hs join symbols s on s.id = hs.symbol_id
    where upper(s.code) = any(${codes}::text[]) and hs.resolution = ${base}`;
  return rows.length > 0 && rows.every((r) => ['ok', 'partial', 'unsupported', 'failed'].includes(r.status));
}

async function queueJob(symbolId: number, base: BaseRes, from: number, to: number, reason: string, priority: number, delay: number) {
  const [job] = await db()<{ id: string }[]>`insert into backfill_jobs (symbol_id, resolution, from_ts, to_ts, reason) values (${symbolId}, ${base}, ${new Date(from)}, ${new Date(to)}, ${reason}) returning id`;
  await enqueue('backfill', reason, { jobId: job.id }, { priority, delay, attempts: 2, backoff: { type: 'exponential', delay: 60_000 } });
}

/** Uzun süre "queued" kalan durum satırlarını (iş kaybolduysa) yeniden değerlendirmeye açar. */
async function sweepStuck() {
  const sql = db();
  await sql`update backfill_jobs set status = 'failed', error = 'Zaman aşımı (iş tamamlanmadı)', finished_at = now()
    where status in ('queued', 'running') and created_at < now() - interval '12 hours'`;
  const r = await sql`update history_state set status = 'pending', next_check_at = now() where status = 'queued' and updated_at < now() - interval '2 hours'
    and not exists (select 1 from backfill_jobs b where b.symbol_id = history_state.symbol_id and b.resolution = history_state.resolution and b.status in ('queued', 'running'))`;
  if (r.count) logEvent({ level: 'info', category: 'backfill', message: `Geçmiş koruyucu: ${r.count} bekleyen kayıt yeniden değerlendirmeye alındı` });
}
