/**
 * Communication Hub istemcisi (https://comms-api.rovandcloud.com).
 *
 * - Mesajlar: POST /v1/messages/send (şablon veya serbest metin; e-posta konu + bağlantı düğmesi)
 * - Durum:    GET  /v1/messages/{id}
 * - Kodlar:   POST /v1/otp/send, /v1/otp/verify, /v1/otp/status
 * - Test:     GET  /v1/ping
 *
 * Yanıt biçimi: başarıda { success: true, data }, hatada { success: false, error: { code, message, request_id, details } }.
 * Kararlar her zaman error.code'a göre verilir. 429'da Retry-After beklenir; 5xx ve ağ hatalarında tekrar denenir;
 * diğer 4xx'lerde tekrar denenmez. Tekrarlarda aynı Idempotency-Key gönderildiği için kimseye iki mesaj gitmez.
 *
 * Telegram: Communication Hub Telegram'dan yalnızca doğrulama kodu gönderir; uyarılar kendi Telegram botunuzdan gider.
 */
import { createHash, randomUUID } from 'node:crypto';
import { getSettings } from './settings';
import { httpFetch } from './net';

export type Channel = 'email' | 'sms' | 'whatsapp' | 'telegram';
export const CHANNELS: Channel[] = ['email', 'sms', 'whatsapp', 'telegram'];
export const CHANNEL_LABELS: Record<Channel, string> = { email: 'E-posta', sms: 'SMS', whatsapp: 'WhatsApp', telegram: 'Telegram' };
export const COMMS_DEFAULT_URL = 'https://comms-api.rovandcloud.com';

/** İzinler ve neden gerektikleri (bağlantı testinde gösterilir). */
export const COMMS_PERMISSIONS: { id: string; label: string; required: boolean }[] = [
  { id: 'message.send', label: 'Uyarı, davet ve şifre sıfırlama mesajları', required: true },
  { id: 'message.read', label: 'Teslim durumlarını sorgulama (webhook yoksa)', required: false },
  { id: 'otp.send', label: 'Telefonla şifre sıfırlama kodu', required: false },
];

export class CommsError extends Error {
  constructor(
    message: string,
    public code: string,
    public status: number,
    public requestId?: string,
    public details?: any,
    public retryAfterSec?: number,
  ) {
    super(message);
  }
  /** Ağ hatası, 429 ve 5xx tekrar denenebilir; diğer hatalar denenmez. */
  get retryable() { return this.status === 0 || this.status === 429 || this.status >= 500; }
}

const HINTS: Record<string, string> = {
  NOT_CONFIGURED: 'Ayarlar → İletişim servisi bölümünden adres ve API anahtarını girin.',
  UNAUTHORIZED: 'API anahtarı gönderilemedi veya geçersiz.',
  INVALID_API_KEY: 'API anahtarı geçersiz. Communication Hub panelinden kopyalayıp yeniden girin.',
  API_KEY_EXPIRED: 'API anahtarının süresi dolmuş; yenisini oluşturup girin.',
  API_KEY_REVOKED: 'API anahtarı iptal edilmiş; yenisini oluşturup girin.',
  API_KEY_DISABLED: 'API anahtarı Communication Hub panelinde kapalı; açın veya yenisini girin.',
  PERMISSION_DENIED: 'Anahtarın bu işlem için izni yok (mesaj: message.send, durum: message.read, kod: otp.send).',
  PROJECT_SUSPENDED: 'Communication Hub projesi askıya alınmış.',
  CHANNEL_NOT_ALLOWED: 'Bu kanal Communication Hub projenizde kapalı (Proje → Ayarlar).',
  CHANNEL_DISABLED: 'Kanal Communication Hub yöneticisi tarafından geçici olarak kapatılmış.',
  SERVICE_DISABLED: 'Communication Hub bakım modunda.',
  INVALID_PHONE_NUMBER: 'Telefon numarasını +90 ile başlayan uluslararası biçimde girin.',
  INVALID_EMAIL: 'E-posta adresi geçersiz.',
  BLOCKED: 'Alıcı veya kaynak Communication Hub tarafında engelli.',
  TEMPLATE_NOT_FOUND: 'Şablon bulunamadı; adını ve bu kanal için sürümü olduğunu kontrol edin.',
  TEMPLATE_NOT_APPROVED: 'WhatsApp şablonu henüz Meta tarafından onaylanmadı.',
  OUTSIDE_CUSTOMER_SERVICE_WINDOW: "WhatsApp'ta serbest metin yalnızca kişi size son 24 saatte yazdıysa gider. Ayarlar → İletişim servisi'nde onaylı bir WhatsApp şablonu tanımlayın.",
  RECIPIENT_OPTED_OUT: 'Alıcı ret listesinde.',
};

