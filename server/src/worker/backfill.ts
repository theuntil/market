import { db } from '../core/db';
import { logEvent } from '../core/events';
import { getTemplate } from '../core/providers/registry';
import { ProviderHttp } from '../core/providers/http';
import type { Bar, ProviderAdapter } from '../core/providers/types';
import { applyTransform, loadAssetClasses, loadProviders, orderCandidates, type ProviderRow, type SourceRow, type SymbolRow } from '../core/catalog';
import { normalizeBarTime, upsertBarsOverwrite } from '../core/candles';
import { compileFormula } from '../core/formula';
import type { BaseRes } from '../core/time';
import type { Engine } from './engine';
import { OLD_TOLERANCE, coverageOf, saveState } from '../core/history';
import { backoffMs } from './history-keeper';
import { publish } from '../core/bus';
import { logger } from '../core/logger';

class NoSourceError extends Error {}

/** Sağlayıcı bu çözünürlükte geçmiş verebilir mi? Özel (tarifli) sağlayıcıda tarifteki aralıklara bakılır. */
function supportsBase(p: ProviderRow, base: BaseRes) {
  if (!getTemplate(p.kind)?.capabilities.candles.includes(base)) return false;
  if (p.kind === 'generic') return !!(p.config as any)?.spec?.bars?.intervals?.[base];
  return true;
}

/** İş bitince geçmiş durumunu günceller; kaynakların veremediği eski tarihleri işaretler, fiyatı olmayan pariteye son kapanışı koyar. */
async function afterBackfill(job: any, symbolId: number, base: BaseRes, r: { rows: number; failed: boolean; error?: string; unsupported?: boolean }, engine: Engine | null) {
  try {
    const cov = await coverageOf(symbolId, base);
    const jobFrom = new Date(job.from_ts).getTime();
    const triedOlder = ['auto', 'keeper', 'manual'].includes(job.reason) && cov.first != null && jobFrom < cov.first - OLD_TOLERANCE[base];
    const floor = !r.failed && !r.unsupported && triedOlder ? cov.first : undefined;
    const [st] = await db()<{ attempts: number }[]>`select attempts from history_state where symbol_id = ${symbolId} and resolution = ${base}`;
    const attempts = Math.max(1, st?.attempts ?? 1);
    if (r.unsupported) await saveState(symbolId, base, { cov, status: 'unsupported', error: r.error ?? null, nextCheckMs: 24 * 3_600_000 });
    else if (r.failed) await saveState(symbolId, base, { cov, status: 'failed', error: r.error ?? null, nextCheckMs: backoffMs(attempts) });
    else if (r.rows === 0) await saveState(symbolId, base, { cov, status: cov.first ? 'pending' : 'failed', error: cov.first ? null : 'Kaynaklar bu aralık için veri vermedi', nextCheckMs: backoffMs(attempts), floor });
    else await saveState(symbolId, base, { cov, status: 'pending', attempts: 'reset', error: null, nextCheckMs: 30_000, floor });
    if (r.rows > 0) {
      if (engine) await engine.seedQuote(symbolId).catch(() => {});
      else await publish({ t: 'engine.command', cmd: 'seedQuote', args: { id: symbolId } }).catch(() => {});
    }
  } catch (e) {
    logger.warn({ err: (e as Error).message, symbolId, base }, 'Geçmiş durumu güncellenemedi');
  }
}

const SEGMENT: Record<BaseRes, number> = { '1m': 2 * 86400_000, '1h': 120 * 86400_000, '1d': 3650 * 86400_000 };
const tempAdapters = new Map<number, { adapter: ProviderAdapter; at: number }>();

function adapterFor(p: ProviderRow, engine: Engine | null): ProviderAdapter | null {
  const rt = engine?.runtimes.get(p.id);
  if (rt) return rt.adapter;
  const cached = tempAdapters.get(p.id);
  if (cached && Date.now() - cached.at < 10 * 60_000) return cached.adapter;
  const t = getTemplate(p.kind);
  if (!t) return null;
  const adapter = t.create({
    providerId: p.id, slug: p.slug, config: p.config, credentials: p.credentials,
    http: new ProviderHttp({ ...t.defaults.rate, ...(p.config.rate ?? {}) }),
    log: (level, message) => logEvent({ level, category: 'backfill', providerId: p.id, message: `${p.name}: ${message}` }),
    emit: () => {}, status: () => {},
  });
  tempAdapters.set(p.id, { adapter, at: Date.now() });
  return adapter;
}

