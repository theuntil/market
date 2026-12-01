import type { FastifyReply, FastifyRequest } from 'fastify';
import { z, type ZodType } from 'zod';
import { db } from '../core/db';
import { resolveClientIp, CLOUDFLARE_RANGES } from '../core/ip';
import { getSettings } from '../core/settings';
import { config } from '../core/config';

export class HttpErr extends Error {
  /** 429 yanıtlarında Retry-After başlığı (saniye) */
  retryAfter?: number;
  constructor(public statusCode: number, public code: string, message: string, public fields?: Record<string, string>) { super(message); }
}

/** Hız sınırı hatası: istemci ne kadar beklemesi gerektiğini Retry-After başlığından öğrenir. */
export function tooMany(message: string, ttlSec?: number) {
  const e = new HttpErr(429, 'RATE_LIMITED', message);
  e.retryAfter = ttlSec && ttlSec > 0 ? Math.ceil(ttlSec) : 60;
  return e;
}

export const bad = (message: string, fields?: Record<string, string>) => new HttpErr(400, 'BAD_REQUEST', message, fields);
export const notFound = (what = 'Kayıt') => new HttpErr(404, 'NOT_FOUND', `${what} bulunamadı`);
export const forbidden = (message = 'Bu işlem için yetkiniz yok') => new HttpErr(403, 'FORBIDDEN', message);
export const conflict = (message: string) => new HttpErr(409, 'CONFLICT', message);

/** Zod ile doğrular; hata alanlarını Türkçe mesajlarla döndürür. */
export function parse<T extends ZodType>(schema: T, data: unknown): z.infer<T> {
  const r = schema.safeParse(data ?? {});
  if (r.success) return r.data;
  const fields: Record<string, string> = {};
  for (const i of r.error.issues) {
    const k = i.path.join('.') || '_';
    if (!fields[k]) fields[k] = translateIssue(i);
  }
  const first = Object.entries(fields)[0];
  const label = first ? FIELD_LABELS[first[0]] ?? FIELD_LABELS[first[0].split('.').pop() ?? ''] : undefined;
  // Mesajda İngilizce alan adı görünmez; alanın kendisi panelde ayrıca işaretlenir
  throw new HttpErr(400, 'VALIDATION', first ? `${label ? `${label}: ` : ''}${first[1]}` : 'Geçersiz istek', fields);
}

const FIELD_LABELS: Record<string, string> = {
  name: 'Ad', email: 'E-posta', password: 'Şifre', website: 'Web sitesi', description: 'Açıklama', code: 'Kod', phone: 'Telefon',
  whatsapp: 'WhatsApp', telegram_chat_id: 'Telegram sohbet kimliği', url: 'Adres', symbol: 'Parite', symbols: 'Pariteler', ip: 'IP adresi',
  reason: 'Sebep', subject: 'Konu', channels: 'Kanallar', scopes: 'İzinler', allowed_origins: 'İzinli siteler', allowed_ips: "İzinli IP'ler",
  expires_at: 'Bitiş tarihi', roleId: 'Rol', title: 'Başlık', color: 'Renk', session: 'İşlem seansı', timezone: 'Saat dilimi', formula: 'Formül',
  asset_class: 'Varlık sınıfı', rpm: 'Dakikalık istek', rpd: 'Günlük istek', wsConnections: 'Canlı bağlantı', wsSubscriptions: 'Abonelik',
  token: 'Bağlantı', duration: 'Süre', note: 'Not', logo_light: 'Logo', logo_dark: 'Koyu logo', base: 'Baz varlık', quote: 'Karşılık para',
};

function translateIssue(i: z.core.$ZodIssue): string {
  switch (i.code) {
    case 'too_small': return (i as any).origin === 'string' ? `En az ${(i as any).minimum} karakter olmalı` : `En az ${(i as any).minimum} olmalı`;
    case 'too_big': return (i as any).origin === 'string' ? `En fazla ${(i as any).maximum} karakter olmalı` : `En fazla ${(i as any).maximum} olmalı`;
    case 'invalid_type': return 'Zorunlu alan veya hatalı tür';
    case 'invalid_format': return 'Biçim hatalı';
    case 'invalid_value': return 'Geçersiz seçim';
    default: return i.message || 'Geçersiz değer';
  }
}

let cfRanges: { list: string[]; at: number } | null = null;

export async function clientIp(req: FastifyRequest): Promise<string> {
  const cached = (req as any)._mcIp as string | undefined;
  if (cached) return cached;
  const p = await getSettings('protection');
  const trusted = [...p.trustedProxies, ...config().TRUSTED_PROXIES.split(',').map((s) => s.trim()).filter(Boolean)];
  if (!cfRanges || Date.now() - cfRanges.at > 3600_000) cfRanges = { list: CLOUDFLARE_RANGES, at: Date.now() };
  const ip = resolveClientIp(req.socket.remoteAddress, req.headers as any, { trustedProxies: trusted, behindCloudflare: p.behindCloudflare, cloudflareRanges: cfRanges.list });
  (req as any)._mcIp = ip;
  return ip;
}

export function slugify(s: string): string {
  const map: Record<string, string> = { ç: 'c', ğ: 'g', ı: 'i', ö: 'o', ş: 's', ü: 'u', Ç: 'c', Ğ: 'g', İ: 'i', Ö: 'o', Ş: 's', Ü: 'u' };
  return s.replace(/[çğıöşüÇĞİÖŞÜ]/g, (c) => map[c]).toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 60) || 'kayit';
}

export async function uniqueSlug(table: 'providers' | 'projects' | 'news_sources', base: string): Promise<string> {
  const s = slugify(base);
  for (let i = 0; i < 100; i++) {
    const candidate = i ? `${s}-${i + 1}` : s;
    const rows = await db()`select 1 from ${db()(table)} where slug = ${candidate} limit 1`;
    if (!rows.length) return candidate;
  }
  return `${s}-${Date.now()}`;
}

export function page(q: any, def = 50, max = 200) {
  const limit = Math.min(max, Math.max(1, Number(q?.limit) || def));
  const p = Math.max(1, Number(q?.page) || 1);
  return { limit, offset: (p - 1) * limit, page: p };
}

export function sendError(reply: FastifyReply, err: any) {
  const status = err.statusCode && err.statusCode >= 400 && err.statusCode < 600 ? err.statusCode : 500;
  const code = err.code && typeof err.code === 'string' && !/^ERR_|^FST_/.test(err.code) ? err.code : status === 500 ? 'INTERNAL' : 'ERROR';
  const message = status === 500 ? 'Beklenmeyen bir hata oluştu. Kayıtlara bakın.' : err.message;
  if (status === 429) reply.header('retry-after', String(err.retryAfter && err.retryAfter > 0 ? err.retryAfter : 60));
  return reply.status(status).send({ error: { code, message, fields: err.fields } });
}

export const zId = z.coerce.number().int().positive();
export const zUuid = z.string().uuid();
export const zStrArr = (max = 200, len = 200) => z.array(z.string().max(len)).max(max);
export const zUrlOrEmpty = z.union([z.literal(''), z.string().max(500).regex(/^(https?:\/\/|\/files\/)/, 'http(s) adresi olmalı')]).nullable().optional();
