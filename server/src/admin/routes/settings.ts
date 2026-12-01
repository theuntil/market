import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { getSettingsForClient, settingsSchemas, updateSettings, type SettingsGroup } from '../../core/settings';
import { testStorage } from '../../core/storage';
import { CommsError, COMMS_PERMISSIONS, commsPing, sendMessage, CHANNELS, type Channel } from '../../core/comms';
import { getSettings } from '../../core/settings';
import { db } from '../../core/db';
import { perm, sudo, requireAuth } from '../auth';
import { HttpErr, bad, parse } from '../http';
import { audit } from '../audit';
import { syncRules } from '../../core/blocks';

const GROUPS = Object.keys(settingsSchemas) as SettingsGroup[];
const SENSITIVE: SettingsGroup[] = ['security', 'ipApi', 'comms', 'storage', 'protection'];

export default async function settingsRoutes(app: FastifyInstance) {
  app.get('/api/settings', { preHandler: perm('settings.view') }, async () => {
    const out: Record<string, unknown> = {};
    for (const g of GROUPS) out[g] = await getSettingsForClient(g);
    return out;
  });

  app.get('/api/settings/:group', { preHandler: perm('settings.view') }, async (req) => {
    const { group } = parse(z.object({ group: z.enum(GROUPS as [SettingsGroup, ...SettingsGroup[]]) }), req.params);
    return getSettingsForClient(group);
  });

  app.put('/api/settings/:group', { preHandler: requireAuth }, async (req) => {
    const { group } = parse(z.object({ group: z.enum(GROUPS as [SettingsGroup, ...SettingsGroup[]]) }), req.params);
    await (SENSITIVE.includes(group) ? sudo('settings.edit') : perm('settings.edit'))(req);
    if (group === 'ipApi' || group === 'protection') await perm('security.edit')(req);
    if (!req.body || typeof req.body !== 'object') throw bad('Geçersiz gövde');
    const changed = await updateSettings(group, req.body, req.auth!.user.id);
    await audit(req, 'settings.update', { type: 'settings', id: group, name: group }, { fields: changed });
    if (group === 'protection') await syncRules();
    return { ok: true, changed, ...(await getSettingsForClient(group)) };
  });

  app.post('/api/settings/storage/test', { preHandler: perm('settings.edit') }, async () => testStorage());

  /** Anahtarın çalıştığını, Communication Hub projesini ve izinleri gösterir (GET /v1/ping). */
  app.post('/api/settings/comms/ping', { preHandler: perm('settings.edit') }, async () => {
    try {
      const r = await commsPing();
      const perms = new Set(r.permissions);
      return {
        ok: true,
        project: r.project ?? null,
        environment: r.environment ?? null,
        permissions: COMMS_PERMISSIONS.map((p) => ({ ...p, granted: perms.size ? perms.has(p.id) || perms.has('*') : null })),
      };
    } catch (e) {
      const ce = e instanceof CommsError ? e : null;
      return { ok: false, code: ce?.code ?? 'ERROR', message: (e as Error).message, requestId: ce?.requestId ?? null };
    }
  });

  app.post('/api/settings/comms/test', { preHandler: perm('settings.edit') }, async (req) => {
    const b = parse(z.object({ channel: z.enum(CHANNELS as [Channel, ...Channel[]]), to: z.string().trim().min(3).max(200) }), req.body);
    const general = await getSettings('general');
    try {
      const r = await sendMessage(b.channel, b.to, {
        subject: 'Bağlantı testi',
        text: `${general.siteName} bildirimleri bu kanaldan size ulaşabiliyor.`,
        link: general.panelUrl || undefined,
        linkText: 'Paneli aç',
        user: { id: req.auth!.user.id, name: req.auth!.user.name, email: req.auth!.user.email },
      });
      await db()`insert into notify_deliveries (kind, channel, target, status, subject, message_id, updated_at) values ('test', ${b.channel}, ${b.to}, ${b.channel === 'telegram' ? 'sent' : 'queued'}, 'Bağlantı testi', ${r.messageId || null}, now())`;
      return { ok: true, messageId: r.messageId, status: r.status };
    } catch (e) {
      const ce = e instanceof CommsError ? e : null;
      await db()`insert into notify_deliveries (kind, channel, target, status, error, error_code, request_id, subject, updated_at) values ('test', ${b.channel}, ${b.to}, 'failed', ${(e as Error).message.slice(0, 500)}, ${ce?.code ?? null}, ${ce?.requestId ?? null}, 'Bağlantı testi', now())`;
      throw new HttpErr(502, ce?.code ?? 'SEND_FAILED', (e as Error).message);
    }
  });
}
