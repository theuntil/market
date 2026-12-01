import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { db } from '../../core/db';
import { decryptJson, encryptJson, randomToken, secretHint } from '../../core/crypto';
import { enqueue } from '../../core/queues';
import { publish } from '../../core/bus';
import { NEWS_TEMPLATES, fetchNews, getNewsTemplate } from '../../core/news';
import { perm } from '../auth';
import { bad, notFound, parse, uniqueSlug, zId, zUrlOrEmpty } from '../http';
import { audit, diff } from '../audit';

const sourceBody = z.object({
  name: z.string().trim().min(1).max(80),
  logo_light: zUrlOrEmpty,
  logo_dark: zUrlOrEmpty,
  enabled: z.boolean(),
  config: z.record(z.string(), z.any()),
  poll_seconds: z.number().int().min(60).max(86400),
  language: z.string().max(10),
}).partial();

function hints(c: Record<string, string>) { return Object.fromEntries(Object.entries(c).filter(([, v]) => v).map(([k, v]) => [k, secretHint(v)])); }

export default async function newsRoutes(app: FastifyInstance) {
  app.get('/api/news/catalog', { preHandler: perm('news.view') }, async () => NEWS_TEMPLATES);

  app.get('/api/news/sources', { preHandler: perm('news.view') }, async () => {
    return db()`select n.id, n.slug, n.kind, n.name, n.logo_light, n.logo_dark, n.enabled, n.config, n.credentials_hint, n.poll_seconds, n.language, n.last_run_at, n.last_ok_at, n.last_error, n.created_at,
      (select count(*)::int from news_items i where i.source_id = n.id) as items, (select count(*)::int from news_items i where i.source_id = n.id and i.created_at > now() - interval '24 hours') as items24
      from news_sources n order by n.created_at`;
  });

  app.post('/api/news/sources', { preHandler: perm('news.edit') }, async (req) => {
    const b = parse(sourceBody.extend({ kind: z.string().max(30), credentials: z.record(z.string(), z.string().max(2000)).optional() }), req.body);
    const t = getNewsTemplate(b.kind);
    if (!t) throw bad('Bilinmeyen haber kaynağı türü');
    const creds: Record<string, string> = {};
    for (const f of t.credentialFields) if (b.credentials?.[f.key]) creds[f.key] = b.credentials[f.key].trim();
    let token: string | null = null;
    if (t.kind === 'push') { token = `mcnews_${randomToken(24)}`; creds.token = token; }
    const missing = t.credentialFields.filter((f) => f.required && !creds[f.key]);
    if (missing.length) throw bad(`Eksik bilgi: ${missing.map((f) => f.label).join(', ')}`);
    const name = b.name || t.name;
    const slug = await uniqueSlug('news_sources', name);
    const [r] = await db()<any[]>`insert into news_sources (slug, kind, name, logo_light, logo_dark, enabled, config, credentials_enc, credentials_hint, poll_seconds, language)
      values (${slug}, ${t.kind}, ${name}, ${b.logo_light || null}, ${b.logo_dark || null}, ${b.enabled ?? true}, ${db().json(b.config ?? {})}, ${encryptJson(creds)}, ${db().json(hints(creds))},
        ${b.poll_seconds ?? (t.defaultPollSeconds || 600)}, ${b.language ?? 'tr'}) returning id`;
    await audit(req, 'news.source_create', { type: 'news_source', id: r.id, name });
    await publish({ t: 'news.changed', id: r.id });
    return { id: r.id, generatedToken: token };
  });

  app.patch('/api/news/sources/:id', { preHandler: perm('news.edit') }, async (req) => {
    const { id } = parse(z.object({ id: zId }), req.params);
    const b = parse(sourceBody.extend({ credentials: z.record(z.string(), z.string().max(2000).nullable()).optional() }), req.body);
    const [before] = await db()<any[]>`select * from news_sources where id = ${id}`;
    if (!before) throw notFound('Haber kaynağı');
    const t = getNewsTemplate(before.kind)!;
    const creds = decryptJson<Record<string, string>>(before.credentials_enc, {});
    if (b.credentials) for (const f of t.credentialFields) { const v = b.credentials[f.key]; if (v === undefined || v === null) continue; if (v === '') delete creds[f.key]; else creds[f.key] = v.trim(); }
    const m = { ...before, ...Object.fromEntries(Object.entries(b).filter(([k, v]) => v !== undefined && k !== 'credentials')) };
    const [after] = await db()<any[]>`update news_sources set name = ${m.name}, logo_light = ${m.logo_light || null}, logo_dark = ${m.logo_dark || null}, enabled = ${m.enabled}, config = ${db().json(m.config ?? {})},
      poll_seconds = ${m.poll_seconds}, language = ${m.language}, credentials_enc = ${encryptJson(creds)}, credentials_hint = ${db().json(hints(creds))}, updated_at = now() where id = ${id} returning *`;
    await publish({ t: 'news.changed', id });
    await audit(req, 'news.source_update', { type: 'news_source', id, name: after.name }, diff({ ...before, credentials_enc: undefined }, { ...after, credentials_enc: undefined }));
    return { ok: true };
  });

  app.delete('/api/news/sources/:id', { preHandler: perm('news.edit') }, async (req) => {
    const { id } = parse(z.object({ id: zId }), req.params);
    const [r] = await db()<any[]>`delete from news_sources where id = ${id} returning name`;
    if (!r) throw notFound('Haber kaynağı');
    await audit(req, 'news.source_delete', { type: 'news_source', id, name: r.name });
    await publish({ t: 'news.changed', id });
    return { ok: true };
  });

  app.post('/api/news/sources/:id/run', { preHandler: perm('news.edit') }, async (req) => {
    const { id } = parse(z.object({ id: zId }), req.params);
    await enqueue('maintenance', 'news', { id }, { jobId: `news-${id}-${Date.now()}` });
    return { ok: true };
  });

  app.post('/api/news/test', { preHandler: perm('news.edit') }, async (req) => {
    const b = parse(z.object({ kind: z.string().max(30), config: z.record(z.string(), z.any()).default({}), credentials: z.record(z.string(), z.string().max(2000)).default({}), id: z.number().int().optional() }), req.body);
    let creds = b.credentials;
    if (b.id) {
      const [s] = await db()<any[]>`select credentials_enc from news_sources where id = ${b.id}`;
      if (s) creds = { ...decryptJson<Record<string, string>>(s.credentials_enc, {}), ...Object.fromEntries(Object.entries(b.credentials).filter(([, v]) => v)) };
    }
    try {
      const items = await fetchNews(b.kind, { config: b.config, credentials: creds });
      return { ok: true, count: items.length, items: items.slice(0, 8) };
    } catch (e) { return { ok: false, error: (e as Error).message }; }
  });

  app.get('/api/news/items', { preHandler: perm('news.view') }, async (req) => {
    const q = parse(z.object({ q: z.string().max(100).optional(), source: z.coerce.number().int().optional(), symbol: z.coerce.number().int().optional(), before: z.string().max(40).optional(), limit: z.coerce.number().int().min(1).max(200).default(50) }), req.query);
    const sql = db();
    const rows = await sql<any[]>`select i.id, i.title, i.summary, i.url, i.image_url, i.author, i.published_at, i.language, i.symbols, i.tickers, i.hidden, i.source_id, n.name as source_name
      from news_items i join news_sources n on n.id = i.source_id where true
      ${q.q ? sql`and i.title ilike ${'%' + q.q + '%'}` : sql``} ${q.source ? sql`and i.source_id = ${q.source}` : sql``}
      ${q.symbol ? sql`and ${q.symbol} = any(i.symbols)` : sql``} ${q.before ? sql`and i.published_at < ${new Date(q.before)}` : sql``}
      order by i.published_at desc limit ${q.limit}`;
    const ids = [...new Set(rows.flatMap((r) => r.symbols))];
    const syms = ids.length ? await sql<any[]>`select id, code from symbols where id = any(${ids}::int[])` : [];
    const map = new Map(syms.map((s) => [s.id, s.code]));
    return rows.map((r) => ({ ...r, symbolCodes: r.symbols.map((i: number) => map.get(i)).filter(Boolean) }));
  });

  app.patch('/api/news/items/:id', { preHandler: perm('news.edit') }, async (req) => {
    const { id } = parse(z.object({ id: zId }), req.params);
    const b = parse(z.object({ hidden: z.boolean().optional(), symbols: z.array(z.number().int()).max(50).optional() }), req.body);
    await db()`update news_items set hidden = coalesce(${b.hidden ?? null}, hidden), symbols = coalesce(${b.symbols ?? null}, symbols) where id = ${id}`;
    await audit(req, 'news.item_update', { type: 'news_item', id }, b);
    return { ok: true };
  });

  app.delete('/api/news/items/:id', { preHandler: perm('news.edit') }, async (req) => {
    const { id } = parse(z.object({ id: zId }), req.params);
    await db()`delete from news_items where id = ${id}`;
    await audit(req, 'news.item_delete', { type: 'news_item', id });
    return { ok: true };
  });
}
