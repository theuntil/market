import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { db } from '../../core/db';
import { publish } from '../../core/bus';
import { getTemplate } from '../../core/providers/registry';
import { autoAttachSymbol, catalogFacets, invalidateFacets, liveSearch, requestSync, searchCatalog, sourceCandidates } from '../../core/universe';
import { defaultColor } from '../../core/assets';
import { perm } from '../auth';
import { bad, notFound, parse, zId } from '../http';
import { audit } from '../audit';
import { queueDefaultBackfill } from '../starter';

const CODE = /^[A-Z0-9][A-Z0-9._:!\-/]{0,39}$/;

const searchQuery = z.object({
  q: z.string().trim().max(60).default(''),
  class: z.string().trim().max(30).default(''),
  provider: z.coerce.number().int().min(0).default(0),
  quote: z.string().trim().max(20).default(''),
  limit: z.coerce.number().int().min(1).max(200).default(50),
  offset: z.coerce.number().int().min(0).max(100000).default(0),
  onlyNew: z.enum(['0', '1']).default('0'),
  live: z.enum(['0', '1']).default('1'),
});

/**
 * Katalogdan pariteleri etkinleştirir: bilgiler (ad, sınıf, baz/karşılık, basamak) katalogdan dolar,
 * kaynaklar tüm uygun sağlayıcılardan otomatik bağlanır, geçmiş veriler sıraya alınır.
 */
async function activate(codes: string[], userId: string, backfill: boolean) {
  const sql = db();
  const wanted = [...new Set(codes.map((c) => c.toUpperCase()))].filter((c) => CODE.test(c)).slice(0, 500);
  if (!wanted.length) return { created: 0, existing: 0, sources: 0, ids: [] as number[], skipped: [] as string[] };
  const existing = new Map((await sql<{ id: number; code: string }[]>`select id, code from symbols where code = any(${wanted}::text[])`).map((r) => [r.code, r.id]));
  const rows = await sql<any[]>`select ci.*, p.priority from catalog_items ci join providers p on p.id = ci.provider_id
    where ci.code = any(${wanted}::text[]) order by (ci.origin = 'list') desc, p.enabled desc, p.priority`;
  const byCode = new Map<string, any[]>();
  for (const r of rows) { if (!byCode.has(r.code)) byCode.set(r.code, []); byCode.get(r.code)!.push(r); }
  const classes = new Set((await sql<{ id: string }[]>`select id from asset_classes`).map((r) => r.id));
  const ids: number[] = [];
  const skipped: string[] = [];
  let created = 0;
  let sources = 0;
  for (const code of wanted) {
    if (existing.has(code)) { ids.push(existing.get(code)!); continue; }
    const items = byCode.get(code);
    if (!items?.length) { skipped.push(code); continue; }
    const best = items[0];
    // Diğer kayıtlardan eksik bilgileri tamamla (ör. arama sonucunda baz/karşılık yoksa listeden)
    const base = best.base || items.find((x) => x.base)?.base || '';
    const quote = best.quote || items.find((x) => x.quote)?.quote || '';
    const exchange = best.exchange || items.find((x) => x.exchange)?.exchange || '';
    const assetClass = classes.has(best.asset_class) ? best.asset_class : 'other';
    const precision = Number.isInteger(best.precision) ? best.precision : 2;
    const [row] = await sql<{ id: number }[]>`insert into symbols (code, name, short_name, asset_class, exchange, country, base_asset, quote_asset, currency, price_precision, color, is_active)
      values (${code}, ${String(best.name || code).slice(0, 120)}, ${base && quote ? `${base}/${quote}` : ''}, ${assetClass}, ${exchange}, ${best.country ?? ''}, ${base}, ${quote},
        ${quote}, ${precision}, ${defaultColor(base)}, true)
      on conflict (code) do nothing returning id`;
    if (!row) { const [x] = await sql<{ id: number }[]>`select id from symbols where code = ${code}`; if (x) ids.push(x.id); continue; }
    created++;
    ids.push(row.id);
    sources += await autoAttachSymbol(row.id);
    if (backfill) await queueDefaultBackfill(row.id, userId, 5000 + created * 1500);
  }
  if (created) await publish({ t: 'symbols.changed', ids });
  return { created, existing: wanted.length - created - skipped.length, sources, ids, skipped };
}

