// Güvenlik ve saldırı testleri. Çalışan admin (:3000) + gateway (:3001) + worker gerektirir.
//   node test/security/run.mjs
// Test, sahte istemci IP'leri için X-Forwarded-For kullanır (yerel bağlantı güvenilir vekil sayılır).
// Kendi oluşturduğu kullanıcı, rol, proje ve engelleri sonunda temizler.
import { createHmac, randomBytes } from 'node:crypto';
import WebSocket from 'ws';
import postgres from 'postgres';
import Redis from 'ioredis';
import { ADMIN, API, Session, api, check, sleep, summary, waitFor } from '../e2e/lib.mjs';

const ADMIN_EMAIL = process.env.ADMIN_EMAIL ?? 'admin@test.com';
const ADMIN_PASS = process.env.ADMIN_PASS ?? 'Guclu-Sifre-2026!';
const sql = postgres(process.env.DATABASE_URL, { max: 2, onnotice: () => {} });
const rds = new Redis(process.env.REDIS_URL);
const RUN = Date.now().toString(36);
const fakeIp = (n) => `198.51.100.${n}`;
const cleanup = [];

// ---- TOTP (RFC 6238) ------------------------------------------------------------------
function base32Decode(s) {
  const alpha = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';
  let bits = 0, val = 0; const out = [];
  for (const c of s.replace(/=+$/, '').toUpperCase()) { val = (val << 5) | alpha.indexOf(c); bits += 5; if (bits >= 8) { out.push((val >>> (bits - 8)) & 255); bits -= 8; } }
  return Buffer.from(out);
}
function totp(secret, offset = 0) {
  const counter = Math.floor(Date.now() / 30000) + offset;
  const buf = Buffer.alloc(8); buf.writeBigUInt64BE(BigInt(counter));
  const h = createHmac('sha1', base32Decode(secret)).update(buf).digest();
  const o = h[h.length - 1] & 15;
  return String((h.readUInt32BE(o) & 0x7fffffff) % 1_000_000).padStart(6, '0');
}

async function raw(base, method, path, { headers = {}, body } = {}) {
  const res = await fetch(base + path, { method, headers, body });
  const text = await res.text();
  let json = null; try { json = JSON.parse(text); } catch { json = text; }
  return { status: res.status, json, headers: res.headers, text };
}

/** Test IP aralığındaki (198.51.100.0/24) engelleri, puanları ve sayaçları temizler; testler tekrar çalıştırılabilir. */
async function resetTestIps(admin) {
  const l = await admin.get('/api/security/blocks?status=active&q=198.51.100.');
  for (const b of (l.json ?? []).filter((x) => String(x.ip).startsWith('198.51.100.') || x.ip === '203.0.113.5')) await admin.del(`/api/security/blocks/${b.id}`);
  for (const pattern of ['mc:ips:198.51.100.*', 'mc:lf:login-ip:198.51.100.*', 'mc:blocklock:198.51.100.*', 'mc:ipr:*198.51.100.*']) {
    let cursor = '0';
    do { const [n, keys] = await rds.scan(cursor, 'MATCH', pattern, 'COUNT', 500); cursor = n; if (keys.length) await rds.del(...keys); } while (cursor !== '0');
  }
  await sleep(500);
}

