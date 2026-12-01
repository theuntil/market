import { db } from './db';
import { K, redis } from './redis';
import { logger } from './logger';

export type LogLevel = 'info' | 'warn' | 'error';
export type LogCategory = 'provider' | 'symbol' | 'system' | 'security' | 'auth' | 'notify' | 'ingest' | 'backfill' | 'storage' | 'news' | 'api';

export interface EventInput {
  level: LogLevel;
  category: LogCategory;
  message: string;
  providerId?: number | null;
  symbolId?: number | null;
  projectId?: string | null;
  details?: Record<string, unknown> | null;
}

interface Pending extends EventInput { ts: Date; count: number }

/**
 * Olay günlüğü: panelde görünen, filtrelenebilen kayıtlar. Yazımlar tamponlanır ve toplu eklenir;
 * aynı olay 30 saniye içinde tekrarlanırsa tek satırda sayaç artırılır (log taşmasını önler).
 */
const buffer: Pending[] = [];
const dedupe = new Map<string, Pending>();
let timer: NodeJS.Timeout | null = null;

function keyOf(e: EventInput) {
  return `${e.level}|${e.category}|${e.providerId ?? ''}|${e.symbolId ?? ''}|${e.message}`;
}

export function logEvent(e: EventInput) {
  const k = keyOf(e);
  const existing = dedupe.get(k);
  if (existing) {
    existing.count++;
    return;
  }
  const p: Pending = { ...e, ts: new Date(), count: 1 };
  dedupe.set(k, p);
  buffer.push(p);
  const log = e.level === 'error' ? logger.error.bind(logger) : e.level === 'warn' ? logger.warn.bind(logger) : logger.info.bind(logger);
  log({ cat: e.category, providerId: e.providerId, symbolId: e.symbolId, ...(e.details ?? {}) }, e.message);
  if (!timer) timer = setTimeout(() => void flushEvents(), 1000);
  if (buffer.length > 500) void flushEvents();
}

setInterval(() => {
  const cutoff = Date.now() - 30_000;
  for (const [k, v] of dedupe) if (v.ts.getTime() < cutoff) dedupe.delete(k);
}, 10_000).unref();

export async function flushEvents() {
  if (timer) { clearTimeout(timer); timer = null; }
  if (!buffer.length) return;
  const items = buffer.splice(0, buffer.length);
  const rows = items.map((e) => ({
    ts: e.ts,
    level: e.level,
    category: e.category,
    message: e.message.slice(0, 1000),
    provider_id: e.providerId ?? null,
    symbol_id: e.symbolId ?? null,
    project_id: e.projectId ?? null,
    count: e.count,
    details: e.details ? JSON.parse(JSON.stringify(e.details)) : null,
  }));
  try {
    await db()`insert into event_logs ${db()(rows, 'ts', 'level', 'category', 'message', 'provider_id', 'symbol_id', 'project_id', 'count', 'details')}`;
    const r = redis();
    for (const row of rows) r.publish(K.logs, JSON.stringify(row)).catch(() => {});
  } catch (err) {
    logger.error({ err: (err as Error).message }, 'Olay günlüğü yazılamadı');
  }
}
