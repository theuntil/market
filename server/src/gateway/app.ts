import Fastify, { type FastifyInstance } from 'fastify';
import websocket from '@fastify/websocket';
import { existsSync, readFileSync } from 'node:fs';
import { resolveClientIp } from '../core/ip';
import { config } from '../core/config';
import { localFilePath } from '../core/storage';
import { logger } from '../core/logger';
import { state } from './state';
import { ApiError, authenticate } from './auth';
import { countIp, exempt, looksLikeScan, offend, sanitizePath } from './protection';
import { record } from './usage';
import v1Routes from './routes';
import udfRoutes from './udf';
import ingestRoutes from './ingest';
import wsRoutes from './ws';
import docsRoutes from './docs';

export async function buildGatewayApp(): Promise<FastifyInstance> {
  const app = Fastify({
    logger: false,
    trustProxy: false,
    bodyLimit: 256 * 1024,
    connectionTimeout: 30_000,
    requestTimeout: 30_000,
    keepAliveTimeout: 65_000,
    return503OnClosing: true,
    routerOptions: { maxParamLength: 200, ignoreTrailingSlash: true },
  });
  const trusted = config().TRUSTED_PROXIES.split(',').map((s) => s.trim()).filter(Boolean);

  await app.register(websocket, { options: { maxPayload: 64 * 1024, perMessageDeflate: false, clientTracking: false } });

  app.addHook('onRequest', async (req, reply) => {
    req.mcStart = performance.now();
    req.mcKey = null;
    const p = state.protection;
    req.mcIp = resolveClientIp(req.socket.remoteAddress, req.headers as any, { trustedProxies: [...p.trustedProxies, ...trusted], behindCloudflare: p.behindCloudflare, cloudflareRanges: state.cfRanges });
    reply.header('x-content-type-options', 'nosniff');
    reply.header('referrer-policy', 'no-referrer');
    reply.header('strict-transport-security', 'max-age=31536000; includeSubDomains');
    if (state.isBlocked(req.mcIp) && !exempt(req.mcIp)) throw new ApiError(403, 'BLOCKED', 'Bu IP adresi geçici olarak engellendi');
    const path = req.url.split('?')[0];
    if (looksLikeScan(path)) { await offend(req.mcIp, 'scan', { path }); throw new ApiError(404, 'NOT_FOUND', 'Bulunamadı'); }
    if (req.method === 'OPTIONS') {
      reply.header('access-control-allow-origin', (req.headers.origin as string) ?? '*');
      reply.header('access-control-allow-methods', 'GET, POST, OPTIONS');
      reply.header('access-control-allow-headers', 'authorization, x-api-key, x-app-id, content-type');
      reply.header('access-control-max-age', '600');
      reply.header('vary', 'Origin');
      return reply.status(204).send();
    }
    if (p.enabled && !exempt(req.mcIp) && !path.startsWith('/files/')) {
      const c = await countIp(req.mcIp);
      if (c.rps > p.limits.perIpRps || c.rpm > p.limits.perIpRpm) {
        await offend(req.mcIp, 'rate_ip', { path, details: { rps: c.rps, rpm: c.rpm } });
        throw new ApiError(429, 'RATE_LIMITED', 'Bu IP adresinden çok fazla istek', { 'retry-after': c.rps > p.limits.perIpRps ? '1' : '60' });
      }
    }
    // WebSocket: adreste anahtar varsa yükseltmeden önce doğrula (hata HTTP olarak döner)
    if (path === '/v1/stream' && ((req.query as any)?.apikey || (req.query as any)?.key)) await authenticate(req, reply, 'stream');
  });

  app.addHook('onResponse', async (req, reply) => {
    const route = req.routeOptions?.url;
    if (!route || route.startsWith('/files') || route === '/v1/health' || route.startsWith('/docs') || route === '/openapi.json' || route.startsWith('/v1/stream') || route.startsWith('/v1/ingest/stream')) return;
    const ms = performance.now() - req.mcStart;
    const len = Number(reply.getHeader('content-length') ?? 0);
    record(req.mcKey?.projectId ?? null, route.replace('/udf/k/:key', '/udf'), reply.statusCode, ms, len);
    if (reply.statusCode === 404 && !req.mcKey) void offend(req.mcIp, 'not_found', { path: req.url });
  });

  app.setErrorHandler((err: any, req, reply) => {
    // Tarayıcıdaki herkese açık anahtar kullanıcıları hata kodunu (429, 403…) okuyabilsin; çerez kullanılmadığı için güvenli
    const origin = req.headers.origin as string | undefined;
    if (origin && !reply.getHeader('access-control-allow-origin')) { reply.header('access-control-allow-origin', origin); reply.header('vary', 'Origin'); }
    reply.header('access-control-expose-headers', 'ratelimit-limit, ratelimit-remaining, ratelimit-reset, retry-after');
    if (err instanceof ApiError) {
      if (err.headers) for (const [k, v] of Object.entries(err.headers)) reply.header(k, v);
      return reply.status(err.status).send({ error: { code: err.code, message: err.message } });
    }
    if (err?.validation || err?.code === 'FST_ERR_CTP_INVALID_MEDIA_TYPE' || err instanceof SyntaxError || err?.code === 'FST_ERR_CTP_INVALID_JSON_BODY') {
      void offend(req.mcIp, 'bad_request', { path: req.url });
      return reply.status(400).send({ error: { code: 'BAD_REQUEST', message: 'Geçersiz istek' } });
    }
    if (err?.statusCode === 413 || err?.code === 'FST_ERR_CTP_BODY_TOO_LARGE') return reply.status(413).send({ error: { code: 'TOO_LARGE', message: 'İstek gövdesi çok büyük' } });
    logger.error({ err, url: sanitizePath(req.url) }, 'Gateway hatası');
    return reply.status(500).send({ error: { code: 'INTERNAL', message: 'Beklenmeyen bir hata oluştu' } });
  });

  app.setNotFoundHandler((req, reply) => reply.status(404).send({ error: { code: 'NOT_FOUND', message: 'Bulunamadı. Dokümantasyon: /docs' } }));

  await app.register(v1Routes);
  await app.register(udfRoutes);
  await app.register(ingestRoutes);
  await app.register(wsRoutes);
  await app.register(docsRoutes);

  app.get('/', async () => ({ ok: true, docs: '/docs' }));

  app.get('/files/*', async (req, reply) => {
    const key = (req.params as any)['*'] as string;
    try {
      const path = localFilePath(key);
      if (!existsSync(path)) throw new Error('yok');
      const ext = key.split('.').pop()?.toLowerCase();
      const type = ext === 'svg' ? 'image/svg+xml' : ext === 'webp' ? 'image/webp' : ext === 'png' ? 'image/png' : 'application/octet-stream';
      reply.header('content-type', type).header('cache-control', 'public, max-age=31536000, immutable').header('access-control-allow-origin', '*')
        .header('cross-origin-resource-policy', 'cross-origin').header('content-security-policy', "default-src 'none'; style-src 'unsafe-inline'; sandbox");
      return reply.send(readFileSync(path));
    } catch {
      return reply.status(404).send({ error: { code: 'NOT_FOUND', message: 'Dosya bulunamadı' } });
    }
  });

  return app;
}
