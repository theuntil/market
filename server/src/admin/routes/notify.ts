import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { db } from '../../core/db';
import { ALERT_TYPES } from '../../core/alerts';
import { CHANNELS, CHANNEL_LABELS, CommsError, commsMessage, normalizeHubStatus, sendMessage, type Channel } from '../../core/comms';
import { getSettings } from '../../core/settings';
import { applyDeliveryStatus } from '../../core/deliveries';
import { perm } from '../auth';
import { bad, notFound, parse, zUuid } from '../http';
import { audit, diff } from '../audit';

const contactBody = z.object({
  name: z.string().trim().min(1).max(80),
  email: z.union([z.literal(''), z.email().max(200)]).nullable(),
  phone: z.string().trim().max(30).regex(/^[+\d\s()-]*$/, 'Geçersiz telefon').nullable(),
  whatsapp: z.string().trim().max(30).regex(/^[+\d\s()-]*$/, 'Geçersiz numara').nullable(),
  telegram_chat_id: z.string().trim().max(40).nullable(),
  enabled: z.boolean(),
}).partial();

const ruleBody = z.object({
  name: z.string().trim().min(1).max(120),
  event_type: z.enum(ALERT_TYPES.map((t) => t.id) as [string, ...string[]]),
  params: z.record(z.string(), z.any()),
  channels: z.array(z.enum(CHANNELS as [Channel, ...Channel[]])).min(1, 'En az bir kanal seçin'),
  contact_ids: z.array(zUuid).min(1, 'En az bir kişi seçin').max(100),
  subject: z.string().max(200),
  enabled: z.boolean(),
  cooldown_minutes: z.number().int().min(1).max(10080),
  notify_recovery: z.boolean(),
}).partial();

