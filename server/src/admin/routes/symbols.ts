import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { db } from '../../core/db';
import { K, redis } from '../../core/redis';
import { publish } from '../../core/bus';
import { enqueue } from '../../core/queues';
import { compileFormula } from '../../core/formula';
import { getTemplate } from '../../core/providers/registry';
import { coverage, normalizeRange, queryCandles, rangeCandles } from '../../core/candles';
import { getQuotes } from '../../core/quotes';
import { MARKET_BY_ID, marketFor, publicMarket, todaySchedule } from '../../core/markets';
import { autoKeywords } from '../../core/keywords';
import { newsEvents, snapToBars } from '../../core/news-timeline';
import { isValidSession, parseResolution } from '../../core/time';
import { orderCandidates, loadProviders, type SourceRow } from '../../core/catalog';
import { autoAttachSymbol, sourceCandidates } from '../../core/universe';
import { perm } from '../auth';
import { bad, conflict, notFound, parse, zId, zUrlOrEmpty, zUuid } from '../http';
import { audit, diff } from '../audit';
import { queueDefaultBackfill } from '../starter';

const CODE = /^[A-Z0-9][A-Z0-9._:!\-/]{0,39}$/;

const symbolBody = z.object({
  code: z.string().trim().toUpperCase().regex(CODE, 'Büyük harf, rakam ve . _ : ! - / kullanın (en fazla 40)'),
  name: z.string().trim().min(1).max(120),
  short_name: z.string().trim().max(40),
  description: z.string().max(4000),
  asset_class: z.string().max(30),
  exchange: z.string().trim().toUpperCase().max(40),
  country: z.string().trim().max(60),
  base_asset: z.string().trim().toUpperCase().max(20),
  quote_asset: z.string().trim().toUpperCase().max(20),
  currency: z.string().trim().toUpperCase().max(10),
  price_precision: z.number().int().min(0).max(12),
  volume_precision: z.number().int().min(0).max(12),
  min_tick: z.number().positive().nullable(),
  timezone: z.string().max(60).nullable(),
  session: z.string().max(200).nullable().refine((v) => !v || isValidSession(v), 'Seans biçimi hatalı (ör. 12345@10:00-18:10 veya 24x7)'),
  stale_after_seconds: z.number().int().min(5).max(86400 * 60).nullable(),
  logo_light: zUrlOrEmpty,
  logo_dark: zUrlOrEmpty,
  color: z.string().regex(/^#[0-9a-fA-F]{6}$/).nullable(),
  tags: z.array(z.string().trim().max(40)).max(30),
  keywords: z.array(z.string().trim().max(80)).max(50),
  news_auto: z.boolean(),
  market: z.string().max(20).nullable().refine((v) => !v || MARKET_BY_ID.has(v), 'Geçersiz piyasa'),
  is_active: z.boolean(),
  is_synthetic: z.boolean(),
  formula: z.string().max(500).nullable(),
  sort: z.number().int(),
  metadata: z.record(z.string(), z.any()),
}).partial();

const sourceBody = z.object({
  providerId: z.number().int().positive(),
  providerSymbol: z.string().trim().min(1).max(120),
  enabled: z.boolean().default(true),
  transform: z.object({ invert: z.boolean().optional(), multiply: z.number().positive().optional(), divide: z.number().positive().optional() }).default({}),
});

async function liveInfo(ids: number[], codes: string[]) {
  if (!ids.length) return { status: [] as any[], quotes: [] as any[] };
  const [status, quotes] = await Promise.all([
    redis().hmget(K.symbolStatus, ...ids.map(String)),
    getQuotes(ids.map((id, i) => ({ id, code: codes[i] }))),
  ]);
  return { status: status.map((s) => (s ? JSON.parse(s) : null)), quotes };
}

async function validateFormula(formula: string, selfCode?: string) {
  let compiled;
  try { compiled = compileFormula(formula); } catch (e) { throw bad(`Formül hatası: ${(e as Error).message}`, { formula: (e as Error).message }); }
  if (selfCode && compiled.deps.includes(selfCode.toUpperCase())) throw bad('Formül kendisine başvuramaz', { formula: 'Döngüsel başvuru' });
  const rows = await db()<{ code: string; is_synthetic: boolean; formula: string | null }[]>`select code, is_synthetic, formula from symbols where upper(code) = any(${compiled.deps}::text[])`;
  const found = new Set(rows.map((r) => r.code.toUpperCase()));
  const missing = compiled.deps.filter((d) => !found.has(d));
  if (missing.length) throw bad(`Formülde bilinmeyen parite: ${missing.join(', ')}`, { formula: `Bilinmeyen: ${missing.join(', ')}` });
  // derin döngü kontrolü
  if (selfCode) {
    const seen = new Set<string>();
    const stack = rows.filter((r) => r.is_synthetic && r.formula).map((r) => r.formula!);
    while (stack.length) {
      const f = stack.pop()!;
      let deps: string[] = [];
      try { deps = compileFormula(f).deps; } catch { continue; }
      if (deps.includes(selfCode.toUpperCase())) throw bad('Formül dolaylı olarak kendisine başvuruyor', { formula: 'Döngüsel başvuru' });
      const more = await db()<{ code: string; formula: string | null }[]>`select code, formula from symbols where is_synthetic and upper(code) = any(${deps}::text[])`;
      for (const m of more) if (!seen.has(m.code) && m.formula) { seen.add(m.code); stack.push(m.formula); }
    }
  }
  const quotes = await redis().mget(...compiled.deps.map((d) => K.quote(d)));
  const vals: Record<string, number> = {};
  compiled.deps.forEach((d, i) => { const q = quotes[i] ? JSON.parse(quotes[i]!) : null; if (q?.p) vals[d] = q.p; });
  const value = compiled.evaluate(vals);
  return { deps: compiled.deps, value: Number.isFinite(value) ? value : null };
}

export default async function symbolRoutes(app: FastifyInstance) {
  app.get('/api/asset-classes', { preHandler: perm('symbols.view') }, async () => {
    return db()`select a.*, (select count(*)::int from symbols s where s.asset_class = a.id) as symbols from asset_classes a order by a.sort`;
  });

  app.patch('/api/asset-classes/:id', { preHandler: perm('symbols.edit') }, async (req) => {
    const { id } = parse(z.object({ id: z.string().max(30) }), req.params);
    const body = parse(z.object({
      name: z.string().trim().min(1).max(60).optional(),
      stale_after_seconds: z.number().int().min(5).max(86400 * 60).optional(),
      session: z.string().max(200).refine((v) => isValidSession(v), 'Seans biçimi hatalı').optional(),
      timezone: z.string().max(60).optional(),
      provider_order: z.array(z.number().int()).max(200).optional(),
    }), req.body);
    if (body.timezone) { try { new Intl.DateTimeFormat('en', { timeZone: body.timezone }); } catch { throw bad('Geçersiz saat dilimi', { timezone: 'Geçersiz saat dilimi' }); } }
    const [before] = await db()<any[]>`select * from asset_classes where id = ${id}`;
    if (!before) throw notFound('Varlık sınıfı');
    const [after] = await db()<any[]>`update asset_classes set name = coalesce(${body.name ?? null}, name), stale_after_seconds = coalesce(${body.stale_after_seconds ?? null}, stale_after_seconds),
      session = coalesce(${body.session ?? null}, session), timezone = coalesce(${body.timezone ?? null}, timezone), provider_order = coalesce(${body.provider_order ?? null}, provider_order) where id = ${id} returning *`;
    await audit(req, 'asset_class.update', { type: 'asset_class', id, name: after.name }, diff(before, after));
    await publish({ t: 'symbols.changed' });
    return { ok: true };
  });

  app.get('/api/symbols', { preHandler: perm('symbols.view') }, async (req) => {
    const q = parse(z.object({
      q: z.string().max(60).optional(), class: z.string().max(30).optional(), status: z.enum(['live', 'stale', 'closed', 'waiting', 'inactive']).optional(),
      provider: z.coerce.number().int().optional(), tag: z.string().max(40).optional(), synthetic: z.enum(['1', '0']).optional(),
      limit: z.coerce.number().int().min(1).max(500).default(100), offset: z.coerce.number().int().min(0).default(0),
      sort: z.enum(['sort', 'code', 'name', 'created', 'updated']).default('sort'),
    }), req.query);
    const sql = db();
    let statusIds: number[] | null = null;
    if (q.status) {
      const all = await redis().hgetall(K.symbolStatus);
      statusIds = Object.entries(all).filter(([, v]) => { try { return JSON.parse(v).status === q.status; } catch { return false; } }).map(([k]) => Number(k));
    }
    const term = q.q?.trim();
    const where = sql`where true
      ${term ? sql`and (s.code ilike ${'%' + term + '%'} or s.name ilike ${'%' + term + '%'} or s.short_name ilike ${'%' + term + '%'} or ${term.toUpperCase()} = any(s.tags))` : sql``}
      ${q.class ? sql`and s.asset_class = ${q.class}` : sql``}
      ${q.tag ? sql`and ${q.tag} = any(s.tags)` : sql``}
      ${q.synthetic ? sql`and s.is_synthetic = ${q.synthetic === '1'}` : sql``}
      ${q.provider ? sql`and exists (select 1 from symbol_sources ss where ss.symbol_id = s.id and ss.provider_id = ${q.provider})` : sql``}
      ${statusIds ? sql`and s.id = any(${statusIds}::int[])` : sql``}`;
    const order = { sort: sql`s.sort, s.code`, code: sql`s.code`, name: sql`s.name`, created: sql`s.created_at desc`, updated: sql`s.updated_at desc` }[q.sort];
    const rank = term ? sql`case when upper(s.code) = ${term.toUpperCase()} then 0 when s.code ilike ${term + '%'} then 1 else 2 end,` : sql``;
    const rows = await sql<any[]>`select s.id, s.code, s.name, s.short_name, s.asset_class, s.exchange, s.logo_light, s.logo_dark, s.color, s.is_active, s.is_synthetic, s.price_precision, s.tags, s.custom_priority,
      s.market, s.country, s.session, s.timezone, a.session as class_session, a.timezone as class_tz,
      array(select p.kind from symbol_sources ss2 join providers p on p.id = ss2.provider_id where ss2.symbol_id = s.id) as kinds,
      (select count(*)::int from symbol_sources ss where ss.symbol_id = s.id) as sources
      from symbols s join asset_classes a on a.id = s.asset_class ${where} order by ${rank} ${order} limit ${q.limit} offset ${q.offset}`;
    const [{ total }] = await sql<{ total: number }[]>`select count(*)::int as total from symbols s ${where}`;
    const live = await liveInfo(rows.map((r) => r.id), rows.map((r) => r.code));
    return {
      total,
      items: rows.map(({ kinds, class_session, class_tz, session, timezone, ...r }, i) => {
        const mk = marketFor({ ...r, kinds, own_session: session, session: class_session, timezone: timezone || class_tz });
        return { ...r, live: live.status[i], quote: live.quotes[i], marketId: mk.kind === 'custom' ? null : mk.id, marketStatus: publicMarket(mk).status };
      }),
    };
  });

  app.get('/api/symbols/tags', { preHandler: perm('symbols.view') }, async () => {
    return db()`select t as tag, count(*)::int as count from symbols, unnest(tags) t group by t order by count desc limit 200`;
  });

  app.get('/api/symbols/:id', { preHandler: perm('symbols.view') }, async (req) => {
    const { id } = parse(z.object({ id: zId }), req.params);
    const sql = db();
    const [s] = await sql<any[]>`select * from symbols where id = ${id}`;
    if (!s) throw notFound('Parite');
    const sources = await sql<any[]>`select ss.*, p.name as provider_name, p.kind as provider_kind, p.enabled as provider_enabled, p.priority as provider_priority, p.logo_light as provider_logo, p.mode as provider_mode
      from symbol_sources ss join providers p on p.id = ss.provider_id where ss.symbol_id = ${id}`;
    const providers = await loadProviders();
    const [cls] = await sql<any[]>`select * from asset_classes where id = ${s.asset_class}`;
    const ordered = orderCandidates(s, sources as SourceRow[], new Map(providers.map((p) => [p.id, p])), cls).map((x) => x.provider_id);
    const live = await liveInfo([id], [s.code]);
    const jobs = await sql`select id, resolution, from_ts, to_ts, status, progress, rows, error, reason, provider_id, created_at, finished_at from backfill_jobs where symbol_id = ${id} order by created_at desc limit 20`;
    const cov = await coverage(id);
    const history = await sql`select resolution, first_ts, last_ts, rows, floor_ts, status, attempts, next_check_at, last_job_at, last_error, reconciled_at from history_state where symbol_id = ${id}`;
    const kinds = sources.map((x) => x.provider_kind as string);
    const mk = marketFor({ ...s, kinds, own_session: s.session, session: cls?.session, timezone: s.timezone || cls?.timezone });
    const dependents = await sql`select id, code, name from symbols where is_synthetic and formula ~* ${`(^|[^A-Z0-9_.])${s.code.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}([^A-Z0-9_.]|$)`} limit 50`;
    return {
      ...s,
      sources: sources.map((x) => ({ ...x, order: ordered.indexOf(x.provider_id), template: getTemplate(x.provider_kind) ? { color: getTemplate(x.provider_kind)!.color, capabilities: getTemplate(x.provider_kind)!.capabilities } : null })).sort((a, b) => (a.order < 0 ? 999 : a.order) - (b.order < 0 ? 999 : b.order)),
      live: live.status[0], quote: live.quotes[0], jobs, coverage: cov, dependents, classInfo: cls, history,
      market: { ...publicMarket(mk), auto: !s.market, custom: mk.kind === 'custom', tz: mk.tz, today: todaySchedule(mk) },
      autoKeywords: autoKeywords(s),
    };
  });

  app.post('/api/symbols', { preHandler: perm('symbols.edit') }, async (req) => {
    const body = parse(symbolBody.required({ code: true, name: true, asset_class: true }).extend({
      sources: z.array(sourceBody).max(50).optional(), autoSources: z.boolean().optional(), backfill: z.boolean().optional(),
    }), req.body);
    const [cls] = await db()`select 1 from asset_classes where id = ${body.asset_class}`;
    if (!cls) throw bad('Geçersiz varlık sınıfı', { asset_class: 'Geçersiz' });
    const [ex] = await db()`select 1 from symbols where code = ${body.code}`;
    if (ex) throw conflict(`${body.code} kodlu parite zaten var`);
    if (body.is_synthetic) {
      if (!body.formula) throw bad('Sentetik parite için formül gerekli', { formula: 'Zorunlu' });
      await validateFormula(body.formula, body.code);
    }
    const sql = db();
    const [row] = await sql<any[]>`insert into symbols (code, name, short_name, description, asset_class, exchange, country, base_asset, quote_asset, currency, price_precision, volume_precision, min_tick,
      timezone, session, stale_after_seconds, logo_light, logo_dark, color, tags, keywords, is_active, is_synthetic, formula, sort, metadata, market, news_auto)
      values (${body.code}, ${body.name}, ${body.short_name ?? ''}, ${body.description ?? ''}, ${body.asset_class}, ${body.exchange ?? ''}, ${body.country ?? ''}, ${body.base_asset ?? ''},
        ${body.quote_asset ?? ''}, ${body.currency ?? ''}, ${body.price_precision ?? 2}, ${body.volume_precision ?? 2}, ${body.min_tick ?? null}, ${body.timezone ?? null}, ${body.session ?? null},
        ${body.stale_after_seconds ?? null}, ${body.logo_light || null}, ${body.logo_dark || null}, ${body.color ?? null}, ${body.tags ?? []}, ${body.keywords ?? []}, ${body.is_active ?? true},
        ${body.is_synthetic ?? false}, ${body.is_synthetic ? body.formula ?? null : null}, ${body.sort ?? 0}, ${sql.json(body.metadata ?? {})}, ${body.market || null}, ${body.news_auto ?? true}) returning id`;
    let added = 0;
    for (const s of body.sources ?? []) {
      const r = await sql`insert into symbol_sources (symbol_id, provider_id, provider_symbol, enabled, transform) values (${row.id}, ${s.providerId}, ${s.providerSymbol}, ${s.enabled}, ${sql.json(s.transform)}) on conflict do nothing`;
      added += r.count;
    }
    if (body.autoSources && !body.is_synthetic) added += await autoSources(row.id);
    await audit(req, 'symbol.create', { type: 'symbol', id: row.id, name: body.code }, { asset_class: body.asset_class, sources: added });
    await publish({ t: 'symbols.changed', ids: [row.id] });
    if (body.backfill !== false) await queueDefaultBackfill(row.id, req.auth!.user.id, body.is_synthetic ? 10 * 60_000 : 5000);
    return { id: row.id, sources: added };
  });

  app.patch('/api/symbols/:id', { preHandler: perm('symbols.edit') }, async (req) => {
    const { id } = parse(z.object({ id: zId }), req.params);
    const body = parse(symbolBody, req.body);
    const sql = db();
    const [before] = await sql<any[]>`select * from symbols where id = ${id}`;
    if (!before) throw notFound('Parite');
    if (body.code && body.code !== before.code) {
      const [ex] = await sql`select 1 from symbols where code = ${body.code} and id <> ${id}`;
      if (ex) throw conflict(`${body.code} kodlu parite zaten var`);
    }
    const synthetic = body.is_synthetic ?? before.is_synthetic;
    const formula = body.formula !== undefined ? body.formula : before.formula;
    if (synthetic) { if (!formula) throw bad('Sentetik parite için formül gerekli', { formula: 'Zorunlu' }); await validateFormula(formula, body.code ?? before.code); }
    if (body.asset_class) { const [c] = await sql`select 1 from asset_classes where id = ${body.asset_class}`; if (!c) throw bad('Geçersiz varlık sınıfı'); }
    const merged = { ...before, ...Object.fromEntries(Object.entries(body).filter(([, v]) => v !== undefined)) };
    if (merged.logo_light === '') merged.logo_light = null;
    if (merged.logo_dark === '') merged.logo_dark = null;
    const [after] = await sql<any[]>`update symbols set code = ${merged.code}, name = ${merged.name}, short_name = ${merged.short_name}, description = ${merged.description},
      asset_class = ${merged.asset_class}, exchange = ${merged.exchange}, country = ${merged.country}, base_asset = ${merged.base_asset}, quote_asset = ${merged.quote_asset},
      currency = ${merged.currency}, price_precision = ${merged.price_precision}, volume_precision = ${merged.volume_precision}, min_tick = ${merged.min_tick},
      timezone = ${merged.timezone || null}, session = ${merged.session || null}, stale_after_seconds = ${merged.stale_after_seconds}, logo_light = ${merged.logo_light},
      logo_dark = ${merged.logo_dark}, color = ${merged.color}, tags = ${merged.tags}, keywords = ${merged.keywords}, is_active = ${merged.is_active},
      is_synthetic = ${synthetic}, formula = ${synthetic ? formula : null}, sort = ${merged.sort}, metadata = ${sql.json(merged.metadata ?? {})},
      market = ${merged.market || null}, news_auto = ${merged.news_auto ?? true}, updated_at = now()
      where id = ${id} returning *`;
    if (before.code !== after.code) await redis().rename(K.quote(before.code), K.quote(after.code)).catch(() => {});
    await audit(req, 'symbol.update', { type: 'symbol', id, name: after.code }, diff(before, after));
    await publish({ t: 'symbols.changed', ids: [id] });
    return { ok: true };
  });

  app.delete('/api/symbols/:id', { preHandler: perm('symbols.delete') }, async (req) => {
    const { id } = parse(z.object({ id: zId }), req.params);
    const [s] = await db()<any[]>`delete from symbols where id = ${id} returning code`;
    if (!s) throw notFound('Parite');
    await cleanupSymbolData([id], [s.code]);
    await audit(req, 'symbol.delete', { type: 'symbol', id, name: s.code });
    await publish({ t: 'symbols.changed', ids: [id] });
    return { ok: true };
  });

  /** Kaynak listesini (sıralı) tamamen değiştirir. */
  app.put('/api/symbols/:id/sources', { preHandler: perm('symbols.edit') }, async (req) => {
    const { id } = parse(z.object({ id: zId }), req.params);
    const body = parse(z.object({ customPriority: z.boolean(), sources: z.array(sourceBody).max(50) }), req.body);
    const sql = db();
    const [s] = await sql<any[]>`select code from symbols where id = ${id}`;
    if (!s) throw notFound('Parite');
    const ids = new Set<number>();
    for (const x of body.sources) { if (ids.has(x.providerId)) throw bad('Aynı sağlayıcı iki kez eklenemez'); ids.add(x.providerId); }
    const before = await sql`select provider_id, provider_symbol, enabled, priority from symbol_sources where symbol_id = ${id} order by priority nulls last`;
    await sql.begin(async (tx) => {
      await tx`delete from symbol_sources where symbol_id = ${id}`;
      for (let i = 0; i < body.sources.length; i++) {
        const x = body.sources[i];
        await tx`insert into symbol_sources (symbol_id, provider_id, provider_symbol, enabled, priority, transform) values (${id}, ${x.providerId}, ${x.providerSymbol}, ${x.enabled}, ${(i + 1) * 10}, ${tx.json(x.transform)})`;
      }
      await tx`update symbols set custom_priority = ${body.customPriority}, updated_at = now() where id = ${id}`;
    });
    await audit(req, 'symbol.sources', { type: 'symbol', id, name: s.code }, { before, after: body.sources.map((x) => ({ provider_id: x.providerId, provider_symbol: x.providerSymbol, enabled: x.enabled })), customPriority: body.customPriority });
    await publish({ t: 'symbols.changed', ids: [id] });
    return { ok: true };
  });

  app.post('/api/symbols/:id/suggest-sources', { preHandler: perm('symbols.view') }, async (req) => {
    const { id } = parse(z.object({ id: zId }), req.params);
    const [s] = await db()<any[]>`select * from symbols where id = ${id}`;
    if (!s) throw notFound('Parite');
    return suggestFor(s);
  });

  app.post('/api/symbols/suggest-sources', { preHandler: perm('symbols.view') }, async (req) => {
    const body = parse(z.object({ code: z.string().max(40), asset_class: z.string().max(30), base_asset: z.string().max(20).default(''), quote_asset: z.string().max(20).default(''), exchange: z.string().max(40).default('') }), req.body);
    return suggestFor({ id: 0, ...body });
  });

  app.post('/api/symbols/validate-formula', { preHandler: perm('symbols.view') }, async (req) => {
    const body = parse(z.object({ formula: z.string().max(500), code: z.string().max(40).optional() }), req.body);
    return validateFormula(body.formula, body.code);
  });

  app.post('/api/symbols/bulk', { preHandler: perm('symbols.edit') }, async (req) => {
    const body = parse(z.object({ ids: z.array(z.number().int()).min(1).max(5000), action: z.enum(['activate', 'deactivate', 'delete', 'class', 'addTag', 'removeTag', 'backfill']), value: z.string().max(40).optional() }), req.body);
    const sql = db();
    let count = 0;
    if (body.action === 'delete') {
      if (!req.auth!.user.permissions.some((p) => p === '*' || p === 'symbols.delete')) throw bad('Silme yetkiniz yok');
      const rows = await sql<{ id: number; code: string }[]>`delete from symbols where id = any(${body.ids}::int[]) returning id, code`;
      await cleanupSymbolData(rows.map((r) => r.id), rows.map((r) => r.code));
      count = rows.length;
    } else if (body.action === 'activate' || body.action === 'deactivate') {
      count = (await sql`update symbols set is_active = ${body.action === 'activate'}, updated_at = now() where id = any(${body.ids}::int[])`).count;
    } else if (body.action === 'class') {
      const [c] = await sql`select 1 from asset_classes where id = ${body.value ?? ''}`;
      if (!c) throw bad('Geçersiz varlık sınıfı');
      count = (await sql`update symbols set asset_class = ${body.value!}, updated_at = now() where id = any(${body.ids}::int[])`).count;
    } else if (body.action === 'addTag' && body.value) {
      count = (await sql`update symbols set tags = array_append(tags, ${body.value.toUpperCase()}), updated_at = now() where id = any(${body.ids}::int[]) and not (${body.value.toUpperCase()} = any(tags))`).count;
    } else if (body.action === 'removeTag' && body.value) {
      count = (await sql`update symbols set tags = array_remove(tags, ${body.value.toUpperCase()}), updated_at = now() where id = any(${body.ids}::int[])`).count;
    } else if (body.action === 'backfill') {
      for (const id of body.ids.slice(0, 1000)) { await queueDefaultBackfill(id, req.auth!.user.id); count++; }
    }
    await audit(req, `symbol.bulk_${body.action}`, { type: 'symbol' }, null, { ids: body.ids.slice(0, 200), count, value: body.value });
    await publish({ t: 'symbols.changed' });
    return { ok: true, count };
  });

  /** Sağlayıcı kataloğundan toplu içe aktarma. Kod zaten varsa yalnızca kaynak eşlemesi eklenir. */
  app.post('/api/symbols/import', { preHandler: perm('symbols.edit') }, async (req) => {
    const body = parse(z.object({
      providerId: z.number().int().positive(),
      autoSources: z.boolean().default(true),
      backfill: z.boolean().default(true),
      items: z.array(z.object({
        providerSymbol: z.string().trim().min(1).max(120),
        code: z.string().trim().toUpperCase().regex(CODE),
        name: z.string().trim().min(1).max(120),
        asset_class: z.string().max(30),
        exchange: z.string().max(40).default(''), base_asset: z.string().max(20).default(''), quote_asset: z.string().max(20).default(''),
        currency: z.string().max(10).default(''), price_precision: z.number().int().min(0).max(12).default(2),
      })).min(1).max(2000),
    }), req.body);
    const sql = db();
    const classes = new Set((await sql<{ id: string }[]>`select id from asset_classes`).map((r) => r.id));
    let created = 0, mapped = 0;
    const newIds: number[] = [];
    for (const it of body.items) {
      const cls = classes.has(it.asset_class) ? it.asset_class : 'other';
      let [row] = await sql<{ id: number }[]>`select id from symbols where code = ${it.code}`;
      if (!row) {
        [row] = await sql<{ id: number }[]>`insert into symbols (code, name, short_name, asset_class, exchange, base_asset, quote_asset, currency, price_precision)
          values (${it.code}, ${it.name}, ${it.base_asset && it.quote_asset ? `${it.base_asset}/${it.quote_asset}` : it.code}, ${cls}, ${it.exchange.toUpperCase()}, ${it.base_asset.toUpperCase()}, ${it.quote_asset.toUpperCase()}, ${it.currency.toUpperCase()}, ${it.price_precision}) returning id`;
        created++;
        newIds.push(row.id);
      }
      mapped += (await sql`insert into symbol_sources (symbol_id, provider_id, provider_symbol) values (${row.id}, ${body.providerId}, ${it.providerSymbol}) on conflict do nothing`).count;
    }
    if (body.autoSources) for (const id of newIds) mapped += await autoSources(id);
    await audit(req, 'symbol.import', { type: 'provider', id: body.providerId }, null, { created, mapped, items: body.items.length });
    await publish({ t: 'symbols.changed' });
    if (body.backfill) for (const id of newIds.slice(0, 500)) await queueDefaultBackfill(id, req.auth!.user.id, 5000);
    return { created, mapped };
  });

  app.post('/api/symbols/:id/backfill', { preHandler: perm('symbols.edit') }, async (req) => {
    const { id } = parse(z.object({ id: zId }), req.params);
    const body = parse(z.object({
      resolutions: z.array(z.enum(['1m', '1h', '1d'])).min(1).max(3),
      from: z.string().max(40).optional(), to: z.string().max(40).optional(), days: z.number().int().min(1).max(36500).optional(), providerId: z.number().int().optional(),
    }), req.body);
    const [s] = await db()<any[]>`select code from symbols where id = ${id}`;
    if (!s) throw notFound('Parite');
    const to = body.to ? new Date(body.to) : new Date();
    const from = body.from ? new Date(body.from) : new Date(to.getTime() - (body.days ?? 365) * 86400_000);
    if (!(from < to) || Number.isNaN(+from) || Number.isNaN(+to)) throw bad('Tarih aralığı hatalı');
    const jobs: string[] = [];
    for (const res of body.resolutions) {
      const [j] = await db()<{ id: string }[]>`insert into backfill_jobs (symbol_id, resolution, from_ts, to_ts, reason, requested_by, provider_id) values (${id}, ${res}, ${from}, ${to}, 'manual', ${req.auth!.user.id}, ${body.providerId ?? null}) returning id`;
      await enqueue('backfill', 'manual', { jobId: j.id }, { attempts: 2, backoff: { type: 'exponential', delay: 60_000 } });
      jobs.push(j.id);
    }
    await audit(req, 'symbol.backfill', { type: 'symbol', id, name: s.code }, null, { resolutions: body.resolutions, from, to });
    return { jobs };
  });

  app.get('/api/backfills', { preHandler: perm('symbols.view') }, async (req) => {
    const q = parse(z.object({ status: z.string().max(20).optional(), limit: z.coerce.number().int().min(1).max(500).default(100) }), req.query);
    return db()`select b.*, s.code, s.name from backfill_jobs b join symbols s on s.id = b.symbol_id ${q.status ? db()`where b.status = ${q.status}` : db()``} order by b.created_at desc limit ${q.limit}`;
  });

  app.post('/api/backfills/:id/cancel', { preHandler: perm('symbols.edit') }, async (req) => {
    const { id } = parse(z.object({ id: zUuid }), req.params);
    const r = await db()`update backfill_jobs set status = 'cancelled', finished_at = now() where id = ${id} and status in ('queued', 'running')`;
    return { ok: r.count > 0 };
  });

  app.get('/api/symbols/:id/chart', { preHandler: perm('symbols.view') }, async (req) => {
    const { id } = parse(z.object({ id: zId }), req.params);
    const q = parse(z.object({ range: z.string().max(6).optional(), news: z.enum(['0', '1']).default('1') }), req.query);
    return chartPayload(id, q.range, q.news === '1');
  });

  app.get('/api/symbols/:id/news', { preHandler: perm('symbols.view') }, async (req) => {
    const { id } = parse(z.object({ id: zId }), req.params);
    const q = parse(z.object({
      from: z.coerce.number().int().min(0).optional(), to: z.coerce.number().int().min(0).optional(),
      all: z.enum(['0', '1']).default('0'), limit: z.coerce.number().int().min(1).max(100).default(30),
    }), req.query);
    const sql = db();
    const col = q.all === '1' ? sql`i.symbols` : sql`i.primary_symbols`;
    return sql`select i.id, i.title, i.summary, i.url, i.image_url, i.published_at, i.language, n.name as source, n.logo_light as source_logo,
        (${id} = any(i.primary_symbols)) as primary
      from news_items i join news_sources n on n.id = i.source_id
      where not i.hidden and ${col} @> array[${id}]::int[]
        ${q.from != null ? sql`and i.published_at >= ${new Date(q.from)}` : sql``} ${q.to != null ? sql`and i.published_at <= ${new Date(q.to)}` : sql``}
      order by i.published_at desc limit ${q.limit}`;
  });

  app.get('/api/symbols/:id/candles', { preHandler: perm('symbols.view') }, async (req) => {
    const { id } = parse(z.object({ id: zId }), req.params);
    const q = parse(z.object({ res: z.string().max(5).default('1h'), limit: z.coerce.number().int().min(10).max(5000).default(500) }), req.query);
    const res = parseResolution(q.res);
    if (!res) throw bad('Geçersiz çözünürlük');
    const [s] = await db()<any[]>`select s.timezone, a.timezone as ctz from symbols s join asset_classes a on a.id = s.asset_class where s.id = ${id}`;
    if (!s) throw notFound('Parite');
    return queryCandles(id, res, null, Date.now(), q.limit, s.timezone || s.ctz || 'UTC');
  });
}

/** Panel grafiği: aralığa göre mumlar (son veriye göre) ve aynı zaman dilimindeki haberler. */
export async function chartPayload(id: number, rangeIn: string | undefined, withNews: boolean) {
  const range = normalizeRange(rangeIn) ?? '1D';
  const [s] = await db()<any[]>`select s.timezone, a.timezone as ctz from symbols s join asset_classes a on a.id = s.asset_class where s.id = ${id}`;
  if (!s) throw notFound('Parite');
  const tz = s.timezone || s.ctz || 'UTC';
  const r = await rangeCandles(id, range, tz, parseResolution);
  const res = parseResolution(r.res)!;
  // Piyasa kapalıyken (son mumdan sonra) çıkan haberler de son muma işaretlenir
  const newsTo = Math.max(r.bars.length ? r.bars[r.bars.length - 1].t + res.seconds * 1000 : 0, Date.now() + 60_000);
  const raw = withNews && r.bars.length ? await newsEvents(id, res, r.bars[0].t, newsTo, tz, { primary: true, limit: 400 }) : [];
  const events = snapToBars(raw, r.bars.map((b) => b.t), res.seconds * 1000);
  return { range, res: r.res, fallback: r.fallback, last: r.last, bars: r.bars, events };
}

async function suggestFor(s: { id: number; code: string; asset_class: string; base_asset: string; quote_asset: string; exchange: string }) {
  // Katalogdaki kod eşleşmesi, yoksa sağlayıcının sembol kuralı
  return sourceCandidates({ ...s, id: s.id || undefined });
}

async function autoSources(symbolId: number): Promise<number> {
  return autoAttachSymbol(symbolId);
}

async function cleanupSymbolData(ids: number[], codes: string[]) {
  if (!ids.length) return;
  const r = redis();
  await r.hdel(K.symbolStatus, ...ids.map(String)).catch(() => {});
  if (codes.length) await r.del(...codes.map((c) => K.quote(c))).catch(() => {});
  // Büyük tablolardan arka planda silme (isteği bekletmez)
  setImmediate(async () => {
    for (const t of ['candles_1m', 'candles_1h', 'candles_1d', 'ticks']) {
      await db()`delete from ${db()(t)} where symbol_id = any(${ids}::int[])`.catch(() => {});
    }
  });
}
