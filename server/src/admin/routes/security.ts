import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { db } from '../../core/db';
import { K, redis } from '../../core/redis';
import { enqueue } from '../../core/queues';
import { getSettings } from '../../core/settings';
import { isValidIpOrCidr, normalizeIp, ipInRanges, PRIVATE_RANGES } from '../../core/ip';
import { ipApiHealth, ipApiList, ipApiStatus, IpApiError } from '../../core/ipapi';
import { createBlock, liftBlock, syncRules } from '../../core/blocks';
import { perm, sudo } from '../auth';
import { HttpErr, bad, clientIp, notFound, parse, zUuid } from '../http';
import { audit } from '../audit';

export default async function securityRoutes(app: FastifyInstance) {
  app.get('/api/security/overview', { preHandler: perm('security.view') }, async (req) => {
    const sql = db();
    const [counts] = await sql<any[]>`select count(*) filter (where lifted_at is null)::int as active, count(*) filter (where lifted_at is null and level = 'server')::int as server,
      count(*) filter (where created_at > now() - interval '24 hours')::int as last24h, count(*) filter (where source = 'auto' and created_at > now() - interval '24 hours')::int as auto24h,
      count(*) filter (where remote_status = 'failed' and lifted_at is null)::int as sync_failed from ip_blocks`;
    const top = await sql`select ip, count(*)::int as events, array_agg(distinct kind) as kinds, max(ts) as last from security_events where ts > now() - interval '24 hours' group by ip order by events desc limit 15`;
    const kinds = await sql`select kind, count(*)::int as n from security_events where ts > now() - interval '24 hours' group by kind order by n desc`;
    const series = await sql`select date_bin('1 hour', ts, timestamptz '2000-01-01') as t, count(*)::int as v from security_events where ts > now() - interval '24 hours' group by 1 order by 1`;
    const ipApi = await getSettings('ipApi');
    const protection = await getSettings('protection');
    return { counts, top, kinds, series, ipApi: { enabled: ipApi.enabled, configured: !!(ipApi.url && ipApi.apiKey) }, protection: { enabled: protection.enabled, mode: protection.mode }, yourIp: await clientIp(req) };
  });

  app.get('/api/security/blocks', { preHandler: perm('security.view') }, async (req) => {
    const q = parse(z.object({ status: z.enum(['active', 'history']).default('active'), q: z.string().max(64).optional(), limit: z.coerce.number().int().min(1).max(500).default(200) }), req.query);
    const sql = db();
    return sql`select b.*, u.email as created_by_email from ip_blocks b left join users u on u.id = b.created_by where true
      ${q.status === 'active' ? sql`and b.lifted_at is null` : sql`and b.lifted_at is not null`}
      ${q.q ? sql`and (b.ip like ${q.q + '%'} or b.reason ilike ${'%' + q.q + '%'})` : sql``}
      order by b.created_at desc limit ${q.limit}`;
  });

  app.post('/api/security/blocks', { preHandler: perm('security.edit') }, async (req) => {
    const body = parse(z.object({ ip: z.string().trim().max(64), level: z.enum(['app', 'server']), minutes: z.number().int().min(1).max(60 * 24 * 365).nullable(), reason: z.string().trim().min(2).max(300) }), req.body);
    const ip = normalizeIp(body.ip);
    if (!ip || body.ip.includes('/')) throw bad('Tek bir IPv4 veya IPv6 adresi girin (aralık desteklenmez)', { ip: 'Geçersiz' });
    if (ip === (await clientIp(req))) throw bad('Kendi IP adresinizi engelleyemezsiniz');
    if (ipInRanges(ip, PRIVATE_RANGES)) throw bad('Özel ağ adresleri engellenemez');
    const allow = await db()`select 1 from ip_rules where kind = 'allow' and ip = ${ip}`;
    if (allow.length) throw bad('Bu IP izin listesinde; önce izin listesinden çıkarın');
    try {
      const id = await createBlock({ ...body, ip, source: 'manual', userId: req.auth!.user.id });
      await audit(req, 'security.block', { type: 'ip', id: ip, name: ip }, { level: body.level, minutes: body.minutes, reason: body.reason });
      return { id };
    } catch (e) {
      if (e instanceof IpApiError) throw bad(e.message);
      throw e;
    }
  });

  app.delete('/api/security/blocks/:id', { preHandler: perm('security.edit') }, async (req) => {
    const { id } = parse(z.object({ id: zUuid }), req.params);
    const b = await liftBlock(id, req.auth!.user.id, 'yönetici kaldırdı');
    if (!b) throw notFound('Aktif engel');
    await audit(req, 'security.unblock', { type: 'ip', id: b.ip, name: b.ip });
    return { ok: true };
  });

  app.post('/api/security/blocks/:id/retry', { preHandler: perm('security.edit') }, async (req) => {
    const { id } = parse(z.object({ id: zUuid }), req.params);
    const [b] = await db()<any[]>`select * from ip_blocks where id = ${id}`;
    if (!b) throw notFound('Engel');
    const job = b.lifted_at ? 'unblock' : 'block';
    await db()`update ip_blocks set remote_status = ${job === 'block' ? 'pending' : 'removing'}, remote_error = null where id = ${id}`;
    await enqueue('ipapi', job, { blockId: id }, { attempts: 6, backoff: { type: 'custom' } });
    return { ok: true };
  });

  app.get('/api/security/rules', { preHandler: perm('security.view') }, async () => db()`select r.*, u.email as created_by_email from ip_rules r left join users u on u.id = r.created_by order by r.created_at desc`);

  app.post('/api/security/rules', { preHandler: perm('security.edit') }, async (req) => {
    const body = parse(z.object({ ip: z.string().trim().max(64).refine(isValidIpOrCidr, 'Geçersiz IP/CIDR'), kind: z.enum(['allow', 'deny']), note: z.string().max(300).default('') }), req.body);
    if (body.kind === 'deny' && ipInRanges(await clientIp(req), [body.ip])) throw bad('Kendi IP adresinizi kapsayan bir yasak ekleyemezsiniz');
    const [r] = await db()<any[]>`insert into ip_rules (ip, kind, note, created_by) values (${body.ip}, ${body.kind}, ${body.note}, ${req.auth!.user.id}) on conflict (ip, kind) do update set note = excluded.note returning id`;
    await syncRules();
    await audit(req, `security.rule_${body.kind}`, { type: 'ip_rule', id: r.id, name: body.ip }, { note: body.note });
    return { id: r.id };
  });

  app.delete('/api/security/rules/:id', { preHandler: perm('security.edit') }, async (req) => {
    const { id } = parse(z.object({ id: zUuid }), req.params);
    const [r] = await db()<any[]>`delete from ip_rules where id = ${id} returning ip, kind`;
    if (!r) throw notFound('Kural');
    await syncRules();
    await audit(req, 'security.rule_delete', { type: 'ip_rule', id, name: r.ip }, { kind: r.kind });
    return { ok: true };
  });

  app.get('/api/security/events', { preHandler: perm('security.view') }, async (req) => {
    const q = parse(z.object({ ip: z.string().max(64).optional(), kind: z.string().max(40).optional(), before: z.string().max(40).optional(), limit: z.coerce.number().int().min(1).max(500).default(200) }), req.query);
    const sql = db();
    return sql`select e.*, p.name as project_name from security_events e left join projects p on p.id = e.project_id where true
      ${q.ip ? sql`and e.ip = ${q.ip}` : sql``} ${q.kind ? sql`and e.kind = ${q.kind}` : sql``} ${q.before ? sql`and e.ts < ${new Date(q.before)}` : sql``}
      order by e.ts desc limit ${q.limit}`;
  });

  app.post('/api/security/ip-api/test', { preHandler: sudo('security.edit') }, async (req) => {
    const s = await getSettings('ipApi');
    if (!s.url) throw bad('IP API adresi girilmemiş');
    const steps: { name: string; ok: boolean; message: string }[] = [];
    try { const h = await ipApiHealth(); steps.push({ name: 'Sağlık kontrolü', ok: h.status === 200, message: `HTTP ${h.status}: ${h.body.slice(0, 120)}` }); }
    catch (e) { steps.push({ name: 'Sağlık kontrolü', ok: false, message: (e as Error).message }); }
    if (s.apiKey) {
      try { const r = await ipApiStatus('203.0.113.50'); steps.push({ name: 'Anahtarlı sorgu (203.0.113.50)', ok: true, message: `blocked: ${r.blocked}` }); }
      catch (e) {
        const err = e as IpApiError;
        steps.push({ name: 'Anahtarlı sorgu (203.0.113.50)', ok: false, message: err.status === 401 ? 'Anahtar hatalı. Tekrar denemeden önce anahtarı düzeltin (5 hatalı deneme tüm projeleri kilitler).' : err.message });
      }
    } else steps.push({ name: 'Anahtarlı sorgu', ok: false, message: 'API anahtarı girilmemiş' });
    await audit(req, 'security.ipapi_test', { type: 'system' }, null, { ok: steps.every((x) => x.ok) });
    return { ok: steps.every((x) => x.ok), steps };
  });

  app.get('/api/security/ip-api/remote', { preHandler: perm('security.view') }, async () => {
    try { const r = await ipApiList(); return { items: r.items ?? [] }; }
    catch (e) { throw new HttpErr(502, 'IPAPI_ERROR', (e as Error).message); }
  });
}