export function commsHint(code: string) { return HINTS[code]; }

type Method = 'GET' | 'POST' | 'DELETE';

/** Communication Hub'a tek bir istek. Hata durumunda CommsError fırlatır. */
async function hub<T = any>(method: Method, path: string, body?: unknown, o: { idempotencyKey?: string } = {}): Promise<T> {
  const s = await getSettings('comms');
  if (!s.apiKey) throw new CommsError('Communication Hub API anahtarı girilmemiş', 'NOT_CONFIGURED', 400);
  const base = (s.baseUrl || COMMS_DEFAULT_URL).replace(/\/+$/, '');
  const headers: Record<string, string> = { authorization: `Bearer ${s.apiKey}`, accept: 'application/json' };
  if (body !== undefined) headers['content-type'] = 'application/json';
  if (o.idempotencyKey) headers['idempotency-key'] = o.idempotencyKey;
  let res;
  try {
    res = await httpFetch(base + path, { method, headers, body: body === undefined ? undefined : JSON.stringify(body), timeoutMs: s.timeoutMs, guard: 'internal' });
  } catch (e) {
    throw new CommsError(`Communication Hub'a ulaşılamadı: ${(e as Error).message}`, 'NETWORK', 0);
  }
  let j: any = null;
  try { j = res.json(); } catch { j = null; }
  if (res.ok && j && j.success !== false) return (j.data ?? j) as T;
  const err = j?.error ?? {};
  const code: string = err.code ?? (res.status === 404 ? 'NOT_FOUND' : `HTTP_${res.status}`);
  let message: string = err.message ?? (j ? `HTTP ${res.status}` : `HTTP ${res.status} (JSON olmayan yanıt; adres doğru mu?)`);
  if (code === 'TEMPLATE_PARAM_MISMATCH' && Array.isArray(err.details?.missing)) message += ` Eksik: ${err.details.missing.join(', ')}.`;
  const hint = HINTS[code];
  if (hint && !message.includes(hint)) message = `${message} ${hint}`;
  const ra = Number(res.headers.get('retry-after') ?? err.details?.retry_after_seconds);
  throw new CommsError(message.trim(), code, res.status, err.request_id, err.details, Number.isFinite(ra) && ra > 0 ? ra : undefined);
}

// ---- Uç noktalar ---------------------------------------------------------------------------

export interface PingResult { project?: string; environment?: string; permissions: string[]; raw: any }

/** Anahtarın çalıştığını ve izinlerini döner (GET /v1/ping). */
export async function commsPing(): Promise<PingResult> {
  const d = await hub<any>('GET', '/v1/ping');
  const project = d?.project?.name ?? d?.project_name ?? d?.projectName ?? (typeof d?.project === 'string' ? d.project : undefined);
  const environment = d?.environment ?? d?.env ?? d?.project?.environment;
  const permissions: string[] = (d?.permissions ?? d?.scopes ?? d?.key?.permissions ?? []).map(String);
  return { project, environment, permissions, raw: d };
}

export interface HubUser { id?: string; name?: string; email?: string; phone?: string }

export interface SendInput {
  channel: 'email' | 'sms' | 'whatsapp';
  phone?: string;
  email?: string;
  template?: string;
  variables?: Record<string, string>;
  text?: string;
  subject?: string;
  link?: string;
  linkText?: string;
  language?: string;
  user?: HubUser;
  clientIp?: string;
  idempotencyKey?: string;
}

