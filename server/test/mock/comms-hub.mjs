// Communication Hub'ın belgelenmiş davranışını taklit eden test sunucusu (yalnızca testler için).
//   import { startMockHub } from './comms-hub.mjs'; const hub = await startMockHub({ port: 4555 });
// Kod: telefon/e-posta başına her zaman 123456. Webhook verilirse teslim olayları imzalı gönderilir.
import { createServer } from 'node:http';
import { createHmac, randomBytes } from 'node:crypto';

export const MOCK_KEY = 'cm_live_mocktestkey0000000000000000';

export async function startMockHub({ port = 4555, host = '0.0.0.0', permissions = ['otp.send', 'message.send', 'message.read'], webhook = null } = {}) {
  const state = { messages: new Map(), idem: new Map(), otps: new Map(), requests: [], failNext: 0, webhook };
  const send = (res, status, body, headers = {}) => { res.writeHead(status, { 'content-type': 'application/json', ...headers }); res.end(JSON.stringify(body)); };
  const err = (res, status, code, message, details, headers) => send(res, status, { success: false, error: { code, message, request_id: `req_${randomBytes(4).toString('hex')}`, ...(details ? { details } : {}) } }, headers);

  async function fireWebhook(event, data) {
    if (!state.webhook?.url) return;
    const body = JSON.stringify({ event, project_id: 'cm_mock', created_at: new Date().toISOString(), data });
    const ts = String(Math.floor(Date.now() / 1000));
    const sig = createHmac('sha256', state.webhook.secret).update(`${ts}.${body}`).digest('hex');
    try {
      await fetch(state.webhook.url, { method: 'POST', headers: { 'content-type': 'application/json', 'x-comms-timestamp': ts, 'x-comms-signature': `sha256=${sig}`, 'x-comms-delivery': `dlv_${randomBytes(6).toString('hex')}` }, body });
    } catch { /* yok say */ }
  }

  const server = createServer((req, res) => {
    let raw = '';
    req.on('data', (c) => { raw += c; });
    req.on('end', async () => {
      const url = new URL(req.url, 'http://x');
      let body = {};
      try { body = raw ? JSON.parse(raw) : {}; } catch { return err(res, 400, 'VALIDATION_ERROR', 'İstek doğrulanamadı.'); }
      state.requests.push({ method: req.method, path: url.pathname, body, headers: req.headers });
      if (url.pathname === '/health') return send(res, 200, { ok: true });
      const auth = req.headers.authorization ?? '';
      if (!auth.startsWith('Bearer ')) return err(res, 401, 'UNAUTHORIZED', 'Kimlik doğrulama gerekli.');
      if (auth.slice(7) !== MOCK_KEY) return err(res, 401, 'INVALID_API_KEY', 'API anahtarı geçersiz.');
      if (state.failNext > 0) { state.failNext--; return err(res, 503, 'SERVICE_DISABLED', 'Servis bakım modunda.'); }

      if (req.method === 'GET' && url.pathname === '/v1/ping') {
        return send(res, 200, { success: true, data: { project: { id: 'cm_mock', name: 'MarketCore (test)' }, environment: 'live', permissions } });
      }

      if (req.method === 'POST' && url.pathname === '/v1/messages/send') {
        if (!permissions.includes('message.send')) return err(res, 403, 'PERMISSION_DENIED', 'Bu işlem için yetkiniz yok.');
        const key = req.headers['idempotency-key'];
        if (key) {
          const prev = state.idem.get(key);
          if (prev) {
            if (prev.raw !== raw) return err(res, 409, 'IDEMPOTENCY_CONFLICT', 'Aynı Idempotency-Key farklı bir istek gövdesiyle kullanılmış.');
            return send(res, 202, prev.response);
          }
        }
        const ch = body.channel ?? 'whatsapp';
        if (!['whatsapp', 'sms', 'email'].includes(ch)) return err(res, 400, 'VALIDATION_ERROR', 'İstek doğrulanamadı.');
        if (ch === 'email' ? !body.email : !body.phone) return err(res, 400, 'RECIPIENT_REQUIRED', 'Kanala uygun alıcı gerekli.');
        if (ch !== 'email' && !/^\+\d{10,15}$/.test(String(body.phone).replace(/[\s()-]/g, ''))) return err(res, 400, 'INVALID_PHONE_NUMBER', 'Telefon numarası geçersiz. E.164 formatı bekleniyor.');
        if (ch === 'whatsapp' && body.text && !body.template) return err(res, 403, 'OUTSIDE_CUSTOMER_SERVICE_WINDOW', 'Serbest metin mesajı yalnızca 24 saatlik müşteri hizmeti penceresinde gönderilebilir.');
        if (body.template === 'yok') return err(res, 404, 'TEMPLATE_NOT_FOUND', 'Şablon bulunamadı.');
        if (body.template) {
          const vars = body.variables ?? {};
          if (ch === 'whatsapp' && Object.values(vars).some((v) => /[\n\t]| {5,}/.test(String(v)))) return err(res, 400, 'VALIDATION_ERROR', 'WhatsApp değişkeni satır sonu içeremez.');
          const missing = ['baslik', 'mesaj'].filter((k) => !(k in vars));
          if (missing.length) return err(res, 400, 'TEMPLATE_PARAM_MISMATCH', 'Şablon değişkenleri eşleşmiyor.', { missing });
        }
        const id = `cm${randomBytes(10).toString('hex')}`;
        const msg = { id, channel: ch, status: 'queued', body, created: Date.now() };
        state.messages.set(id, msg);
        const response = { success: true, data: { message_id: id, channel: ch, status: 'queued', category: body.category ?? 'transactional' } };
        if (key) state.idem.set(key, { raw, response });
        send(res, 202, response);
        setTimeout(() => { msg.status = 'sent'; void fireWebhook('message.sent', { message_id: id, channel: ch, status: 'sent', recipient: 'gizli', error_code: null }); }, 150);
        setTimeout(() => { msg.status = 'delivered'; void fireWebhook('message.delivered', { message_id: id, channel: ch, status: 'delivered', recipient: 'gizli', error_code: null }); }, 400);
        return;
      }

      const mm = url.pathname.match(/^\/v1\/messages\/([\w-]+)$/);
      if (req.method === 'GET' && mm) {
        if (!permissions.includes('message.read')) return err(res, 403, 'PERMISSION_DENIED', 'Bu işlem için yetkiniz yok.');
        const m = state.messages.get(mm[1]);
        if (!m) return err(res, 404, 'NOT_FOUND', 'Kayıt bulunamadı.');
        return send(res, 200, { success: true, data: { message_id: m.id, channel: m.channel, status: m.status, error_code: null } });
      }

      if (req.method === 'POST' && url.pathname === '/v1/otp/send') {
        if (!permissions.includes('otp.send')) return err(res, 403, 'PERMISSION_DENIED', 'Bu işlem için yetkiniz yok.');
        if (!body.phone && !body.email) return err(res, 400, 'RECIPIENT_REQUIRED', 'Kanala uygun alıcı gerekli.');
        const rcpt = body.phone ?? body.email;
        const prev = state.otps.get(rcpt);
        if (prev && Date.now() - prev.sentAt < 30_000) {
          const left = Math.ceil((30_000 - (Date.now() - prev.sentAt)) / 1000);
          return err(res, 429, 'RATE_LIMITED', `Yeni kod istemek için ${left} saniye bekleyin.`, { reason: 'resend_cooldown', retry_after_seconds: left }, { 'retry-after': String(left) });
        }
        state.otps.set(rcpt, { code: '123456', sentAt: Date.now(), attempts: 0, channel: body.channel ?? 'whatsapp' });
        return send(res, 202, { success: true, data: { otp_id: `otp_${randomBytes(6).toString('hex')}`, message_id: `cm${randomBytes(6).toString('hex')}`, channel: body.channel ?? 'whatsapp', status: 'queued', expires_in: 300, max_attempts: 5, resend_available_in: 30 } });
      }

      if (req.method === 'POST' && url.pathname === '/v1/otp/verify') {
        const rcpt = body.phone ?? body.email;
        const o = state.otps.get(rcpt);
        if (!o) return err(res, 400, 'OTP_NOT_FOUND', 'Aktif doğrulama kodu bulunamadı.');
        if (o.attempts >= 5) return err(res, 429, 'OTP_MAX_ATTEMPTS', 'Çok fazla hatalı deneme yapıldı. 15 dakika sonra tekrar deneyin.', { reason: 'locked', retry_after_seconds: 900 });
        if (String(body.code) !== o.code) { o.attempts++; return err(res, 400, 'OTP_INVALID', 'Doğrulama kodu hatalı.', { attempts_remaining: 5 - o.attempts }); }
        state.otps.delete(rcpt);
        return send(res, 200, { success: true, data: { verified: true, otp_id: 'otp_x' } });
      }

      return err(res, 404, 'NOT_FOUND', 'Kayıt bulunamadı.');
    });
  });
  await new Promise((r) => server.listen(port, host, r));
  return { state, port, close: () => new Promise((r) => server.close(r)) };
}

// Doğrudan çalıştırılırsa: node test/mock/comms-hub.mjs [port]
if (import.meta.url === `file://${process.argv[1]}`) {
  const port = Number(process.argv[2] ?? 4555);
  await startMockHub({ port, webhook: process.env.WEBHOOK_URL ? { url: process.env.WEBHOOK_URL, secret: process.env.WEBHOOK_SECRET ?? '' } : null });
  console.log(`Sahte Communication Hub: http://0.0.0.0:${port} (anahtar: ${MOCK_KEY})`);
}
