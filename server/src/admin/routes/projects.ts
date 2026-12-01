import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { db } from '../../core/db';
import { mac, randomToken } from '../../core/crypto';
import { publish } from '../../core/bus';
import { isValidIpOrCidr } from '../../core/ip';
import { perm } from '../auth';
import { bad, notFound, parse, uniqueSlug, zUrlOrEmpty, zUuid } from '../http';
import { audit, diff } from '../audit';
import { rangeSpec, usageSeries } from './stats';

export const SCOPES = [
  { id: 'symbols', label: 'Parite listesi ve detayları' },
  { id: 'quotes', label: 'Anlık fiyatlar' },
  { id: 'candles', label: 'Geçmiş mumlar (grafik)' },
  { id: 'stream', label: 'Canlı akış (WebSocket)' },
  { id: 'news', label: 'Haberler' },
  { id: 'convert', label: 'Döviz çevirici' },
  { id: 'udf', label: 'TradingView grafik kütüphanesi (UDF)' },
];
const SCOPE_IDS = SCOPES.map((s) => s.id);

const limitsSchema = z.object({
  rpm: z.number().int().min(1).max(10_000_000).nullable(),
  rpd: z.number().int().min(1).max(1_000_000_000).nullable(),
  wsConnections: z.number().int().min(1).max(1_000_000).nullable(),
  wsSubscriptions: z.number().int().min(1).max(100_000).nullable(),
}).partial();

const ipList = z.array(z.string().trim().max(64).refine((v) => isValidIpOrCidr(v), 'Geçersiz IP/CIDR')).max(200);
const originList = z.array(z.string().trim().max(200).regex(/^(\*|https?:\/\/[^/\s]+|\*\.[a-z0-9.-]+|[a-z0-9.-]+\.[a-z]{2,}|app:[a-zA-Z0-9._-]+)$/i, 'Geçersiz köken (ör. https://site.com, *.site.com)')).max(100);

