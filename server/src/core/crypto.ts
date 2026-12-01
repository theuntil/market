import { createCipheriv, createDecipheriv, createHash, createHmac, hkdfSync, randomBytes, timingSafeEqual } from 'node:crypto';
import { config } from './config';

/**
 * Anahtar türetme: MASTER_KEY'den HKDF-SHA256 ile amaca özel alt anahtarlar.
 * Böylece şifreleme anahtarı ile imza/özet anahtarı birbirinden bağımsızdır.
 */
interface Keys { enc: Buffer; mac: Buffer }
let keys: Keys | null = null;

function derive(): Keys {
  if (keys) return keys;
  const ikm = Buffer.from(config().MASTER_KEY, 'utf8');
  const salt = Buffer.from('marketcore/v1', 'utf8');
  keys = {
    enc: Buffer.from(hkdfSync('sha256', ikm, salt, Buffer.from('enc'), 32)),
    mac: Buffer.from(hkdfSync('sha256', ikm, salt, Buffer.from('mac'), 32)),
  };
  return keys;
}

export function resetKeysForTests() { keys = null; }

const PREFIX = 'v1.';

/** AES-256-GCM ile şifreler. Çıktı: v1.<base64url(iv|tag|ciphertext)> */
export function encrypt(plain: string): string {
  const { enc } = derive();
  const iv = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm', enc, iv);
  const ct = Buffer.concat([cipher.update(plain, 'utf8'), cipher.final()]);
  const tag = cipher.getAuthTag();
  return PREFIX + Buffer.concat([iv, tag, ct]).toString('base64url');
}

export function decrypt(payload: string): string {
  if (!payload.startsWith(PREFIX)) throw new Error('Bilinmeyen şifreli veri sürümü');
  const raw = Buffer.from(payload.slice(PREFIX.length), 'base64url');
  if (raw.length < 29) throw new Error('Bozuk şifreli veri');
  const { enc } = derive();
  const iv = raw.subarray(0, 12);
  const tag = raw.subarray(12, 28);
  const ct = raw.subarray(28);
  const decipher = createDecipheriv('aes-256-gcm', enc, iv);
  decipher.setAuthTag(tag);
  return Buffer.concat([decipher.update(ct), decipher.final()]).toString('utf8');
}

export function encryptJson(value: unknown): string { return encrypt(JSON.stringify(value)); }
export function decryptJson<T = Record<string, string>>(payload: string | null | undefined, fallback: T): T {
  if (!payload) return fallback;
  try { return JSON.parse(decrypt(payload)) as T; } catch { return fallback; }
}

/** Anahtarlı özet (API anahtarları, oturum belirteçleri, sıfırlama belirteçleri için). */
export function mac(value: string): string {
  return createHmac('sha256', derive().mac).update(value).digest('hex');
}

export function sha256(value: string | Buffer): string {
  return createHash('sha256').update(value).digest('hex');
}

export function randomToken(bytes = 32): string {
  return randomBytes(bytes).toString('base64url');
}

/** İnsan tarafından okunabilir, karışmayan karakterlerle kod üretir (kurtarma kodları vb.). */
export function randomCode(length = 10): string {
  const alphabet = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  const bytes = randomBytes(length);
  let out = '';
  for (let i = 0; i < length; i++) out += alphabet[bytes[i] % alphabet.length];
  return out;
}

export function safeEqual(a: string, b: string): boolean {
  const ab = Buffer.from(a);
  const bb = Buffer.from(b);
  if (ab.length !== bb.length) return false;
  return timingSafeEqual(ab, bb);
}

/** Gizli değerin son karakterlerinden ipucu üretir: ••••ab12 */
export function secretHint(value: string | null | undefined): string {
  if (!value) return '';
  const tail = value.length > 8 ? value.slice(-4) : '';
  return `••••${tail}`;
}
