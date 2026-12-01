import type { FastifyReply, FastifyRequest } from 'fastify';
import { ipInRanges } from '../core/ip';
import { redis } from '../core/redis';
import { publishAlert } from '../core/alerts';
import { state, originAllowed, type KeyInfo } from './state';
import { countKey, offend } from './protection';

declare module 'fastify' {
  interface FastifyRequest { mcIp: string; mcKey: KeyInfo | null; mcStart: number }
}

export class ApiError extends Error {
  constructor(public status: number, public code: string, message: string, public headers?: Record<string, string>) { super(message); }
}

export function extractKey(req: FastifyRequest): string | null {
  const auth = req.headers.authorization;
  if (auth && /^Bearer\s+/i.test(auth)) return auth.replace(/^Bearer\s+/i, '').trim();
  const h = req.headers['x-api-key'];
  if (typeof h === 'string' && h) return h.trim();
  const q = (req.query as any)?.apikey ?? (req.query as any)?.key;
  if (typeof q === 'string' && q) return q.trim();
  const p = (req.params as any)?.key;
  if (typeof p === 'string' && p) return p.trim();
  return null;
}

/** API anahtarını doğrular ve dakika/gün limitlerini uygular. */
export async function authenticate(req: FastifyRequest, reply: FastifyReply, scope: string): Promise<KeyInfo> {
  const raw = extractKey(req);
  if (!raw) throw new ApiError(401, 'MISSING_KEY', 'API anahtarı gerekli (Authorization: Bearer <anahtar>)');
  const key = await state.resolveKey(raw);
  const ip = req.mcIp;
  if (!key) {
    await offend(ip, 'bad_key', { path: req.url, keyPrefix: raw.slice(0, 14) });
    throw new ApiError(401, 'INVALID_KEY', 'Geçersiz API anahtarı');
  }
  if (key.status !== 'active') throw new ApiError(401, 'KEY_REVOKED', 'Bu API anahtarı iptal edilmiş');
  if (key.expiresAt && key.expiresAt < Date.now()) throw new ApiError(401, 'KEY_EXPIRED', 'Bu API anahtarının süresi dolmuş');
  if (key.projectStatus !== 'active') throw new ApiError(403, 'PROJECT_PAUSED', 'Proje duraklatılmış');
  if (key.allowedIps.length && !ipInRanges(ip, key.allowedIps)) throw new ApiError(403, 'IP_NOT_ALLOWED', 'Bu IP adresi bu anahtar için izinli değil');
  if (key.type === 'public') {
    const origin = (req.headers.origin as string | undefined) ?? (req.headers.referer ? safeOrigin(req.headers.referer as string) : undefined);
    const appId = req.headers['x-app-id'] as string | undefined;
    if (!originAllowed(origin, key.allowedOrigins, appId)) {
      await offend(ip, 'origin', { path: req.url, projectId: key.projectId });
      throw new ApiError(403, 'ORIGIN_NOT_ALLOWED', 'Bu site/uygulama bu anahtarı kullanamaz');
    }
    if (origin) {
      reply.header('access-control-allow-origin', origin);
      reply.header('vary', 'Origin');
      reply.header('access-control-expose-headers', 'ratelimit-limit, ratelimit-remaining, ratelimit-reset, retry-after');
    }
  }
  if (scope && !key.scopes.includes(scope)) throw new ApiError(403, 'SCOPE', `Bu anahtarın "${scope}" yetkisi yok`);
  const c = await countKey(key.id);
  reply.header('ratelimit-limit', String(key.limits.rpm));
  reply.header('ratelimit-remaining', String(Math.max(0, key.limits.rpm - c.rpm)));
  reply.header('ratelimit-reset', String(Math.max(0, c.resetMin - Math.floor(Date.now() / 1000))));
  if (c.rpm > key.limits.rpm || c.rpd > key.limits.rpd) {
    const daily = c.rpd > key.limits.rpd;
    const retry = daily ? c.resetDay - Math.floor(Date.now() / 1000) : c.resetMin - Math.floor(Date.now() / 1000);
    if (c.rpm > key.limits.rpm * 1.2) await offend(ip, 'rate_key', { path: req.url, projectId: key.projectId });
    void notifyLimit(key, daily);
    throw new ApiError(429, 'RATE_LIMITED', daily ? 'Günlük istek limiti doldu' : 'Dakikalık istek limiti aşıldı', { 'retry-after': String(Math.max(1, retry)) });
  }
  req.mcKey = key;
  state.touchKey(key.id, ip);
  return key;
}

async function notifyLimit(key: KeyInfo, daily: boolean) {
  const window = daily ? new Date().toISOString().slice(0, 10) : String(Math.floor(Date.now() / 3600_000));
  const ok = await redis().set(`mc:limitnote:${key.projectId}:${daily ? 'd' : 'm'}:${window}`, '1', 'EX', daily ? 86400 : 3600, 'NX');
  if (ok !== 'OK') return;
  await publishAlert({
    type: 'project_limit', key: `${key.projectId}:${daily ? 'day' : 'minute'}`, title: `${key.projectName} ${daily ? 'günlük' : 'dakikalık'} limite ulaştı`,
    text: `${key.projectName} projesi ${daily ? `günlük ${key.limits.rpd}` : `dakikalık ${key.limits.rpm}`} istek limitine ulaştı. Gerekirse panelden limiti artırın.`,
    match: { projectId: key.projectId },
  });
}

function safeOrigin(ref: string) { try { return new URL(ref).origin; } catch { return undefined; } }