const projectBody = z.object({
  name: z.string().trim().min(2).max(80),
  description: z.string().max(2000),
  logo_light: zUrlOrEmpty,
  logo_dark: zUrlOrEmpty,
  website: z.string().trim().max(300).refine((v) => !v || /^https?:\/\/[^\s<>"']+$/i.test(v), 'Adres http:// veya https:// ile başlamalı').nullable(),
  color: z.string().regex(/^#[0-9a-fA-F]{6}$/).nullable(),
  status: z.enum(['active', 'paused']),
  limits: limitsSchema,
  allowed_origins: originList,
  allowed_ips: ipList,
  allowed_asset_classes: z.array(z.string().max(30)).max(30),
  notes: z.string().max(5000),
}).partial();

function newKey(type: 'secret' | 'public') {
  const key = `${type === 'secret' ? 'mk_live_' : 'mk_pub_'}${randomToken(24)}`;
  return { key, hash: mac(`ak:${key}`), prefix: key.slice(0, type === 'secret' ? 14 : 13) };
}

export default async function projectRoutes(app: FastifyInstance) {
  app.get('/api/scopes', { preHandler: perm('projects.view') }, async () => SCOPES);

  app.get('/api/projects', { preHandler: perm('projects.view') }, async () => {
    return db()`select p.*, (select count(*)::int from api_keys k where k.project_id = p.id and k.status = 'active') as keys,
      coalesce((select sum(u.count)::bigint from usage_minutely u where u.project_id = p.id and u.ts >= date_trunc('day', now())), 0)::bigint as requests_today,
      coalesce((select sum(u.count)::bigint from usage_minutely u where u.project_id = p.id and u.ts >= now() - interval '1 hour'), 0)::bigint as requests_hour,
      (select max(k.last_used_at) from api_keys k where k.project_id = p.id) as last_used_at
      from projects p order by p.created_at`;
  });

  app.get('/api/projects/:id', { preHandler: perm('projects.view') }, async (req) => {
    const { id } = parse(z.object({ id: zUuid }), req.params);
    const [p] = await db()`select * from projects where id = ${id}`;
    if (!p) throw notFound('Proje');
    const keys = await db()`select id, name, prefix, type, scopes, status, expires_at, last_used_at, last_used_ip, limits, allowed_ips, allowed_origins, created_at, revoked_at
      from api_keys where project_id = ${id} order by status, created_at desc`;
    return { ...p, keys };
  });

  app.post('/api/projects', { preHandler: perm('projects.edit') }, async (req) => {
    const body = parse(projectBody.required({ name: true }).extend({ createKey: z.boolean().default(true) }), req.body);
    const slug = await uniqueSlug('projects', body.name);
    const sql = db();
    const [p] = await sql<any[]>`insert into projects (slug, name, description, logo_light, logo_dark, website, color, status, limits, allowed_origins, allowed_ips, allowed_asset_classes, notes, created_by)
      values (${slug}, ${body.name}, ${body.description ?? ''}, ${body.logo_light || null}, ${body.logo_dark || null}, ${body.website ?? null}, ${body.color ?? null}, ${body.status ?? 'active'},
        ${sql.json(body.limits ?? {})}, ${body.allowed_origins ?? []}, ${body.allowed_ips ?? []}, ${body.allowed_asset_classes ?? []}, ${body.notes ?? ''}, ${req.auth!.user.id}) returning id`;
    let key: string | null = null;
    if (body.createKey && req.auth!.user.permissions.some((x) => x === '*' || x === 'projects.keys')) {
      const k = newKey('secret');
      await sql`insert into api_keys (project_id, name, prefix, key_hash, type, scopes, created_by) values (${p.id}, 'Varsayılan', ${k.prefix}, ${k.hash}, 'secret', ${SCOPE_IDS}, ${req.auth!.user.id})`;
      key = k.key;
    }
    await audit(req, 'project.create', { type: 'project', id: p.id, name: body.name });
    await publish({ t: 'projects.changed', id: p.id });
    return { id: p.id, slug, key };
  });

  app.patch('/api/projects/:id', { preHandler: perm('projects.edit') }, async (req) => {
    const { id } = parse(z.object({ id: zUuid }), req.params);
    const body = parse(projectBody, req.body);
    const sql = db();
    const [before] = await sql<any[]>`select * from projects where id = ${id}`;
    if (!before) throw notFound('Proje');
    const m = { ...before, ...Object.fromEntries(Object.entries(body).filter(([, v]) => v !== undefined)) };
    const [after] = await sql<any[]>`update projects set name = ${m.name}, description = ${m.description}, logo_light = ${m.logo_light || null}, logo_dark = ${m.logo_dark || null},
      website = ${m.website}, color = ${m.color}, status = ${m.status}, limits = ${sql.json(m.limits ?? {})}, allowed_origins = ${m.allowed_origins}, allowed_ips = ${m.allowed_ips},
      allowed_asset_classes = ${m.allowed_asset_classes}, notes = ${m.notes}, updated_at = now() where id = ${id} returning *`;
    await audit(req, 'project.update', { type: 'project', id, name: after.name }, diff(before, after));
    await publish({ t: 'projects.changed', id });
    return { ok: true };
  });

  app.delete('/api/projects/:id', { preHandler: perm('projects.edit') }, async (req) => {
    const { id } = parse(z.object({ id: zUuid }), req.params);
    const [p] = await db()<any[]>`delete from projects where id = ${id} returning name`;
    if (!p) throw notFound('Proje');
    await audit(req, 'project.delete', { type: 'project', id, name: p.name });
    await publish({ t: 'projects.changed', id });
    await publish({ t: 'keys.changed' });
    return { ok: true };
  });

  app.get('/api/projects/:id/usage', { preHandler: perm('projects.view') }, async (req) => {
    const { id } = parse(z.object({ id: zUuid }), req.params);
    const q = parse(z.object({ range: z.enum(['1h', '24h', '7d', '30d']).default('24h') }), req.query);
    return usageSeries(rangeSpec(q.range), id);
  });

  // ---- API anahtarları ----------------------------------------------------------------
  const keyBody = z.object({
    name: z.string().trim().min(1).max(80),
    type: z.enum(['secret', 'public']),
    scopes: z.array(z.enum(SCOPE_IDS as [string, ...string[]])).min(1),
    expires_at: z.string().max(40).nullable(),
    limits: limitsSchema,
    allowed_ips: ipList,
    allowed_origins: originList,
  }).partial();

  app.post('/api/projects/:id/keys', { preHandler: perm('projects.keys') }, async (req) => {
    const { id } = parse(z.object({ id: zUuid }), req.params);
    const body = parse(keyBody.required({ name: true, type: true }), req.body);
    const [p] = await db()<any[]>`select name from projects where id = ${id}`;
    if (!p) throw notFound('Proje');
    if (body.type === 'public' && !(body.allowed_origins?.length)) throw bad('Herkese açık anahtar için en az bir izinli köken (site/uygulama) girin', { allowed_origins: 'Zorunlu' });
    const expires = body.expires_at ? new Date(body.expires_at) : null;
    if (expires && (Number.isNaN(+expires) || +expires < Date.now())) throw bad('Bitiş tarihi geçmişte olamaz', { expires_at: 'Geçersiz' });
    const k = newKey(body.type);
    const scopes = body.scopes ?? (body.type === 'public' ? ['symbols', 'quotes', 'candles', 'stream', 'news', 'convert', 'udf'] : SCOPE_IDS);
    const [row] = await db()<any[]>`insert into api_keys (project_id, name, prefix, key_hash, type, scopes, expires_at, limits, allowed_ips, allowed_origins, created_by)
      values (${id}, ${body.name}, ${k.prefix}, ${k.hash}, ${body.type}, ${scopes}, ${expires}, ${db().json(body.limits ?? {})}, ${body.allowed_ips ?? []}, ${body.allowed_origins ?? []}, ${req.auth!.user.id}) returning id`;
    await audit(req, 'key.create', { type: 'api_key', id: row.id, name: `${p.name} / ${body.name}` }, { type: body.type, scopes });
    return { id: row.id, key: k.key, prefix: k.prefix };
  });

  app.patch('/api/keys/:id', { preHandler: perm('projects.keys') }, async (req) => {
    const { id } = parse(z.object({ id: zUuid }), req.params);
    const body = parse(keyBody.omit({ type: true }).extend({ status: z.enum(['active', 'revoked']).optional() }), req.body);
    const sql = db();
    const [before] = await sql<any[]>`select * from api_keys where id = ${id}`;
    if (!before) throw notFound('Anahtar');
    if (before.status === 'revoked' && body.status === 'active') throw bad('İptal edilmiş anahtar yeniden açılamaz; yeni anahtar oluşturun');
    const m = { ...before, ...Object.fromEntries(Object.entries(body).filter(([, v]) => v !== undefined)) };
    const [after] = await sql<any[]>`update api_keys set name = ${m.name}, scopes = ${m.scopes}, expires_at = ${m.expires_at ? new Date(m.expires_at) : null}, limits = ${sql.json(m.limits ?? {})},
      allowed_ips = ${m.allowed_ips}, allowed_origins = ${m.allowed_origins}, status = ${m.status}, revoked_at = ${m.status === 'revoked' ? before.revoked_at ?? new Date() : null}
      where id = ${id} returning *`;
    await audit(req, 'key.update', { type: 'api_key', id, name: after.name }, diff(before, after));
    await publish({ t: 'keys.changed', id, hash: before.key_hash });
    return { ok: true };
  });

  app.post('/api/keys/:id/rotate', { preHandler: perm('projects.keys') }, async (req) => {
    const { id } = parse(z.object({ id: zUuid }), req.params);
    const body = parse(z.object({ graceHours: z.number().int().min(0).max(168).default(0) }), req.body);
    const sql = db();
    const [old] = await sql<any[]>`select * from api_keys where id = ${id} and status = 'active'`;
    if (!old) throw notFound('Aktif anahtar');
    const k = newKey(old.type);
    const [row] = await sql<any[]>`insert into api_keys (project_id, name, prefix, key_hash, type, scopes, expires_at, limits, allowed_ips, allowed_origins, created_by)
      values (${old.project_id}, ${old.name}, ${k.prefix}, ${k.hash}, ${old.type}, ${old.scopes}, ${old.expires_at}, ${sql.json(old.limits)}, ${old.allowed_ips}, ${old.allowed_origins}, ${req.auth!.user.id}) returning id`;
    if (body.graceHours > 0) await sql`update api_keys set name = ${`${old.name} (eski)`}, expires_at = now() + make_interval(hours => ${body.graceHours}) where id = ${id}`;
    else await sql`update api_keys set status = 'revoked', revoked_at = now() where id = ${id}`;
    await audit(req, 'key.rotate', { type: 'api_key', id, name: old.name }, null, { newId: row.id, graceHours: body.graceHours });
    await publish({ t: 'keys.changed', id, hash: old.key_hash });
    return { id: row.id, key: k.key, prefix: k.prefix };
  });

  app.delete('/api/keys/:id', { preHandler: perm('projects.keys') }, async (req) => {
    const { id } = parse(z.object({ id: zUuid }), req.params);
    const [k] = await db()<any[]>`update api_keys set status = 'revoked', revoked_at = now() where id = ${id} returning name, key_hash`;
    if (!k) throw notFound('Anahtar');
    await audit(req, 'key.revoke', { type: 'api_key', id, name: k.name });
    await publish({ t: 'keys.changed', id, hash: k.key_hash });
    return { ok: true };
  });
}
