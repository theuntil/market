import type { Redis } from 'ioredis';
import { K, createSubscriber, redis } from './redis';
import { logger } from './logger';

/**
 * Servisler arası olay yolu. Panelde bir ayar değiştiğinde motor (worker) ve dış API (gateway)
 * yeniden yükleme yapar; böylece hiçbir değişiklik için servisi yeniden başlatmak gerekmez.
 */
export type BusEvent =
  | { t: 'providers.changed'; id?: number }
  | { t: 'symbols.changed'; ids?: number[] }
  | { t: 'settings.changed'; group: string }
  | { t: 'projects.changed'; id?: string }
  | { t: 'keys.changed'; id?: string; hash?: string }
  | { t: 'news.changed'; id?: number }
  | { t: 'notify.changed' }
  | { t: 'backfill.requested'; jobId: string }
  | { t: 'news.run'; id: number }
  | { t: 'catalog.sync'; id?: number }
  | { t: 'markets.changed' }
  | { t: 'history.check'; ids?: number[] }
  | { t: 'security.changed' }
  | { t: 'engine.command'; cmd: string; args?: Record<string, unknown> };

export async function publish(ev: BusEvent) {
  try {
    await redis().publish(K.bus, JSON.stringify(ev));
  } catch (err) {
    logger.warn({ err: (err as Error).message, ev: ev.t }, 'Olay yayınlanamadı');
  }
}

type Handler = (ev: BusEvent) => void | Promise<void>;
let sub: Redis | null = null;
const handlers = new Set<Handler>();

export async function onBus(handler: Handler) {
  handlers.add(handler);
  if (!sub) {
    sub = createSubscriber();
    await sub.subscribe(K.bus);
    sub.on('message', (_ch, msg) => {
      let ev: BusEvent;
      try { ev = JSON.parse(msg); } catch { return; }
      for (const h of handlers) {
        Promise.resolve(h(ev)).catch((err) => logger.error({ err, ev: ev.t }, 'Olay işleyici hatası'));
      }
    });
  }
  return () => handlers.delete(handler);
}

export async function closeBus() {
  if (sub) await sub.quit().catch(() => {});
  sub = null;
  handlers.clear();
}
