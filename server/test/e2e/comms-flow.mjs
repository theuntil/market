// Communication Hub entegrasyon testi (sahte hub ile): bağlantı testi, mesaj gönderimi, şablon kuralları,
// tekrar gönderim koruması, imzalı webhook ile teslim durumu, durum sorgusu ve telefonla şifre sıfırlama.
//   node test/e2e/comms-flow.mjs        (admin + worker çalışıyor olmalı)
import { networkInterfaces } from 'node:os';
import { createHmac, randomBytes } from 'node:crypto';
import { ADMIN, Session, check, sleep, summary, waitFor } from './lib.mjs';
import { MOCK_KEY, startMockHub } from '../mock/comms-hub.mjs';

const ADMIN_EMAIL = process.env.ADMIN_EMAIL ?? 'admin@test.com';
const ADMIN_PASS = process.env.ADMIN_PASS ?? 'Guclu-Sifre-2026!';
const RUN = Date.now().toString(36);
const B = 1 + Math.floor(Math.random() * 80) * 3; // 203.0.113.B..B+2 (belgeleme aralığı)
// Konteynerin loopback dışı adresi (sağlayıcı/servis adreslerinde loopback güvenlik gereği yasak)
const hostIp = Object.values(networkInterfaces()).flat().find((a) => a && a.family === 'IPv4' && !a.internal)?.address;
const PORT = 4555;
const SECRET = `whsec_${randomBytes(16).toString('hex')}`;
const cleanup = [];

