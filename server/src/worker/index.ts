import './service-name';
import { Worker, type Job } from 'bullmq';
import { memoryUsage } from 'node:process';
import { config } from '../core/config';
import { db, migrate, waitForDb, closeDb } from '../core/db';
import { K, bullConnection, createSubscriber, redis, waitForRedis, closeRedis } from '../core/redis';
import { onBus, closeBus } from '../core/bus';
import { startCatalogScheduler } from './catalog-runner';
import { QUEUES, closeQueues } from '../core/queues';
import { randomToken } from '../core/crypto';
import { logger } from '../core/logger';
import { logEvent, flushEvents } from '../core/events';
import { invalidateSettings } from '../core/settings';
import { deliver } from '../core/alerts';
import { ipApiBlock, ipApiUnblock, IpApiError, type RemoteDuration } from '../core/ipapi';
import { Engine } from './engine';
import { runBackfill } from './backfill';
import { AlertRunner } from './alerts';
import { runBackup, runRetention, startScheduler } from './maintenance';
import { invalidateNewsMatcher, retagNews, runNewsSource, startNewsScheduler } from './news-runner';
import { startHistoryKeeper } from './history-keeper';
import { loadCustomHolidays } from '../core/market-store';

const cfg = config();
const LOCK_TTL = 15_000;
const token = randomToken(16);
let leader = false;
let engine: Engine | null = null;
let alerts: AlertRunner | null = null;
const stoppers: (() => void)[] = [];
const workers: Worker[] = [];
let shuttingDown = false;

async function tryLead() {
  const r = redis();
  if (leader) {
    const ok = await r.eval(`if redis.call('get', KEYS[1]) == ARGV[1] then return redis.call('pexpire', KEYS[1], ARGV[2]) else return 0 end`, 1, K.engineLock, token, LOCK_TTL);
    if (!ok) { logger.warn('Motor liderliği kaybedildi'); await stepDown(); }
    return;
  }
  const res = await r.set(K.engineLock, token, 'PX', LOCK_TTL, 'NX');
  if (res === 'OK') await becomeLeader();
}

async function becomeLeader() {
  leader = true;
  logger.info({ instance: cfg.instanceId }, 'Bu worker motor lideri oldu');
  if (cfg.WORKER_MODE !== 'collector') {
    engine = new Engine();
    await engine.start();
    alerts = new AlertRunner();
    await alerts.start();
  }
}

async function stepDown() {
  leader = false;
  await engine?.stop().catch(() => {});
  await alerts?.stop().catch(() => {});
  engine = null;
  alerts = null;
}

/** IP API için özel tekrar deneme: 429 → 60 sn, 5xx → 1, 5, 15, 60 dk (doküman Bölüm 9 kural 6). */
function ipapiBackoff(attemptsMade: number, _type: string | undefined, err: Error | undefined) {
  if (err instanceof IpApiError && err.retryAfterMs) return err.retryAfterMs;
  return [60_000, 5 * 60_000, 15 * 60_000, 60 * 60_000, 60 * 60_000][Math.min(attemptsMade - 1, 4)];
}

