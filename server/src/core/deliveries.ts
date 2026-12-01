/**
 * Bildirim teslim durumları: Communication Hub webhook'ları ve (webhook yoksa) kısa aralıklı durum sorgusu.
 */
import { createHmac, timingSafeEqual } from 'node:crypto';
import { db } from './db';
import { redis } from './redis';
import { getSettings } from './settings';
import { CommsError, commsMessage, DELIVERY_RANK, normalizeHubStatus } from './comms';
import { logEvent } from './events';

const RANK_SQL = (col: string) => `(case ${col} when 'queued' then 1 when 'sent' then 3 when 'delivered' then 4 when 'read' then 5 when 'failed' then 6 else 0 end)`;

/** Teslim durumunu günceller; daha geri bir duruma düşürmez (okundu → iletildi olmaz). */
export async function applyDeliveryStatus(messageId: string, status: string, errorCode?: string | null, error?: string | null) {
  const st = normalizeHubStatus(status);
  const rank = DELIVERY_RANK[st] ?? 0;
  const sql = db();
  const r = await sql`
    update notify_deliveries set
      status = ${st},
      error_code = coalesce(${errorCode ?? null}, error_code),
      error = case when ${st} = 'failed' then coalesce(${error ?? null}, error, ${errorCode ?? null}) else error end,
      updated_at = now()
    where message_id = ${messageId} and ${sql.unsafe(RANK_SQL('status'))} < ${rank}`;
  if (st === 'failed' && r.count) {
    logEvent({ level: 'warn', category: 'notify', message: `Bildirim teslim edilemedi (${errorCode ?? 'bilinmeyen neden'})`, details: { messageId } });
  }
  return r.count;
}

/**
 * Webhook imzası: HMAC-SHA256(secret, `${timestamp}.${hamGövde}`), başlık `X-Comms-Signature: sha256=<hex>`.
 * Zaman damgası 5 dakikadan eskiyse reddedilir (tekrar oynatma koruması).
 */
export function verifyCommsSignature(rawBody: string, timestamp: string | undefined, signature: string | undefined, secret: string, now = Date.now()) {
  if (!secret || !timestamp || !signature) return { ok: false as const, reason: 'missing' };
  const ts = Number(timestamp);
  if (!Number.isFinite(ts)) return { ok: false as const, reason: 'timestamp' };
  const tsSec = ts > 1e12 ? ts / 1000 : ts;
  if (Math.abs(now / 1000 - tsSec) > 300) return { ok: false as const, reason: 'stale' };
  const expected = createHmac('sha256', secret).update(`${timestamp}.${rawBody}`).digest('hex');
  const got = signature.replace(/^sha256=/i, '').trim().toLowerCase();
  if (got.length !== expected.length || !/^[0-9a-f]+$/.test(got)) return { ok: false as const, reason: 'signature' };
  const ok = timingSafeEqual(Buffer.from(got, 'hex'), Buffer.from(expected, 'hex'));
  return ok ? { ok: true as const } : { ok: false as const, reason: 'signature' };
}

/** Webhook olayını işler. Aynı teslim kimliği (X-Comms-Delivery) ikinci kez işlenmez. */
export async function handleCommsEvent(event: any, deliveryId?: string) {
  if (deliveryId) {
    const fresh = await redis().set(`mc:comms:dlv:${deliveryId.slice(0, 120)}`, '1', 'EX', 86400 * 2, 'NX');
    if (fresh !== 'OK') return { duplicate: true };
  }
  await redis().set('mc:comms:hook:last', String(Date.now()), 'EX', 86400 * 7);
  const type = String(event?.event ?? '');
  const d = event?.data ?? {};
  if (type.startsWith('message.') && d.message_id) {
    const status = type === 'message.failed' ? 'failed' : type.slice('message.'.length);
    const n = await applyDeliveryStatus(String(d.message_id), d.status ?? status, d.error_code ?? null);
    return { updated: n };
  }
  return { ignored: true };
}

/**
 * Webhook tanımlı değilse (veya bazı olaylar gelmediyse) bekleyen gönderimlerin durumunu sorgular.
 * message.read izni yoksa 6 saat boyunca tekrar denemez.
 */
export async function pollDeliveryStatuses(limit = 25) {
  const s = await getSettings('comms');
  if (!s.enabled || !s.apiKey || !s.statusPolling) return 0;
  if (await redis().get('mc:comms:noread')) return 0;
  const hookRecent = Number((await redis().get('mc:comms:hook:last')) ?? 0) > Date.now() - 86400_000;
  const rows = await db()<{ id: string; message_id: string }[]>`
    select id, message_id from notify_deliveries
    where message_id is not null and channel <> 'telegram' and status in ('queued', 'sent')
      and ts > now() - interval '6 hours'
      and ts < now() - ${hookRecent ? '15 minutes' : '20 seconds'}::interval
      and (updated_at is null or updated_at < now() - interval '1 minute')
    order by updated_at nulls first limit ${limit}`;
  let n = 0;
  for (const r of rows) {
    try {
      const m = await commsMessage(r.message_id);
      n += await applyDeliveryStatus(r.message_id, m.status, m.error_code ?? null);
      await db()`update notify_deliveries set updated_at = now() where id = ${r.id}`;
    } catch (e) {
      const ce = e instanceof CommsError ? e : null;
      if (ce?.code === 'PERMISSION_DENIED') {
        await redis().set('mc:comms:noread', '1', 'EX', 6 * 3600);
        logEvent({ level: 'info', category: 'notify', message: 'Teslim durumu sorgulanamıyor: Communication Hub anahtarında message.read izni yok (webhook kullanabilirsiniz)' });
        return n;
      }
      if (ce?.code === 'NOT_FOUND') { await db()`update notify_deliveries set updated_at = now() where id = ${r.id}`; continue; }
      if (ce && !ce.retryable) continue;
      return n; // ağ/429/5xx: bir sonraki turda
    }
  }
  return n;
}
