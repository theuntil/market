import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { db } from '../../core/db';
import { K, createSubscriber } from '../../core/redis';
import { perm } from '../auth';
import { parse } from '../http';

export default async function logRoutes(app: FastifyInstance) {
  app.get('/api/logs', { preHandler: perm('logs.view') }, async (req) => {
    const q = parse(z.object({
      level: z.enum(['info', 'warn', 'error']).optional(), category: z.string().max(30).optional(), provider: z.coerce.number().int().optional(),
      symbol: z.coerce.number().int().optional(), project: z.string().uuid().optional(), q: z.string().max(100).optional(),
      before: z.string().max(40).optional(), limit: z.coerce.number().int().min(1).max(500).default(100),
    }), req.query);
    const sql = db();
    return sql`select l.id, l.ts, l.level, l.category, l.message, l.provider_id, l.symbol_id, l.project_id, l.count, l.details,
        p.name as provider_name, s.code as symbol_code
      from event_logs l left join providers p on p.id = l.provider_id left join symbols s on s.id = l.symbol_id
      where true
      ${q.level ? (q.level === 'warn' ? sql`and l.level in ('warn','error')` : sql`and l.level = ${q.level}`) : sql``}
      ${q.category ? sql`and l.category = ${q.category}` : sql``}
      ${q.provider ? sql`and l.provider_id = ${q.provider}` : sql``}
      ${q.symbol ? sql`and l.symbol_id = ${q.symbol}` : sql``}
      ${q.project ? sql`and l.project_id = ${q.project}` : sql``}
      ${q.q ? sql`and l.message ilike ${'%' + q.q + '%'}` : sql``}
      ${q.before ? sql`and l.ts < ${new Date(q.before)}` : sql``}
      order by l.ts desc limit ${q.limit}`;
  });

  /** Canlı log akışı (Server-Sent Events). */
  app.get('/api/logs/stream', { preHandler: perm('logs.view') }, async (req, reply) => {
    const q = parse(z.object({ level: z.string().max(10).optional(), category: z.string().max(30).optional(), provider: z.coerce.number().int().optional(), symbol: z.coerce.number().int().optional() }), req.query);
    reply.raw.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-cache, no-transform', connection: 'keep-alive', 'x-accel-buffering': 'no' });
    const sub = createSubscriber();
    await sub.subscribe(K.logs);
    sub.on('message', (_c, msg) => {
      try {
        const e = JSON.parse(msg);
        if (q.level === 'warn' && e.level === 'info') return;
        if (q.level === 'error' && e.level !== 'error') return;
        if (q.category && e.category !== q.category) return;
        if (q.provider && e.provider_id !== q.provider) return;
        if (q.symbol && e.symbol_id !== q.symbol) return;
        reply.raw.write(`data: ${msg}\n\n`);
      } catch { /* yok say */ }
    });
    const ping = setInterval(() => reply.raw.write(': ping\n\n'), 20_000);
    req.raw.on('close', () => { clearInterval(ping); void sub.quit(); });
    return reply;
  });

  app.get('/api/audit', { preHandler: perm('audit.view') }, async (req) => {
    const q = parse(z.object({ user: z.string().uuid().optional(), action: z.string().max(60).optional(), target: z.string().max(40).optional(), q: z.string().max(100).optional(), before: z.string().max(40).optional(), limit: z.coerce.number().int().min(1).max(500).default(100) }), req.query);
    const sql = db();
    return sql`select id, ts, user_id, user_email, action, target_type, target_id, target_name, ip, user_agent, changes, meta from audit_logs where true
      ${q.user ? sql`and user_id = ${q.user}` : sql``}
      ${q.action ? sql`and action like ${q.action + '%'}` : sql``}
      ${q.target ? sql`and target_type = ${q.target}` : sql``}
      ${q.q ? sql`and (target_name ilike ${'%' + q.q + '%'} or user_email ilike ${'%' + q.q + '%'} or action ilike ${'%' + q.q + '%'})` : sql``}
      ${q.before ? sql`and ts < ${new Date(q.before)}` : sql``}
      order by ts desc limit ${q.limit}`;
  });
}
