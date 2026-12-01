import { db } from '../core/db';
import { K, redis } from '../core/redis';
import { createBlock } from '../core/blocks';
import { ipInRanges, PRIVATE_RANGES } from '../core/ip';
import { logger } from '../core/logger';
import { state } from './state';

/**
 * Akıllı engelleme. Her IP için şüphe puanı tutulur (5 dakikalık yarı ömürle söner).
 * Puan eşiği aşınca IP uygulama seviyesinde engellenir; aynı IP tekrar ederse (ayarlıysa)
 * sunucu + Cloudflare seviyesine (IP Management API) yükseltilir.
 */
export type Offense = 'rate_ip' | 'rate_key' | 'bad_key' | 'not_found' | 'bad_request' | 'ws_abuse' | 'scan' | 'origin';

const POINTS: Record<Offense, number> = { rate_ip: 8, rate_key: 2, bad_key: 6, not_found: 1, bad_request: 3, ws_abuse: 15, scan: 25, origin: 4 };
const HALF_LIFE_MS = 5 * 60_000;
const recentEvents = new Map<string, number>();
const blocking = new Set<string>();

setInterval(() => { const cut = Date.now() - 15_000; for (const [k, t] of recentEvents) if (t < cut) recentEvents.delete(k); }, 15_000).unref();

const SCORE_LUA = `
local v = redis.call('HMGET', KEYS[1], 's', 't')
local s = tonumber(v[1]) or 0
local t = tonumber(v[2]) or tonumber(ARGV[2])
local dt = tonumber(ARGV[2]) - t
s = s * math.pow(0.5, dt / tonumber(ARGV[3])) + tonumber(ARGV[1])
redis.call('HSET', KEYS[1], 's', tostring(s), 't', ARGV[2])
redis.call('PEXPIRE', KEYS[1], 3600000)
return tostring(s)`;

export function exempt(ip: string) {
  return ipInRanges(ip, PRIVATE_RANGES) || state.isAllowed(ip);
}

/** Loglara yazılmadan önce adresteki anahtarları gizler (?apikey=, /udf/k/<anahtar>, ?token=). */
export function sanitizePath(url: string | undefined | null): string | undefined {
  if (!url) return undefined;
  const i = url.indexOf('?');
  const path = (i >= 0 ? url.slice(0, i) : url).replace(/^\/udf\/k\/[^/]+/, '/udf/k/***');
  if (i < 0) return path;
  const params = new URLSearchParams(url.slice(i + 1));
  for (const k of [...params.keys()]) if (/^(api_?key|key|token|apikey|access_token)$/i.test(k)) params.set(k, '***');
  const q = params.toString();
  return q ? `${path}?${q}` : path;
}

export async function offend(ip: string, kind: Offense, ctx: { path?: string; projectId?: string | null; keyPrefix?: string | null; details?: Record<string, unknown> } = {}) {
  const p = state.protection;
  if (!p?.enabled || exempt(ip)) return;
  ctx = { ...ctx, path: sanitizePath(ctx.path) };
  const dedupeKey = `${ip}|${kind}`;
  const seen = recentEvents.get(dedupeKey);
  if (!seen) {
    recentEvents.set(dedupeKey, Date.now());
    db()`insert into security_events (ip, kind, project_id, key_prefix, path, details) values (${ip}, ${kind}, ${ctx.projectId ?? null}, ${ctx.keyPrefix ?? null}, ${ctx.path?.slice(0, 300) ?? null}, ${ctx.details ? db().json(ctx.details as any) : null})`.catch(() => {});
  }
  try {
    const score = Number(await redis().eval(SCORE_LUA, 1, K.ipScore(ip), POINTS[kind], Date.now(), HALF_LIFE_MS));
    if (score >= p.scoreThreshold && p.mode === 'block' && !blocking.has(ip) && !state.isBlocked(ip)) {
      blocking.add(ip);
      try { await autoBlock(ip, score, kind); } finally { setTimeout(() => blocking.delete(ip), 10_000); }
    }
  } catch (e) {
    logger.warn({ err: (e as Error).message }, 'Puanlama hatası');
  }
}

