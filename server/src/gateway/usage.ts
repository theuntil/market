import { db } from '../core/db';
import { LAT_BUCKETS, bucketIndex, ANON_PROJECT } from '../core/usage';
import { logger } from '../core/logger';

/** Kullanım ölçümü: her istek bellekte dakikalık toplanır, 15 sn'de bir veritabanına toplu yazılır. */
interface Agg { count: number; bytes: number; lat: number; hist: number[] }
const buf = new Map<string, Agg>();
let ws = { connections: 0, messagesOut: 0, messagesIn: 0 };

export function record(projectId: string | null, endpoint: string, status: number, ms: number, bytes: number) {
  const minute = Math.floor(Date.now() / 60000) * 60000;
  const cls = Math.min(5, Math.max(2, Math.floor(status / 100)));
  const key = `${minute}|${projectId ?? ANON_PROJECT}|${endpoint}|${cls}`;
  let a = buf.get(key);
  if (!a) { a = { count: 0, bytes: 0, lat: 0, hist: new Array(LAT_BUCKETS.length).fill(0) }; buf.set(key, a); }
  a.count++;
  a.bytes += bytes;
  a.lat += ms;
  a.hist[bucketIndex(ms)]++;
}

export const wsStats = {
  connect() { ws.connections++; },
  disconnect() { ws.connections = Math.max(0, ws.connections - 1); },
  out(n = 1) { ws.messagesOut += n; },
  in(n = 1) { ws.messagesIn += n; },
  get connections() { return ws.connections; },
  takeCounters() { const r = { out: ws.messagesOut, in: ws.messagesIn }; ws.messagesOut = 0; ws.messagesIn = 0; return r; },
};

export async function flushUsage() {
  if (!buf.size) return;
  const entries = [...buf.entries()];
  buf.clear();
  const rows = entries.map(([k, a]) => {
    const [ts, project_id, endpoint, cls] = k.split('|');
    return { ts: new Date(Number(ts)), project_id, endpoint, status_class: Number(cls), count: a.count, bytes: a.bytes, lat_sum: a.lat, lat_hist: a.hist };
  });
  try {
    await db()`insert into usage_minutely ${db()(rows, 'ts', 'project_id', 'endpoint', 'status_class', 'count', 'bytes', 'lat_sum', 'lat_hist')}
      on conflict (ts, project_id, endpoint, status_class) do update set count = usage_minutely.count + excluded.count, bytes = usage_minutely.bytes + excluded.bytes,
      lat_sum = usage_minutely.lat_sum + excluded.lat_sum, lat_hist = int_array_add(usage_minutely.lat_hist, excluded.lat_hist)`;
  } catch (e) {
    logger.warn({ err: (e as Error).message }, 'Kullanım verisi yazılamadı');
  }
}
