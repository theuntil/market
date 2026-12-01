import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { statfs } from 'node:fs/promises';
import { db, hasTimescale } from '../../core/db';
import { redis } from '../../core/redis';
import { config } from '../../core/config';
import { enqueue, queue, type QueueName } from '../../core/queues';
import { readPrivate } from '../../core/storage';
import { perm, sudo } from '../auth';
import { notFound, parse, zUuid } from '../http';
import { audit } from '../audit';
import { scanKeys } from './stats';

export default async function systemRoutes(app: FastifyInstance) {
  app.get('/api/system/status', { preHandler: perm('dashboard.view') }, async () => {
    const keys = await scanKeys('mc:hb:*');
    const beats = keys.length ? (await redis().mget(...keys)).filter(Boolean).map((v) => JSON.parse(v!)) : [];
    const queues: Record<string, any> = {};
    for (const q of ['backfill', 'ipapi', 'notify', 'maintenance'] as QueueName[]) {
      try { queues[q] = await queue(q).getJobCounts('waiting', 'active', 'delayed', 'failed', 'completed'); } catch { queues[q] = null; }
    }
    const [pg] = await db()<any[]>`select version() as v, pg_database_size(current_database())::bigint as size, (select count(*)::int from pg_stat_activity where datname = current_database()) as connections`;
    const info = await redis().info();
    const pick = (k: string) => new RegExp(`${k}:([^\\r\\n]+)`).exec(info)?.[1] ?? null;
    let disk: any = null;
    try { const st = await statfs(config().DATA_DIR); disk = { total: st.blocks * st.bsize, free: st.bavail * st.bsize, path: config().DATA_DIR }; } catch { /* yok */ }
    return {
      services: beats.sort((a, b) => String(a.svc).localeCompare(String(b.svc))),
      queues,
      database: { version: String(pg.v).split(',')[0], size: Number(pg.size), connections: pg.connections, timescale: hasTimescale() },
      redis: { version: pick('redis_version'), usedMemory: Number(pick('used_memory') ?? 0), clients: Number(pick('connected_clients') ?? 0), uptime: Number(pick('uptime_in_seconds') ?? 0) },
      disk,
      now: Date.now(),
    };
  });

  app.get('/api/system/backups', { preHandler: perm('system.manage') }, async () => db()`select * from backups order by started_at desc limit 60`);

  app.post('/api/system/backup', { preHandler: sudo('system.manage') }, async (req) => {
    await enqueue('maintenance', 'backup', {}, { jobId: `backup-${Date.now()}` });
    await audit(req, 'system.backup_start', { type: 'system' });
    return { ok: true };
  });

  app.get('/api/system/backups/:id/download', { preHandler: sudo('system.manage') }, async (req, reply) => {
    const { id } = parse(z.object({ id: zUuid }), req.params);
    const [b] = await db()<any[]>`select * from backups where id = ${id} and status = 'done'`;
    if (!b) throw notFound('Yedek');
    const buf = await readPrivate(b.key, b.driver);
    await audit(req, 'system.backup_download', { type: 'backup', id, name: b.key });
    reply.header('content-type', 'application/octet-stream');
    reply.header('content-disposition', `attachment; filename="${b.key.split('/').pop()}"`);
    return reply.send(buf);
  });

  app.post('/api/system/retention', { preHandler: sudo('system.manage') }, async (req) => {
    await enqueue('maintenance', 'retention', {}, { jobId: `retention-${Date.now()}` });
    await audit(req, 'system.retention_start', { type: 'system' });
    return { ok: true };
  });

  app.post('/api/system/queues/:name/retry', { preHandler: perm('system.manage') }, async (req) => {
    const { name } = parse(z.object({ name: z.enum(['backfill', 'ipapi', 'notify', 'maintenance']) }), req.params);
    const failed = await queue(name).getFailed(0, 500);
    for (const j of failed) await j.retry().catch(() => {});
    await audit(req, 'system.queue_retry', { type: 'queue', name }, null, { count: failed.length });
    return { ok: true, count: failed.length };
  });

  app.get('/api/incidents', { preHandler: perm('notifications.view') }, async (req) => {
    const q = parse(z.object({ status: z.enum(['open', 'all']).default('open'), limit: z.coerce.number().int().min(1).max(500).default(100) }), req.query);
    return db()`select * from incidents ${q.status === 'open' ? db()`where resolved_at is null` : db()``} order by started_at desc limit ${q.limit}`;
  });

  app.post('/api/incidents/:id/resolve', { preHandler: perm('notifications.edit') }, async (req) => {
    const { id } = parse(z.object({ id: zUuid }), req.params);
    await db()`update incidents set resolved_at = now() where id = ${id} and resolved_at is null`;
    await audit(req, 'incident.resolve', { type: 'incident', id });
    return { ok: true };
  });
}
