import { Redis, type RedisOptions } from 'ioredis';
import { redisConnOptions } from './conn';
import { logger } from './logger';

let main: Redis | null = null;

function opts(extra: RedisOptions = {}): RedisOptions {
  return {
    ...redisConnOptions(),
    lazyConnect: false,
    enableAutoPipelining: true,
    maxRetriesPerRequest: 3,
    retryStrategy: (times) => Math.min(times * 200, 3000),
    connectionName: `marketcore-${process.env.MC_SERVICE || 'core'}`,
    ...extra,
  };
}

export function redis(): Redis {
  if (!main) {
    main = new Redis(opts());
    main.on('error', (err) => logger.warn({ err: err.message }, 'Redis bağlantı hatası'));
  }
  return main;
}

/** Abonelik için ayrı bağlantı (pub/sub modundaki bağlantı komut çalıştıramaz). */
export function createSubscriber(): Redis {
  const r = new Redis(opts({ maxRetriesPerRequest: null, enableAutoPipelining: false }));
  r.on('error', (err) => logger.warn({ err: err.message }, 'Redis abone bağlantı hatası'));
  return r;
}

/** BullMQ bağlantı ayarları (maxRetriesPerRequest null olmak zorunda). */
export function bullConnection(): Redis {
  const r = new Redis(opts({ maxRetriesPerRequest: null, enableAutoPipelining: false }));
  r.on('error', (err) => logger.warn({ err: err.message }, 'Redis kuyruk bağlantı hatası'));
  return r;
}

export async function waitForRedis(maxSeconds = 60) {
  const started = Date.now();
  for (;;) {
    try {
      await redis().ping();
      return;
    } catch (err) {
      if (Date.now() - started > maxSeconds * 1000) throw err;
      await new Promise((r) => setTimeout(r, 1500));
    }
  }
}

export async function closeRedis() {
  if (main) await main.quit().catch(() => {});
  main = null;
}

/** Redis anahtar ve kanal adları tek yerde tanımlıdır. */
export const K = {
  quote: (code: string) => `mc:q:${code}`,
  tickChannel: (code: string) => `mc:t:${code}`,
  candleChannel: (code: string) => `mc:c:${code}`,
  newsChannel: 'mc:news',
  bus: 'mc:bus',
  logs: 'mc:logs',
  security: 'mc:sec',
  ingest: 'mc:ingest',
  heartbeat: (svc: string, id: string) => `mc:hb:${svc}:${id}`,
  heartbeatPattern: 'mc:hb:*',
  providerStatus: 'mc:pstat',
  symbolStatus: 'mc:sstat',
  plan: (providerId: number) => `mc:plan:${providerId}`,
  engineLock: 'mc:lock:engine',
  rate: (scope: string, id: string, window: string) => `mc:rl:${scope}:${id}:${window}`,
  ipScore: (ip: string) => `mc:ips:${ip}`,
  ipBlock: (ip: string) => `mc:blk:${ip}`,
  blockSet: 'mc:blocks',
  allowSet: 'mc:allow',
  wsConn: (keyId: string) => `mc:wsc:${keyId}`,
  wsConnIp: (ip: string) => `mc:wsi:${ip}`,
  loginFail: (scope: string) => `mc:lf:${scope}`,
  cfRanges: 'mc:cf:ranges',
  liveStats: 'mc:live',
};
