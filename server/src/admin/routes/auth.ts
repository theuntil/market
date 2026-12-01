import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import QRCode from 'qrcode';
import { db } from '../../core/db';
import { mac, randomToken, encrypt } from '../../core/crypto';
import { getSettings } from '../../core/settings';
import { K, redis } from '../../core/redis';
import { CommsError, commsOtpSend, commsOtpVerify, sendMessage } from '../../core/comms';
import { publishAlert } from '../../core/alerts';
import { logEvent } from '../../core/events';
import { ALL_PERMISSIONS } from '../../core/permissions';
import { COOKIE, clearCookie, createSession, hashPassword, hitLimit, loadSession, newTotpSecret, requireAuth, totpFor, useRecoveryCode, validatePasswordPolicy, verifyPassword, verifyTotp, checkAdminIp, clearLoginLocks } from '../auth';
import { HttpErr, bad, clientIp, parse, tooMany } from '../http';
import { audit } from '../audit';
import { installStarter } from '../starter';

const SETUP_KEY = 'mc:setup:token';

export async function ensureSetupToken(): Promise<string | null> {
  const [{ n }] = await db()<{ n: number }[]>`select count(*)::int as n from users`;
  if (n > 0) { await redis().del(SETUP_KEY); return null; }
  let token = await redis().get(SETUP_KEY);
  if (!token) { token = randomToken(12); await redis().set(SETUP_KEY, token); }
  return token;
}

async function sessionPayload(req: any) {
  const s = await loadSession(req);
  const general = await getSettings('general');
  const security = await getSettings('security');
  const [{ n }] = await db()<{ n: number }[]>`select count(*)::int as n from users`;
  return {
    setupRequired: n === 0,
    site: { name: general.siteName, logoLight: general.logoLight, logoDark: general.logoDark, apiUrl: general.apiUrl },
    features: { phoneReset: await phoneResetEnabled() },
    policy: { passwordMinLength: (await getSettings('security')).passwordMinLength },
    ip: s ? await clientIp(req) : undefined,
    session: s
      ? {
          mfaPassed: s.mfaPassed,
          mfaSetupRequired: security.require2fa && !s.user.totp_enabled,
          mustChangePassword: s.user.must_change_password,
          user: { id: s.user.id, email: s.user.email, name: s.user.name, avatarUrl: s.user.avatar_url, role: s.user.role_name, totpEnabled: s.user.totp_enabled },
          permissions: s.user.permissions.includes('*') ? ALL_PERMISSIONS : s.user.permissions,
        }
      : null,
  };
}

