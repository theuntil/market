import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { statfs } from 'node:fs/promises';
import { db, hasTimescale } from '../../core/db';
import { K, redis } from '../../core/redis';
import { config } from '../../core/config';
import { percentile, ANON_PROJECT } from '../../core/usage';
import { localUsage } from '../../core/storage';
import { perm } from '../auth';
import { parse } from '../http';
import { getQuotes } from '../../core/quotes';
import { marketFor, publicMarket } from '../../core/markets';

export interface RangeSpec { interval: string; bucket: string; label: string }

export function rangeSpec(r: '1h' | '24h' | '7d' | '30d'): RangeSpec {
  return {
    '1h': { interval: '1 hour', bucket: '1 minute', label: 'Son 1 saat' },
    '24h': { interval: '24 hours', bucket: '15 minutes', label: 'Son 24 saat' },
    '7d': { interval: '7 days', bucket: '2 hours', label: 'Son 7 gün' },
    '30d': { interval: '30 days', bucket: '6 hours', label: 'Son 30 gün' },
  }[r];
}

const rangeQ = z.object({ range: z.enum(['1h', '24h', '7d', '30d']).default('24h'), project: z.string().uuid().optional() });

export async function usageSeries(r: RangeSpec, projectId?: string) {
  const sql = db();
  const pf = projectId ? sql`and project_id = ${projectId}` : sql``;
  const series = await sql<any[]>`
    select date_bin(${r.bucket}::interval, ts, timestamptz '2000-01-01') as t, sum(count)::int as requests,
      sum(count) filter (where status_class >= 4)::int as client_errors, sum(count) filter (where status_class = 5)::int as server_errors,
      sum(bytes)::bigint as bytes, sum(lat_sum) as lat_sum, int_array_sum(lat_hist) as hist
    from usage_minutely where ts > now() - ${r.interval}::interval ${pf} group by 1 order by 1`;
  const endpoints = await sql<any[]>`select endpoint, sum(count)::int as requests, sum(count) filter (where status_class >= 4)::int as errors, sum(lat_sum) as lat_sum, int_array_sum(lat_hist) as hist
    from usage_minutely where ts > now() - ${r.interval}::interval ${pf} group by 1 order by 2 desc limit 30`;
  const statuses = await sql<any[]>`select status_class, sum(count)::int as requests from usage_minutely where ts > now() - ${r.interval}::interval ${pf} group by 1 order by 1`;
  const totals = series.reduce((a, s) => ({ requests: a.requests + s.requests, errors: a.errors + (s.client_errors ?? 0), server: a.server + (s.server_errors ?? 0), bytes: a.bytes + Number(s.bytes ?? 0) }), { requests: 0, errors: 0, server: 0, bytes: 0 });
  const allHist = series.reduce((acc: number[], s) => { (s.hist ?? []).forEach((v: number, i: number) => { acc[i] = (acc[i] ?? 0) + v; }); return acc; }, []);
  return {
    range: r.label,
    totals: { ...totals, p50: percentile(allHist, 0.5), p95: percentile(allHist, 0.95), p99: percentile(allHist, 0.99) },
    series: series.map((s) => ({ t: s.t, requests: s.requests, errors: s.client_errors ?? 0, serverErrors: s.server_errors ?? 0, avg: s.requests ? Math.round(s.lat_sum / s.requests) : null, p95: percentile(s.hist ?? [], 0.95) })),
    endpoints: endpoints.map((e) => ({ endpoint: e.endpoint, requests: e.requests, errors: e.errors ?? 0, avg: e.requests ? Math.round(e.lat_sum / e.requests) : null, p95: percentile(e.hist ?? [], 0.95) })),
    statuses: statuses.map((s) => ({ status: `${s.status_class}xx`, requests: s.requests })),
  };
}