async function main() {
  console.log(`Communication Hub entegrasyonu (sahte hub: ${hostIp}:${PORT})\n`);
  const hub = await startMockHub({ port: PORT, webhook: { url: `${ADMIN}/api/hooks/comms`, secret: SECRET } });
  cleanup.push(() => hub.close());
  const admin = new Session();
  await admin.login(ADMIN_EMAIL, ADMIN_PASS);
  const before = (await admin.get('/api/settings/comms')).json.value;
  // Sonunda test ayarları geri alınır (anahtar ve webhook anahtarı silinir)
  cleanup.push(() => admin.put('/api/settings/comms', { ...before, apiKey: '', webhookSecret: '', telegram: { ...before.telegram, botToken: undefined }, enabled: false }));

  // ---- Ayarlar ve bağlantı testi
  const loop = await admin.put('/api/settings/comms', { ...before, enabled: true, baseUrl: `http://127.0.0.1:${PORT}`, apiKey: MOCK_KEY });
  check('Ayar kaydedilir (anahtar şifreli; yanıtta görünmez)', loop.status === 200 && loop.json.value.apiKey === '' && loop.json.secrets.apiKey.set === true, `${loop.status}`);
  const pingLoop = await admin.post('/api/settings/comms/ping');
  check('Güvenlik: servis adresi loopback (127.0.0.1) olamaz', pingLoop.json.ok === false && /iç ağ|SSRF|engellendi/i.test(pingLoop.json.message), pingLoop.json.message);
  const put = await admin.put('/api/settings/comms', { baseUrl: `http://${hostIp}:${PORT}`, webhookSecret: SECRET, statusPolling: true, whatsapp: { template: '' }, alertChannels: { email: true, sms: true, whatsapp: true } });
  check('Servis adresi ve webhook anahtarı kaydedilir', put.status === 200 && put.json.secrets.webhookSecret.set, `${put.status}`);
  const ping = await admin.post('/api/settings/comms/ping');
  check('Bağlantı testi: proje adı ve izinler görünür', ping.json.ok && ping.json.project === 'MarketCore (test)' && ping.json.permissions.every((p) => p.granted === true), JSON.stringify(ping.json).slice(0, 200));
  await admin.put('/api/settings/comms', { apiKey: 'cm_live_yanlis' });
  const bad = await admin.post('/api/settings/comms/ping');
  check('Yanlış anahtar: hata kodu ve Türkçe açıklama', bad.json.ok === false && bad.json.code === 'INVALID_API_KEY' && !!bad.json.requestId, `${bad.json.code}`);
  await admin.put('/api/settings/comms', { apiKey: MOCK_KEY });

  // ---- E-posta (serbest metin + düğme)
  const gen = (await admin.get('/api/settings/general')).json.value;
  await admin.put('/api/settings/general', { panelUrl: 'https://panel.ornek.com' });
  cleanup.push(() => admin.put('/api/settings/general', { panelUrl: gen.panelUrl }));
  hub.state.requests.length = 0;
  const em = await admin.post('/api/settings/comms/test', { channel: 'email', to: 'ops@ornek.com' });
  const emReq = hub.state.requests.find((r) => r.path === '/v1/messages/send');
  check('E-posta: /v1/messages/send çağrılır, Bearer anahtar ve Idempotency-Key gönderilir', em.status === 200 && emReq?.headers.authorization === `Bearer ${MOCK_KEY}` && /^[\w.:-]{8,128}$/.test(emReq?.headers['idempotency-key'] ?? ''), `${em.status}`);
  check('E-posta gövdesi: channel/email/subject/text/language/link_text', emReq?.body.channel === 'email' && emReq.body.email === 'ops@ornek.com' && emReq.body.subject && emReq.body.text && emReq.body.language === 'tr' && emReq.body.link === 'https://panel.ornek.com' && emReq.body.link_text === 'Paneli aç', JSON.stringify(emReq?.body).slice(0, 200));

  // ---- WhatsApp: şablon yoksa 24 saat kuralı açıklaması
  const wa = await admin.post('/api/settings/comms/test', { channel: 'whatsapp', to: '+905321112233' });
  check('WhatsApp şablonsuz: OUTSIDE_CUSTOMER_SERVICE_WINDOW anlaşılır mesajla döner', wa.status === 502 && /24 saat/.test(wa.json?.error?.message ?? ''), wa.json?.error?.message);
  await admin.put('/api/settings/comms', { whatsapp: { template: 'sistem_uyarisi' } });
  hub.state.requests.length = 0;
  const wa2 = await admin.post('/api/settings/comms/test', { channel: 'whatsapp', to: '+905321112233' });
  const waReq = hub.state.requests.find((r) => r.path === '/v1/messages/send');
  check('WhatsApp şablonlu: değişkenler (baslik, mesaj) satır sonu içermeden gider', wa2.status === 200 && waReq?.body.template === 'sistem_uyarisi' && !/[\n\t]/.test(JSON.stringify(waReq.body.variables)), JSON.stringify(waReq?.body).slice(0, 220));
  const badPhone = await admin.post('/api/settings/comms/test', { channel: 'sms', to: '12345' });
  check('Geçersiz telefon: INVALID_PHONE_NUMBER kodu döner', badPhone.status === 502 && badPhone.json?.error?.code === 'INVALID_PHONE_NUMBER', `${badPhone.status} ${badPhone.json?.error?.code}`);

  // ---- Webhook ile teslim durumu
  const delivered = await waitFor(async () => {
    const d = await admin.get('/api/notify/deliveries?limit=20');
    const row = d.json.find((x) => x.message_id && x.channel === 'whatsapp' && x.status === 'delivered');
    return row ?? null;
  }, 8000);
  check('İmzalı webhook ile durum "İletildi" olur', !!delivered, delivered ? delivered.status : 'güncellenmedi');
  const raw = JSON.stringify({ event: 'message.failed', data: { message_id: delivered?.message_id, status: 'failed', error_code: 'X' } });
  const ts = String(Math.floor(Date.now() / 1000));
  const forged = await fetch(`${ADMIN}/api/hooks/comms`, { method: 'POST', headers: { 'content-type': 'application/json', 'x-comms-timestamp': ts, 'x-comms-signature': 'sha256=' + 'a'.repeat(64) }, body: raw });
  check('Sahte imzalı webhook reddedilir (401)', forged.status === 401, `${forged.status}`);
  const old = String(Math.floor(Date.now() / 1000) - 3600);
  const stale = await fetch(`${ADMIN}/api/hooks/comms`, { method: 'POST', headers: { 'content-type': 'application/json', 'x-comms-timestamp': old, 'x-comms-signature': 'sha256=' + createHmac('sha256', SECRET).update(`${old}.${raw}`).digest('hex') }, body: raw });
  check('Eski zaman damgalı (tekrar oynatılan) webhook reddedilir', stale.status === 401, `${stale.status}`);
  const after = (await admin.get('/api/notify/deliveries?limit=20')).json.find((x) => x.message_id === delivered?.message_id);
  check('Reddedilen webhook durumu değiştirmez', after?.status === 'delivered', after?.status);
  const goodTs = String(Math.floor(Date.now() / 1000));
  const readRaw = JSON.stringify({ event: 'message.read', data: { message_id: delivered?.message_id, status: 'read' } });
  const sig = createHmac('sha256', SECRET).update(`${goodTs}.${readRaw}`).digest('hex');
  const dlv = `dlv_${RUN}`;
  const r1 = await fetch(`${ADMIN}/api/hooks/comms`, { method: 'POST', headers: { 'content-type': 'application/json', 'x-comms-timestamp': goodTs, 'x-comms-signature': `sha256=${sig}`, 'x-comms-delivery': dlv }, body: readRaw });
  const r2 = await fetch(`${ADMIN}/api/hooks/comms`, { method: 'POST', headers: { 'content-type': 'application/json', 'x-comms-timestamp': goodTs, 'x-comms-signature': `sha256=${sig}`, 'x-comms-delivery': dlv }, body: readRaw });
  const readRow = (await admin.get('/api/notify/deliveries?limit=20')).json.find((x) => x.message_id === delivered?.message_id);
  check('Geçerli webhook işlenir, aynı teslim kimliği ikinci kez işlenmez', r1.status === 200 && r2.status === 200 && readRow?.status === 'read', readRow?.status);

  // ---- Kural ile uyarı + tekrar gönderim koruması
  const contact = await admin.post('/api/notify/contacts', { name: `Test Kişi ${RUN}`, email: `kisi-${RUN}@ornek.com`, phone: '+905329998877', enabled: true });
  cleanup.push(() => admin.del(`/api/notify/contacts/${contact.json.id}`));
  const rule = await admin.post('/api/notify/rules', { name: `Test kuralı ${RUN}`, event_type: 'login_locked', params: {}, channels: ['email', 'sms'], contact_ids: [contact.json.id], subject: '[Test] {title}', cooldown_minutes: 1, notify_recovery: false, enabled: true });
  cleanup.push(() => admin.del(`/api/notify/rules/${rule.json.id}`));
  hub.state.requests.length = 0;
  hub.state.failNext = 1; // ilk istek 503: iş tekrar denenmeli
  const sTest = new Session();
  const attacker = `198.51.100.${200 + (Date.now() % 40)}`;
  for (let i = 0; i < 5; i++) await sTest.req('POST', '/api/auth/login', { email: ADMIN_EMAIL, password: 'yanlis' }, { headers: { 'x-forwarded-for': attacker } }).catch(() => {});
  const sends = await waitFor(async () => {
    const reqs = hub.state.requests.filter((r) => r.path === '/v1/messages/send' && String(r.body.subject ?? r.body.text ?? '').includes('[Test]'));
    return reqs.length >= 3 ? reqs : null;
  }, 70_000);
  const emails = (sends ?? []).filter((r) => r.body.channel === 'email');
  const keys = new Set(emails.map((r) => r.headers['idempotency-key']));
  check('Kural tetiklenince e-posta ve SMS gider; 503 sonrası tekrar denenir', !!sends && sends.some((r) => r.body.channel === 'sms'), `istek: ${sends?.length ?? 0}`);
  check('Tekrar denemede aynı Idempotency-Key kullanılır (ikinci mesaj gitmez)', emails.length >= 1 && keys.size === 1, `e-posta isteği ${emails.length}, anahtar ${keys.size}`);
  const accepted = [...hub.state.messages.values()].filter((m) => String(m.body.subject ?? '').includes('[Test]') && m.channel === 'email');
  check('Hub tarafında tek e-posta mesajı oluşur', accepted.length === 1, `${accepted.length}`);
  check('Kişi bilgisi (user.id, ad) mesajla gönderilir', emails[0]?.body.user?.id === contact.json.id && emails[0]?.body.user?.name?.startsWith('Test Kişi'), JSON.stringify(emails[0]?.body.user));

  // ---- Durum sorgusu
  const list = await admin.get('/api/notify/deliveries?limit=50');
  const pending = list.json.find((x) => x.message_id && x.channel === 'sms' && x.status !== 'failed');
  if (pending) {
    const rf = await admin.post(`/api/notify/deliveries/${pending.id}/refresh`);
    check('Durum sorgusu (GET /v1/messages/{id}) çalışır', rf.status === 200 && ['queued', 'sent', 'delivered', 'read'].includes(rf.json.status), `${rf.status} ${rf.json?.status}`);
  } else check('Durum sorgusu için SMS kaydı bulundu', false);

  // ---- Telefonla şifre sıfırlama
  const pass = `Tel-${randomBytes(4).toString('hex')}-Aa1`;
  const roles = (await admin.get('/api/roles')).json;
  const u = await admin.post('/api/users', { email: `tel-${RUN}@test.local`, name: 'Telefon Testi', phone: '+905301234567', roleId: roles.find((r) => r.name === 'İzleyici')?.id ?? roles[roles.length - 1].id, password: pass });
  cleanup.push(() => admin.del(`/api/users/${u.json.id}`));
  const off = await new Session().req('POST', '/api/auth/forgot-phone', { email: `tel-${RUN}@test.local` });
  check('Telefonla sıfırlama kapalıyken uç nokta yok (404)', off.status === 404, `${off.status}`);
  await admin.put('/api/settings/comms', { otpReset: { enabled: true, channel: 'whatsapp', fallback: 'sms' } });
  const st = await new Session().req('GET', '/api/auth/state');
  check('Giriş ekranı telefonla sıfırlama seçeneğini görür', st.json?.features?.phoneReset === true);
  hub.state.requests.length = 0;
  const anon = new Session();
  const f1 = await anon.req('POST', '/api/auth/forgot-phone', { email: `tel-${RUN}@test.local` }, { headers: { 'x-forwarded-for': `203.0.113.${B}` } });
  const f2 = await anon.req('POST', '/api/auth/forgot-phone', { email: `yok-${RUN}@test.local` }, { headers: { 'x-forwarded-for': `203.0.113.${B + 1}` } });
  check('Kayıtlı ve kayıtsız e-posta için aynı yanıt (kullanıcı tespiti yok)', f1.status === 200 && f2.status === 200 && JSON.stringify(f1.json) === JSON.stringify(f2.json), `${f1.status}/${f2.status}`);
  const otpReq = await waitFor(async () => hub.state.requests.find((r) => r.path === '/v1/otp/send') ?? null, 5000);
  check('Kod kayıtlı telefona, seçilen kanal ve yedek kanalla istenir; kişinin IP\'si gönderilir', otpReq?.body.phone === '+905301234567' && otpReq.body.channel === 'whatsapp' && otpReq.body.fallback_channel === 'sms' && otpReq.body.client_ip === `203.0.113.${B}`, JSON.stringify(otpReq?.body));
  check('Kayıtsız e-posta için kod istenmez', hub.state.requests.filter((r) => r.path === '/v1/otp/send').length === 1);
  const again = await anon.req('POST', '/api/auth/forgot-phone', { email: `yok-${RUN}@test.local` }, { headers: { 'x-forwarded-for': `203.0.113.${B + 1}` } });
  check('Tekrar istek beklemesi herkes için aynı (429 + Retry-After)', again.status === 429 && Number(again.headers.get('retry-after')) > 0, `${again.status}`);
  const wrong = await anon.req('POST', '/api/auth/reset-phone', { email: `tel-${RUN}@test.local`, code: '000000', password: 'Yeni-Sifre-2026!x' }, { headers: { 'x-forwarded-for': `203.0.113.${B}` } });
  check('Yanlış kod reddedilir', wrong.status === 400 && wrong.json?.error?.code === 'BAD_CODE', `${wrong.status}`);
  const weak = await anon.req('POST', '/api/auth/reset-phone', { email: `tel-${RUN}@test.local`, code: '123456', password: 'kisa' }, { headers: { 'x-forwarded-for': `203.0.113.${B}` } });
  check('Zayıf şifre, kod harcanmadan reddedilir', weak.status === 400 && hub.state.otps.has('+905301234567'), `${weak.status}`);
  const ok = await anon.req('POST', '/api/auth/reset-phone', { email: `tel-${RUN}@test.local`, code: '123456', password: 'Yeni-Sifre-2026!x' }, { headers: { 'x-forwarded-for': `203.0.113.${B}` } });
  check('Doğru kodla şifre değişir', ok.status === 200, `${ok.status} ${JSON.stringify(ok.json).slice(0, 120)}`);
  const login = await new Session().req('POST', '/api/auth/login', { email: `tel-${RUN}@test.local`, password: 'Yeni-Sifre-2026!x' }, { headers: { 'x-forwarded-for': `203.0.113.${B + 2}` } });
  check('Yeni şifreyle giriş yapılır', login.status === 200, `${login.status}`);
  const reuse = await anon.req('POST', '/api/auth/reset-phone', { email: `tel-${RUN}@test.local`, code: '123456', password: 'Baska-Sifre-2026!x' }, { headers: { 'x-forwarded-for': `203.0.113.${B}` } });
  check('Aynı kod ikinci kez kullanılamaz', reuse.status === 400, `${reuse.status}`);
  await admin.put('/api/settings/comms', { otpReset: { enabled: false, channel: 'whatsapp', fallback: 'sms' } });
}

try { await main(); } catch (e) { console.error(e); check('Test betiği hatasız tamamlandı', false, e.message); } finally {
  for (const f of cleanup.reverse()) { try { await f(); } catch { /* yok say */ } }
}
const ok = summary('Communication Hub entegrasyonu');
process.exit(ok ? 0 : 1);