function startWorkers() {
  const conn = () => bullConnection();
  workers.push(new Worker(QUEUES.backfill, async (job: Job) => runBackfill(job.data.jobId, engine), { connection: conn(), concurrency: 3 }));
  workers.push(new Worker(QUEUES.ipapi, async (job: Job) => {
    const sql = db();
    const [b] = await sql<any[]>`select * from ip_blocks where id = ${job.data.blockId}`;
    if (!b) return;
    try {
      if (job.name === 'block') {
        if (b.lifted_at) return;
        const res = await ipApiBlock(b.ip, b.remote_duration as RemoteDuration);
        await sql`update ip_blocks set remote_status = 'synced', remote_error = ${res.cloudflare && res.cloudflare !== 'senkronize' ? `Cloudflare: ${res.cloudflare}` : null}, remote_synced_at = now() where id = ${b.id}`;
        logEvent({ level: 'info', category: 'security', message: `${b.ip} sunucu ve Cloudflare seviyesinde engellendi (${b.remote_duration})` });
      } else {
        await ipApiUnblock(b.ip);
        await sql`update ip_blocks set remote_status = 'removed', remote_error = null where id = ${b.id}`;
        logEvent({ level: 'info', category: 'security', message: `${b.ip} sunucu/Cloudflare engeli kaldırıldı` });
      }
    } catch (err) {
      const e = err as IpApiError;
      await sql`update ip_blocks set remote_status = ${e.retryable ? (job.name === 'block' ? 'pending' : 'removing') : 'failed'}, remote_error = ${e.message} where id = ${b.id}`;
      if (!e.retryable) {
        logEvent({ level: 'error', category: 'security', message: `IP API ${job.name === 'block' ? 'engelleme' : 'kaldırma'} reddedildi (${b.ip}): ${e.message}`, details: { status: e.status } });
        return; // 400/401/403: tekrar denenmez (yanlış anahtar tüm projeleri kilitler)
      }
      throw err;
    }
  }, { connection: conn(), concurrency: 1, limiter: { max: 1, duration: 1000 }, settings: { backoffStrategy: ipapiBackoff } }));
  workers.push(new Worker(QUEUES.notify, async (job: Job) => {
    const [rule] = await db()<any[]>`select * from notify_rules where id = ${job.data.ruleId}`;
    if (!rule) return;
    const res = await deliver(rule, job.data.incidentId ?? null, job.data.kind, job.data.subject, job.data.text, String(job.id ?? ''));
    // Yalnızca tekrar denenebilir hatalarda (ağ, 429, 5xx) iş yeniden denenir; kabul edilenler ikinci kez gönderilmez
    if (res.retryable > 0) throw new Error(`${res.retryable} bildirim geçici bir hata nedeniyle gönderilemedi; tekrar denenecek`);
    await db()`update notify_rules set last_fired_at = now() where id = ${rule.id}`;
  }, { connection: conn(), concurrency: 4 }));
  workers.push(new Worker(QUEUES.maintenance, async (job: Job) => {
    if (job.name === 'backup') await runBackup();
    else if (job.name === 'retention') await runRetention();
    else if (job.name === 'news') return runNewsSource(Number(job.data.id));
  }, { connection: conn(), concurrency: 1 }));
  for (const w of workers) w.on('failed', (job, err) => logger.warn({ queue: w.name, job: job?.name, err: err.message }, 'İş başarısız'));
}

async function heartbeat() {
  const mem = memoryUsage();
  const payload = {
    svc: 'worker', instance: cfg.instanceId, leader, mode: cfg.WORKER_MODE, pid: process.pid,
    startedAt: started, at: Date.now(), rssMb: Math.round(mem.rss / 1048576), heapMb: Math.round(mem.heapUsed / 1048576),
    engine: engine?.stats() ?? null,
  };
  await redis().set(K.heartbeat('worker', cfg.instanceId), JSON.stringify(payload), 'EX', 20).catch(() => {});
}

const started = Date.now();