export interface SendResult { messageId: string; status: string; channel: string }

export async function commsSend(m: SendInput): Promise<SendResult> {
  const body: Record<string, unknown> = { channel: m.channel };
  if (m.channel === 'email') body.email = m.email; else body.phone = m.phone;
  if (m.template) { body.template = m.template; body.variables = m.variables ?? {}; } else { body.text = m.text ?? ''; }
  if (m.subject && m.channel === 'email') body.subject = m.subject;
  if (m.link) { body.link = m.link; if (m.linkText) body.link_text = m.linkText; }
  if (m.language) body.language = m.language;
  if (m.user) body.user = Object.fromEntries(Object.entries(m.user).filter(([, v]) => v));
  if (m.clientIp) body.client_ip = m.clientIp;
  const d = await hub<any>('POST', '/v1/messages/send', body, { idempotencyKey: m.idempotencyKey ?? `mc-${randomUUID()}` });
  return { messageId: String(d.message_id ?? ''), status: String(d.status ?? 'queued'), channel: String(d.channel ?? m.channel) };
}

export async function commsMessage(id: string) {
  return hub<any>('GET', `/v1/messages/${encodeURIComponent(id)}`);
}

export async function commsOtpSend(i: { phone: string; channel?: string; fallback?: string; language?: string; clientIp?: string; user?: HubUser; idempotencyKey?: string }) {
  const body: Record<string, unknown> = { phone: i.phone };
  if (i.channel) body.channel = i.channel;
  if (i.fallback) body.fallback_channel = i.fallback;
  if (i.language) body.language = i.language;
  if (i.clientIp) body.client_ip = i.clientIp;
  if (i.user) body.user = Object.fromEntries(Object.entries(i.user).filter(([, v]) => v));
  return hub<{ otp_id: string; channel: string; expires_in: number; resend_available_in: number; max_attempts?: number }>('POST', '/v1/otp/send', body, { idempotencyKey: i.idempotencyKey });
}

export async function commsOtpVerify(i: { phone: string; code: string; clientIp?: string }) {
  return hub<{ verified: boolean; otp_id?: string }>('POST', '/v1/otp/verify', { phone: i.phone, code: i.code, ...(i.clientIp ? { client_ip: i.clientIp } : {}) });
}

// ---- Telegram (kendi botunuz) --------------------------------------------------------------------

async function sendTelegram(chatId: string, text: string) {
  const s = await getSettings('comms');
  if (!s.telegram.enabled || !s.telegram.botToken) throw new CommsError('Telegram kapalı veya bot belirteci girilmemiş', 'TELEGRAM_DISABLED', 400);
  let res;
  try {
    res = await httpFetch(`https://api.telegram.org/bot${s.telegram.botToken}/sendMessage`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ chat_id: chatId, text: text.slice(0, 4000), disable_web_page_preview: true }),
      timeoutMs: s.timeoutMs,
    });
  } catch (e) {
    throw new CommsError(`Telegram'a ulaşılamadı: ${(e as Error).message}`, 'NETWORK', 0);
  }
  let j: any = null;
  try { j = res.json(); } catch { j = null; }
  if (!res.ok || !j?.ok) {
    // Bot belirteci yanıt metnine hiçbir zaman yazılmaz
    throw new CommsError(`Telegram hatası: ${String(j?.description ?? `HTTP ${res.status}`).slice(0, 200)}`, `TELEGRAM_${res.status}`, res.status, undefined, undefined, j?.parameters?.retry_after);
  }
  return { messageId: `tg-${j.result?.message_id ?? ''}`, status: 'sent', channel: 'telegram' as const };
}

// ---- Yüksek seviye gönderim (uyarılar, testler, şifre sıfırlama) ------------------------------------

export interface OutMessage {
  subject: string;
  text: string;
  link?: string;
  linkText?: string;
  user?: HubUser;
  clientIp?: string;
  /** Aynı iş tekrar denenirse aynı anahtar gönderilir (ikinci mesaj gitmez). */
  idempotencyKey?: string;
}

