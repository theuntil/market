import '@fastify/cookie';
import { hash as argonHash, verify as argonVerify } from '@node-rs/argon2';
import * as OTPAuth from 'otpauth';
import type { FastifyReply, FastifyRequest } from 'fastify';
import { db } from '../core/db';
import { mac, randomToken, randomCode, decrypt } from '../core/crypto';
import { getSettings } from '../core/settings';
import { hasPermission } from '../core/permissions';
import { K, redis } from '../core/redis';
import { ipInRanges, PRIVATE_RANGES } from '../core/ip';
import { HttpErr, clientIp } from './http';

export const COOKIE = 'mc_sid';

export interface AuthUser {
  id: string;
  email: string;
  name: string;
  phone: string | null;
  avatar_url: string | null;
  role_id: string;
  role_name: string;
  permissions: string[];
  totp_enabled: boolean;
  must_change_password: boolean;
  status: string;
}

export interface AuthSession { id: string; user: AuthUser; mfaPassed: boolean; sudoUntil: number; createdAt: number }

declare module 'fastify' {
  interface FastifyRequest { auth?: AuthSession }
}

// OWASP önerisi: argon2id, m=19 MiB, t=2, p=1
const ARGON = { memoryCost: 19456, timeCost: 2, parallelism: 1, outputLen: 32 };
let dummyHash: string | null = null;

export const hashPassword = (p: string) => argonHash(p, ARGON);
export async function verifyPassword(hash: string | null, p: string): Promise<boolean> {
  if (!hash) {
    dummyHash ??= await argonHash('marketcore-dummy-password', ARGON);
    await argonVerify(dummyHash, p).catch(() => false);
    return false;
  }
  try { return await argonVerify(hash, p); } catch { return false; }
}

export async function validatePasswordPolicy(p: string): Promise<string | null> {
  const s = await getSettings('security');
  if (p.length < s.passwordMinLength) return `Şifre en az ${s.passwordMinLength} karakter olmalı`;
  if (p.length > 200) return 'Şifre çok uzun';
  const classes = [/[a-zçğıöşü]/, /[A-ZÇĞİÖŞÜ]/, /\d/, /[^\w\s]/].filter((r) => r.test(p)).length;
  if (classes < 3) return 'Şifre büyük harf, küçük harf, rakam ve sembolden en az üçünü içermeli';
  if (/^(.)\1+$/.test(p) || /^(012345|123456|password|qwerty|sifre)/i.test(p)) return 'Bu şifre çok kolay tahmin edilir';
  return null;
}

// ---- TOTP -------------------------------------------------------------------------
export function newTotpSecret() { return new OTPAuth.Secret({ size: 20 }).base32; }

export function totpFor(secretBase32: string, label: string, issuer: string) {
  return new OTPAuth.TOTP({ issuer, label, algorithm: 'SHA1', digits: 6, period: 30, secret: OTPAuth.Secret.fromBase32(secretBase32) });
}

/** Kodu doğrular; aynı kodun tekrar kullanılmasını (replay) engeller. */
export async function verifyTotp(userId: string, secretEnc: string | null, code: string): Promise<boolean> {
  if (!secretEnc || !/^\d{6}$/.test(code)) return false;
  let secret: string;
  try { secret = decrypt(secretEnc); } catch { return false; }
  const totp = totpFor(secret, 'x', 'x');
  const delta = totp.validate({ token: code, window: 1 });
  if (delta === null) return false;
  const used = await redis().set(`mc:totp:${userId}:${code}`, '1', 'EX', 120, 'NX');
  return used === 'OK';
}

export function generateRecoveryCodes(n = 10) {
  const plain = Array.from({ length: n }, () => `${randomCode(5)}-${randomCode(5)}`);
  return { plain, hashed: plain.map((c) => mac(`rc:${c}`)) };
}

export async function useRecoveryCode(userId: string, code: string): Promise<boolean> {
  const h = mac(`rc:${code.trim().toUpperCase()}`);
  const r = await db()`update users set recovery_codes = array_remove(recovery_codes, ${h}) where id = ${userId} and ${h} = any(recovery_codes) returning id`;
  return r.count > 0;
}

// ---- Oturumlar -------------------------------------------------------------------------
export async function createSession(req: FastifyRequest, reply: FastifyReply, userId: string, mfaPassed: boolean) {
  const sec = await getSettings('security');
  const token = randomToken(32);
  const id = mac(`sid:${token}`);
  const ip = await clientIp(req);
  await db()`insert into sessions (id, user_id, mfa_passed, ip, user_agent, expires_at)
    values (${id}, ${userId}, ${mfaPassed}, ${ip}, ${String(req.headers['user-agent'] ?? '').slice(0, 300)}, now() + make_interval(hours => ${sec.sessionHours}))`;
  setCookie(req, reply, token, sec.sessionHours * 3600);
  return id;
}

export function setCookie(req: FastifyRequest, reply: FastifyReply, token: string, maxAge: number) {
  const secure = req.protocol === 'https' || req.headers['x-forwarded-proto'] === 'https' || process.env.NODE_ENV === 'production';
  reply.setCookie(COOKIE, token, { httpOnly: true, secure, sameSite: 'strict', path: '/', maxAge });
}

export function clearCookie(reply: FastifyReply) {
  reply.clearCookie(COOKIE, { path: '/' });
}

