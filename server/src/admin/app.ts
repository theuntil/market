import Fastify, { type FastifyInstance } from 'fastify';
import cookie from '@fastify/cookie';
import multipart from '@fastify/multipart';
import fstatic from '@fastify/static';
import { existsSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { config } from '../core/config';
import { logger } from '../core/logger';
import { localFilePath } from '../core/storage';
import { HttpErr, clientIp, sendError, tooMany } from './http';
import hookRoutes from './routes/hooks';
import catalogRoutes from './routes/catalog';
import liveRoutes from './routes/live';
import authRoutes from './routes/auth';
import meRoutes from './routes/me';
import userRoutes from './routes/users';
import providerRoutes from './routes/providers';
import symbolRoutes from './routes/symbols';
import projectRoutes from './routes/projects';
import statsRoutes from './routes/stats';
import systemRoutes from './routes/system';
import logRoutes from './routes/logs';
import securityRoutes from './routes/security';
import notifyRoutes from './routes/notify';
import settingsRoutes from './routes/settings';
import uploadRoutes from './routes/uploads';
import newsRoutes from './routes/news';
import searchRoutes from './routes/search';
import marketRoutes from './routes/markets';

const CSP = [
  "default-src 'self'",
  "script-src 'self'",
  "style-src 'self' 'unsafe-inline'",
  "img-src 'self' data: blob: https:",
  "font-src 'self' data:",
  "connect-src 'self'",
  "frame-ancestors 'none'",
  "base-uri 'none'",
  "form-action 'self'",
  "object-src 'none'",
].join('; ');

/** Basit bellek içi hız sınırlayıcı (panel API'si için kaba kuvvet koruması). */
const hits = new Map<string, { n: number; reset: number }>();
setInterval(() => { const now = Date.now(); for (const [k, v] of hits) if (v.reset < now) hits.delete(k); }, 60_000).unref();

export async function buildAdminApp(): Promise<FastifyInstance> {
  const app = Fastify({
    logger: false,
    trustProxy: false,
    bodyLimit: 2 * 1024 * 1024,
    connectionTimeout: 60_000,
    requestTimeout: 120_000,
    keepAliveTimeout: 65_000,
    routerOptions: { maxParamLength: 200 },
  });

  await app.register(cookie);
  await app.register(multipart, { limits: { fileSize: 50 * 1024 * 1024, files: 1, fields: 10 } });

  app.addHook('onRequest', async (req, reply) => {
    reply.header('x-content-type-options', 'nosniff');
    reply.header('referrer-policy', 'same-origin');
    reply.header('x-frame-options', 'DENY');
    reply.header('cross-origin-opener-policy', 'same-origin');
    reply.header('cross-origin-resource-policy', 'same-origin');
    reply.header('permissions-policy', 'camera=(), microphone=(), geolocation=(), payment=()');
    reply.header('strict-transport-security', 'max-age=31536000; includeSubDomains');
    if (!req.url.startsWith('/api/')) return;
    reply.header('cache-control', 'no-store');
    const ip = await clientIp(req);
    const now = Date.now();
    const h = hits.get(ip);
    if (!h || h.reset < now) hits.set(ip, { n: 1, reset: now + 60_000 });
    else if (++h.n > 900) throw tooMany('Çok fazla istek. Biraz bekleyin.', (h.reset - now) / 1000);
    // CSRF: durum değiştiren isteklerde özel başlık zorunlu + Origin aynı olmalı
    // Webhook'lar oturum/çerez kullanmaz; imzayla doğrulanır (bkz. routes/hooks.ts)
    if (!['GET', 'HEAD', 'OPTIONS'].includes(req.method) && !req.url.startsWith('/api/hooks/')) {
      if (req.headers['x-mc-csrf'] !== '1') throw new HttpErr(403, 'CSRF', 'Geçersiz istek kaynağı');
      const origin = req.headers.origin;
      if (origin) {
        const host = req.headers['x-forwarded-host'] ?? req.headers.host;
        try { if (new URL(origin).host !== host) throw new Error('x'); } catch { throw new HttpErr(403, 'CSRF', 'Geçersiz istek kaynağı'); }
      }
    }
  });

  app.setErrorHandler((err: any, req, reply) => {
    if (err?.validation) return sendError(reply, new HttpErr(400, 'VALIDATION', 'Geçersiz istek'));
    if (err?.code === 'FST_REQ_FILE_TOO_LARGE') return sendError(reply, new HttpErr(413, 'TOO_LARGE', 'Dosya çok büyük'));
    if (err?.statusCode === 413 || err?.code === 'FST_ERR_CTP_BODY_TOO_LARGE') return sendError(reply, new HttpErr(413, 'TOO_LARGE', 'İstek gövdesi çok büyük'));
    if (err?.code === 'FST_ERR_CTP_INVALID_MEDIA_TYPE' || err?.code === 'FST_ERR_CTP_EMPTY_JSON_BODY' || err?.code === 'FST_ERR_CTP_INVALID_JSON_BODY' || err instanceof SyntaxError) {
      return sendError(reply, new HttpErr(400, 'BAD_REQUEST', 'Geçersiz istek gövdesi'));
    }
    if (!(err instanceof HttpErr) && !(err?.statusCode >= 400 && err?.statusCode < 500)) logger.error({ err, url: req.url, method: req.method }, 'Panel API hatası');
    return sendError(reply, err);
  });

  for (const r of [hookRoutes, authRoutes, meRoutes, userRoutes, providerRoutes, symbolRoutes, catalogRoutes, liveRoutes, projectRoutes, statsRoutes, systemRoutes, logRoutes, securityRoutes, notifyRoutes, settingsRoutes, uploadRoutes, newsRoutes, searchRoutes, marketRoutes]) {
    await app.register(r);
  }

  app.get('/api/health', async () => ({ ok: true, svc: 'admin', at: Date.now() }));

  // Yerel depolama dosyaları (R2 kullanılmıyorsa)
  app.get('/files/*', async (req, reply) => {
    const key = (req.params as any)['*'] as string;
    try {
      const path = localFilePath(key);
      if (!existsSync(path)) throw new Error('yok');
      const ext = key.split('.').pop()?.toLowerCase();
      const type = ext === 'svg' ? 'image/svg+xml' : ext === 'webp' ? 'image/webp' : ext === 'png' ? 'image/png' : ext === 'jpg' || ext === 'jpeg' ? 'image/jpeg' : 'application/octet-stream';
      reply.header('content-type', type);
      reply.header('cache-control', 'public, max-age=31536000, immutable');
      reply.header('content-security-policy', "default-src 'none'; style-src 'unsafe-inline'; sandbox");
      reply.header('cross-origin-resource-policy', 'cross-origin');
      return reply.send(readFileSync(path));
    } catch {
      return reply.status(404).send({ error: { code: 'NOT_FOUND', message: 'Dosya bulunamadı' } });
    }
  });

  // Panel (SPA)
  const dist = [config().PANEL_DIST, resolve(process.cwd(), '../panel/dist'), resolve(process.cwd(), 'panel/dist'), '/app/panel'].find((p) => p && existsSync(join(p, 'index.html')));
  if (dist) {
    const indexHtml = readFileSync(join(dist, 'index.html'), 'utf8');
    await app.register(fstatic, {
      root: dist,
      prefix: '/',
      wildcard: false,
      index: false,
      setHeaders: (res, path) => {
        // @fastify/static 11: res bir FastifyReply'dir
        res.header('cache-control', /\/assets\//.test(path) ? 'public, max-age=31536000, immutable' : 'no-cache');
        res.header('x-content-type-options', 'nosniff');
      },
    });
    app.setNotFoundHandler((req, reply) => {
      if (req.url.startsWith('/api/') || req.url.startsWith('/files/')) return reply.status(404).send({ error: { code: 'NOT_FOUND', message: 'Bulunamadı' } });
      if (req.method !== 'GET') return reply.status(404).send({ error: { code: 'NOT_FOUND', message: 'Bulunamadı' } });
      // Eksik derleme dosyası (eski sekmeden istenen eski parça) HTML ile yanıtlanmaz; tarayıcı 404 alıp sayfayı yeniler
      const path = req.url.split('?')[0];
      if (path.startsWith('/assets/') || /\.[a-z0-9]{2,5}$/i.test(path)) return reply.status(404).type('text/plain; charset=utf-8').send('Bulunamadı');
      reply.header('content-security-policy', CSP);
      reply.header('cache-control', 'no-cache');
      return reply.type('text/html; charset=utf-8').send(indexHtml);
    });
    app.addHook('onSend', async (req, reply, payload) => {
      if (String(reply.getHeader('content-type') ?? '').includes('text/html')) reply.header('content-security-policy', CSP);
      return payload;
    });
  } else {
    app.setNotFoundHandler((_req, reply) => reply.status(404).send({ error: { code: 'NOT_FOUND', message: 'Bulunamadı (panel derlenmemiş)' } }));
  }

  return app;
}
