import { db } from './db';
import { redis } from './redis';
import { CommsError, idemKey, sendMessage, CHANNELS, type Channel } from './comms';
import { logEvent } from './events';
import { getSettings } from './settings';

/** Bildirim kuralı olay türleri (panelde kural oluştururken seçilir). */
export const ALERT_TYPES = [
  {
    id: 'provider_down', label: 'Sağlayıcı çalışmıyor', kind: 'condition',
    description: 'Etkin bir sağlayıcı belirtilen süre boyunca hata veriyor veya veri göndermiyorsa.',
    params: [
      { key: 'providerId', label: 'Sağlayıcı', type: 'provider', help: 'Boş bırakılırsa tüm sağlayıcılar' },
      { key: 'minutes', label: 'Süre (dakika)', type: 'number', default: 5 },
    ],
  },
  {
    id: 'symbol_stale', label: 'Pariteye veri gelmiyor', kind: 'condition',
    description: 'Seans açıkken pariteler belirtilen süre boyunca hiçbir kaynaktan veri almıyorsa.',
    params: [
      { key: 'minutes', label: 'Süre (dakika)', type: 'number', default: 15 },
      { key: 'minCount', label: 'En az parite sayısı', type: 'number', default: 1 },
      { key: 'assetClass', label: 'Varlık sınıfı', type: 'assetClass', help: 'Boş: hepsi' },
      { key: 'symbolId', label: 'Tek parite', type: 'symbol', help: 'Boş: hepsi' },
    ],
  },
  { id: 'worker_down', label: 'Veri motoru durdu', kind: 'condition', description: 'Veri motorundan belirtilen süre boyunca sinyal alınamazsa.', params: [{ key: 'minutes', label: 'Süre (dakika)', type: 'number', default: 2 }] },
  {
    id: 'api_errors', label: 'API hata oranı yüksek', kind: 'condition', description: 'Dış API isteklerinde 5xx oranı eşiği geçerse.',
    params: [{ key: 'percent', label: 'Hata oranı (%)', type: 'number', default: 5 }, { key: 'minutes', label: 'Pencere (dakika)', type: 'number', default: 5 }],
  },
  { id: 'disk_usage', label: 'Disk doluluğu', kind: 'condition', description: 'Veri diskinin doluluk oranı eşiği geçerse.', params: [{ key: 'percent', label: 'Eşik (%)', type: 'number', default: 85 }] },
  {
    id: 'ip_blocked', label: 'IP engellendi', kind: 'event', description: 'Akıllı engelleme veya bir yönetici bir IP\'yi engellediğinde.',
    params: [{ key: 'level', label: 'Seviye', type: 'select', default: 'server', options: [{ value: 'any', label: 'Tümü' }, { value: 'server', label: 'Yalnızca sunucu/Cloudflare' }] }],
  },
  { id: 'login_new_ip', label: 'Panele yeni IP\'den giriş', kind: 'event', description: 'Bir kullanıcı daha önce görülmemiş bir IP\'den giriş yaptığında.', params: [] },
  { id: 'login_locked', label: 'Hesap kilitlendi', kind: 'event', description: 'Çok sayıda hatalı giriş denemesi sonrası hesap kilitlendiğinde.', params: [] },
  { id: 'backup_failed', label: 'Yedekleme başarısız', kind: 'event', description: 'Günlük veritabanı yedeği alınamadığında.', params: [] },
  { id: 'project_limit', label: 'Proje limiti aşıldı', kind: 'event', description: 'Bir proje dakikalık veya günlük istek limitine ulaştığında.', params: [{ key: 'projectId', label: 'Proje', type: 'project', help: 'Boş: hepsi' }] },
] as const;

export type AlertType = (typeof ALERT_TYPES)[number]['id'];

export interface AlertEvent { type: AlertType; key: string; title: string; text: string; details?: Record<string, unknown>; match?: Record<string, unknown> }

export const ALERT_CHANNEL = 'mc:alert';

/** Olay tabanlı uyarıyı yayınlar (worker kurallara göre bildirim gönderir). */
export async function publishAlert(ev: AlertEvent) {
  try { await redis().publish(ALERT_CHANNEL, JSON.stringify(ev)); } catch { /* yok say */ }
}

