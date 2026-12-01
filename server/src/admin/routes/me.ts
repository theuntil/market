import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { db } from '../../core/db';
import { decrypt, encrypt } from '../../core/crypto';
import { redis } from '../../core/redis';
import * as OTPAuth from 'otpauth';
import { generateRecoveryCodes, hashPassword, requireAuth, useRecoveryCode, validatePasswordPolicy, verifyPassword, verifyTotp } from '../auth';
import { HttpErr, bad, parse, zUrlOrEmpty } from '../http';
import { audit } from '../audit';

export default async function meRoutes(app: FastifyInstance) {
  app.get('/api/me', { preHandler: requireAuth }, async (req) => {
    const [u] = await db()<any[]>`select u.id, u.email, u.name, u.phone, u.avatar_url, u.totp_enabled, u.last_login_at, u.last_login_ip, u.created_at, u.password_changed_at,
      cardinality(u.recovery_codes) as recovery_left, r.name as role from users u join roles r on r.id = u.role_id where u.id = ${req.auth!.user.id}`;
    return u;
  });

  app.patch('/api/me', { preHandler: requireAuth }, async (req) => {
    const body = parse(z.object({ name: z.string().trim().min(2).max(80).optional(), phone: z.string().trim().max(30).nullable().optional(), avatar_url: zUrlOrEmpty }), req.body);
    await db()`update users set name = coalesce(${body.name ?? null}, name), phone = ${body.phone === undefined ? db()`phone` : body.phone || null},
      avatar_url = ${body.avatar_url === undefined ? db()`avatar_url` : body.avatar_url || null}, updated_at = now() where id = ${req.auth!.user.id}`;
    await audit(req, 'me.update', { type: 'user', id: req.auth!.user.id });
    return { ok: true };
  });

  app.post('/api/me/password', { preHandler: requireAuth }, async (req) => {
    const body = parse(z.object({ current: z.string().max(200), password: z.string().max(200) }), req.body);
    const [u] = await db()<any[]>`select password_hash from users where id = ${req.auth!.user.id}`;
    if (!(await verifyPassword(u.password_hash, body.current))) throw new HttpErr(401, 'BAD_PASSWORD', 'Mevcut şifre hatalı');
    if (body.current === body.password) throw bad('Yeni şifre eskisiyle aynı olamaz', { password: 'Yeni şifre eskisiyle aynı olamaz' });
    const policy = await validatePasswordPolicy(body.password);
    if (policy) throw bad(policy, { password: policy });
    await db()`update users set password_hash = ${await hashPassword(body.password)}, must_change_password = false, password_changed_at = now() where id = ${req.auth!.user.id}`;
    await db()`update sessions set revoked_at = now() where user_id = ${req.auth!.user.id} and id <> ${req.auth!.id} and revoked_at is null`;
    await audit(req, 'me.password_change', { type: 'user', id: req.auth!.user.id });
    return { ok: true };
  });

  app.post('/api/me/2fa/enable', { preHandler: requireAuth }, async (req) => {
    const body = parse(z.object({ code: z.string().regex(/^\d{6}$/, '6 haneli kod girin') }), req.body);
    const u = req.auth!.user;
    const enc = await redis().get(`mc:totpsetup:${u.id}`);
    if (!enc) throw bad('Kurulum süresi doldu, yeniden başlatın');
    const secret = decrypt(enc);
    const totp = new OTPAuth.TOTP({ algorithm: 'SHA1', digits: 6, period: 30, secret: OTPAuth.Secret.fromBase32(secret) });
    if (totp.validate({ token: body.code, window: 1 }) === null) throw new HttpErr(400, 'BAD_CODE', 'Kod hatalı. Telefonunuzun saatinin doğru olduğundan emin olun.');
    const rc = generateRecoveryCodes();
    await db()`update users set totp_secret_enc = ${encrypt(secret)}, totp_enabled = true, recovery_codes = ${rc.hashed} where id = ${u.id}`;
    await db()`update sessions set mfa_passed = true where id = ${req.auth!.id}`;
    await redis().del(`mc:totpsetup:${u.id}`);
    await audit(req, 'me.2fa_enable', { type: 'user', id: u.id });
    return { ok: true, recoveryCodes: rc.plain };
  });

  app.post('/api/me/2fa/disable', { preHandler: requireAuth }, async (req) => {
    const body = parse(z.object({ password: z.string().max(200), code: z.string().max(20) }), req.body);
    const [u] = await db()<any[]>`select password_hash, totp_secret_enc from users where id = ${req.auth!.user.id}`;
    if (!(await verifyPassword(u.password_hash, body.password))) throw new HttpErr(401, 'BAD_PASSWORD', 'Şifre hatalı');
    if (!(await verifyTotp(req.auth!.user.id, u.totp_secret_enc, body.code)) && !(await useRecoveryCode(req.auth!.user.id, body.code))) throw new HttpErr(401, 'BAD_CODE', 'Kod hatalı');
    await db()`update users set totp_enabled = false, totp_secret_enc = null, recovery_codes = '{}' where id = ${req.auth!.user.id}`;
    await audit(req, 'me.2fa_disable', { type: 'user', id: req.auth!.user.id });
    return { ok: true };
  });

  app.post('/api/me/2fa/recovery', { preHandler: requireAuth }, async (req) => {
    const body = parse(z.object({ code: z.string().regex(/^\d{6}$/) }), req.body);
    const [u] = await db()<any[]>`select totp_secret_enc, totp_enabled from users where id = ${req.auth!.user.id}`;
    if (!u.totp_enabled || !(await verifyTotp(req.auth!.user.id, u.totp_secret_enc, body.code))) throw new HttpErr(401, 'BAD_CODE', 'Kod hatalı');
    const rc = generateRecoveryCodes();
    await db()`update users set recovery_codes = ${rc.hashed} where id = ${req.auth!.user.id}`;
    await audit(req, 'me.recovery_regenerate', { type: 'user', id: req.auth!.user.id });
    return { recoveryCodes: rc.plain };
  });

  app.get('/api/me/sessions', { preHandler: requireAuth }, async (req) => {
    const rows = await db()`select id, ip, user_agent, created_at, last_seen_at, expires_at from sessions where user_id = ${req.auth!.user.id} and revoked_at is null and expires_at > now() order by last_seen_at desc limit 50`;
    return rows.map((r: any) => ({ ...r, id: r.id.slice(0, 16), current: r.id === req.auth!.id }));
  });

  app.delete('/api/me/sessions/:id', { preHandler: requireAuth }, async (req) => {
    const { id } = parse(z.object({ id: z.string().regex(/^[a-f0-9]{16}$/) }), req.params);
    await db()`update sessions set revoked_at = now() where user_id = ${req.auth!.user.id} and left(id, 16) = ${id} and id <> ${req.auth!.id}`;
    return { ok: true };
  });

  app.delete('/api/me/sessions', { preHandler: requireAuth }, async (req) => {
    const r = await db()`update sessions set revoked_at = now() where user_id = ${req.auth!.user.id} and id <> ${req.auth!.id} and revoked_at is null`;
    await audit(req, 'me.sessions_revoke_all', { type: 'user', id: req.auth!.user.id }, null, { count: r.count });
    return { ok: true, count: r.count };
  });
}
