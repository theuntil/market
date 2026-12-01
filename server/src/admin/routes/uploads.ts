import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import sharp from 'sharp';
import { db } from '../../core/db';
import { sha256 } from '../../core/crypto';
import { getSettings } from '../../core/settings';
import { putPublic } from '../../core/storage';
import { httpFetch } from '../../core/net';
import { perm } from '../auth';
import { HttpErr, bad, parse } from '../http';
import { audit } from '../audit';

/** Görsel türünü dosya imzasından (magic bytes) belirler; uzantıya/beyana güvenilmez. */
function sniff(buf: Buffer): 'png' | 'jpeg' | 'webp' | 'gif' | 'svg' | 'avif' | null {
  if (buf.length < 12) return null;
  if (buf[0] === 0x89 && buf[1] === 0x50 && buf[2] === 0x4e && buf[3] === 0x47) return 'png';
  if (buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) return 'jpeg';
  if (buf.toString('ascii', 0, 4) === 'RIFF' && buf.toString('ascii', 8, 12) === 'WEBP') return 'webp';
  if (buf.toString('ascii', 0, 3) === 'GIF') return 'gif';
  if (buf.toString('ascii', 4, 12) === 'ftypavif') return 'avif';
  const head = buf.subarray(0, 2048).toString('utf8').replace(/^﻿/, '').trimStart().toLowerCase();
  if ((head.startsWith('<?xml') || head.startsWith('<svg') || head.startsWith('<!--')) && head.includes('<svg')) return 'svg';
  return null;
}

/** SVG güvenlik denetimi: betik, olay öznitelikleri, dış başvurular ve gömülü HTML reddedilir. */
export function sanitizeSvg(text: string): string {
  const s = text.replace(/<!--[\s\S]*?-->/g, '');
  const forbidden = [/<script/i, /\son[a-z]+\s*=/i, /javascript:/i, /<foreignobject/i, /<iframe/i, /<embed/i, /<object/i, /<!entity/i, /<!doctype/i, /(xlink:)?href\s*=\s*["']\s*(?!#|data:image\/(png|jpeg|gif|webp);)/i, /@import/i, /url\(\s*['"]?\s*(?!#)/i];
  for (const f of forbidden) if (f.test(s)) throw bad('SVG dosyası güvenlik nedeniyle reddedildi (betik veya dış bağlantı içeriyor)');
  return s.trim();
}

async function processImage(buf: Buffer, userId: string, maxMb: number) {
  if (buf.length > maxMb * 1024 * 1024) throw bad(`Dosya en fazla ${maxMb} MB olabilir`);
  const kind = sniff(buf);
  if (!kind) throw bad('Desteklenmeyen dosya türü. PNG, JPG, WEBP, GIF, AVIF veya SVG yükleyin.');
  let out: Buffer;
  let ext: string;
  let contentType: string;
  let width: number | null = null, height: number | null = null;
  if (kind === 'svg') {
    out = Buffer.from(sanitizeSvg(buf.toString('utf8')));
    ext = 'svg';
    contentType = 'image/svg+xml';
  } else {
    try {
      const img = sharp(buf, { animated: false, limitInputPixels: 40_000_000 }).rotate();
      const meta = await img.metadata();
      if (!meta.width || !meta.height) throw new Error('boyut yok');
      out = await img.resize(512, 512, { fit: 'inside', withoutEnlargement: true }).webp({ quality: 90, effort: 4 }).toBuffer();
      const m2 = await sharp(out).metadata();
      width = m2.width ?? null; height = m2.height ?? null;
      ext = 'webp';
      contentType = 'image/webp';
    } catch {
      throw bad('Görsel okunamadı veya bozuk');
    }
  }
  const hash = sha256(out);
  const key = `img/${hash.slice(0, 2)}/${hash.slice(0, 24)}.${ext}`;
  const [existing] = await db()<any[]>`select url from files where key = ${key}`;
  if (existing) return { url: existing.url, key, width, height, reused: true };
  const obj = await putPublic(key, out, contentType);
  await db()`insert into files (key, url, driver, content_type, size, width, height, sha256, created_by) values (${key}, ${obj.url}, ${obj.driver}, ${contentType}, ${out.length}, ${width}, ${height}, ${hash}, ${userId}) on conflict (key) do nothing`;
  return { url: obj.url, key, width, height, reused: false };
}

export default async function uploadRoutes(app: FastifyInstance) {
  app.post('/api/uploads', { preHandler: perm('dashboard.view') }, async (req) => {
    const s = await getSettings('storage');
    const file = await (req as any).file({ limits: { fileSize: s.maxUploadMb * 1024 * 1024, files: 1 } });
    if (!file) throw bad('Dosya bulunamadı');
    const buf: Buffer = await file.toBuffer().catch(() => { throw bad(`Dosya en fazla ${s.maxUploadMb} MB olabilir`); });
    const r = await processImage(buf, req.auth!.user.id, s.maxUploadMb);
    await audit(req, 'upload.image', { type: 'file', id: r.key, name: file.filename?.slice(0, 120) });
    return r;
  });

  app.post('/api/uploads/from-url', { preHandler: perm('dashboard.view') }, async (req) => {
    const { url } = parse(z.object({ url: z.url().max(2000) }), req.body);
    const s = await getSettings('storage');
    let res;
    try { res = await httpFetch(url, { guard: true, timeoutMs: 15_000, maxBytes: s.maxUploadMb * 1024 * 1024, headers: { accept: 'image/*' } }); }
    catch (e) { throw bad(`Görsel indirilemedi: ${(e as Error).message}`); }
    if (!res.ok) throw new HttpErr(400, 'FETCH_FAILED', `Görsel indirilemedi (HTTP ${res.status})`);
    const r = await processImage(res.buffer, req.auth!.user.id, s.maxUploadMb);
    await audit(req, 'upload.image_url', { type: 'file', id: r.key, name: url.slice(0, 200) });
    return r;
  });
}