export default async function notifyRoutes(app: FastifyInstance) {
  app.get('/api/notify/meta', { preHandler: perm('notifications.view') }, async () => ({
    types: ALERT_TYPES, channels: CHANNELS.map((c) => ({ id: c, label: CHANNEL_LABELS[c] })),
  }));

  app.get('/api/notify/contacts', { preHandler: perm('notifications.view') }, async () => db()`select * from notify_contacts order by name`);

  app.post('/api/notify/contacts', { preHandler: perm('notifications.edit') }, async (req) => {
    const b = parse(contactBody.required({ name: true }), req.body);
    if (!b.email && !b.phone && !b.whatsapp && !b.telegram_chat_id) throw bad('En az bir iletişim bilgisi girin');
    const [r] = await db()<any[]>`insert into notify_contacts (name, email, phone, whatsapp, telegram_chat_id, enabled) values (${b.name}, ${b.email || null}, ${b.phone || null}, ${b.whatsapp || null}, ${b.telegram_chat_id || null}, ${b.enabled ?? true}) returning id`;
    await audit(req, 'notify.contact_create', { type: 'contact', id: r.id, name: b.name });
    return { id: r.id };
  });

  app.patch('/api/notify/contacts/:id', { preHandler: perm('notifications.edit') }, async (req) => {
    const { id } = parse(z.object({ id: zUuid }), req.params);
    const b = parse(contactBody, req.body);
    const [before] = await db()<any[]>`select * from notify_contacts where id = ${id}`;
    if (!before) throw notFound('Kişi');
    const m = { ...before, ...Object.fromEntries(Object.entries(b).filter(([, v]) => v !== undefined)) };
    const [after] = await db()<any[]>`update notify_contacts set name = ${m.name}, email = ${m.email || null}, phone = ${m.phone || null}, whatsapp = ${m.whatsapp || null}, telegram_chat_id = ${m.telegram_chat_id || null}, enabled = ${m.enabled}, updated_at = now() where id = ${id} returning *`;
    await audit(req, 'notify.contact_update', { type: 'contact', id, name: after.name }, diff(before, after));
    return { ok: true };
  });

  app.delete('/api/notify/contacts/:id', { preHandler: perm('notifications.edit') }, async (req) => {
    const { id } = parse(z.object({ id: zUuid }), req.params);
    const [c] = await db()<any[]>`delete from notify_contacts where id = ${id} returning name`;
    if (!c) throw notFound('Kişi');
    await db()`update notify_rules set contact_ids = array_remove(contact_ids, ${id}::uuid)`;
    await audit(req, 'notify.contact_delete', { type: 'contact', id, name: c.name });
    return { ok: true };
  });

  app.get('/api/notify/rules', { preHandler: perm('notifications.view') }, async () => db()`select * from notify_rules order by created_at`);

  app.post('/api/notify/rules', { preHandler: perm('notifications.edit') }, async (req) => {
    const b = parse(ruleBody.required({ name: true, event_type: true, channels: true, contact_ids: true }), req.body);
    const [r] = await db()<any[]>`insert into notify_rules (name, event_type, params, channels, contact_ids, subject, enabled, cooldown_minutes, notify_recovery)
      values (${b.name}, ${b.event_type}, ${db().json(b.params ?? {})}, ${b.channels}, ${b.contact_ids}, ${b.subject ?? ''}, ${b.enabled ?? true}, ${b.cooldown_minutes ?? 30}, ${b.notify_recovery ?? true}) returning id`;
    await audit(req, 'notify.rule_create', { type: 'rule', id: r.id, name: b.name });
    return { id: r.id };
  });

  app.patch('/api/notify/rules/:id', { preHandler: perm('notifications.edit') }, async (req) => {
    const { id } = parse(z.object({ id: zUuid }), req.params);
    const b = parse(ruleBody, req.body);
    const [before] = await db()<any[]>`select * from notify_rules where id = ${id}`;
    if (!before) throw notFound('Kural');
    const m = { ...before, ...Object.fromEntries(Object.entries(b).filter(([, v]) => v !== undefined)) };
    const [after] = await db()<any[]>`update notify_rules set name = ${m.name}, event_type = ${m.event_type}, params = ${db().json(m.params ?? {})}, channels = ${m.channels}, contact_ids = ${m.contact_ids},
      subject = ${m.subject}, enabled = ${m.enabled}, cooldown_minutes = ${m.cooldown_minutes}, notify_recovery = ${m.notify_recovery}, updated_at = now() where id = ${id} returning *`;
    await audit(req, 'notify.rule_update', { type: 'rule', id, name: after.name }, diff(before, after));
    return { ok: true };
  });

  app.delete('/api/notify/rules/:id', { preHandler: perm('notifications.edit') }, async (req) => {
    const { id } = parse(z.object({ id: zUuid }), req.params);
    const [r] = await db()<any[]>`delete from notify_rules where id = ${id} returning name`;
    if (!r) throw notFound('Kural');
    await audit(req, 'notify.rule_delete', { type: 'rule', id, name: r.name });
    return { ok: true };
  });

  /** Test mesajı: seçilen kanaldan anında gönderir ve sonucu döner. */
  app.post('/api/notify/test', { preHandler: perm('notifications.edit') }, async (req) => {
    const b = parse(z.object({ channel: z.enum(CHANNELS as [Channel, ...Channel[]]), contactId: zUuid.optional(), to: z.string().trim().max(200).optional() }), req.body);
    let to = b.to;
    let contact: any = null;
    if (b.contactId) {
      [contact] = await db()<any[]>`select * from notify_contacts where id = ${b.contactId}`;
      if (!contact) throw notFound('Kişi');
      to = b.channel === 'email' ? contact.email : b.channel === 'sms' ? contact.phone : b.channel === 'whatsapp' ? contact.whatsapp || contact.phone : contact.telegram_chat_id;
    }
    if (!to) throw bad('Bu kanal için alıcı bilgisi yok');
    const general = await getSettings('general');
    try {
      const r = await sendMessage(b.channel, to, {
        subject: 'Test bildirimi',
        text: `Bu bir test mesajıdır. Gönderen: ${req.auth!.user.name}. Zaman: ${new Date().toLocaleString('tr-TR', { timeZone: 'Europe/Istanbul' })}`,
        link: general.panelUrl || undefined,
        linkText: 'Paneli aç',
        user: contact ? { id: contact.id, name: contact.name, email: contact.email ?? undefined, phone: contact.phone ?? undefined } : undefined,
      });
      await db()`insert into notify_deliveries (kind, channel, contact_id, target, status, subject, message_id, updated_at) values ('test', ${b.channel}, ${b.contactId ?? null}, ${to}, ${b.channel === 'telegram' ? 'sent' : 'queued'}, 'Test bildirimi', ${r.messageId || null}, now())`;
      return { ok: true, messageId: r.messageId, status: r.status };
    } catch (e) {
      const ce = e instanceof CommsError ? e : null;
      await db()`insert into notify_deliveries (kind, channel, contact_id, target, status, error, error_code, request_id, subject, updated_at) values ('test', ${b.channel}, ${b.contactId ?? null}, ${to}, 'failed', ${(e as Error).message.slice(0, 500)}, ${ce?.code ?? null}, ${ce?.requestId ?? null}, 'Test bildirimi', now())`;
      return { ok: false, error: (e as Error).message, code: ce?.code ?? null };
    }
  });

  app.get('/api/notify/deliveries', { preHandler: perm('notifications.view') }, async (req) => {
    const q = parse(z.object({ limit: z.coerce.number().int().min(1).max(500).default(100) }), req.query);
    return db()`select d.id, d.ts, d.kind, d.channel, d.target, d.status, d.error, d.error_code, d.request_id, d.subject, d.message_id, d.updated_at,
        c.name as contact_name, r.name as rule_name
      from notify_deliveries d left join notify_contacts c on c.id = d.contact_id left join notify_rules r on r.id = d.rule_id order by d.ts desc limit ${q.limit}`;
  });

  /** Teslim durumunu Communication Hub'dan sorgular (GET /v1/messages/{id}). */
  app.post('/api/notify/deliveries/:id/refresh', { preHandler: perm('notifications.view') }, async (req) => {
    const { id } = parse(z.object({ id: z.coerce.number().int().positive() }), req.params);
    const [d] = await db()<any[]>`select id, message_id, channel from notify_deliveries where id = ${id}`;
    if (!d) throw notFound('Gönderim');
    if (!d.message_id || d.channel === 'telegram') throw bad('Bu gönderimin Communication Hub kaydı yok');
    try {
      const m = await commsMessage(d.message_id);
      await applyDeliveryStatus(d.message_id, normalizeHubStatus(m.status), m.error_code ?? null);
      const [row] = await db()`select id, status, error, error_code, updated_at from notify_deliveries where id = ${id}`;
      return row;
    } catch (e) {
      const ce = e instanceof CommsError ? e : null;
      throw Object.assign(new Error((e as Error).message), { statusCode: ce && ce.status >= 400 && ce.status < 500 ? 400 : 502, code: ce?.code });
    }
  });
}
