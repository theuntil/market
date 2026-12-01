import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { db } from '../../core/db';
import { randomCode } from '../../core/crypto';
import { ALL_PERMISSIONS, PERMISSION_GROUPS, sanitizePermissions } from '../../core/permissions';
import { clearLoginLocks, hashPassword, perm, sudo, validatePasswordPolicy } from '../auth';
import { HttpErr, bad, clientIp, conflict, notFound, parse, zUuid } from '../http';
import { audit, diff } from '../audit';
import { sendResetLink } from './auth';

const userCols = () => db()`u.id, u.email, u.name, u.phone, u.avatar_url, u.status, u.totp_enabled, u.must_change_password, u.last_login_at, u.last_login_ip, u.created_at, u.locked_until, u.role_id, r.name as role_name`;

export default async function userRoutes(app: FastifyInstance) {
  app.get('/api/users', { preHandler: perm('users.view') }, async () => {
    return db()`select ${userCols()}, (select count(*)::int from sessions s where s.user_id = u.id and s.revoked_at is null and s.expires_at > now()) as sessions
      from users u join roles r on r.id = u.role_id order by u.created_at`;
  });

  app.get('/api/users/:id', { preHandler: perm('users.view') }, async (req) => {
    const { id } = parse(z.object({ id: zUuid }), req.params);
    const [u] = await db()`select ${userCols()} from users u join roles r on r.id = u.role_id where u.id = ${id}`;
    if (!u) throw notFound('Kullanıcı');
    const sessions = await db()`select left(id, 16) as id, ip, user_agent, created_at, last_seen_at from sessions where user_id = ${id} and revoked_at is null and expires_at > now() order by last_seen_at desc`;
    const activity = await db()`select ts, action, target_type, target_name, ip from audit_logs where user_id = ${id} order by ts desc limit 30`;
    return { ...u, sessions, activity };
  });

  app.post('/api/users', { preHandler: sudo('users.edit') }, async (req) => {
    const body = parse(z.object({
      email: z.email().max(200), name: z.string().trim().min(2).max(80), phone: z.string().max(30).optional().nullable(),
      roleId: zUuid, password: z.string().max(200).optional(), sendInvite: z.boolean().default(false),
    }), req.body);
    const [role] = await db()<any[]>`select id, permissions from roles where id = ${body.roleId}`;
    if (!role) throw bad('Rol bulunamadı', { roleId: 'Rol bulunamadı' });
    if (role.permissions.includes('*') && !req.auth!.user.permissions.includes('*')) throw new HttpErr(403, 'FORBIDDEN', 'Süper yönetici yetkisini yalnızca süper yönetici verebilir');
    const [exists] = await db()`select 1 from users where email = ${body.email.toLowerCase()}`;
    if (exists) throw conflict('Bu e-posta ile kayıtlı bir kullanıcı var');
    let temp: string | null = null;
    let password = body.password;
    if (!password) { temp = `${randomCode(4)}-${randomCode(4)}-${randomCode(4)}`.toLowerCase() + '!A1'; password = temp; }
    else { const p = await validatePasswordPolicy(password); if (p) throw bad(p, { password: p }); }
    const [u] = await db()<any[]>`insert into users (email, name, phone, password_hash, role_id, must_change_password)
      values (${body.email.toLowerCase()}, ${body.name}, ${body.phone ?? null}, ${await hashPassword(password)}, ${body.roleId}, ${!!temp}) returning id, email, name`;
    let inviteSent = false;
    if (body.sendInvite) {
      try { await sendResetLink(u, await clientIp(req), req.headers.origin as string | undefined); inviteSent = true; } catch { inviteSent = false; }
    }
    await audit(req, 'user.create', { type: 'user', id: u.id, name: u.email }, { role: body.roleId });
    return { id: u.id, temporaryPassword: temp, inviteSent };
  });

  app.patch('/api/users/:id', { preHandler: sudo('users.edit') }, async (req) => {
    const { id } = parse(z.object({ id: zUuid }), req.params);
    const body = parse(z.object({
      name: z.string().trim().min(2).max(80).optional(), phone: z.string().max(30).nullable().optional(), email: z.email().max(200).optional(),
      roleId: zUuid.optional(), status: z.enum(['active', 'disabled']).optional(), unlock: z.boolean().optional(),
    }), req.body);
    const [before] = await db()<any[]>`select u.*, r.permissions from users u join roles r on r.id = u.role_id where u.id = ${id}`;
    if (!before) throw notFound('Kullanıcı');
    if (id === req.auth!.user.id && (body.status === 'disabled' || body.roleId)) throw bad('Kendi hesabınızın rolünü veya durumunu değiştiremezsiniz');
    if (before.permissions.includes('*') && !req.auth!.user.permissions.includes('*')) throw new HttpErr(403, 'FORBIDDEN', 'Süper yöneticiyi yalnızca süper yönetici düzenleyebilir');
    if (body.roleId) {
      const [role] = await db()<any[]>`select permissions from roles where id = ${body.roleId}`;
      if (!role) throw bad('Rol bulunamadı');
      if (role.permissions.includes('*') && !req.auth!.user.permissions.includes('*')) throw new HttpErr(403, 'FORBIDDEN', 'Süper yönetici yetkisini yalnızca süper yönetici verebilir');
      if (before.permissions.includes('*') && !role.permissions.includes('*')) await ensureAnotherSuperAdmin(id);
    }
    if (body.status === 'disabled' && before.permissions.includes('*')) await ensureAnotherSuperAdmin(id);
    if (body.email && body.email.toLowerCase() !== before.email) {
      const [ex] = await db()`select 1 from users where email = ${body.email.toLowerCase()} and id <> ${id}`;
      if (ex) throw conflict('Bu e-posta başka bir kullanıcıda kayıtlı');
    }
    const [after] = await db()<any[]>`update users set
      name = coalesce(${body.name ?? null}, name), email = coalesce(${body.email?.toLowerCase() ?? null}, email),
      phone = ${body.phone === undefined ? db()`phone` : body.phone || null},
      role_id = coalesce(${body.roleId ?? null}, role_id), status = coalesce(${body.status ?? null}, status),
      locked_until = ${body.unlock ? null : db()`locked_until`}, failed_logins = ${body.unlock ? 0 : db()`failed_logins`}, updated_at = now()
      where id = ${id} returning *`;
    if (body.status === 'disabled' || body.roleId) await db()`update sessions set revoked_at = now() where user_id = ${id} and revoked_at is null`;
    if (body.unlock) await clearLoginLocks(id);
    await audit(req, 'user.update', { type: 'user', id, name: after.email }, diff(pick(before), pick(after)));
    return { ok: true };
  });

  app.delete('/api/users/:id', { preHandler: sudo('users.edit') }, async (req) => {
    const { id } = parse(z.object({ id: zUuid }), req.params);
    if (id === req.auth!.user.id) throw bad('Kendi hesabınızı silemezsiniz');
    const [u] = await db()<any[]>`select u.email, r.permissions from users u join roles r on r.id = u.role_id where u.id = ${id}`;
    if (!u) throw notFound('Kullanıcı');
    if (u.permissions.includes('*')) {
      if (!req.auth!.user.permissions.includes('*')) throw new HttpErr(403, 'FORBIDDEN', 'Süper yöneticiyi yalnızca süper yönetici silebilir');
      await ensureAnotherSuperAdmin(id);
    }
    await db()`delete from users where id = ${id}`;
    await audit(req, 'user.delete', { type: 'user', id, name: u.email });
    return { ok: true };
  });

  app.post('/api/users/:id/reset-password', { preHandler: sudo('users.edit') }, async (req) => {
    const { id } = parse(z.object({ id: zUuid }), req.params);
    const body = parse(z.object({ mode: z.enum(['link', 'temp']) }), req.body);
    const [u] = await db()<any[]>`select id, email, name from users where id = ${id}`;
    if (!u) throw notFound('Kullanıcı');
    if (body.mode === 'link') {
      try { await sendResetLink(u, await clientIp(req), req.headers.origin as string | undefined); } catch (e) {
        throw new HttpErr(502, 'SEND_FAILED', `E-posta gönderilemedi: ${(e as Error).message}. "Geçici şifre" seçeneğini kullanabilirsiniz.`);
      }
      await audit(req, 'user.reset_link', { type: 'user', id, name: u.email });
      return { ok: true };
    }
    const temp = `${randomCode(4)}-${randomCode(4)}-${randomCode(4)}`.toLowerCase() + '!A1';
    await db()`update users set password_hash = ${await hashPassword(temp)}, must_change_password = true, failed_logins = 0, locked_until = null where id = ${id}`;
    await clearLoginLocks(id);
    await db()`update sessions set revoked_at = now() where user_id = ${id} and revoked_at is null`;
    await audit(req, 'user.reset_temp', { type: 'user', id, name: u.email });
    return { ok: true, temporaryPassword: temp };
  });

  app.post('/api/users/:id/reset-2fa', { preHandler: sudo('users.edit') }, async (req) => {
    const { id } = parse(z.object({ id: zUuid }), req.params);
    const [u] = await db()<any[]>`update users set totp_enabled = false, totp_secret_enc = null, recovery_codes = '{}' where id = ${id} returning email`;
    if (!u) throw notFound('Kullanıcı');
    await db()`update sessions set revoked_at = now() where user_id = ${id} and revoked_at is null`;
    await audit(req, 'user.reset_2fa', { type: 'user', id, name: u.email });
    return { ok: true };
  });

  app.post('/api/users/:id/revoke-sessions', { preHandler: perm('users.edit') }, async (req) => {
    const { id } = parse(z.object({ id: zUuid }), req.params);
    const r = await db()`update sessions set revoked_at = now() where user_id = ${id} and revoked_at is null ${id === req.auth!.user.id ? db()`and id <> ${req.auth!.id}` : db()``}`;
    await audit(req, 'user.revoke_sessions', { type: 'user', id }, null, { count: r.count });
    return { ok: true, count: r.count };
  });

  // ---- Roller ----------------------------------------------------------------------
  app.get('/api/permissions', { preHandler: perm('users.view') }, async () => ({ groups: PERMISSION_GROUPS, all: ALL_PERMISSIONS }));

  app.get('/api/roles', { preHandler: perm('users.view') }, async () => {
    return db()`select r.*, (select count(*)::int from users u where u.role_id = r.id) as users from roles r order by r.is_system desc, r.created_at`;
  });

  app.post('/api/roles', { preHandler: sudo('roles.edit') }, async (req) => {
    const body = parse(z.object({ name: z.string().trim().min(2).max(60), description: z.string().max(300).default(''), permissions: z.array(z.string().max(60)).max(100) }), req.body);
    const perms = sanitizePermissions(body.permissions);
    if (perms.includes('*') && !req.auth!.user.permissions.includes('*')) throw new HttpErr(403, 'FORBIDDEN', 'Tam yetkili rolü yalnızca süper yönetici oluşturabilir');
    const [ex] = await db()`select 1 from roles where name = ${body.name}`;
    if (ex) throw conflict('Bu isimde bir rol var');
    const [r] = await db()<any[]>`insert into roles (name, description, permissions) values (${body.name}, ${body.description}, ${perms}) returning id`;
    await audit(req, 'role.create', { type: 'role', id: r.id, name: body.name }, { permissions: perms });
    return { id: r.id };
  });

  app.patch('/api/roles/:id', { preHandler: sudo('roles.edit') }, async (req) => {
    const { id } = parse(z.object({ id: zUuid }), req.params);
    const body = parse(z.object({ name: z.string().trim().min(2).max(60).optional(), description: z.string().max(300).optional(), permissions: z.array(z.string().max(60)).max(100).optional() }), req.body);
    const [before] = await db()<any[]>`select * from roles where id = ${id}`;
    if (!before) throw notFound('Rol');
    if (before.permissions.includes('*')) throw bad('Süper Yönetici rolü değiştirilemez');
    const perms = body.permissions ? sanitizePermissions(body.permissions) : before.permissions;
    if (perms.includes('*') && !req.auth!.user.permissions.includes('*')) throw new HttpErr(403, 'FORBIDDEN', 'Tam yetki yalnızca süper yönetici tarafından verilebilir');
    const [after] = await db()<any[]>`update roles set name = coalesce(${body.name ?? null}, name), description = coalesce(${body.description ?? null}, description), permissions = ${perms}, updated_at = now() where id = ${id} returning *`;
    await audit(req, 'role.update', { type: 'role', id, name: after.name }, diff({ name: before.name, permissions: before.permissions }, { name: after.name, permissions: after.permissions }));
    return { ok: true };
  });

  app.delete('/api/roles/:id', { preHandler: sudo('roles.edit') }, async (req) => {
    const { id } = parse(z.object({ id: zUuid }), req.params);
    const [r] = await db()<any[]>`select name, is_system, (select count(*)::int from users where role_id = ${id}) as users from roles where id = ${id}`;
    if (!r) throw notFound('Rol');
    if (r.is_system) throw bad('Sistem rolleri silinemez');
    if (r.users > 0) throw bad(`Bu role atanmış ${r.users} kullanıcı var; önce başka role taşıyın`);
    await db()`delete from roles where id = ${id}`;
    await audit(req, 'role.delete', { type: 'role', id, name: r.name });
    return { ok: true };
  });
}

function pick(u: any) {
  return { name: u.name, email: u.email, phone: u.phone, role_id: u.role_id, status: u.status, locked_until: u.locked_until };
}

async function ensureAnotherSuperAdmin(excludeId: string) {
  const [{ n }] = await db()<{ n: number }[]>`select count(*)::int as n from users u join roles r on r.id = u.role_id where '*' = any(r.permissions) and u.status = 'active' and u.id <> ${excludeId}`;
  if (n === 0) throw bad('En az bir aktif süper yönetici kalmalı');
}