export default async function authRoutes(app: FastifyInstance) {
  app.get('/api/auth/state', async (req) => {
    await checkAdminIp(req);
    return sessionPayload(req);
  });

  app.post('/api/auth/setup', async (req, reply) => {
    const body = parse(z.object({
      token: z.string().min(8).max(64),
      name: z.string().trim().min(2).max(80),
      email: z.email().max(200),
      password: z.string().min(1).max(200),
      starter: z.boolean().default(true),
    }), req.body);
    const ip = await clientIp(req);
    const lim = await hitLimit(`setup:${ip}`, 10, 600);
    if (!lim.ok) throw tooMany('Çok fazla deneme. Biraz sonra tekrar deneyin.', lim.ttl);
    const expected = await ensureSetupToken();
    if (!expected) throw new HttpErr(409, 'ALREADY_SETUP', 'Kurulum zaten tamamlanmış');
    if (body.token.trim() !== expected) throw new HttpErr(403, 'BAD_SETUP_TOKEN', 'Kurulum kodu hatalı. Kodu admin servisinin loglarında bulabilirsiniz.');
    const policy = await validatePasswordPolicy(body.password);
    if (policy) throw bad(policy, { password: policy });
    const [role] = await db()<{ id: string }[]>`select id from roles where name = 'Süper Yönetici'`;
    const hash = await hashPassword(body.password);
    const [user] = await db()<{ id: string }[]>`insert into users (email, name, password_hash, role_id) values (${body.email.toLowerCase()}, ${body.name}, ${hash}, ${role.id}) returning id`;
    await redis().del(SETUP_KEY);
    await createSession(req, reply, user.id, true);
    let starter = null;
    if (body.starter) starter = await installStarter(user.id);
    await audit({ ...req, auth: { user: { id: user.id, email: body.email } } } as any, 'system.setup', { type: 'user', id: user.id, name: body.name }, null, { starter });
    logEvent({ level: 'info', category: 'auth', message: `Kurulum tamamlandı, ilk yönetici: ${body.email}` });
    return { ok: true, starter };
  });

  app.post('/api/auth/login', async (req, reply) => {
    await checkAdminIp(req);
    const body = parse(z.object({ email: z.string().trim().max(200), password: z.string().max(200) }), req.body);
    const ip = await clientIp(req);
    const sec = await getSettings('security');
    const ipLim = await hitLimit(`login-ip:${ip}`, 20, 600);
    if (!ipLim.ok) throw tooMany(`Çok fazla giriş denemesi. ${Math.ceil(ipLim.ttl / 60)} dakika sonra tekrar deneyin.`, ipLim.ttl);
    const email = body.email.toLowerCase();
    const [u] = await db()<any[]>`select id, email, name, password_hash, status, totp_enabled, failed_logins, locked_until, last_login_ip from users where email = ${email}`;
    // Kilit iki katmanlıdır: (1) hesap + IP: o IP'den hatalı denemeler kilitlenir, gerçek kullanıcı başka yerden girebilir;
    // (2) hesap geneli: çok sayıda farklı IP'den dağıtık deneme olursa hesap tümüyle kilitlenir.
    const pairKey = u ? K.loginFail(`acct:${u.id}:${ip}`) : null;
    const pairFails = pairKey ? Number((await redis().get(pairKey)) ?? 0) : 0;
    const globalLocked = u?.locked_until && new Date(u.locked_until).getTime() > Date.now();
    if (u && (globalLocked || pairFails >= sec.loginMaxAttempts)) {
      await verifyPassword(null, body.password);
      const until = globalLocked ? new Date(u.locked_until).getTime() : Date.now() + Math.max(1, await redis().ttl(pairKey!)) * 1000;
      const min = Math.max(1, Math.ceil((until - Date.now()) / 60_000));
      throw new HttpErr(423, 'LOCKED', `Çok sayıda hatalı deneme. ${min} dakika sonra tekrar deneyin veya şifrenizi sıfırlayın.`);
    }
    const ok = await verifyPassword(u?.password_hash ?? null, body.password);
    if (!u || !ok || u.status !== 'active') {
      if (u && !ok) {
        const pair = await hitLimit(`acct:${u.id}:${ip}`, sec.loginMaxAttempts, sec.lockMinutes * 60);
        const fails = (u.failed_logins ?? 0) + 1;
        const globalLimit = sec.loginMaxAttempts * 10;
        const lockAll = fails >= globalLimit;
        await db()`update users set failed_logins = ${lockAll ? 0 : fails}, locked_until = ${lockAll ? new Date(Date.now() + sec.lockMinutes * 60_000) : null} where id = ${u.id}`;
        if (pair.count === sec.loginMaxAttempts || lockAll) {
          const scope = lockAll ? 'tüm girişlere' : `${ip} adresinden girişe`;
          logEvent({ level: 'warn', category: 'auth', message: `${u.email} hesabı ${sec.lockMinutes} dk ${scope} kilitlendi (çok sayıda hatalı deneme)`, details: { ip, failures: fails } });
          await publishAlert({ type: 'login_locked', key: `${u.id}:${lockAll ? '*' : ip}`, title: `${u.email} hesabı kilitlendi`, text: `${lockAll ? `${globalLimit} hatalı deneme (dağıtık saldırı olabilir) sonrası hesap tüm girişlere` : `${sec.loginMaxAttempts} hatalı şifre denemesi sonrası hesap ${ip} adresinden girişe`} ${sec.lockMinutes} dakika kilitlendi.\nIP: ${ip}` });
        }
      }
      await db()`insert into security_events (ip, kind, path, details) values (${ip}, 'admin_login_failed', '/api/auth/login', ${db().json({ email: email.slice(0, 100) })})`;
      if (u && u.status !== 'active' && ok) throw new HttpErr(403, 'DISABLED', 'Bu hesap devre dışı');
      throw new HttpErr(401, 'BAD_CREDENTIALS', 'E-posta veya şifre hatalı');
    }
    await db()`update users set failed_logins = 0, locked_until = null where id = ${u.id}`;
    if (pairKey) await redis().del(pairKey);
    // Oturum sabitleme saldırısına karşı eski çerez geçersiz kılınır
    const oldToken = req.cookies?.[COOKIE];
    if (oldToken) await db()`update sessions set revoked_at = now() where id = ${mac(`sid:${oldToken}`)}`;
    await createSession(req, reply, u.id, !u.totp_enabled);
    if (!u.totp_enabled) await afterLogin(req, u, ip);
    return { ok: true, mfaRequired: !!u.totp_enabled };
  });

  app.post('/api/auth/mfa', async (req) => {
    const body = parse(z.object({ code: z.string().trim().min(6).max(20) }), req.body);
    const s = await loadSession(req);
    if (!s) throw new HttpErr(401, 'UNAUTHENTICATED', 'Oturum süresi doldu, tekrar giriş yapın');
    if (s.mfaPassed) return { ok: true };
    const ip = await clientIp(req);
    const lim = await hitLimit(`mfa:${s.user.id}`, 8, 600);
    if (!lim.ok) {
      await db()`update sessions set revoked_at = now() where id = ${s.id}`;
      throw tooMany('Çok fazla hatalı kod. Tekrar giriş yapın.', lim.ttl);
    }
    const [u] = await db()<any[]>`select id, email, name, totp_secret_enc, last_login_ip from users where id = ${s.user.id}`;
    const code = body.code.replace(/\s/g, '');
    const ok = /^\d{6}$/.test(code) ? await verifyTotp(u.id, u.totp_secret_enc, code) : await useRecoveryCode(u.id, code);
    if (!ok) throw new HttpErr(401, 'BAD_CODE', 'Kod hatalı veya süresi dolmuş');
    // MFA sonrası oturum kimliği yenilenmez ama yetki seviyesi yükselir
    await db()`update sessions set mfa_passed = true where id = ${s.id}`;
    await afterLogin(req, u, ip);
    if (!/^\d{6}$/.test(code)) logEvent({ level: 'warn', category: 'auth', message: `${u.email} kurtarma koduyla giriş yaptı` });
    return { ok: true };
  });

  app.post('/api/auth/logout', async (req, reply) => {
    const token = req.cookies?.[COOKIE];
    if (token) await db()`update sessions set revoked_at = now() where id = ${mac(`sid:${token}`)}`;
    clearCookie(reply);
    return { ok: true };
  });

  app.post('/api/auth/sudo', { preHandler: requireAuth }, async (req) => {
    const body = parse(z.object({ password: z.string().max(200), code: z.string().max(20).optional() }), req.body);
    // Yalnızca hatalı denemeler sayılır; 10 hatalı denemeden sonra 10 dakika beklenir
    const failKey = K.loginFail(`sudo:${req.auth!.user.id}`);
    if (Number((await redis().get(failKey)) ?? 0) >= 10) throw tooMany('Çok fazla hatalı deneme. Biraz sonra tekrar deneyin.', Math.max(1, await redis().ttl(failKey)));
    const [u] = await db()<any[]>`select password_hash, totp_enabled, totp_secret_enc from users where id = ${req.auth!.user.id}`;
    if (!(await verifyPassword(u.password_hash, body.password))) {
      await hitLimit(`sudo:${req.auth!.user.id}`, 10, 600);
      throw new HttpErr(401, 'BAD_PASSWORD', 'Şifre hatalı');
    }
    await redis().del(failKey);
    await db()`update sessions set sudo_until = now() + interval '15 minutes' where id = ${req.auth!.id}`;
    return { ok: true, until: Date.now() + 15 * 60_000 };
  });

  app.post('/api/auth/forgot', async (req) => {
    await checkAdminIp(req);
    const body = parse(z.object({ email: z.string().trim().max(200) }), req.body);
    const ip = await clientIp(req);
    const lim = await hitLimit(`forgot:${ip}`, 5, 900);
    const generic = { ok: true, message: 'Bu e-posta kayıtlıysa sıfırlama bağlantısı gönderildi.' };
    if (!lim.ok) return generic;
    const [u] = await db()<any[]>`select id, email, name, status from users where email = ${body.email.toLowerCase()}`;
    if (!u || u.status !== 'active') return generic;
    await sendResetLink(u, ip, req.headers.origin as string | undefined).catch((e) => logEvent({ level: 'warn', category: 'auth', message: `Şifre sıfırlama e-postası gönderilemedi: ${(e as Error).message}` }));
    return generic;
  });

  /**
   * Telefonla şifre sıfırlama: Communication Hub kullanıcının kayıtlı telefonuna kod gönderir.
   * Kayıtlı olup olmadığını belli etmemek için yanıt hep aynıdır ve kod arka planda gönderilir.
   */
  app.post('/api/auth/forgot-phone', async (req, reply) => {
    await checkAdminIp(req);
    if (!(await phoneResetEnabled())) throw new HttpErr(404, 'DISABLED', 'Telefonla sıfırlama kapalı');
    const body = parse(z.object({ email: z.string().trim().max(200) }), req.body);
    const ip = await clientIp(req);
    const lim = await hitLimit(`forgotp:${ip}`, 5, 900);
    if (!lim.ok) throw tooMany('Çok fazla istek. Biraz sonra tekrar deneyin.', lim.ttl);
    const email = body.email.toLowerCase();
    // Tekdüze bekleme süresi: hesap olsun olmasın aynı davranış (kullanıcı tespiti yapılamaz)
    const coolKey = `mc:fp:${mac(`fp:${email}`).slice(0, 40)}`;
    const ttl = await redis().ttl(coolKey);
    if (ttl > 0) {
      throw tooMany(`Yeni kod istemek için ${ttl} saniye bekleyin.`, ttl);
    }
    await redis().set(coolKey, '1', 'EX', 30);
    const [u] = await db()<any[]>`select id, email, name, phone, status from users where email = ${email}`;
    if (u && u.status === 'active' && u.phone) {
      const s = await getSettings('comms');
      void commsOtpSend({
        phone: u.phone, channel: s.otpReset.channel, fallback: s.otpReset.fallback === 'none' ? undefined : s.otpReset.fallback,
        language: s.language, clientIp: ip, user: { id: u.id, name: u.name, email: u.email },
      }).then(() => audit({ ...req, auth: { user: { id: u.id, email: u.email } } } as any, 'auth.reset_code_sent', { type: 'user', id: u.id, name: u.email }))
        .catch((e) => logEvent({ level: 'warn', category: 'auth', message: `Şifre sıfırlama kodu gönderilemedi: ${(e as Error).message}`, details: { code: (e as CommsError).code } }));
    }
    return { ok: true, message: 'Bu e-posta kayıtlıysa ve hesapta telefon numarası varsa doğrulama kodu gönderildi.', resendIn: 30, expiresIn: 300 };
  });

  app.post('/api/auth/reset-phone', async (req) => {
    await checkAdminIp(req);
    if (!(await phoneResetEnabled())) throw new HttpErr(404, 'DISABLED', 'Telefonla sıfırlama kapalı');
    const body = parse(z.object({ email: z.string().trim().max(200), code: z.string().trim().regex(/^\d{4,8}$/, 'Kod 4-8 haneli olmalı'), password: z.string().max(200) }), req.body);
    const ip = await clientIp(req);
    const lim = await hitLimit(`resetp:${ip}`, 15, 900);
    if (!lim.ok) throw tooMany('Çok fazla deneme. Biraz sonra tekrar deneyin.', lim.ttl);
    const email = body.email.toLowerCase();
    // Hesap başına deneme sınırı herkes için aynı (kayıtlı olup olmadığı anlaşılmaz)
    const per = await hitLimit(`resetp-acct:${mac(`rp:${email}`).slice(0, 40)}`, 5, 900);
    if (!per.ok) throw tooMany('Çok fazla hatalı deneme. 15 dakika sonra tekrar deneyin.', per.ttl);
    const policy = await validatePasswordPolicy(body.password);
    if (policy) throw bad(policy, { password: policy });
    const generic = new HttpErr(400, 'BAD_CODE', 'Kod hatalı veya süresi dolmuş.');
    const [u] = await db()<any[]>`select id, email, phone, status from users where email = ${email}`;
    if (!u || u.status !== 'active' || !u.phone) { await new Promise((r) => setTimeout(r, 250 + Math.random() * 250)); throw generic; }
    let verified = false;
    try {
      const v = await commsOtpVerify({ phone: u.phone, code: body.code, clientIp: ip });
      verified = v?.verified === true;
    } catch (e) {
      const ce = e instanceof CommsError ? e : null;
      if (ce && ['OTP_INVALID', 'OTP_EXPIRED', 'OTP_NOT_FOUND', 'VALIDATION_ERROR'].includes(ce.code)) throw generic;
      if (ce && (ce.code === 'OTP_MAX_ATTEMPTS' || ce.status === 429)) throw tooMany('Çok fazla hatalı deneme. 15 dakika sonra tekrar deneyin.', 900);
      logEvent({ level: 'warn', category: 'auth', message: `Şifre sıfırlama kodu doğrulanamadı: ${(e as Error).message}` });
      throw new HttpErr(502, 'OTP_UNAVAILABLE', 'Kod şu an doğrulanamıyor. Biraz sonra tekrar deneyin veya e-posta ile sıfırlayın.');
    }
    if (!verified) throw generic;
    await db().begin(async (tx) => {
      await tx`update users set password_hash = ${await hashPassword(body.password)}, must_change_password = false, password_changed_at = now(), failed_logins = 0, locked_until = null where id = ${u.id}`;
      await tx`update sessions set revoked_at = now() where user_id = ${u.id} and revoked_at is null`;
    });
    await clearLoginLocks(u.id);
    await redis().del(K.loginFail(`resetp-acct:${mac(`rp:${email}`).slice(0, 40)}`));
    await audit({ ...req, auth: { user: { id: u.id, email: u.email } } } as any, 'auth.password_reset_phone', { type: 'user', id: u.id, name: u.email });
    return { ok: true };
  });

  app.post('/api/auth/reset', async (req) => {
    await checkAdminIp(req);
    const body = parse(z.object({ token: z.string().min(20).max(200), password: z.string().max(200) }), req.body);
    const ip = await clientIp(req);
    const lim = await hitLimit(`reset:${ip}`, 10, 900);
    if (!lim.ok) throw tooMany('Çok fazla deneme. Biraz sonra tekrar deneyin.', lim.ttl);
    const [r] = await db()<any[]>`select id, user_id from password_resets where token_hash = ${mac(`pr:${body.token}`)} and used_at is null and expires_at > now()`;
    if (!r) throw new HttpErr(400, 'BAD_TOKEN', 'Bağlantı geçersiz veya süresi dolmuş');
    const policy = await validatePasswordPolicy(body.password);
    if (policy) throw bad(policy, { password: policy });
    await db().begin(async (tx) => {
      await tx`update password_resets set used_at = now() where id = ${r.id}`;
      await tx`update users set password_hash = ${await hashPassword(body.password)}, must_change_password = false, password_changed_at = now(), failed_logins = 0, locked_until = null where id = ${r.user_id}`;
      await tx`update sessions set revoked_at = now() where user_id = ${r.user_id} and revoked_at is null`;
    });
    await clearLoginLocks(r.user_id);
    await audit({ ...req, auth: { user: { id: r.user_id } } } as any, 'auth.password_reset', { type: 'user', id: r.user_id });
    return { ok: true };
  });

  /** 2FA kurulumu (giriş sonrası zorunlu kurulum dahil). */
  app.post('/api/me/2fa/setup', { preHandler: requireAuth }, async (req) => {
    const u = req.auth!.user;
    if (u.totp_enabled) throw bad('İki adımlı doğrulama zaten açık');
    const secret = newTotpSecret();
    await redis().set(`mc:totpsetup:${u.id}`, encrypt(secret), 'EX', 900);
    const general = await getSettings('general');
    const uri = totpFor(secret, u.email, general.siteName).toString();
    const qr = await QRCode.toDataURL(uri, { margin: 1, width: 240 });
    return { secret, uri, qr };
  });
}