async function main() {
  console.log('Güvenlik testleri\n');
  const admin = new Session();
  await admin.login(ADMIN_EMAIL, ADMIN_PASS);
  await resetTestIps(admin);
  cleanup.push(async () => resetTestIps(admin));

  // Test kullanıcıları ve rol
  const role = await admin.post('/api/roles', { name: `Salt okunur ${RUN}`, description: 'test', permissions: ['dashboard.view', 'symbols.view'] });
  cleanup.push(async () => admin.del(`/api/roles/${role.json.id}`));
  const pass = `Tst-${randomBytes(6).toString('hex')}-9a`;
  const roEmail = `ro-${RUN}@test.local`;
  const ro = await admin.post('/api/users', { email: roEmail, name: 'Salt Okunur', roleId: role.json.id, password: pass });
  cleanup.push(async () => admin.del(`/api/users/${ro.json.id}`));
  const roles = await admin.get('/api/roles');
  const superRole = roles.json.find((r) => r.permissions.includes('*'));
  const lockEmail = `lock-${RUN}@test.local`;
  const lockUser = await admin.post('/api/users', { email: lockEmail, name: 'Kilit Testi', roleId: role.json.id, password: pass });
  cleanup.push(async () => admin.del(`/api/users/${lockUser.json.id}`));

  // ================= PANEL =================
  console.log('Panel kimlik doğrulama');
  {
    const ip = { 'x-forwarded-for': fakeIp(10) };
    const s = new Session();
    let last;
    for (let i = 0; i < 5; i++) last = await s.req('POST', '/api/auth/login', { email: lockEmail, password: 'yanlis-sifre' }, { headers: ip });
    check('Hatalı şifre: genel mesaj (hangi alanın yanlış olduğu söylenmez)', last.status === 401 && /E-posta veya şifre hatalı/.test(last.json?.error?.message ?? ''), JSON.stringify(last.json));
    const locked = await s.req('POST', '/api/auth/login', { email: lockEmail, password: pass }, { headers: ip });
    check('5 hatalı denemeden sonra o IP için hesap kilitlenir (doğru şifre de reddedilir)', locked.status === 423, `${locked.status}`);
    const other = await new Session().req('POST', '/api/auth/login', { email: lockEmail, password: pass }, { headers: { 'x-forwarded-for': fakeIp(11) } });
    check('Saldırgan IP kilitlenince gerçek kullanıcı başka IP\'den girebilir (kilitleme ile DoS yok)', other.status === 200, `${other.status}`);
    const t0 = Date.now(); const a = await new Session().req('POST', '/api/auth/login', { email: `yok-${RUN}@test.local`, password: 'x' }, { headers: { 'x-forwarded-for': fakeIp(12) } }); const ta = Date.now() - t0;
    const t1 = Date.now(); const b = await new Session().req('POST', '/api/auth/login', { email: roEmail, password: 'x' }, { headers: { 'x-forwarded-for': fakeIp(12) } }); const tb = Date.now() - t1;
    check('Kullanıcı tespiti yok: olmayan ve var olan e-posta aynı yanıt', a.status === b.status && a.json?.error?.message === b.json?.error?.message, `${a.status}/${b.status}`);
    check('Kullanıcı tespiti yok: yanıt süreleri benzer (sahte argon2 doğrulaması)', Math.abs(ta - tb) < Math.max(150, Math.max(ta, tb) * 0.6), `${ta} ms / ${tb} ms`);
    let limited = null;
    for (let i = 0; i < 25 && !limited; i++) {
      const r = await new Session().req('POST', '/api/auth/login', { email: `x${i}-${RUN}@test.local`, password: 'x' }, { headers: { 'x-forwarded-for': fakeIp(13) } });
      if (r.status === 429) limited = i;
    }
    check('IP başına giriş denemesi sınırı (10 dakikada 20)', limited != null && limited <= 21, `sınır: ${limited}`);
  }

  console.log('\nOturum, CSRF ve başlıklar');
  {
    const r = await raw(ADMIN, 'POST', '/api/auth/login', { headers: { 'content-type': 'application/json', 'x-mc-csrf': '1', 'x-forwarded-for': fakeIp(14) }, body: JSON.stringify({ email: roEmail, password: pass }) });
    const cookie = r.headers.get('set-cookie') ?? '';
    check('Oturum çerezi HttpOnly', /HttpOnly/i.test(cookie), cookie);
    check('Oturum çerezi SameSite=Strict', /SameSite=Strict/i.test(cookie), cookie);
    const noCsrf = await raw(ADMIN, 'POST', '/api/auth/logout', { headers: { cookie: cookie.split(';')[0], 'content-type': 'application/json' }, body: '{}' });
    check('CSRF: özel başlık olmadan değişiklik isteği reddedilir', noCsrf.status === 403, `${noCsrf.status}`);
    const evil = await raw(ADMIN, 'POST', '/api/auth/logout', { headers: { cookie: cookie.split(';')[0], 'x-mc-csrf': '1', origin: 'https://kotu-site.com', 'content-type': 'application/json' }, body: '{}' });
    check('CSRF: yabancı Origin reddedilir', evil.status === 403, `${evil.status}`);
    const html = await raw(ADMIN, 'GET', '/');
    const csp = html.headers.get('content-security-policy') ?? '';
    check('Panel CSP: satır içi betik yok (script-src \'self\')', /script-src 'self'/.test(csp) && !/script-src[^;]*unsafe-inline/.test(csp), csp.slice(0, 120));
    check('Panel CSP: başka sitede çerçevelenemez (frame-ancestors \'none\')', /frame-ancestors 'none'/.test(csp));
    check('X-Content-Type-Options: nosniff', html.headers.get('x-content-type-options') === 'nosniff');
    const anon = await raw(ADMIN, 'GET', '/api/users');
    check('Oturumsuz panel API isteği reddedilir', anon.status === 401, `${anon.status}`);
    const forged = await raw(ADMIN, 'GET', '/api/users', { headers: { cookie: 'mc_sid=' + randomBytes(32).toString('base64url') } });
    check('Uydurma oturum çerezi reddedilir', forged.status === 401, `${forged.status}`);
  }

  console.log('\nYetki (rol) ve şifre doğrulaması');
  {
    const s = new Session();
    await s.req('POST', '/api/auth/login', { email: roEmail, password: pass }, { headers: { 'x-forwarded-for': fakeIp(15) } });
    const users = await s.get('/api/users');
    check('Salt okunur rol: kullanıcı listesine erişemez', users.status === 403, `${users.status}`);
    const edit = await s.patch('/api/symbols/1', { name: 'hacklendi' });
    check('Salt okunur rol: parite düzenleyemez', edit.status === 403, `${edit.status}`);
    const prov = await s.post('/api/providers', { kind: 'binance', name: 'x' });
    check('Salt okunur rol: sağlayıcı ekleyemez', prov.status === 403, `${prov.status}`);
    const roHol = await s.post('/api/markets/BIST/holidays', { day: '2027-01-04', kind: 'closed', name: 'x' });
    check('Salt okunur rol: özel tatil ekleyemez', roHol.status === 403, `${roHol.status}`);
    const roCheck = await s.post('/api/history/check', {});
    check('Salt okunur rol: geçmiş taramasını tetikleyemez', roCheck.status === 403, `${roCheck.status}`);
    const roMk = await s.get('/api/markets');
    check('Salt okunur rol: piyasaları görüntüleyebilir', roMk.status === 200, `${roMk.status}`);
    const setg = await s.get('/api/settings/comms');
    check('Salt okunur rol: ayarları göremez', setg.status === 403, `${setg.status}`);
    const esc = await s.patch(`/api/users/${ro.json.id}`, { roleId: superRole.id });
    check('Yetki yükseltme: kendine süper yönetici rolü veremez', esc.status === 403, `${esc.status}`);
    const sym = await s.get('/api/symbols/1');
    check('Salt okunur rol: izinli sayfayı görebilir', sym.status === 200, `${sym.status}`);
    const act = await s.post('/api/catalog/activate', { codes: ['USDTRY'], backfill: false });
    check('Salt okunur rol: katalogdan parite ekleyemez', act.status === 403, `${act.status}`);
    const autoS = await s.post('/api/symbols/1/auto-sources');
    check('Salt okunur rol: kaynak ekleyemez (otomatik bul)', autoS.status === 403, `${autoS.status}`);
    const syncP = await s.post('/api/providers/1/catalog-sync');
    check('Salt okunur rol: katalog eşitlemesi başlatamaz', syncP.status === 403, `${syncP.status}`);

    const fresh = new Session();
    await fresh.req('POST', '/api/auth/login', { email: ADMIN_EMAIL, password: ADMIN_PASS }, { headers: { 'x-forwarded-for': fakeIp(16) } });
    const sens = await fresh.put('/api/settings/comms', { enabled: false });
    check('Hassas ayar: şifre yeniden doğrulanmadan değiştirilemez (sudo)', sens.status === 403 && sens.json?.error?.code === 'SUDO_REQUIRED', `${sens.status} ${sens.json?.error?.code}`);
    const badSudo = await fresh.post('/api/auth/sudo', { password: 'yanlis' });
    check('Sudo: yanlış şifre reddedilir (401 veya deneme sınırı 429)', badSudo.status === 401 || badSudo.status === 429, `${badSudo.status}`);
    await fresh.post('/api/auth/logout');
  }

  console.log('\nİki adımlı doğrulama');
  {
    const s = new Session();
    await s.req('POST', '/api/auth/login', { email: roEmail, password: pass }, { headers: { 'x-forwarded-for': fakeIp(17) } });
    const setup = await s.post('/api/me/2fa/setup');
    check('2FA kurulumu QR ve gizli anahtar döner', setup.status === 200 && setup.json?.secret && setup.json?.qr?.startsWith('data:image/png'), `${setup.status}`);
    const wrong = await s.post('/api/me/2fa/enable', { code: '000000' });
    check('2FA: yanlış kodla açılmaz', wrong.status >= 400, `${wrong.status}`);
    const en = await s.post('/api/me/2fa/enable', { code: totp(setup.json.secret) });
    check('2FA: doğru kodla açılır ve kurtarma kodları verilir', en.status === 200 && en.json?.recoveryCodes?.length === 10, `${en.status}`);
    const s2 = new Session();
    const l = await s2.req('POST', '/api/auth/login', { email: roEmail, password: pass }, { headers: { 'x-forwarded-for': fakeIp(18) } });
    check('2FA açıkken şifre doğru olsa da ikinci adım istenir', l.json?.mfaRequired === true, JSON.stringify(l.json));
    const before = await s2.get('/api/symbols/1');
    check('2FA atlatma: kod girilmeden API kullanılamaz', before.status === 401 || before.status === 403, `${before.status}`);
    const bad = await s2.post('/api/auth/mfa', { code: '123456' });
    check('2FA: yanlış kod reddedilir', bad.status === 401, `${bad.status}`);
    // Aynı kod iki kez kullanılamaz (tekrar oynatma)
    await sleep(31_000 - (Date.now() % 30_000)); // yeni 30 sn penceresi
    const code = totp(setup.json.secret);
    const okm = await s2.post('/api/auth/mfa', { code });
    check('2FA: doğru kodla giriş tamamlanır', okm.status === 200, `${okm.status}`);
    const s3 = new Session();
    await s3.req('POST', '/api/auth/login', { email: roEmail, password: pass }, { headers: { 'x-forwarded-for': fakeIp(19) } });
    const replay = await s3.post('/api/auth/mfa', { code });
    check('2FA: aynı kod ikinci kez kullanılamaz (tekrar oynatma koruması)', replay.status === 401, `${replay.status}`);
    const rc = await new Session();
    await rc.req('POST', '/api/auth/login', { email: roEmail, password: pass }, { headers: { 'x-forwarded-for': fakeIp(20) } });
    const viaRecovery = await rc.post('/api/auth/mfa', { code: en.json.recoveryCodes[0] });
    check('Kurtarma kodu ile giriş yapılabilir', viaRecovery.status === 200, `${viaRecovery.status}`);
    const rc2 = new Session();
    await rc2.req('POST', '/api/auth/login', { email: roEmail, password: pass }, { headers: { 'x-forwarded-for': fakeIp(21) } });
    const reuse = await rc2.post('/api/auth/mfa', { code: en.json.recoveryCodes[0] });
    check('Kurtarma kodu yalnızca bir kez kullanılır', reuse.status === 401, `${reuse.status}`);
    let lim = null;
    for (let i = 0; i < 10 && lim == null; i++) { const r = await s3.post('/api/auth/mfa', { code: String(100000 + i) }); if (r.status === 429) lim = i; }
    check('2FA kaba kuvvet: 8 hatalı koddan sonra oturum düşürülür', lim != null, `sınır: ${lim}`);
  }

  console.log('\nEnjeksiyon ve girdi doğrulama');
  {
    const inj = ["' OR 1=1 --", "'; DROP TABLE users; --", '" OR ""="', '1) OR (1=1', "\\'; select pg_sleep(3); --"];
    let okAll = true;
    for (const q of inj) {
      const t = Date.now();
      const r = await admin.get(`/api/symbols?q=${encodeURIComponent(q)}`);
      if (r.status !== 200 || r.json.total > 0 || Date.now() - t > 2500) okAll = false;
      const l = await admin.get(`/api/logs?q=${encodeURIComponent(q)}`);
      if (l.status !== 200) okAll = false;
    }
    const [{ n }] = await sql`select count(*)::int as n from users`;
    check('SQL enjeksiyonu: arama alanları güvenli (parametreli sorgular)', okAll && n > 0, `kullanıcı sayısı ${n}`);
    const g = await api(`/v1/symbols?q=${encodeURIComponent("' OR '1'='1")}`, null);
    check('SQL enjeksiyonu: dış API anahtarsız istek yine de reddedilir', g.status === 401);
    const xssName = `<img src=x onerror=alert(1)>${RUN}`;
    const x = await admin.post('/api/symbols', { code: `XSS${RUN.toUpperCase()}`.slice(0, 20), name: xssName, asset_class: 'other', backfill: false });
    if (x.json?.id) cleanup.push(async () => admin.del(`/api/symbols/${x.json.id}`));
    const back = x.json?.id ? await admin.get(`/api/symbols/${x.json.id}`) : null;
    check('Saklı XSS: veri olduğu gibi JSON olarak saklanır; panel metin olarak gösterir (React kaçışı + CSP)', back?.json?.name === xssName, back?.status);
    const big = await raw(ADMIN, 'POST', '/api/auth/login', { headers: { 'content-type': 'application/json', 'x-mc-csrf': '1' }, body: JSON.stringify({ email: 'a', password: 'x'.repeat(3 * 1024 * 1024) }) });
    check('Aşırı büyük gövde reddedilir (413)', big.status === 413, `${big.status}`);
    const badJson = await raw(ADMIN, 'POST', '/api/auth/login', { headers: { 'content-type': 'application/json', 'x-mc-csrf': '1' }, body: '{"email": "a", ' });
    check('Bozuk JSON: 400 ve iç ayrıntı sızmaz', badJson.status === 400 && !/at \w+ \(|node_modules|stack/i.test(badJson.text), badJson.text.slice(0, 120));
    const weird = await admin.post('/api/symbols', { code: '../../etc', name: 'x', asset_class: 'other' });
    check('Geçersiz parite kodu (yol karakterleri) reddedilir', weird.status === 400, `${weird.status}`);
  }

  console.log('\nDosyalar ve SSRF');
  {
    const svg = `<svg xmlns="http://www.w3.org/2000/svg" onload="alert(1)"><script>alert(document.cookie)</script><a href="javascript:alert(1)"><circle r="5"/></a><foreignObject><iframe src="https://evil"/></foreignObject></svg>`;
    const fd = new FormData();
    fd.append('file', new Blob([svg], { type: 'image/svg+xml' }), 'logo.svg');
    const up = await fetch(`${ADMIN}/api/uploads`, { method: 'POST', headers: { cookie: admin.cookie, 'x-mc-csrf': '1' }, body: fd });
    const uj = await up.json();
    let stored = '';
    if (uj.url) { const f = await fetch(uj.url.startsWith('http') ? uj.url : ADMIN + uj.url); stored = await f.text(); }
    check('Zararlı SVG (script, olay işleyici, javascript:, foreignObject) reddedilir veya temizlenir', up.status === 400 || (up.status === 200 && stored && !/<script|onload=|javascript:|foreignObject|<iframe/i.test(stored)), `${up.status} ${stored.slice(0, 120)}`);
    const clean = new FormData();
    clean.append('file', new Blob(['<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 10 10"><circle cx="5" cy="5" r="4" fill="#f7931a"/></svg>'], { type: 'image/svg+xml' }), 'temiz.svg');
    const upc = await fetch(`${ADMIN}/api/uploads`, { method: 'POST', headers: { cookie: admin.cookie, 'x-mc-csrf': '1' }, body: clean });
    const cj = await upc.json();
    if (cj.url) {
      const f = await fetch(cj.url.startsWith('http') ? cj.url : ADMIN + cj.url);
      check('Temiz SVG logo kabul edilir; güvenli içerik türü ve CSP ile sunulur', upc.status === 200 && /image\/svg\+xml/.test(f.headers.get('content-type') ?? '') && /default-src 'none'|sandbox/.test(f.headers.get('content-security-policy') ?? ''), `${f.headers.get('content-type')} | ${f.headers.get('content-security-policy')}`);
    } else check('Temiz SVG logo kabul edilir', false, JSON.stringify(cj));
    const exe = new FormData();
    exe.append('file', new Blob([Buffer.from('MZ\x90\x00' + 'x'.repeat(100))], { type: 'image/png' }), 'resim.png');
    const upx = await fetch(`${ADMIN}/api/uploads`, { method: 'POST', headers: { cookie: admin.cookie, 'x-mc-csrf': '1' }, body: exe });
    check('Görsel olmayan dosya (uzantı ve tür taklidi) reddedilir', upx.status === 400, `${upx.status}`);
    for (const p of ['/files/../../etc/passwd', '/files/..%2f..%2fetc%2fpasswd', '/files/%2e%2e/%2e%2e/etc/passwd', '/files/public/....//....//etc/passwd']) {
      const r = await raw(ADMIN, 'GET', p);
      if (r.status === 200 && /root:/.test(r.text)) { check(`Yol geçişi engellendi: ${p}`, false); }
    }
    check('Yol geçişi: /files altından sistem dosyası okunamaz', true);
    for (const target of ['http://127.0.0.1:3000/api/health', 'http://169.254.169.254/latest/meta-data/', 'http://[::1]:6379/', 'http://10.0.0.1/', 'http://localhost:5432/', 'file:///etc/passwd', 'http://0x7f000001/']) {
      const r = await admin.post('/api/uploads/from-url', { url: target });
      check(`SSRF engellendi: ${target}`, r.status === 400, `${r.status} ${JSON.stringify(r.json).slice(0, 100)}`);
    }
    const news = await admin.post('/api/news/test', { kind: 'rss', config: { url: 'http://127.0.0.1:3000/api/health' } });
    check('SSRF engellendi: haber kaynağı testi iç adrese istek atamaz', news.json?.ok === false, JSON.stringify(news.json).slice(0, 120));
  }

  console.log('\nGerçek IP tespiti (sahte başlıklar)');
  {
    const st = await admin.req('GET', '/api/auth/state', undefined, { headers: { 'x-forwarded-for': '198.51.100.77', 'cf-connecting-ip': '9.9.9.9' } });
    check('Cloudflare dışından gelen sahte CF-Connecting-IP dikkate alınmaz', st.json?.ip === '198.51.100.77', st.json?.ip);
    const cf = await admin.req('GET', '/api/auth/state', undefined, { headers: { 'x-forwarded-for': '173.245.48.10', 'cf-connecting-ip': '9.9.9.9' } });
    check('Cloudflare adresinden gelen istekte CF-Connecting-IP kullanılır', cf.json?.ip === '9.9.9.9', cf.json?.ip);
    const chain = await admin.req('GET', '/api/auth/state', undefined, { headers: { 'x-forwarded-for': '1.2.3.4, 198.51.100.78' } });
    check('X-Forwarded-For zincirinde istemcinin eklediği sahte ilk değer kullanılmaz', chain.json?.ip === '198.51.100.78', chain.json?.ip);
  }

  // ================= DIŞ API =================
  console.log('\nDış API anahtarları');
  const proj = await admin.post('/api/projects', { name: `Güvenlik testi ${RUN}` });
  cleanup.push(async () => admin.del(`/api/projects/${proj.json.id}`));
  const secret = proj.json.key;
  {
    const none = await api('/v1/quotes?symbols=USDTRY', null);
    check('Anahtarsız istek: 401 MISSING_KEY', none.status === 401 && none.json?.error?.code === 'MISSING_KEY', `${none.status} ${none.json?.error?.code}`);
    const inv = await api('/v1/quotes?symbols=USDTRY', 'mk_live_' + randomBytes(24).toString('base64url'), { headers: { 'x-forwarded-for': fakeIp(30) } });
    check('Uydurma anahtar: 401 INVALID_KEY', inv.status === 401 && inv.json?.error?.code === 'INVALID_KEY', `${inv.status}`);
    const ok = await api('/v1/quotes?symbols=USDTRY', secret);
    check('Geçerli gizli anahtar çalışır', ok.status === 200, `${ok.status}`);
    const rates = await api('/v1/rates?quote=TRY&assets=USD,EUR,XAU', secret);
    check('Kur tablosu (/v1/rates) anahtarla çalışır', rates.status === 200 && Array.isArray(rates.json?.data), `${rates.status}`);
    const badRange = await api(`/v1/candles/USDTRY?range=${encodeURIComponent("1D'--")}`, secret);
    check('Mumlar: geçersiz aralık (range) reddedilir', badRange.status === 400 && badRange.json?.error?.code === 'BAD_RANGE', `${badRange.status}`);
    const mkts = await api('/v1/markets', secret);
    check('Piyasa listesi anahtarla çalışır', mkts.status === 200 && mkts.json?.data?.length > 0, `${mkts.status}`);
    const tlNone = await api('/v1/news/timeline?symbol=USDTRY', null);
    check('Haber zaman çizelgesi anahtarsız kapalı', tlNone.status === 401, `${tlNone.status}`);
    const tlLong = await api(`/v1/news/timeline?symbol=USDTRY&from=0&to=${Date.now()}`, secret);
    check('Haber zaman çizelgesi: aşırı geniş aralık reddedilir', tlLong.status === 400, `${tlLong.status}`);
    const badQuote = await api(`/v1/rates?quote=${encodeURIComponent("TRY'--")}`, secret);
    check('Kur tablosu: geçersiz birim reddedilir', badQuote.status === 400, `${badQuote.status}`);
    const many = await api(`/v1/rates?assets=${Array.from({ length: 120 }, (_, i) => `A${i}`).join(',')}`, secret);
    check('Kur tablosu: en fazla 100 birim', many.status === 400, `${many.status}`);
    const noKeyRates = await api('/v1/rates', null);
    check('Kur tablosu anahtarsız kapalı', noKeyRates.status === 401, `${noKeyRates.status}`);
    const k = await admin.post(`/api/projects/${proj.json.id}/keys`, { name: 'kapsam', type: 'secret', scopes: ['quotes'] });
    const scope = await api('/v1/candles/USDTRY', k.json.key);
    check('Yetki (scope) dışı uç nokta: 403', scope.status === 403 && scope.json?.error?.code === 'SCOPE', `${scope.status} ${scope.json?.error?.code}`);
    await admin.del(`/api/keys/${k.json.id}`);
    const rev = await waitFor(async () => { const r = await api('/v1/quotes?symbols=USDTRY', k.json.key); return r.status === 401 ? r : null; }, 8000);
    check('İptal edilen anahtar anında reddedilir', rev?.json?.error?.code === 'KEY_REVOKED' || rev?.status === 401, rev ? rev.json?.error?.code : 'hâlâ çalışıyor');
    const exp = await admin.post(`/api/projects/${proj.json.id}/keys`, { name: 'süreli', type: 'secret', scopes: ['quotes'], expires_at: new Date(Date.now() + 86400_000).toISOString() });
    await sql`update api_keys set expires_at = now() - interval '1 minute' where id = ${exp.json.id}`;
    await admin.patch(`/api/keys/${exp.json.id}`, { name: 'süreli (bitti)' }); // önbelleği tazele
    const expd = await waitFor(async () => { const r = await api('/v1/quotes?symbols=USDTRY', exp.json.key); return r.status === 401 ? r : null; }, 8000);
    check('Süresi dolan anahtar reddedilir', expd?.json?.error?.code === 'KEY_EXPIRED', expd?.json?.error?.code ?? 'hâlâ çalışıyor');
    const pub = await admin.post(`/api/projects/${proj.json.id}/keys`, { name: 'site', type: 'public', scopes: ['quotes', 'stream'], allowed_origins: ['https://site.com'] });
    const evil = await api('/v1/quotes?symbols=USDTRY', pub.json.key, { headers: { origin: 'https://kotu-site.com', 'x-forwarded-for': fakeIp(31) } });
    check('Herkese açık anahtar: izinsiz siteden 403', evil.status === 403 && evil.json?.error?.code === 'ORIGIN_NOT_ALLOWED', `${evil.status} ${evil.json?.error?.code}`);
    const noOrigin = await api('/v1/quotes?symbols=USDTRY', pub.json.key, { headers: { 'x-forwarded-for': fakeIp(31) } });
    check('Herkese açık anahtar: Origin olmadan (sunucudan kopyalama) 403', noOrigin.status === 403, `${noOrigin.status}`);
    const good = await api('/v1/quotes?symbols=USDTRY', pub.json.key, { headers: { origin: 'https://site.com' } });
    check('Herkese açık anahtar: izinli siteden çalışır', good.status === 200, `${good.status}`);
    const ipk = await admin.post(`/api/projects/${proj.json.id}/keys`, { name: 'ip', type: 'secret', scopes: ['quotes'], allowed_ips: ['203.0.113.5'] });
    const ipBad = await api('/v1/quotes?symbols=USDTRY', ipk.json.key, { headers: { 'x-forwarded-for': fakeIp(32) } });
    check('IP kısıtlı anahtar: başka IP\'den 403', ipBad.status === 403 && ipBad.json?.error?.code === 'IP_NOT_ALLOWED', `${ipBad.status} ${ipBad.json?.error?.code}`);
    const ipGood = await api('/v1/quotes?symbols=USDTRY', ipk.json.key, { headers: { 'x-forwarded-for': '203.0.113.5' } });
    check('IP kısıtlı anahtar: izinli IP\'den çalışır', ipGood.status === 200, `${ipGood.status}`);
    const rl = await admin.post(`/api/projects/${proj.json.id}/keys`, { name: 'limit', type: 'secret', scopes: ['quotes'], limits: { rpm: 5 } });
    let r429 = null;
    for (let i = 0; i < 8 && !r429; i++) { const r = await api('/v1/quotes?symbols=USDTRY', rl.json.key, { headers: { 'x-forwarded-for': fakeIp(33) } }); if (r.status === 429) r429 = r; }
    check('Dakikalık limit: aşılınca 429 ve Retry-After', r429 && Number(r429.headers.get('retry-after')) > 0, r429 ? r429.headers.get('retry-after') : 'limit yok');
    await admin.patch(`/api/projects/${proj.json.id}`, { status: 'paused' });
    const paused = await waitFor(async () => { const r = await api('/v1/quotes?symbols=USDTRY', secret); return r.status === 403 ? r : null; }, 8000);
    check('Duraklatılan proje anahtarları reddedilir', paused?.json?.error?.code === 'PROJECT_PAUSED', paused?.json?.error?.code ?? 'hâlâ çalışıyor');
    await admin.patch(`/api/projects/${proj.json.id}`, { status: 'active' });
    await waitFor(async () => (await api('/v1/quotes?symbols=USDTRY', secret)).status === 200, 8000);
  }

  console.log('\nAkıllı engelleme');
  {
    const scanner = fakeIp(66);
    for (const p of ['/wp-login.php', '/.env', '/phpmyadmin/index.php', '/.git/config', '/vendor/phpunit/phpunit/src/Util/PHP/eval-stdin.php']) await api(p, null, { headers: { 'x-forwarded-for': scanner } });
    const blocked = await waitFor(async () => { const r = await api('/v1/health', null, { headers: { 'x-forwarded-for': scanner } }); return r.status === 403 ? r : null; }, 8000);
    check('Zafiyet taraması yapan IP otomatik engellenir', blocked?.json?.error?.code === 'BLOCKED', blocked ? blocked.json?.error?.code : 'engellenmedi');
    const withKey = await api('/v1/quotes?symbols=USDTRY', secret, { headers: { 'x-forwarded-for': scanner } });
    check('Engellenen IP geçerli anahtarla da erişemez', withKey.status === 403, `${withKey.status}`);
    const list = await admin.get('/api/security/blocks?status=active');
    const b = list.json.find((x) => x.ip === scanner);
    check('Engel panelde görünür (sebep ve kaynak: otomatik)', b && b.source === 'auto' && /tarama/.test(b.reason), b?.reason);
    const keyGuess = fakeIp(67);
    let kb = null;
    for (let i = 0; i < 25 && !kb; i++) { const r = await api('/v1/quotes?symbols=USDTRY', 'mk_live_' + randomBytes(24).toString('base64url'), { headers: { 'x-forwarded-for': keyGuess } }); if (r.status === 403) kb = i; }
    check('Anahtar tahmin eden (kaba kuvvet) IP otomatik engellenir', kb != null, `deneme: ${kb}`);
    const flood = fakeIp(68);
    let fl = null;
    for (let i = 0; i < 200 && fl == null; i++) { const r = await api('/v1/health', null, { headers: { 'x-forwarded-for': flood } }); if (r.status === 429 || r.status === 403) fl = i; }
    check('Saniyede aşırı istek atan IP sınırlanır', fl != null, `istek: ${fl}`);
    const priv = await api('/wp-login.php', null, { headers: { 'x-forwarded-for': '10.1.2.3' } });
    const privOk = await api('/v1/health', null, { headers: { 'x-forwarded-for': '10.1.2.3' } });
    check('Özel ağ adresleri (sunucunun kendisi) asla engellenmez', priv.status === 404 && privOk.status === 200, `${privOk.status}`);
    for (const ip of [scanner, keyGuess, flood]) {
      const l = await admin.get('/api/security/blocks?status=active');
      for (const x of l.json.filter((y) => y.ip === ip)) await admin.del(`/api/security/blocks/${x.id}`);
    }
    const unblocked = await waitFor(async () => (await api('/v1/health', null, { headers: { 'x-forwarded-for': scanner } })).status === 200, 8000);
    check('Engel kaldırılınca erişim hemen açılır', !!unblocked);
    const self = await admin.post('/api/security/blocks', { ip: '127.0.0.1', level: 'app', minutes: 10, reason: 'test' });
    check('Yönetici kendi IP\'sini / özel adresi engelleyemez', self.status === 400, `${self.status}`);
  }

  console.log('\nWebSocket ve bot gönderimi');
  {
    const ws = new WebSocket(`${API.replace('http', 'ws')}/v1/stream?apikey=${secret}`, { headers: { 'x-forwarded-for': fakeIp(70) } });
    ws.on('error', () => {});
    const msgs = [];
    ws.on('message', (m) => msgs.push(JSON.parse(m.toString())));
    await new Promise((r) => ws.on('open', r));
    for (let i = 0; i < 60; i++) ws.send(JSON.stringify({ op: 'ping' }));
    const closed = await new Promise((r) => { ws.on('close', (c) => r(c)); setTimeout(() => r(null), 5000); });
    check('WebSocket mesaj seli: bağlantı kesilir', closed === 1008 || msgs.some((m) => m.code === 'FLOOD'), `kapanış: ${closed}`);
    const noauth = new WebSocket(`${API.replace('http', 'ws')}/v1/stream`, { headers: { 'x-forwarded-for': fakeIp(71) } });
    noauth.on('error', () => {});
    const nm = [];
    noauth.on('message', (m) => nm.push(JSON.parse(m.toString())));
    await new Promise((r) => noauth.on('open', r));
    noauth.send(JSON.stringify({ op: 'subscribe', channels: ['quotes:USDTRY'] }));
    const c2 = await new Promise((r) => { noauth.on('close', (c) => r(c)); setTimeout(() => r(null), 7000); });
    check('Kimliksiz WebSocket: abonelik reddedilir ve 5 sn içinde kapatılır', nm.some((m) => m.code === 'AUTH_REQUIRED') && c2 === 1008, `${nm.map((m) => m.code).join(',')} / ${c2}`);
    const ing = await api('/v1/ingest', 'mcpush_' + randomBytes(24).toString('base64url'), { method: 'POST', headers: { 'content-type': 'application/json', 'x-forwarded-for': fakeIp(72) }, body: JSON.stringify({ ticks: [{ s: 'USDTRY', p: 1 }] }) });
    check('Bot gönderimi: geçersiz belirteç reddedilir (sahte fiyat enjekte edilemez)', ing.status === 401, `${ing.status}`);
    const ingKey = await api('/v1/ingest', secret, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ ticks: [{ s: 'USDTRY', p: 1 }] }) });
    check('Bot gönderimi: proje anahtarı gönderim belirteci yerine geçmez', ingKey.status === 401, `${ingKey.status}`);
  }

  console.log('\nKatalog ve canlı veri uçları');
  {
    for (const path of ['/api/live?codes=USDTRY', '/api/rates', '/api/catalog/facets', '/api/catalog/status', '/api/catalog/search?q=usd']) {
      const r = await raw(ADMIN, 'GET', path);
      check(`Oturumsuz kapalı: ${path.split('?')[0]}`, r.status === 401, `${r.status}`);
    }
    const badCodes = await admin.get('/api/live?codes=' + encodeURIComponent('<script>,../../x'));
    check('Canlı akış: geçersiz parite kodları reddedilir', badCodes.status === 400, `${badCodes.status}`);
    const longQ = await admin.get('/api/catalog/search?q=' + 'a'.repeat(200));
    check('Katalog araması: aşırı uzun girdi reddedilir', longQ.status === 400, `${longQ.status}`);
    const bulk = await admin.post('/api/catalog/activate', { codes: Array.from({ length: 501 }, (_, i) => `X${i}`) });
    check('Toplu ekleme en fazla 500 parite', bulk.status === 400, `${bulk.status}`);
    const weird = await admin.post('/api/catalog/activate', { codes: ['../../etc/passwd', "X'; drop table symbols; --"], backfill: false });
    check('Katalog eklemede geçersiz kodlar yok sayılır', weird.status === 400 || (weird.status === 200 && weird.json.created === 0), `${weird.status} ${JSON.stringify(weird.json).slice(0, 80)}`);
  }

  console.log('\nPiyasa takvimi, geçmiş arşivi ve haber işaretleri');
  {
    for (const path of ['/api/markets', '/api/markets/BIST', '/api/history/overview', '/api/symbols/1/chart?range=1D', '/api/symbols/1/news']) {
      const r = await raw(ADMIN, 'GET', path);
      check(`Oturumsuz kapalı: ${path.split('?')[0]}`, r.status === 401, `${r.status}`);
    }
    const noCsrf = await raw(ADMIN, 'POST', '/api/markets/BIST/holidays', { headers: { 'content-type': 'application/json', cookie: admin.cookie }, body: JSON.stringify({ day: '2027-01-04', kind: 'closed' }) });
    check('Özel tatil: CSRF başlığı olmadan reddedilir', noCsrf.status === 403, `${noCsrf.status}`);
    const inj = await admin.post('/api/markets/BIST/holidays', { day: "2027-01-04'; drop table symbols;--", kind: 'closed' });
    check('Özel tatil: tarih enjeksiyonu reddedilir', inj.status === 400, `${inj.status}`);
    const farDay = await admin.post('/api/markets/BIST/holidays', { day: '2099-01-01', kind: 'closed' });
    check('Özel tatil: makul aralık dışı tarih reddedilir', farDay.status === 400, `${farDay.status}`);
    const badKind = await admin.post('/api/markets/BIST/holidays', { day: '2027-01-04', kind: 'drop' });
    check('Özel tatil: geçersiz tür reddedilir', badKind.status === 400, `${badKind.status}`);
    const badTime = await admin.post('/api/markets/BIST/holidays', { day: '2027-01-04', kind: 'early', close_time: '25:99' });
    check('Özel tatil: geçersiz saat reddedilir', badTime.status === 400, `${badTime.status}`);
    const unknown = await admin.get('/api/markets/' + encodeURIComponent('../../etc'));
    check('Bilinmeyen piyasa 404 (yol geçişi yok)', unknown.status === 404, `${unknown.status}`);
    const badMarket = await admin.patch('/api/symbols/1', { market: 'HACK' });
    check('Paritede geçersiz piyasa reddedilir', badMarket.status === 400, `${badMarket.status}`);
  }

  console.log('\nİçerik ve bağlantı güvenliği');
  {
    const pj = await admin.post('/api/projects', { name: `XSS web ${RUN}`, website: 'javascript:alert(1)' });
    if (pj.json?.id) cleanup.push(async () => admin.del(`/api/projects/${pj.json.id}`));
    check('Proje web adresinde javascript: reddedilir', pj.status === 400, `${pj.status}`);
    const src = await admin.post('/api/news/sources', { kind: 'push', name: `Güvenlik haber ${RUN}`, enabled: true });
    if (src.json?.id) cleanup.push(async () => admin.del(`/api/news/sources/${src.json.id}`));
    const tok = src.json?.generatedToken;
    const payload = JSON.stringify({ items: [{ id: `x-${RUN}`, title: `<img src=x onerror=alert(1)>Başlık &lt;script&gt; ${RUN}`, summary: '<script>alert(1)</script>Özet', url: 'javascript:alert(document.cookie)', image: 'data:text/html,<script>alert(1)</script>', publishedAt: new Date().toISOString() }] });
    const ing = await waitFor(async () => {
      const r = await raw(API, 'POST', '/v1/ingest/news', { headers: { 'content-type': 'application/json', authorization: `Bearer ${tok}` }, body: payload });
      return r.status === 200 ? r : null;
    }, 6000);
    check('Yeni haber kaynağının belirteci hemen çalışır', ing?.status === 200, `${ing?.status}`);
    const [row] = await sql`select title, summary, url, image_url from news_items where external_id = ${`x-${RUN}`}`;
    check('Haber bağlantısında javascript:/data: saklanmaz', !!row && row.url === null && row.image_url === null, JSON.stringify(row));
    check('Haber başlık ve özetinden HTML temizlenir', !!row && !/[<>]/.test(row.title) && !/[<>]/.test(row.summary ?? ''), JSON.stringify(row));
    const hook = await raw(ADMIN, 'POST', '/api/hooks/comms', { headers: { 'content-type': 'application/json' }, body: JSON.stringify({ event: 'message.delivered', data: { id: 'x' } }) });
    check('İmzasız webhook kabul edilmez', hook.status === 401 || hook.status === 404, `${hook.status}`);
    const before = await admin.get('/api/settings/general');
    const pol = await raw(ADMIN, 'PUT', '/api/settings/general', { headers: { 'content-type': 'application/json', 'x-mc-csrf': '1', cookie: admin.cookie ?? '' }, body: '{"__proto__":{"polluted":"evet"},"constructor":{"prototype":{"polluted":"evet"}}}' });
    const after = await admin.get('/api/settings/general');
    check('Ayarlarda prototip kirletme etkisiz', pol.status < 500 && after.status === 200 && !JSON.stringify(after.json).includes('polluted') && JSON.stringify(before.json) === JSON.stringify(after.json), `${pol.status}`);
  }

  console.log('\nKurulum ve şifre sıfırlama uçları');
  {
    const setup = await raw(ADMIN, 'POST', '/api/auth/setup', { headers: { 'content-type': 'application/json', 'x-mc-csrf': '1' }, body: JSON.stringify({ token: 'aaaaaaaaaaaa', name: 'Saldırgan', email: 'kotu@kotu.com', password: 'Cok-Guclu-Sifre-123' }) });
    check('İlk kurulum ucu kurulumdan sonra kapalı', setup.status === 409 || setup.status === 403, `${setup.status}`);
    const reset = await raw(ADMIN, 'POST', '/api/auth/reset', { headers: { 'content-type': 'application/json', 'x-mc-csrf': '1' }, body: JSON.stringify({ token: randomBytes(32).toString('base64url'), password: 'Cok-Guclu-Sifre-123' }) });
    check('Uydurma şifre sıfırlama bağlantısı reddedilir', reset.status === 400 || reset.status === 404, `${reset.status}`);
    const forgot1 = await raw(ADMIN, 'POST', '/api/auth/forgot', { headers: { 'content-type': 'application/json', 'x-mc-csrf': '1', 'x-forwarded-for': fakeIp(80) }, body: JSON.stringify({ email: `yok-${RUN}@test.local` }) });
    const forgot2 = await raw(ADMIN, 'POST', '/api/auth/forgot', { headers: { 'content-type': 'application/json', 'x-mc-csrf': '1', 'x-forwarded-for': fakeIp(80) }, body: JSON.stringify({ email: roEmail }) });
    check('Şifremi unuttum: kayıtlı olup olmadığı belli edilmez', forgot1.status === forgot2.status && forgot1.text === forgot2.text, `${forgot1.status}/${forgot2.status}`);
  }
}

try {
  await main();
} catch (e) {
  console.error('Test hatası:', e);
  check('Test betiği hatasız tamamlandı', false, e.message);
} finally {
  let cleanFails = 0;
  for (const f of cleanup.reverse()) {
    try { const r = await f(); if (r && typeof r.status === 'number' && r.status >= 400) { cleanFails++; console.log(`  (temizlik uyarısı: HTTP ${r.status} ${JSON.stringify(r.json).slice(0, 120)})`); } }
    catch (e) { cleanFails++; console.log(`  (temizlik hatası: ${e.message})`); }
  }
  if (!cleanFails) console.log('\nTest verileri temizlendi.');
  await sql.end();
  rds.disconnect();
}
const ok = summary('Güvenlik testleri');
process.exit(ok ? 0 : 1);
