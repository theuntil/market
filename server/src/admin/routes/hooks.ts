import type { FastifyInstance } from 'fastify';
import { getSettings } from '../../core/settings';
import { handleCommsEvent, verifyCommsSignature } from '../../core/deliveries';
import { logEvent } from '../../core/events';

/**
 * Dış servislerden gelen bildirimler (oturum gerektirmez; imza ile doğrulanır).
 * Communication Hub → Proje → Webhook'lar: adres https://panel.alanadiniz.com/api/hooks/comms
 */
export default async function hookRoutes(app: FastifyInstance) {
  // İmza ham gövde üzerinden hesaplandığı için bu kapsamda JSON metin olarak alınır
  app.addContentTypeParser('application/json', { parseAs: 'string', bodyLimit: 256 * 1024 }, (_req, body, done) => done(null, body));

  app.post('/api/hooks/comms', async (req, reply) => {
    const s = await getSettings('comms');
    if (!s.webhookSecret) return reply.status(404).send({ error: { code: 'NOT_FOUND', message: 'Bulunamadı' } });
    const raw = typeof req.body === 'string' ? req.body : '';
    const v = verifyCommsSignature(raw, req.headers['x-comms-timestamp'] as string | undefined, req.headers['x-comms-signature'] as string | undefined, s.webhookSecret);
    if (!v.ok) {
      logEvent({ level: 'warn', category: 'security', message: `Geçersiz Communication Hub webhook isteği (${v.reason})` });
      return reply.status(401).send({ error: { code: 'BAD_SIGNATURE', message: 'İmza doğrulanamadı' } });
    }
    let event: any;
    try { event = JSON.parse(raw); } catch { return reply.status(400).send({ error: { code: 'BAD_REQUEST', message: 'Geçersiz gövde' } }); }
    await handleCommsEvent(event, req.headers['x-comms-delivery'] as string | undefined);
    return { ok: true };
  });
}
