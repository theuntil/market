import './service-name';
import cluster from 'node:cluster';
import { memoryUsage } from 'node:process';
import { config } from '../core/config';
import { db, migrate, waitForDb, closeDb } from '../core/db';
import { K, redis, waitForRedis, closeRedis } from '../core/redis';
import { closeBus } from '../core/bus';
import { flushEvents } from '../core/events';
import { logger } from '../core/logger';
import { buildGatewayApp } from './app';
import { state } from './state';
import { flushUsage, wsStats } from './usage';

const cfg = config();

/**
 * Dış API. Çok çekirdekli kullanım için cluster modunda N süreç açılır (GATEWAY_WORKERS).
 * Süreçler durum tutmaz; ortak durum Redis ve PostgreSQL'dedir. Yatay ölçeklemede kopya sayısı artırılır.
 */
if (cluster.isPrimary && cfg.gatewayWorkers > 1) {
  (async () => {
    await waitForDb();
    await waitForRedis();
    await migrate();
    logger.info({ workers: cfg.gatewayWorkers }, 'Gateway süreçleri başlatılıyor');
    for (let i = 0; i < cfg.gatewayWorkers; i++) cluster.fork();
    let stopping = false;
    cluster.on('exit', (w, code) => {
      if (stopping) return;
      logger.warn({ pid: w.process.pid, code }, 'Gateway süreci kapandı, yeniden başlatılıyor');
      setTimeout(() => cluster.fork(), 1000);
    });
    const stop = () => { stopping = true; for (const w of Object.values(cluster.workers ?? {})) w?.process.kill('SIGTERM'); setTimeout(() => process.exit(0), 8000).unref(); };
    process.on('SIGTERM', stop);
    process.on('SIGINT', stop);
  })().catch((err) => { logger.fatal({ err }, 'Gateway başlatılamadı'); process.exit(1); });
} else {
  void startWorker();
}

async function startWorker() {
  try {
    await waitForDb();
    await waitForRedis();
    if (cluster.isPrimary) await migrate();
    await state.init();
    const app = await buildGatewayApp();
    const port = cfg.PORT ?? 3001;
    await app.listen({ host: cfg.HOST, port });
    logger.info({ port, pid: process.pid }, 'Gateway dinliyor');
    const started = Date.now();
    const id = `${cfg.instanceId}-${process.pid}`;
    const usageTimer = setInterval(() => void flushUsage(), 15_000);
    const hbTimer = setInterval(async () => {
      const mem = memoryUsage();
      const counters = wsStats.takeCounters();
      await redis().set(K.heartbeat('gateway', id), JSON.stringify({ svc: 'gateway', instance: id, pid: process.pid, startedAt: started, at: Date.now(), rssMb: Math.round(mem.rss / 1048576), heapMb: Math.round(mem.heapUsed / 1048576), wsConnections: wsStats.connections, wsOut: counters.out, wsIn: counters.in }), 'EX', 20).catch(() => {});
      const ts = new Date(Math.floor(Date.now() / 60000) * 60000);
      if (counters.out || counters.in) {
        await db()`insert into metrics_minutely (ts, name, labels, value) values (${ts}, 'ws.out', '', ${counters.out}), (${ts}, 'ws.in', '', ${counters.in})
          on conflict (ts, name, labels) do update set value = metrics_minutely.value + excluded.value`.catch(() => {});
      }
    }, 5000);
    const shutdown = async () => {
      clearInterval(usageTimer);
      clearInterval(hbTimer);
      await app.close().catch(() => {});
      await flushUsage();
      await flushEvents();
      await redis().del(K.heartbeat('gateway', id)).catch(() => {});
      await closeBus();
      await closeRedis();
      await closeDb();
      process.exit(0);
    };
    process.on('SIGTERM', () => void shutdown());
    process.on('SIGINT', () => void shutdown());
  } catch (err) {
    logger.fatal({ err }, 'Gateway süreci başlatılamadı');
    process.exit(1);
  }
}

process.on('unhandledRejection', (err) => logger.error({ err }, 'Yakalanmamış söz reddi'));