/** WhatsApp şablon değişkenleri satır sonu, sekme ve 4'ten fazla ardışık boşluk içeremez. */
export function waParam(s: string, max = 900) {
  return s.replace(/[\r\n\t]+/g, ' · ').replace(/ {4,}/g, '   ').trim().slice(0, max);
}

/** İdempotency anahtarı: 8–128 karakter, harf/rakam ve _ . : - */
export function idemKey(...parts: (string | number | null | undefined)[]) {
  return `mc-${createHash('sha256').update(parts.map((p) => String(p ?? '')).join('|')).digest('hex').slice(0, 40)}`;
}

/**
 * Bir kanala mesaj gönderir. E-posta: konu + metin + isteğe bağlı düğme (marka tasarımı Communication Hub'da).
 * SMS: serbest metin (veya tanımlıysa şablon). WhatsApp: tanımlıysa onaylı şablon, değilse serbest metin (24 saat kuralı).
 */
export async function sendMessage(channel: Channel, to: string, msg: OutMessage): Promise<SendResult> {
  if (!to?.trim()) throw new CommsError('Alıcı adresi boş', 'RECIPIENT_REQUIRED', 400);
  if (channel === 'telegram') {
    return sendTelegram(to.trim(), `${msg.subject}\n\n${msg.text}${msg.link ? `\n\n${msg.linkText ?? 'Bağlantı'}: ${msg.link}` : ''}`);
  }
  const s = await getSettings('comms');
  if (!s.enabled) throw new CommsError('İletişim servisi kapalı', 'COMMS_DISABLED', 400);
  if (!s.alertChannels[channel]) throw new CommsError(`${CHANNEL_LABELS[channel]} kanalı Ayarlar → İletişim servisi bölümünde kapalı`, 'CHANNEL_OFF', 400);
  const base: SendInput = { channel, language: s.language || 'tr', user: msg.user, clientIp: msg.clientIp, idempotencyKey: msg.idempotencyKey };
  if (channel === 'email') {
    const t = s.email.template.trim();
    return commsSend({
      ...base, email: to.trim(),
      ...(t
        ? { template: t, variables: { [s.vars.title]: msg.subject, [s.vars.text]: msg.text, ...(msg.link ? { [s.vars.link]: msg.link } : {}) } }
        : { subject: msg.subject, text: msg.text, link: msg.link, linkText: msg.linkText }),
    });
  }
  if (channel === 'sms') {
    const t = s.sms.template.trim();
    return commsSend({
      ...base, phone: to.trim(),
      ...(t ? { template: t, variables: { [s.vars.title]: msg.subject, [s.vars.text]: msg.text, ...(msg.link ? { [s.vars.link]: msg.link } : {}) } } : { text: `${msg.subject}\n${msg.text}` }),
      link: t ? undefined : msg.link,
    });
  }
  const t = s.whatsapp.template.trim();
  return commsSend({
    ...base, phone: to.trim(),
    ...(t
      ? { template: t, variables: { [s.vars.title]: waParam(msg.subject, 200), [s.vars.text]: waParam(msg.text), ...(msg.link ? { [s.vars.link]: msg.link } : {}) } }
      : { text: `*${msg.subject}*\n${msg.text}`, link: msg.link }),
  });
}

/** Communication Hub'ın teslim durumlarını panel durumuna çevirir; daha geri bir duruma düşürmez. */
export const DELIVERY_RANK: Record<string, number> = { queued: 1, scheduled: 1, processing: 2, sent: 3, delivered: 4, read: 5, failed: 6, canceled: 6 };
export function normalizeHubStatus(s: string | undefined | null): string {
  const v = String(s ?? '').toLowerCase();
  if (v === 'processing' || v === 'scheduled') return 'queued';
  if (v === 'canceled' || v === 'cancelled') return 'failed';
  return v in DELIVERY_RANK ? v : 'queued';
}
