import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { db } from '../../core/db';
import { publish } from '../../core/bus';
import { getSettings } from '../../core/settings';
import { effectiveDepth, historyOverview } from '../../core/history';
import { loadCustomHolidays } from '../../core/market-store';
import {
  MARKETS, MARKET_BY_ID, calendarWarnings, civilDayOf, holidaysBetween, intervals, localToUtc, marketFor, publicMarket, todaySchedule, weekSchedule,
} from '../../core/markets';
import { perm } from '../auth';
import { bad, notFound, parse, zId } from '../http';
import { audit } from '../audit';

const DAY = 86_400_000;
let counts: { at: number; map: Map<string, number> } | null = null;

/** Her piyasadaki aktif parite sayısı (60 sn önbellekli) */
async function marketCounts() {
  if (counts && Date.now() - counts.at < 60_000) return counts.map;
  const rows = await db()<any[]>`select s.market, s.exchange, s.asset_class, s.country, s.session, s.timezone, a.session as class_session, a.timezone as class_tz,
      array(select p.kind from symbol_sources ss join providers p on p.id = ss.provider_id where ss.symbol_id = s.id and ss.enabled) as kinds
    from symbols s join asset_classes a on a.id = s.asset_class where s.is_active`;
  const map = new Map<string, number>();
  for (const r of rows) {
    const m = marketFor({ ...r, own_session: r.session, session: r.class_session, timezone: r.timezone || r.class_tz });
    const id = m.kind === 'custom' ? 'CUSTOM' : m.id;
    map.set(id, (map.get(id) ?? 0) + 1);
  }
  counts = { at: Date.now(), map };
  return map;
}

/** Türkiye saatiyle bugünün (00:00–24:00) seans dilimleri: panelde 24 saatlik çubuk için */
function istanbulDay(m: (typeof MARKETS)[number], now = Date.now()) {
  const day = civilDayOf(now, 'Europe/Istanbul');
  const from = localToUtc(day, 0, 'Europe/Istanbul');
  const to = localToUtc(day + DAY, 0, 'Europe/Istanbul');
  const parts = m.always ? [{ kind: 'regular' as const, from, to }] : intervals(m, from, to).filter((i) => i.end > from && i.start < to).map((i) => ({ kind: i.kind, from: Math.max(i.start, from), to: Math.min(i.end, to) }));
  return { from, to, parts };
}

function summary(m: (typeof MARKETS)[number], n: Map<string, number>) {
  return {
    dayBar: istanbulDay(m),
    ...publicMarket(m), short: m.short, country: m.country, timezone: m.tz, type: m.kind, note: m.note ?? null,
    today: todaySchedule(m), symbols: n.get(m.id) ?? 0, holidayCoverage: m.holidayCoverage ?? 'none',
    upcoming: holidaysBetween(m, Date.now(), Date.now() + 45 * DAY).slice(0, 3),
  };
}

export default async function marketRoutes(app: FastifyInstance) {
  await loadCustomHolidays().catch(() => {});

  app.get('/api/markets', { preHandler: perm('symbols.view') }, async () => {
    const n = await marketCounts();
    return { time: Date.now(), items: MARKETS.map((m) => summary(m, n)), custom: n.get('CUSTOM') ?? 0, warnings: calendarWarnings() };
  });

  app.get('/api/markets/:id', { preHandler: perm('symbols.view') }, async (req) => {
    const { id } = parse(z.object({ id: z.string().max(20) }), req.params);
    const m = MARKET_BY_ID.get(id.toUpperCase());
    if (!m) throw notFound('Piyasa');
    const n = await marketCounts();
    const now = Date.now();
    const custom = await db()`select id, to_char(day, 'YYYY-MM-DD') as day, kind, close_time, name, created_at from market_holidays where market = ${m.id} order by day`;
    return {
      ...summary(m, n), week: weekSchedule(m), labels: { pre: m.labels?.pre?.toLowerCase() ?? null, post: m.labels?.post?.toLowerCase() ?? null },
      holidays: holidaysBetween(m, now - 30 * DAY, now + 400 * DAY), custom,
      warnings: calendarWarnings().filter((w) => w.market === m.id),
    };
  });

  const holidayBody = z.object({
    day: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Tarih YYYY-AA-GG biçiminde olmalı'),
    kind: z.enum(['closed', 'early', 'open']),
    close_time: z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/, 'Saat SS:DD biçiminde olmalı').nullable().optional(),
    name: z.string().trim().max(120).default(''),
  });

  app.post('/api/markets/:id/holidays', { preHandler: perm('symbols.edit') }, async (req) => {
    const { id } = parse(z.object({ id: z.string().max(20) }), req.params);
    const m = MARKET_BY_ID.get(id.toUpperCase());
    if (!m) throw notFound('Piyasa');
    if (m.always) throw bad('Bu piyasa 7/24 açıktır; özel gün eklenemez');
    const body = parse(holidayBody, req.body);
    const d = new Date(`${body.day}T00:00:00Z`);
    if (Number.isNaN(+d) || d.toISOString().slice(0, 10) !== body.day) throw bad('Geçersiz tarih', { day: 'Geçersiz tarih' });
    if (Math.abs(+d - Date.now()) > 3 * 365 * DAY) throw bad('Tarih en fazla 3 yıl ileri ya da geri olabilir', { day: 'Aralık dışı' });
    if (body.kind === 'early' && !body.close_time) throw bad('Erken kapanış için saat gerekli', { close_time: 'Zorunlu' });
    const [row] = await db()<any[]>`insert into market_holidays (market, day, kind, close_time, name, created_by)
      values (${m.id}, ${body.day}, ${body.kind}, ${body.kind === 'early' ? body.close_time ?? null : null}, ${body.name}, ${req.auth!.user.id})
      on conflict (market, day) do update set kind = excluded.kind, close_time = excluded.close_time, name = excluded.name returning id`;
    await audit(req, 'market.holiday', { type: 'market', id: m.id, name: m.name }, null, { day: body.day, kind: body.kind, close_time: body.close_time ?? null, name: body.name });
    await loadCustomHolidays();
    await publish({ t: 'markets.changed' });
    return { id: row.id };
  });

  app.delete('/api/markets/:id/holidays/:day', { preHandler: perm('symbols.edit') }, async (req) => {
    const p = parse(z.object({ id: z.string().max(20), day: z.string().regex(/^\d{4}-\d{2}-\d{2}$/) }), req.params);
    const m = MARKET_BY_ID.get(p.id.toUpperCase());
    if (!m) throw notFound('Piyasa');
    const r = await db()`delete from market_holidays where market = ${m.id} and day = ${p.day}`;
    if (!r.count) throw notFound('Özel gün');
    await audit(req, 'market.holiday.delete', { type: 'market', id: m.id, name: m.name }, null, { day: p.day });
    await loadCustomHolidays();
    await publish({ t: 'markets.changed' });
    return { ok: true };
  });

  // ---- Geçmiş veri arşivi ------------------------------------------------------------------------
  app.get('/api/history/overview', { preHandler: perm('symbols.view') }, async () => {
    const d = await getSettings('data');
    return historyOverview(effectiveDepth(d));
  });

  app.post('/api/history/check', { preHandler: perm('symbols.edit') }, async (req) => {
    const body = parse(z.object({ ids: z.array(zId).max(5000).optional() }), req.body ?? {});
    await publish({ t: 'history.check', ids: body.ids });
    await audit(req, 'history.check', { type: 'system', id: 'history', name: 'Geçmiş veriler' }, null, { count: body.ids?.length ?? 'tümü' });
    return { ok: true };
  });
}