export async function loadSession(req: FastifyRequest): Promise<AuthSession | null> {
  const token = req.cookies?.[COOKIE];
  if (!token || token.length > 100) return null;
  const id = mac(`sid:${token}`);
  const rows = await db()<any[]>`
    select s.id, s.mfa_passed, s.sudo_until, s.created_at, s.last_seen_at, s.expires_at, s.revoked_at,
      u.id as user_id, u.email, u.name, u.phone, u.avatar_url, u.role_id, u.status, u.totp_enabled, u.must_change_password,
      r.name as role_name, r.permissions
    from sessions s join users u on u.id = s.user_id join roles r on r.id = u.role_id where s.id = ${id}`;
  const r = rows[0];
  if (!r || r.revoked_at || new Date(r.expires_at).getTime() < Date.now() || r.status !== 'active') return null;
  const sec = await getSettings('security');
  if (Date.now() - new Date(r.last_seen_at).getTime() > sec.idleMinutes * 60_000) {
    await db()`update sessions set revoked_at = now() where id = ${id}`;
    return null;
  }
  if (Date.now() - new Date(r.last_seen_at).getTime() > 60_000) {
    void db()`update sessions set last_seen_at = now() where id = ${id}`.catch(() => {});
  }
  return {
    id,
    mfaPassed: r.mfa_passed,
    sudoUntil: r.sudo_until ? new Date(r.sudo_until).getTime() : 0,
    createdAt: new Date(r.created_at).getTime(),
    user: {
      id: r.user_id, email: r.email, name: r.name, phone: r.phone, avatar_url: r.avatar_url, role_id: r.role_id, role_name: r.role_name,
      permissions: r.permissions, totp_enabled: r.totp_enabled, must_change_password: r.must_change_password, status: r.status,
    },
  };
}

/** Panel IP izin listesi (boşsa herkes). Özel ağ adresleri her zaman izinli (kilitlenmeyi önler). */
export async function checkAdminIp(req: FastifyRequest) {
  const sec = await getSettings('security');
  if (!sec.adminIpAllowlist.length) return;
  const ip = await clientIp(req);
  if (ipInRanges(ip, PRIVATE_RANGES) || ipInRanges(ip, sec.adminIpAllowlist)) return;
  throw new HttpErr(403, 'IP_NOT_ALLOWED', 'Bu IP adresinden panele erişim izni yok');
}

const LIMITED_PATHS = [/^\/api\/auth\//, /^\/api\/me(\/|$)/];

/** Kimlik doğrulama ön işleyicisi. MFA, zorunlu 2FA kurulumu ve şifre değiştirme durumlarını uygular. */
export async function requireAuth(req: FastifyRequest) {
  await checkAdminIp(req);
  const s = await loadSession(req);
  if (!s) throw new HttpErr(401, 'UNAUTHENTICATED', 'Oturum açmanız gerekiyor');
  if (!s.mfaPassed) throw new HttpErr(401, 'MFA_REQUIRED', 'İki adımlı doğrulama kodu gerekli');
  const path = req.url.split('?')[0];
  const limited = LIMITED_PATHS.some((r) => r.test(path));
  if (s.user.must_change_password && !limited) throw new HttpErr(403, 'PASSWORD_CHANGE_REQUIRED', 'Devam etmeden önce şifrenizi değiştirmeniz gerekiyor');
  const sec = await getSettings('security');
  if (sec.require2fa && !s.user.totp_enabled && !limited) throw new HttpErr(403, 'MFA_SETUP_REQUIRED', 'Devam etmeden önce iki adımlı doğrulamayı açmanız gerekiyor');
  req.auth = s;
}

export function perm(...needed: string[]) {
  return async (req: FastifyRequest) => {
    await requireAuth(req);
    const p = req.auth!.user.permissions;
    if (!needed.every((n) => hasPermission(p, n))) throw new HttpErr(403, 'FORBIDDEN', 'Bu işlem için yetkiniz yok');
  };
}

/** Hassas işlemler: son 15 dakikada şifre ile yeniden doğrulama gerekir. */
export function sudo(...needed: string[]) {
  const check = perm(...needed);
  return async (req: FastifyRequest) => {
    await check(req);
    if (req.auth!.sudoUntil < Date.now()) throw new HttpErr(403, 'SUDO_REQUIRED', 'Bu işlem için şifrenizi yeniden girmeniz gerekiyor');
  };
}

/** Basit IP/hesap bazlı deneme sınırlayıcı (Redis). */
export async function hitLimit(scope: string, limit: number, windowSec: number): Promise<{ ok: boolean; count: number; ttl: number }> {
  const key = K.loginFail(scope);
  const r = redis();
  const count = await r.incr(key);
  if (count === 1) await r.expire(key, windowSec);
  const ttl = await r.ttl(key);
  return { ok: count <= limit, count, ttl };
}

/** Kullanıcının tüm IP'lerdeki giriş kilitlerini temizler (yönetici "kilidi aç" veya şifre sıfırlama). */
export async function clearLoginLocks(userId: string) {
  const r = redis();
  let cursor = '0';
  do {
    const [next, keys] = await r.scan(cursor, 'MATCH', K.loginFail(`acct:${userId}:*`), 'COUNT', 500);
    cursor = next;
    if (keys.length) await r.del(...keys);
  } while (cursor !== '0');
}