async function autoBlock(ip: string, score: number, kind: Offense) {
  // Aynı anda birden fazla gateway süreci engellemeye çalışmasın
  const lockKey = `mc:blocklock:${ip}`;
  const lock = await redis().set(lockKey, '1', 'EX', 30, 'NX');
  if (lock !== 'OK') return;
  try {
    // Başka bir süreç az önce engellediyse ikinci kayıt açılmaz
    const [active] = await db()`select 1 from ip_blocks where ip = ${ip} and lifted_at is null and (expires_at is null or expires_at > now()) limit 1`;
    if (active) { state.blocked.add(ip); return; }
    await autoBlockLocked(ip, score, kind);
  } finally {
    await redis().del(lockKey).catch(() => {});
  }
}

async function autoBlockLocked(ip: string, score: number, kind: Offense) {
  const p = state.protection;
  let level: 'app' | 'server' = 'app';
  let minutes: number | null = p.blockMinutes;
  if (p.escalate.enabled) {
    const [{ n }] = await db()<{ n: number }[]>`select count(*)::int as n from ip_blocks where ip = ${ip} and source = 'auto' and created_at > now() - make_interval(hours => ${p.escalate.windowHours})`;
    if (n + 1 >= p.escalate.offenses) {
      level = 'server';
      minutes = p.escalate.duration === 'permanent' ? null : p.escalate.duration === '30m' ? 30 : p.escalate.duration === '24h' ? 1440 : 10080;
    }
  }
  const reasonMap: Record<Offense, string> = {
    rate_ip: 'aşırı istek', rate_key: 'anahtar limitini zorlama', bad_key: 'geçersiz anahtar denemeleri', not_found: 'tarama (çok sayıda 404)',
    bad_request: 'hatalı istekler', ws_abuse: 'WebSocket kötüye kullanımı', scan: 'zafiyet taraması', origin: 'izinsiz köken',
  };
  try {
    state.blocked.add(ip);
    await createBlock({ ip, level, minutes, reason: `Akıllı engelleme: ${reasonMap[kind]} (puan ${Math.round(score)})`, source: 'auto', score, details: { trigger: kind } });
  } catch (e) {
    // Sunucu seviyesi reddedilirse (korunan IP vb.) uygulama seviyesinde engelle
    if (level === 'server') await createBlock({ ip, level: 'app', minutes: p.blockMinutes, reason: `Akıllı engelleme: ${reasonMap[kind]}`, source: 'auto', score }).catch(() => {});
    else logger.warn({ err: (e as Error).message, ip }, 'Otomatik engelleme başarısız');
  }
}

/** Bilinen zafiyet tarayıcı yolları (anında yüksek puan). */
const SCAN_PATTERNS = /(\/\.env|\/\.git|wp-admin|wp-login|phpmyadmin|\/\.aws|\/etc\/passwd|\/vendor\/phpunit|\/cgi-bin|\.php(\?|$)|\/actuator|\/server-status|\/\.ds_store|\/boaform|\/HNAP1)/i;
export function looksLikeScan(path: string) { return SCAN_PATTERNS.test(path); }

/** IP başına saniye/dakika sayacı (Redis, tüm gateway süreçleri ortak). */
export async function countIp(ip: string): Promise<{ rps: number; rpm: number }> {
  const now = Date.now();
  const s = Math.floor(now / 1000);
  const m = Math.floor(now / 60000);
  const r = redis();
  const res = await r.multi()
    .incr(`mc:ipr:s:${ip}:${s}`).expire(`mc:ipr:s:${ip}:${s}`, 3)
    .incr(`mc:ipr:m:${ip}:${m}`).expire(`mc:ipr:m:${ip}:${m}`, 120)
    .exec();
  return { rps: Number(res?.[0]?.[1] ?? 0), rpm: Number(res?.[2]?.[1] ?? 0) };
}

/** Anahtar başına dakika/gün sayacı. */
export async function countKey(keyId: string): Promise<{ rpm: number; rpd: number; resetMin: number; resetDay: number }> {
  const now = Date.now();
  const m = Math.floor(now / 60000);
  const d = new Date().toISOString().slice(0, 10);
  const r = redis();
  const res = await r.multi()
    .incr(K.rate('k', keyId, `m${m}`)).expire(K.rate('k', keyId, `m${m}`), 120)
    .incr(K.rate('k', keyId, `d${d}`)).expire(K.rate('k', keyId, `d${d}`), 90000)
    .exec();
  const endOfDay = Date.UTC(new Date().getUTCFullYear(), new Date().getUTCMonth(), new Date().getUTCDate() + 1);
  return { rpm: Number(res?.[0]?.[1] ?? 0), rpd: Number(res?.[2]?.[1] ?? 0), resetMin: (m + 1) * 60, resetDay: Math.floor(endOfDay / 1000) };
}