/**
 * Geçmiş doldurma işi. Aralığı parçalara böler; her parça için öncelik sırasındaki sağlayıcıları
 * dener (ilki başarısızsa sonrakine geçer). İlerleme panelde canlı görünür, iş iptal edilebilir.
 */
export async function runBackfill(jobId: string, engine: Engine | null) {
  const sql = db();
  const [job] = await sql<any[]>`select * from backfill_jobs where id = ${jobId}`;
  if (!job || job.status === 'cancelled' || job.status === 'done') return;
  const [symbol] = await sql<(SymbolRow & { asset_class: string })[]>`select * from symbols where id = ${job.symbol_id}`;
  if (!symbol) { await sql`update backfill_jobs set status = 'failed', error = 'Sembol bulunamadı', finished_at = now() where id = ${jobId}`; return; }
  const base = job.resolution as BaseRes;
  const classes = await loadAssetClasses();
  const cls = classes.find((c) => c.id === symbol.asset_class);
  const tz = symbol.timezone || cls?.timezone || 'UTC';
  await sql`update backfill_jobs set status = 'running', started_at = now(), error = null where id = ${jobId}`;

  const from = new Date(job.from_ts).getTime();
  const to = new Date(job.to_ts).getTime();
  let rows = 0;
  let lastError = '';
  let usedProvider: number | null = null;

  try {
    if (symbol.is_synthetic) {
      rows = await synthesize(symbol, base, from, to, tz);
    } else {
      const providers = await loadProviders();
      const pmap = new Map(providers.map((p) => [p.id, p]));
      const sources = await sql<SourceRow[]>`select * from symbol_sources where symbol_id = ${symbol.id}`;
      let candidates = orderCandidates(symbol, sources, pmap, cls).filter((s) => supportsBase(pmap.get(s.provider_id)!, base));
      if (job.provider_id) candidates = [...candidates.filter((c) => c.provider_id === job.provider_id), ...candidates.filter((c) => c.provider_id !== job.provider_id)];
      if (!candidates.length) throw new NoSourceError(`Bu çözünürlükte (${base}) geçmiş verebilen etkin kaynak yok`);
      const total = Math.max(1, to - from);
      for (let s = from; s <= to; s += SEGMENT[base]) {
        const e = Math.min(to, s + SEGMENT[base] - 1);
        const [cur] = await sql<{ status: string }[]>`select status from backfill_jobs where id = ${jobId}`;
        if (cur?.status === 'cancelled') { logEvent({ level: 'info', category: 'backfill', symbolId: symbol.id, message: `${symbol.code} ${base} geçmiş doldurma iptal edildi` }); return; }
        for (const c of candidates) {
          const p = pmap.get(c.provider_id)!;
          const tpl = getTemplate(p.kind)!;
          const maxDays = tpl.maxHistoryDays?.[base];
          if (maxDays && e < Date.now() - maxDays * 86400_000) continue;
          const adapter = adapterFor(p, engine);
          if (!adapter?.fetchBars) continue;
          try {
            const startAt = maxDays ? Math.max(s, Date.now() - maxDays * 86400_000) : s;
            const bars = await adapter.fetchBars(c.provider_symbol, base, startAt, e);
            if (!bars.length) continue;
            const norm: Bar[] = [];
            const seen = new Set<number>();
            for (const b of bars) {
              const t = normalizeBarTime(b.t, base, tz);
              if (seen.has(t) || t < from - 86400_000 || t > to + 86400_000) continue;
              seen.add(t);
              const tr = c.transform ?? {};
              let o = applyTransform(b.o, tr), h = applyTransform(b.h, tr), l = applyTransform(b.l, tr);
              const cl = applyTransform(b.c, tr);
              if (tr.invert) [h, l] = [l, h];
              if (![o, h, l, cl].every((x) => Number.isFinite(x) && x > 0)) continue;
              if (h < Math.max(o, cl)) h = Math.max(o, cl);
              if (l > Math.min(o, cl)) l = Math.min(o, cl);
              norm.push({ t, o, h, l, c: cl, v: b.v || 0 });
            }
            rows += await upsertBarsOverwrite(symbol.id, base, norm);
            usedProvider = c.provider_id;
            break;
          } catch (err) {
            lastError = `${p.name}: ${(err as Error).message}`;
            // Otomatik işlerde (koruyucu, mutabakat, onarım) ara hatalar günlüğü doldurmasın; iş tamamen başarısız olursa tek uyarı yazılır
            if (job.reason === 'manual' || job.reason === 'auto') logEvent({ level: 'warn', category: 'backfill', symbolId: symbol.id, providerId: p.id, message: `${symbol.code} ${base} geçmiş: ${lastError}` });
          }
        }
        const progress = Math.min(1, (e - from + 1) / total);
        await sql`update backfill_jobs set progress = ${progress}, rows = ${rows}, provider_id = ${usedProvider} where id = ${jobId}`;
      }
    }
    const failed = rows === 0 && !!lastError;
    await sql`update backfill_jobs set status = ${failed ? 'failed' : 'done'}, progress = 1, rows = ${rows}, error = ${failed ? lastError : null}, provider_id = ${usedProvider}, finished_at = now() where id = ${jobId}`;
    await afterBackfill(job, symbol.id, base, { rows, failed, error: lastError || undefined }, engine);
    if (failed || (job.reason !== 'reconcile' && (job.reason !== 'gap' || rows > 0))) {
      logEvent({ level: failed ? 'warn' : 'info', category: 'backfill', symbolId: symbol.id, providerId: usedProvider, message: `${symbol.code} ${base} geçmiş ${failed ? 'doldurulamadı' : `tamamlandı: ${rows} mum`}` });
    }
  } catch (err) {
    await sql`update backfill_jobs set status = 'failed', error = ${(err as Error).message}, finished_at = now() where id = ${jobId}`;
    await afterBackfill(job, symbol.id, base, { rows, failed: true, error: (err as Error).message, unsupported: err instanceof NoSourceError }, engine);
    logEvent({ level: 'warn', category: 'backfill', symbolId: symbol.id, message: `${symbol.code} ${base} geçmiş doldurma hatası: ${(err as Error).message}` });
  }
}

