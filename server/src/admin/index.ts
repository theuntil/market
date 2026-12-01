import './service-name';
import { memoryUsage } from 'node:process';
import { config } from '../core/config';
import { db, migrate, waitForDb, closeDb } from '../core/db';
import { K, redis, waitForRedis, closeRedis } from '../core/redis';
import { onBus, closeBus } from '../core/bus';
import { loadCustomHolidays } from '../core/market-store';
import { invalidateSettings } from '../core/settings';
import { closeQueues } from '../core/queues';
import { deliver } from '../core/alerts';
import { flushEvents, logEvent } from '../core/events';
import { logger } from '../core/logger';
import { syncRules } from '../core/blocks';
import { buildAdminApp } from './app';
import { ensureSetupToken } from './routes/auth';
import { scanKeys } from './routes/stats';

const cfg = config();
const started = Date.now();

/**
 * Veri motoru bekçisi: worker kendi durduğunu bildiremeyeceği için "worker_down" kuralları burada değerlendirilir.
 * Bildirim doğrudan gönderilir (kuyruk worker'a bağlı olduğu için).
 */
async function watchdog() {
  try {
    const rules = await db()<any[]>`select * from notify_rules where enabled and event_type = 'worker_down'`;
    if (!rules.length) return;
    const keys = await scanKeys('mc:hb:worker:*');
    const beats = keys.length ? (await redis().mget(...keys)).filter(Boolean).map((v) => JSON.parse(v!)) : [];
    const leaderAlive = beats.some((b) => b.leader);
    const lastSeen = Number((await redis().get('mc:wd:lastLeader')) ?? 0);
    if (leaderAlive) await redis().set('mc:wd:lastLeader', String(Date.now()), 'EX', 86400 * 7);
    for (const r of rules) {
      const minutes = Number(r.params?.minutes) || 2;
      const key = `${r.id}:worker`;
      const [open] = await db()<any[]>`select id, title from incidents where key = ${key} and resolved_at is null`;
      const down = !leaderAlive && Date.now() - (lastSeen || started) > minutes * 60_000;
      if (down && !open) {
        const [inc] = await db()<any[]>`insert into incidents (key, type, severity, title, details) values (${key}, 'worker_down', 'critical', 'Veri motoru çalışmıyor', ${db().json({ since: lastSeen })}) returning id`;
        await deliver(r, inc.id, 'fire', 'Veri motoru çalışmıyor', `Veri motorundan (worker) ${minutes} dakikadan uzun süredir sinyal alınamıyor. Canlı fiyatlar güncellenmiyor olabilir. Dokploy üzerinden worker servisini kontrol edin.`);
      } else if (!down && open) {
        await db()`update incidents set resolved_at = now() where id = ${open.id}`;
        if (r.notify_recovery) await deliver(r, open.id, 'recover', 'Düzeldi: Veri motoru çalışıyor', 'Veri motoru tekrar çalışıyor.');
      }
    }
  } catch (e) {
    logger.warn({ err: (e as Error).message }, 'Bekçi kontrolü hatası');
  }
}

async function main() {
  await waitForDb();
  await waitForRedis();
  await migrate();
  await syncRules().catch(() => {});
  const token = await ensureSetupToken();
  if (token) {
    logger.warn('==================================================================');
    logger.warn(`İLK KURULUM KODU: ${token}`);
    logger.warn('Paneli açın ve bu kodla ilk yönetici hesabını oluşturun.');
    logger.warn('==================================================================');
  }
  await onBus((ev) => {
    if (ev.t === 'settings.changed') invalidateSettings(ev.group);
    if (ev.t === 'markets.changed') void loadCustomHolidays().catch(() => {});
  });
  const app = await buildAdminApp();
  const port = cfg.PORT ?? 3000;
  await app.listen({ host: cfg.HOST, port });
  logger.info({ port }, 'Yönetim paneli dinliyor');
  logEvent({ level: 'info', category: 'system', message: 'Yönetim servisi başladı' });

  const hb = setInterval(() => {
    const mem = memoryUsage();
    void redis().set(K.heartbeat('admin', cfg.instanceId), JSON.stringify({ svc: 'admin', instance: cfg.instanceId, startedAt: started, at: Date.now(), rssMb: Math.round(mem.rss / 1048576), heapMb: Math.round(mem.heapUsed / 1048576) }), 'EX', 20).catch(() => {});
  }, 5000);
  const wd = setInterval(() => void watchdog(), 30_000);

  const shutdown = async (signal: string) => {
    logger.info({ signal }, 'Yönetim servisi kapanıyor');
    clearInterval(hb);
    clearInterval(wd);
    await app.close().catch(() => {});
    await flushEvents();
    await closeQueues();
    await closeBus();
    await closeRedis();
    await closeDb();
    process.exit(0);
  };
  process.on('SIGTERM', () => void shutdown('SIGTERM'));
  process.on('SIGINT', () => void shutdown('SIGINT'));
}

process.on('unhandledRejection', (err) => logger.error({ err }, 'Yakalanmamış söz reddi'));
main().catch((err) => {
  logger.fatal({ err }, 'Yönetim servisi başlatılamadı');
  process.exit(1);
});