export async function sendResetLink(u: { id: string; email: string; name: string }, ip: string, origin?: string) {
  const general = await getSettings('general');
  const token = randomToken(32);
  await db()`insert into password_resets (user_id, token_hash, expires_at, created_ip) values (${u.id}, ${mac(`pr:${token}`)}, now() + interval '30 minutes', ${ip})`;
  const base = (general.panelUrl || origin || '').replace(/\/+$/, '');
  const link = `${base}/sifre-sifirla?token=${encodeURIComponent(token)}`;
  await sendMessage('email', u.email, {
    subject: `${general.siteName} şifre sıfırlama`,
    text: `Merhaba ${u.name},\n\n${general.siteName} paneli için şifre sıfırlama isteği aldık. Aşağıdaki düğmeyle 30 dakika içinde yeni şifrenizi belirleyebilirsiniz.\n\nDüğme çalışmazsa bu adresi tarayıcınıza yapıştırın:\n${link}\n\nBu isteği siz yapmadıysanız bu e-postayı yok sayın; şifreniz değişmez.`,
    link,
    linkText: 'Yeni şifre belirle',
    user: { id: u.id, name: u.name, email: u.email },
    clientIp: ip && !ip.startsWith('127.') ? ip : undefined,
  });
  return link;
}

async function phoneResetEnabled() {
  const s = await getSettings('comms');
  return !!(s.enabled && s.apiKey && s.otpReset.enabled);
}

async function afterLogin(req: any, u: any, ip: string) {
  await db()`update users set last_login_at = now(), last_login_ip = ${ip} where id = ${u.id}`;
  const sec = await getSettings('security');
  if (sec.newIpLoginAlert && u.last_login_ip && u.last_login_ip !== ip) {
    const seen = await db()`select 1 from sessions where user_id = ${u.id} and ip = ${ip} and mfa_passed and created_at < now() - interval '1 minute' limit 1`;
    if (!seen.length) await publishAlert({ type: 'login_new_ip', key: `${u.id}:${ip}`, title: `${u.email} yeni bir IP'den giriş yaptı`, text: `Kullanıcı: ${u.name} (${u.email})\nIP: ${ip}\nTarayıcı: ${String(req.headers['user-agent'] ?? '').slice(0, 160)}` });
  }
  await audit({ ...req, auth: { user: { id: u.id, email: u.email } } }, 'auth.login', { type: 'user', id: u.id, name: u.email });
  await redis().del(K.loginFail(`login-ip:${ip}`)).catch(() => {});
}