interface RuleRow { id: string; name: string; channels: string[]; contact_ids: string[]; subject: string; params: any }
interface ContactRow { id: string; name: string; email: string | null; phone: string | null; whatsapp: string | null; telegram_chat_id: string | null; enabled: boolean }

function targetFor(c: ContactRow, ch: Channel): string | null {
  if (ch === 'email') return c.email;
  if (ch === 'sms') return c.phone;
  if (ch === 'whatsapp') return c.whatsapp || c.phone;
  return c.telegram_chat_id;
}

/**
 * Kural kanallarına ve kişilerine mesaj gönderir, sonuçları kaydeder.
 * Aynı olay için tekrar çalışırsa (iş yeniden denenirse) daha önce kabul edilen gönderimler atlanır;
 * Communication Hub'a aynı Idempotency-Key gittiği için kimseye ikinci mesaj gitmez.
 * Yalnızca tekrar denenebilir hatalar (ağ, 429, 5xx) için `retryable` döner.
 */
export async function deliver(rule: RuleRow, incidentId: string | null, kind: 'fire' | 'recover' | 'test', subject: string, text: string, eventKey?: string) {
  const general = await getSettings('general');
  const contacts = rule.contact_ids.length
    ? await db()<ContactRow[]>`select * from notify_contacts where id = any(${rule.contact_ids}::uuid[]) and enabled`
    : [];
  const custom = rule.subject?.trim() ?? '';
  const fullSubject = !custom ? subject : custom.includes('{title}') ? custom.replaceAll('{title}', subject) : `${custom} · ${subject}`;
  const link = general.panelUrl ? general.panelUrl.replace(/\/+$/, '') : undefined;
  const body = `${text}\n\n— ${general.siteName}`;
  let sent = 0, failed = 0, retryable = 0;
  for (const ch of rule.channels.filter((c): c is Channel => (CHANNELS as string[]).includes(c))) {
    for (const c of contacts) {
      const target = targetFor(c, ch);
      if (!target) continue;
      const key = idemKey(rule.id, incidentId ?? eventKey ?? '', kind, ch, c.id, fullSubject);
      // Önceki denemede kabul edildiyse tekrar gönderme
      const [prev] = await db()<{ id: string }[]>`select id from notify_deliveries where rule_id = ${rule.id} and contact_id = ${c.id} and channel = ${ch} and idem_key = ${key} and status <> 'failed' limit 1`;
      if (prev) { sent++; continue; }
      try {
        const r = await sendMessage(ch, target, { subject: fullSubject, text: body, link, linkText: 'Paneli aç', user: { id: c.id, name: c.name, email: c.email ?? undefined, phone: c.phone ?? undefined }, idempotencyKey: key });
        sent++;
        await db()`insert into notify_deliveries (rule_id, incident_id, kind, channel, contact_id, target, status, subject, message_id, idem_key, updated_at)
          values (${rule.id}, ${incidentId}, ${kind}, ${ch}, ${c.id}, ${target}, ${ch === 'telegram' ? 'sent' : 'queued'}, ${fullSubject}, ${r.messageId || null}, ${key}, now())`;
      } catch (e) {
        failed++;
        const ce = e instanceof CommsError ? e : null;
        if (!ce || ce.retryable) retryable++;
        await db()`insert into notify_deliveries (rule_id, incident_id, kind, channel, contact_id, target, status, error, error_code, request_id, subject, idem_key, updated_at)
          values (${rule.id}, ${incidentId}, ${kind}, ${ch}, ${c.id}, ${target}, 'failed', ${(e as Error).message.slice(0, 500)}, ${ce?.code ?? null}, ${ce?.requestId ?? null}, ${fullSubject}, ${key}, now())`;
        logEvent({ level: 'warn', category: 'notify', message: `Bildirim gönderilemedi (${ch} → ${c.name}): ${(e as Error).message}`, details: { code: ce?.code, requestId: ce?.requestId } });
      }
    }
  }
  return { sent, failed, retryable };
}