export default async function statsRoutes(app: FastifyInstance) {
  app.get('/api/stats/overview', { preHandler: perm('dashboard.view') }, async () => {
    const sql = db();
    const [req24] = await sql<any[]>`select coalesce(sum(count),0)::bigint as total, coalesce(sum(count) filter (where status_class = 5),0)::bigint as errors, int_array_sum(lat_hist) as hist from usage_minutely where ts > now() - interval '24 hours'`;
    const [req1] = await sql<any[]>`select coalesce(sum(count),0)::bigint as total from usage_minutely where ts > now() - interval '1 hour'`;
    const reqSeries = await sql`select date_bin('1 hour', ts, timestamptz '2000-01-01') as t, sum(count)::int as v from usage_minutely where ts > now() - interval '24 hours' group by 1 order by 1`;
    const tickSeries = await sql`select date_bin('1 hour', ts, timestamptz '2000-01-01') as t, sum(value)::bigint as v from metrics_minutely where name = 'ticks' and ts > now() - interval '24 hours' group by 1 order by 1`;
    const [counts] = await sql<any[]>`select (select count(*)::int from symbols) as symbols, (select count(*)::int from symbols where is_active) as active_symbols,
      (select count(*)::int from providers) as providers, (select count(*)::int from providers where enabled) as enabled_providers,
      (select count(*)::int from projects where status = 'active') as projects, (select count(*)::int from api_keys where status = 'active') as keys,
      (select count(*)::int from ip_blocks where lifted_at is null) as blocks, (select count(*)::int from incidents where resolved_at is null) as incidents,
      (select count(*)::int from news_items where published_at > now() - interval '24 hours') as news24`;
    const sstat = await redis().hgetall(K.symbolStatus);
    const statusCounts: Record<string, number> = { live: 0, stale: 0, closed: 0, waiting: 0, inactive: 0 };
    for (const v of Object.values(sstat)) { try { const s = JSON.parse(v).status; statusCounts[s] = (statusCounts[s] ?? 0) + 1; } catch { /* yok say */ } }
    const pstat = Object.values(await redis().hgetall(K.providerStatus)).map((v) => JSON.parse(v));
    const live = await redis().get(K.liveStats);
    const gwKeys = await scanKeys('mc:hb:gateway:*');
    const gws = gwKeys.length ? (await redis().mget(...gwKeys)).filter(Boolean).map((v) => JSON.parse(v!)) : [];
    const incidents = await sql`select id, type, severity, title, started_at from incidents where resolved_at is null order by started_at desc limit 10`;
    const events = await sql`select ts, level, category, message from event_logs where level <> 'info' order by ts desc limit 8`;
    const topSymbols = await sql`select s.id, s.code, s.name, s.logo_light, s.logo_dark, s.color, s.price_precision, s.asset_class,
        s.market, s.exchange, s.country, s.session, s.timezone, a.session as class_session, a.timezone as class_tz,
        array(select p.kind from symbol_sources ss join providers p on p.id = ss.provider_id where ss.symbol_id = s.id and ss.enabled) as kinds
      from symbols s join asset_classes a on a.id = s.asset_class where s.is_active order by s.sort, s.id limit 12`;
    const quotes = await getQuotes(topSymbols.map((s: any) => ({ id: s.id, code: s.code })));
    // Son 25 saatlik kapanış (piyasa kapalıysa son işlem saatleri), küçük grafikler için
    const sparks = topSymbols.length ? await sql<{ symbol_id: number; c: number[] }[]>`select x.id as symbol_id,
        array(select c from (select ts, c from candles_1h where symbol_id = x.id order by ts desc limit 25) y order by ts) as c
      from unnest(${topSymbols.map((x: any) => x.id)}::int[]) as x(id)` : [];
    const sparkBy = new Map(sparks.map((r) => [r.symbol_id, r.c.map(Number)]));
    const movers = await topMovers();
    return {
      requests: { last24h: Number(req24.total), last1h: Number(req1.total), errors24h: Number(req24.errors), p95: percentile(req24.hist ?? [], 0.95), series: reqSeries },
      ingest: { ticksPerSec: live ? JSON.parse(live).ticksPerSec : 0, series: tickSeries, engine: live ? JSON.parse(live) : null },
      ws: { connections: gws.reduce((a, g) => a + (g.wsConnections ?? 0), 0), gateways: gws.length },
      symbols: { total: counts.symbols, active: counts.active_symbols, ...statusCounts },
      providers: { total: counts.providers, enabled: counts.enabled_providers, healthy: pstat.filter((p) => p.state === 'running' && p.health >= 50).length, error: pstat.filter((p) => p.state === 'error').length },
      projects: counts.projects, keys: counts.keys, blocks: counts.blocks, incidentsOpen: counts.incidents, news24: counts.news24,
      incidents, events,
      watch: topSymbols.map(({ market, exchange, country, session, timezone, class_session, class_tz, kinds, ...s }: any, i: number) => {
        const mk = marketFor({ market, exchange, country, asset_class: s.asset_class, kinds, own_session: session, session: class_session, timezone: timezone || class_tz });
        return { ...s, quote: quotes[i], spark: sparkBy.get(s.id) ?? [], market: { ...publicMarket(mk), type: mk.kind } };
      }),
      movers,
    };
  });

  app.get('/api/stats/requests', { preHandler: perm('stats.view') }, async (req) => {
    const q = parse(rangeQ, req.query);
    const r = rangeSpec(q.range);
    const data = await usageSeries(r, q.project);
    const byProject = await db()<any[]>`select u.project_id, coalesce(p.name, 'Anahtarsız / geçersiz') as name, p.color, p.logo_light, sum(u.count)::int as requests,
      sum(u.count) filter (where u.status_class >= 4)::int as errors from usage_minutely u left join projects p on p.id = u.project_id
      where u.ts > now() - ${r.interval}::interval group by 1, 2, 3, 4 order by requests desc limit 20`;
    return { ...data, projects: byProject.map((p) => ({ ...p, anonymous: p.project_id === ANON_PROJECT })) };
  });

  app.get('/api/stats/ingest', { preHandler: perm('stats.view') }, async (req) => {
    const q = parse(rangeQ, req.query);
    const r = rangeSpec(q.range);
    const sql = db();
    const series = await sql<any[]>`select date_bin(${r.bucket}::interval, ts, timestamptz '2000-01-01') as t, name, sum(value) as v
      from metrics_minutely where name in ('ticks', 'published', 'failovers', 'rejected') and ts > now() - ${r.interval}::interval group by 1, 2 order by 1`;
    const byProvider = await sql<any[]>`select m.labels, p.name, p.id, sum(m.value) filter (where m.name = 'provider.ticks') as ticks, sum(m.value) filter (where m.name = 'provider.errors') as errors,
      avg(m.value) filter (where m.name = 'provider.latency' and m.value > 0) as latency, avg(m.value) filter (where m.name = 'provider.health') as health
      from metrics_minutely m left join providers p on ('p=' || p.id) = m.labels where m.name like 'provider.%' and m.ts > now() - ${r.interval}::interval group by 1, 2, 3 order by ticks desc nulls last`;
    const providerSeries = await sql<any[]>`select date_bin(${r.bucket}::interval, ts, timestamptz '2000-01-01') as t, labels, sum(value) as v
      from metrics_minutely where name = 'provider.ticks' and ts > now() - ${r.interval}::interval group by 1, 2 order by 1`;
    const pivot = new Map<string, any>();
    for (const s of series) { const k = new Date(s.t).toISOString(); if (!pivot.has(k)) pivot.set(k, { t: s.t }); pivot.get(k)[s.name] = Number(s.v); }
    const pp = new Map<string, any>();
    for (const s of providerSeries) { const k = new Date(s.t).toISOString(); if (!pp.has(k)) pp.set(k, { t: s.t }); pp.get(k)[s.labels.replace('p=', 'p')] = Number(s.v); }
    return {
      range: r.label,
      series: [...pivot.values()],
      providers: byProvider.filter((p) => p.id).map((p) => ({ id: p.id, name: p.name, ticks: Number(p.ticks ?? 0), errors: Number(p.errors ?? 0), latency: p.latency ? Math.round(p.latency) : null, health: p.health ? Math.round(p.health) : null })),
      providerSeries: [...pp.values()],
    };
  });

  app.get('/api/stats/storage', { preHandler: perm('stats.view') }, async () => {
    const sql = db();
    const [dbSize] = await sql<any[]>`select pg_database_size(current_database())::bigint as size, version() as version`;
    let tables: any[];
    if (hasTimescale()) {
      tables = await sql`select h.hypertable_name as name, hypertable_size(format('%I.%I', h.hypertable_schema, h.hypertable_name)::regclass)::bigint as size from timescaledb_information.hypertables h order by 2 desc`;
      const plain = await sql`select relname as name, pg_total_relation_size(c.oid)::bigint as size from pg_class c join pg_namespace n on n.oid = c.relnamespace where n.nspname = 'public' and c.relkind = 'r' and relname not in (select hypertable_name from timescaledb_information.hypertables) order by 2 desc limit 15`;
      tables = [...tables, ...plain];
    } else {
      tables = await sql`select relname as name, pg_total_relation_size(c.oid)::bigint as size from pg_class c join pg_namespace n on n.oid = c.relnamespace where n.nspname = 'public' and c.relkind = 'r' order by 2 desc limit 20`;
    }
    const counts = await sql<any[]>`select 'candles_1m' as t, count(*)::bigint as n from (select 1 from candles_1m limit 50000000) x union all select 'candles_1h', count(*) from candles_1h union all select 'candles_1d', count(*) from candles_1d`;
    const info = await redis().info('memory');
    const mem = /used_memory:(\d+)/.exec(info)?.[1];
    const peak = /used_memory_peak:(\d+)/.exec(info)?.[1];
    let disk: any = null;
    try { const st = await statfs(config().DATA_DIR); disk = { total: st.blocks * st.bsize, free: st.bavail * st.bsize }; } catch { /* yok */ }
    const local = await localUsage();
    return {
      database: { size: Number(dbSize.size), version: String(dbSize.version).split(' ').slice(0, 2).join(' '), timescale: hasTimescale(), tables: tables.map((t) => ({ name: t.name, size: Number(t.size) })) },
      candles: Object.fromEntries(counts.map((c) => [c.t, Number(c.n)])),
      redis: { used: Number(mem ?? 0), peak: Number(peak ?? 0) },
      disk, local,
    };
  });
}

