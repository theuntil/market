import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { db } from '../../core/db';
import { decryptJson, encryptJson, randomToken, secretHint } from '../../core/crypto';
import { K, redis } from '../../core/redis';
import { publish } from '../../core/bus';
import { applyProposals, proposalsForProvider } from '../../core/universe';
import { catalogForClient, getTemplate } from '../../core/providers/registry';
import { perm, sudo } from '../auth';
import { bad, notFound, parse, uniqueSlug, zId, zUrlOrEmpty } from '../http';
import { audit, diff } from '../audit';
import { providerCatalog, testProvider } from '../provider-tools';

const providerBody = z.object({
  name: z.string().trim().min(1).max(80),
  description: z.string().max(1000),
  logo_light: zUrlOrEmpty,
  logo_dark: zUrlOrEmpty,
  website: z.string().trim().max(300).refine((v) => !v || /^https?:\/\/[^\s<>"']+$/i.test(v), 'Adres http:// veya https:// ile başlamalı').nullable(),
  enabled: z.boolean(),
  mode: z.enum(['always', 'fallback']),
  config: z.record(z.string(), z.any()),
  spec: z.any(),
  license_note: z.string().max(2000),
  delay_seconds: z.number().int().min(0).max(86400),
  priority: z.number().int().min(0).max(100000),
}).partial();

function hints(creds: Record<string, string>) {
  const out: Record<string, string> = {};
  for (const [k, v] of Object.entries(creds)) if (v) out[k] = secretHint(v);
  return out;
}

function sanitizeConfig(kind: string, cfg: Record<string, any> = {}) {
  const t = getTemplate(kind)!;
  const allowed = new Set([...t.configFields.map((f) => f.key), 'pollSeconds', 'timeoutMs', 'rate', 'useStream']);
  const out: Record<string, any> = {};
  for (const [k, v] of Object.entries(cfg)) {
    if (!allowed.has(k)) continue;
    if (k === 'rate') {
      const r = v ?? {};
      out.rate = Object.fromEntries(['perSecond', 'perMinute', 'perDay'].filter((x) => r[x] != null && r[x] !== '').map((x) => [x, Math.max(0, Number(r[x]))]));
      continue;
    }
    if (typeof v === 'string' && v.length > 2000) continue;
    out[k] = v;
  }
  return out;
}

export default async function providerRoutes(app: FastifyInstance) {
  app.get('/api/providers/catalog', { preHandler: perm('providers.view') }, async () => catalogForClient());

  app.get('/api/providers', { preHandler: perm('providers.view') }, async () => {
    const rows = await db()<any[]>`select p.id, p.slug, p.kind, p.name, p.description, p.logo_light, p.logo_dark, p.website, p.enabled, p.priority, p.mode, p.credentials_hint,
      p.delay_seconds, p.updated_at, p.created_at, (select count(*)::int from symbol_sources s where s.provider_id = p.id) as symbols,
      (select count(*)::int from symbol_sources s where s.provider_id = p.id and s.enabled) as symbols_enabled
      from providers p order by p.priority, p.id`;
    const status = await redis().hgetall(K.providerStatus);
    return rows.map((r) => {
      const t = getTemplate(r.kind);
      return { ...r, template: t ? { name: t.name, color: t.color, capabilities: t.capabilities, keyless: t.keyless, pricing: t.pricing } : null, status: status[String(r.id)] ? JSON.parse(status[String(r.id)]) : null };
    });
  });

  app.get('/api/providers/:id', { preHandler: perm('providers.view') }, async (req) => {
    const { id } = parse(z.object({ id: zId }), req.params);
    const [p] = await db()<any[]>`select id, slug, kind, name, description, logo_light, logo_dark, website, enabled, priority, mode, config, credentials_hint, spec, license_note, delay_seconds, created_at, updated_at from providers where id = ${id}`;
    if (!p) throw notFound('Sağlayıcı');
    const status = await redis().hget(K.providerStatus, String(id));
    const [counts] = await db()<any[]>`select count(*)::int as total, count(*) filter (where enabled)::int as enabled from symbol_sources where provider_id = ${id}`;
    const metrics = await db()`select ts, name, value from metrics_minutely where labels = ${`p=${id}`} and ts > now() - interval '24 hours' order by ts`;
    const t = getTemplate(p.kind);
    return { ...p, status: status ? JSON.parse(status) : null, counts, metrics, template: t ? catalogForClient().find((x) => x.kind === p.kind) : null };
  });

  app.post('/api/providers', { preHandler: perm('providers.edit') }, async (req) => {
    const body = parse(providerBody.extend({ kind: z.string().max(40), credentials: z.record(z.string(), z.string().max(4000)).optional() }), req.body);
    const t = getTemplate(body.kind);
    if (!t) throw bad('Bilinmeyen sağlayıcı türü');
    if (body.credentials && Object.keys(body.credentials).length && !req.auth!.user.permissions.some((p) => p === '*' || p === 'providers.secrets')) throw bad('API anahtarı girmek için "providers.secrets" yetkisi gerekli');
    const creds: Record<string, string> = {};
    for (const f of t.credentialFields) { const v = body.credentials?.[f.key]; if (v) creds[f.key] = v.trim(); }
    let generatedToken: string | null = null;
    if (t.kind === 'push') { generatedToken = `mcpush_${randomToken(24)}`; creds.token = generatedToken; }
    const missing = t.credentialFields.filter((f) => f.required && !creds[f.key]).map((f) => f.label);
    const name = body.name || t.name;
    const slug = await uniqueSlug('providers', name);
    const [{ max }] = await db()<{ max: number }[]>`select coalesce(max(priority), 0)::int as max from providers`;
    const [row] = await db()<any[]>`insert into providers (slug, kind, name, description, logo_light, logo_dark, website, enabled, priority, mode, config, credentials_enc, credentials_hint, spec, license_note, delay_seconds)
      values (${slug}, ${t.kind}, ${name}, ${body.description ?? t.description}, ${body.logo_light || null}, ${body.logo_dark || null}, ${body.website ?? t.website ?? null},
        ${body.enabled ?? missing.length === 0}, ${body.priority ?? max + 10}, ${body.mode ?? t.defaults.mode}, ${db().json(sanitizeConfig(t.kind, body.config))},
        ${encryptJson(creds)}, ${db().json(hints(creds))}, ${body.spec ? db().json(body.spec) : null}, ${body.license_note ?? ''}, ${body.delay_seconds ?? 0})
      returning id, slug, enabled`;
    await audit(req, 'provider.create', { type: 'provider', id: row.id, name }, { kind: t.kind, enabled: row.enabled });
    await publish({ t: 'providers.changed', id: row.id });
    return { id: row.id, slug: row.slug, enabled: row.enabled, generatedToken, missingCredentials: missing };
  });

  app.patch('/api/providers/:id', { preHandler: perm('providers.edit') }, async (req) => {
    const { id } = parse(z.object({ id: zId }), req.params);
    const body = parse(providerBody, req.body);
    const [before] = await db()<any[]>`select * from providers where id = ${id}`;
    if (!before) throw notFound('Sağlayıcı');
    if (body.enabled) {
      const t = getTemplate(before.kind)!;
      const creds = decryptJson<Record<string, string>>(before.credentials_enc, {});
      const missing = t.credentialFields.filter((f) => f.required && !creds[f.key]);
      if (missing.length) throw bad(`Etkinleştirmeden önce şu bilgileri girin: ${missing.map((f) => f.label).join(', ')}`);
    }
    const config = body.config ? sanitizeConfig(before.kind, body.config) : before.config;
    const [after] = await db()<any[]>`update providers set
      name = coalesce(${body.name ?? null}, name), description = coalesce(${body.description ?? null}, description),
      logo_light = ${body.logo_light === undefined ? db()`logo_light` : body.logo_light || null}, logo_dark = ${body.logo_dark === undefined ? db()`logo_dark` : body.logo_dark || null},
      website = ${body.website === undefined ? db()`website` : body.website}, enabled = coalesce(${body.enabled ?? null}, enabled), mode = coalesce(${body.mode ?? null}, mode),
      config = ${db().json(config)}, spec = ${body.spec === undefined ? db()`spec` : body.spec ? db().json(body.spec) : null},
      license_note = coalesce(${body.license_note ?? null}, license_note), delay_seconds = coalesce(${body.delay_seconds ?? null}, delay_seconds),
      priority = coalesce(${body.priority ?? null}, priority), updated_at = now()
      where id = ${id} returning *`;
    const strip = (r: any) => ({ name: r.name, description: r.description, logo_light: r.logo_light, logo_dark: r.logo_dark, website: r.website, enabled: r.enabled, mode: r.mode, config: r.config, spec: r.spec, license_note: r.license_note, delay_seconds: r.delay_seconds, priority: r.priority });
    await audit(req, 'provider.update', { type: 'provider', id, name: after.name }, diff(strip(before), strip(after)));
    await publish({ t: 'providers.changed', id });
    return { ok: true };
  });

  app.put('/api/providers/:id/credentials', { preHandler: sudo('providers.secrets') }, async (req) => {
    const { id } = parse(z.object({ id: zId }), req.params);
    const body = parse(z.object({ credentials: z.record(z.string(), z.string().max(4000).nullable()), regenerateToken: z.boolean().optional() }), req.body);
    const [p] = await db()<any[]>`select kind, name, credentials_enc from providers where id = ${id}`;
    if (!p) throw notFound('Sağlayıcı');
    const t = getTemplate(p.kind)!;
    const creds = decryptJson<Record<string, string>>(p.credentials_enc, {});
    const changed: string[] = [];
    for (const f of t.credentialFields) {
      const v = body.credentials[f.key];
      if (v === undefined || v === null) continue;
      if (v === '') delete creds[f.key]; else creds[f.key] = v.trim();
      changed.push(f.key);
    }
    let generatedToken: string | null = null;
    if (p.kind === 'push' && body.regenerateToken) { generatedToken = `mcpush_${randomToken(24)}`; creds.token = generatedToken; changed.push('token'); }
    await db()`update providers set credentials_enc = ${encryptJson(creds)}, credentials_hint = ${db().json(hints(creds))}, updated_at = now() where id = ${id}`;
    await audit(req, 'provider.credentials', { type: 'provider', id, name: p.name }, { fields: changed });
    await publish({ t: 'providers.changed', id });
    return { ok: true, generatedToken };
  });

  app.delete('/api/providers/:id', { preHandler: sudo('providers.edit') }, async (req) => {
    const { id } = parse(z.object({ id: zId }), req.params);
    const [p] = await db()<any[]>`delete from providers where id = ${id} returning name`;
    if (!p) throw notFound('Sağlayıcı');
    await redis().hdel(K.providerStatus, String(id));
    await audit(req, 'provider.delete', { type: 'provider', id, name: p.name });
    await publish({ t: 'providers.changed', id });
    await publish({ t: 'symbols.changed' });
    return { ok: true };
  });

  app.put('/api/providers-order', { preHandler: perm('providers.edit') }, async (req) => {
    const body = parse(z.object({ ids: z.array(zId).max(1000) }), req.body);
    await db().begin(async (tx) => {
      for (let i = 0; i < body.ids.length; i++) await tx`update providers set priority = ${(i + 1) * 10}, updated_at = updated_at where id = ${body.ids[i]}`;
    });
    await audit(req, 'provider.reorder', { type: 'provider' }, { order: body.ids });
    await publish({ t: 'symbols.changed' });
    return { ok: true };
  });

  const testBody = z.object({ symbol: z.string().trim().min(1).max(100) });

  app.post('/api/providers/:id/test', { preHandler: perm('providers.edit') }, async (req) => {
    const { id } = parse(z.object({ id: zId }), req.params);
    const body = parse(testBody, req.body);
    const [p] = await db()<any[]>`select id, slug, kind, config, credentials_enc, spec, name from providers where id = ${id}`;
    if (!p) throw notFound('Sağlayıcı');
    const result = await testProvider({ id: p.id, slug: p.slug, kind: p.kind, config: p.config, credentials: decryptJson(p.credentials_enc, {}), spec: p.spec }, body.symbol);
    await audit(req, 'provider.test', { type: 'provider', id, name: p.name }, null, { symbol: body.symbol, ok: result.ok });
    return result;
  });

  app.post('/api/providers/test-draft', { preHandler: perm('providers.edit') }, async (req) => {
    const body = parse(testBody.extend({ kind: z.string().max(40), config: z.record(z.string(), z.any()).default({}), credentials: z.record(z.string(), z.string().max(4000)).default({}), spec: z.any().optional() }), req.body);
    if (!getTemplate(body.kind)) throw bad('Bilinmeyen sağlayıcı türü');
    return testProvider({ kind: body.kind, config: sanitizeConfig(body.kind, body.config), credentials: body.credentials, spec: body.spec }, body.symbol);
  });

  app.get('/api/providers/:id/catalog', { preHandler: perm('providers.view') }, async (req) => {
    const { id } = parse(z.object({ id: zId }), req.params);
    const q = parse(z.object({ q: z.string().max(60).default(''), limit: z.coerce.number().int().min(1).max(500).default(100), offset: z.coerce.number().int().min(0).default(0) }), req.query);
    const [p] = await db()<any[]>`select id, slug, kind, config, credentials_enc, spec from providers where id = ${id}`;
    if (!p) throw notFound('Sağlayıcı');
    const items = await providerCatalog({ id: p.id, slug: p.slug, kind: p.kind, config: p.config, credentials: decryptJson(p.credentials_enc, {}), spec: p.spec }, q.q);
    const mapped = await db()<{ provider_symbol: string; symbol_id: number; code: string }[]>`select ss.provider_symbol, ss.symbol_id, s.code from symbol_sources ss join symbols s on s.id = ss.symbol_id where ss.provider_id = ${id}`;
    const mm = new Map(mapped.map((m) => [m.provider_symbol.toUpperCase(), m]));
    const slice = items.slice(q.offset, q.offset + q.limit).map((x) => ({ ...x, mapped: mm.get(x.symbol.toUpperCase()) ?? null }));
    return { total: items.length, items: slice };
  });

  /** Otomatik eşleştirme: mevcut paritelerden bu sağlayıcıda karşılığı olanları önerir/uygular. */
  app.post('/api/providers/:id/automap', { preHandler: perm('providers.edit', 'symbols.edit') }, async (req) => {
    const { id } = parse(z.object({ id: zId }), req.params);
    const body = parse(z.object({ apply: z.boolean().default(false), symbolIds: z.array(z.number().int()).max(20000).optional() }), req.body);
    const [p] = await db()<any[]>`select id, kind, name from providers where id = ${id}`;
    if (!p) throw notFound('Sağlayıcı');
    // Katalogdaki kod eşleşmeleri + sağlayıcının sembol kuralı
    const proposals = await proposalsForProvider(id);
    let applied = 0;
    if (body.apply) {
      const chosen = body.symbolIds ? proposals.filter((x) => body.symbolIds!.includes(x.symbolId)) : proposals;
      applied = await applyProposals(id, chosen);
      await audit(req, 'provider.automap', { type: 'provider', id, name: p.name }, null, { applied });
    }
    return { proposals, applied };
  });

  app.get('/api/providers/:id/symbols', { preHandler: perm('providers.view') }, async (req) => {
    const { id } = parse(z.object({ id: zId }), req.params);
    const rows = await db()`select s.id, s.code, s.name, s.asset_class, s.logo_light, s.logo_dark, s.color, ss.provider_symbol, ss.enabled
      from symbol_sources ss join symbols s on s.id = ss.symbol_id where ss.provider_id = ${id} order by s.sort, s.code limit 2000`;
    const status = rows.length ? await redis().hmget(K.symbolStatus, ...rows.map((r: any) => String(r.id))) : [];
    return rows.map((r: any, i: number) => {
      const st = status[i] ? JSON.parse(status[i]!) : null;
      return { ...r, active: st?.active === id, status: st?.status ?? null };
    });
  });
}