export default async function catalogRoutes(app: FastifyInstance) {
  /** Birleşik katalogda arama (sağlayıcıların listeleri + listesi olmayanlarda canlı arama). */
  app.get('/api/catalog/search', { preHandler: perm('symbols.view') }, async (req) => {
    const q = parse(searchQuery, req.query);
    // Listesi olmayan sağlayıcılarda canlı arama en fazla 2,5 sn beklenir; geç gelen sonuçlar kataloğa yazılır
    // ve bir sonraki aramada görünür (panel kısa süre sonra kendiliğinden yeniler).
    if (q.live === '1' && q.q.length >= 2) await Promise.race([liveSearch(q.q, q.provider || undefined).catch(() => {}), new Promise((r) => setTimeout(r, 2500))]);
    return searchCatalog({ q: q.q, assetClass: q.class, providerId: q.provider, quote: q.quote, limit: q.limit, offset: q.offset, onlyNew: q.onlyNew === '1' });
  });

  app.get('/api/catalog/facets', { preHandler: perm('symbols.view') }, async () => catalogFacets());

  /** Sağlayıcı başına son eşitleme durumu. */
  app.get('/api/catalog/status', { preHandler: perm('providers.view') }, async () => {
    const rows = await db()<any[]>`select p.id, p.name, p.kind, p.enabled, p.spec, cs.status, cs.items, cs.attached, cs.error, cs.synced_at, cs.requested_at, cs.duration_ms,
      (select count(*)::int from catalog_items ci where ci.provider_id = p.id) as total
      from providers p left join catalog_sync cs on cs.provider_id = p.id order by p.priority, p.id`;
    return rows.map(({ spec, ...r }) => {
      const t = getTemplate(r.kind);
      const hasList = r.kind === 'generic' ? !!spec?.catalog : !!t?.capabilities.catalog;
      const searchable = r.kind === 'generic' ? !!spec?.search : !!t?.capabilities.search;
      return { ...r, hasList, searchable };
    });
  });

  /** "Şimdi eşitle": veri motoru sırayla eşitler (sonuç durum listesinde görünür). */
  app.post('/api/providers/:id/catalog-sync', { preHandler: perm('providers.edit') }, async (req) => {
    const { id } = parse(z.object({ id: zId }), req.params);
    const [p] = await db()<any[]>`select id, name, enabled from providers where id = ${id}`;
    if (!p) throw notFound('Sağlayıcı');
    if (!p.enabled) throw bad('Önce sağlayıcıyı açın');
    await requestSync(id);
    await publish({ t: 'catalog.sync', id });
    invalidateFacets();
    await audit(req, 'provider.catalog_sync', { type: 'provider', id, name: p.name });
    return { ok: true };
  });

  /** Katalogdan parite ekle: tek tek (codes) ya da filtreyle toplu (en fazla 500). */
  app.post('/api/catalog/activate', { preHandler: perm('symbols.edit') }, async (req) => {
    const body = parse(z.object({
      codes: z.array(z.string().trim().max(40)).max(500).optional(),
      filter: z.object({ q: z.string().max(60).default(''), class: z.string().max(30).default(''), provider: z.number().int().min(0).default(0), quote: z.string().max(20).default('') }).optional(),
      limit: z.number().int().min(1).max(500).default(500),
      backfill: z.boolean().default(true),
    }), req.body);
    let codes = body.codes ?? [];
    if (!codes.length && body.filter) {
      const f = body.filter;
      const r = await searchCatalog({ q: f.q, assetClass: f.class, providerId: f.provider, quote: f.quote, limit: body.limit, offset: 0, onlyNew: true });
      codes = r.items.map((x) => x.code);
    }
    if (!codes.length) throw bad('Eklenecek parite seçin');
    const r = await activate(codes, req.auth!.user.id, body.backfill);
    await audit(req, 'symbol.activate', { type: 'symbol', name: `${r.created} parite` }, null, { codes: codes.slice(0, 50), created: r.created, sources: r.sources });
    return r;
  });

  /** Kaynakları otomatik bul: pariteye uygun tüm sağlayıcıları ekler. */
  app.post('/api/symbols/:id/auto-sources', { preHandler: perm('symbols.edit') }, async (req) => {
    const { id } = parse(z.object({ id: zId }), req.params);
    const [s] = await db()<any[]>`select id, code, is_synthetic from symbols where id = ${id}`;
    if (!s) throw notFound('Parite');
    if (s.is_synthetic) throw bad('Formülle hesaplanan paritenin kaynağı olmaz');
    const added = await autoAttachSymbol(id);
    if (added) {
      await publish({ t: 'symbols.changed', ids: [id] });
      await audit(req, 'symbol.auto_sources', { type: 'symbol', id, name: s.code }, null, { added });
    }
    return { added };
  });

  /** Bir sağlayıcıda bu pariteye uygun sembolleri arar (kaynak eklerken sembol adı yazmak gerekmez). */
  app.get('/api/symbols/:id/source-options', { preHandler: perm('symbols.view') }, async (req) => {
    const { id } = parse(z.object({ id: zId }), req.params);
    const q = parse(z.object({ provider: zId, q: z.string().trim().max(60).default('') }), req.query);
    const [s] = await db()<any[]>`select id, code, name, asset_class, base_asset, quote_asset, exchange from symbols where id = ${id}`;
    if (!s) throw notFound('Parite');
    const term = q.q || s.code;
    await liveSearch(term, q.provider).catch(() => {});
    const res = await searchCatalog({ q: term, providerId: q.provider, limit: 40 });
    const suggestion = (await sourceCandidates({ ...s, id: undefined })).find((c) => c.providerId === q.provider) ?? null;
    return {
      suggestion,
      items: res.items.flatMap((g) => g.providers.filter((p) => p.id === q.provider).map((p) => ({ symbol: p.symbol, code: g.code, name: g.name, assetClass: g.assetClass, exchange: g.exchange, exact: g.code === s.code }))),
    };
  });
}