export async function scanKeys(pattern: string): Promise<string[]> {
  const out: string[] = [];
  let cursor = '0';
  do {
    const [next, keys] = await redis().scan(cursor, 'MATCH', pattern, 'COUNT', 200);
    cursor = next;
    out.push(...keys);
  } while (cursor !== '0' && out.length < 5000);
  return out;
}

let moversCache: { at: number; data: { up: any[]; down: any[] } } | null = null;

/** Günün en çok yükselen ve düşen pariteleri (canlı fiyatı olanlar arasından; 10 sn önbellekli). */
async function topMovers() {
  if (moversCache && Date.now() - moversCache.at < 10_000) return moversCache.data;
  const rows = await db()<any[]>`select id, code, name, logo_light, logo_dark, color, price_precision from symbols where is_active order by sort, id limit 3000`;
  const quotes = rows.length ? await redis().mget(...rows.map((r) => K.quote(r.code))) : [];
  const now = Date.now();
  const list: any[] = [];
  rows.forEach((r, i) => {
    const v = quotes[i];
    if (!v) return;
    try {
      const q = JSON.parse(v);
      if (q.chp == null || !Number.isFinite(q.chp) || now - q.t > 96 * 3600_000) return; // hafta sonu ve kısa tatillerde son seansın değişimi
      list.push({ ...r, quote: { p: q.p, chp: q.chp, t: q.t } });
    } catch { /* yok say */ }
  });
  list.sort((a, b) => b.quote.chp - a.quote.chp);
  const data = { up: list.filter((x) => x.quote.chp > 0).slice(0, 5), down: list.filter((x) => x.quote.chp < 0).slice(-5).reverse() };
  moversCache = { at: now, data };
  return data;
}