async function main() {
  await waitForDb();
  await waitForRedis();
  await migrate();
  logger.info({ instance: cfg.instanceId, mode: cfg.WORKER_MODE }, 'Worker başlıyor');
  startWorkers();
  const catalog = startCatalogScheduler(() => leader);
  stoppers.push(catalog.stop);
  await loadCustomHolidays().catch((e) => logger.warn({ err: (e as Error).message }, 'Özel piyasa günleri yüklenemedi'));
  const keeper = startHistoryKeeper(() => leader);
  stoppers.push(keeper.stop);
  // Anahtar kelimeler değişince son 30 günün haberlerini yeniden eşle (60 sn gecikmeli, birleştirilmiş)
  let retagTimer: NodeJS.Timeout | null = null;
  const scheduleRetag = (days = 30) => {
    if (retagTimer) clearTimeout(retagTimer);
    retagTimer = setTimeout(() => {
      retagTimer = null;
      if (!leader) return;
      void retagNews(days).then((n) => { if (n) logger.info({ n }, 'Haber eşleşmeleri güncellendi'); }).catch((e) => logger.warn({ err: (e as Error).message }, 'Haber yeniden eşleme hatası'));
    }, 60_000);
  };
  stoppers.push(() => { if (retagTimer) clearTimeout(retagTimer); });
  // İlk kurulum/yükseltme: birincil eşleşmesi hiç hesaplanmamış haberler varsa bir kez yeniden eşle
  setTimeout(() => {
    if (!leader) return;
    void db()`select exists (select 1 from news_items where primary_symbols = '{}' and symbols <> '{}' and published_at > now() - interval '120 days') as e`
      .then(([r]) => { if (r?.e) scheduleRetag(120); }).catch(() => {});
  }, 30_000);
  await onBus(async (ev) => {
    if (ev.t === 'settings.changed') { invalidateSettings(ev.group); if (ev.group === 'data') engine?.requestReload('settings'); }
    if (ev.t === 'providers.changed') { engine?.requestReload('providers'); void catalog.providerChanged(ev.id); if (leader) void keeper.sourcesChanged(); }
    if (ev.t === 'symbols.changed') { engine?.requestReload('symbols'); invalidateNewsMatcher(); scheduleRetag(); if (leader) void keeper.sourcesChanged(ev.ids); }
    if (ev.t === 'markets.changed') { await loadCustomHolidays().catch(() => {}); engine?.requestReload('symbols'); }
    if (ev.t === 'history.check' && leader) void keeper.trigger(ev.ids);
    if (ev.t === 'engine.command' && ev.cmd === 'seedQuote' && engine) void engine.seedQuote(Number(ev.args?.id)).catch(() => {});
    if (ev.t === 'catalog.sync') catalog.trigger();
  });
  const ingestSub = createSubscriber();
  await ingestSub.subscribe(K.ingest);
  ingestSub.on('message', (_c, msg) => {
    try {
      const m = JSON.parse(msg) as { pid: number; ticks: any[] };
      engine?.ingestExternal(m.pid, m.ticks);
    } catch { /* yok say */ }
  });
  stoppers.push(() => void ingestSub.quit());
  await tryLead();
  const lockTimer = setInterval(() => void tryLead().catch((e) => logger.warn({ err: e.message }, 'Liderlik kontrolü hatası')), 5000);
  stoppers.push(() => clearInterval(lockTimer));
  const hb = setInterval(() => void heartbeat(), 5000);
  stoppers.push(() => clearInterval(hb));
  void heartbeat();
  stoppers.push(startScheduler(() => leader));
  stoppers.push(startNewsScheduler(() => leader));
}

async function shutdown(signal: string) {
  if (shuttingDown) return;
  shuttingDown = true;
  logger.info({ signal }, 'Worker kapanıyor');
  for (const s of stoppers) s();
  await Promise.all(workers.map((w) => w.close().catch(() => {})));
  const wasLeader = leader;
  await stepDown();
  if (wasLeader) await redis().eval(`if redis.call('get', KEYS[1]) == ARGV[1] then return redis.call('del', KEYS[1]) else return 0 end`, 1, K.engineLock, token).catch(() => {});
  await redis().del(K.heartbeat('worker', cfg.instanceId)).catch(() => {});
  await flushEvents();
  await closeQueues();
  await closeBus();
  await closeRedis();
  await closeDb();
  process.exit(0);
}

process.on('SIGTERM', () => void shutdown('SIGTERM'));
process.on('SIGINT', () => void shutdown('SIGINT'));
process.on('unhandledRejection', (err) => logger.error({ err }, 'Yakalanmamış söz reddi'));
process.on('uncaughtException', (err) => { logger.fatal({ err }, 'Yakalanmamış hata'); void shutdown('uncaughtException'); });

main().catch((err) => {
  logger.fatal({ err }, 'Worker başlatılamadı');
  process.exit(1);
});