/** Sentetik paritenin geçmişini bağımlı paritelerin mumlarından hesaplar (yaklaşık OHLC). */
async function synthesize(symbol: SymbolRow, base: BaseRes, from: number, to: number, _tz: string) {
  const compiled = compileFormula(symbol.formula ?? '');
  const sql = db();
  const deps = await sql<{ id: number; code: string }[]>`select id, code from symbols where upper(code) = any(${compiled.deps}::text[])`;
  if (deps.length !== compiled.deps.length) throw new Error('Formüldeki bazı semboller bulunamadı');
  const table = base === '1m' ? 'candles_1m' : base === '1h' ? 'candles_1h' : 'candles_1d';
  const series = new Map<string, Map<number, { o: number; h: number; l: number; c: number }>>();
  for (const d of deps) {
    const rows = await sql<any[]>`select ts, o, h, l, c from ${sql(table)} where symbol_id = ${d.id} and ts >= ${new Date(from)} and ts <= ${new Date(to)}`;
    series.set(d.code.toUpperCase(), new Map(rows.map((r) => [new Date(r.ts).getTime(), r])));
  }
  const first = series.get(compiled.deps[0])!;
  const bars: Bar[] = [];
  for (const t of first.keys()) {
    const pick = (k: 'o' | 'h' | 'l' | 'c') => {
      const v: Record<string, number> = {};
      for (const [code, m] of series) { const r = m.get(t); if (!r) return NaN; v[code] = r[k]; }
      return compiled.evaluate(v);
    };
    const o = pick('o'), c = pick('c'), hh = pick('h'), ll = pick('l');
    if (![o, c, hh, ll].every((x) => Number.isFinite(x) && x > 0)) continue;
    bars.push({ t, o, c, h: Math.max(o, c, hh, ll), l: Math.min(o, c, hh, ll), v: 0 });
  }
  return upsertBarsOverwrite(symbol.id, base, bars);
}
