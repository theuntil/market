import type { RedisOptions } from 'ioredis';
import { config } from './config';

/**
 * Veritabanı ve Redis bağlantı bilgileri.
 *
 * Şifre / ? # @ : % gibi karakterler içerse bile bağlantı kurulur:
 *  - DATABASE_PASSWORD / REDIS_PASSWORD verilmişse adresteki şifrenin yerine kullanılır
 *    (docker-compose şifreyi adrese gömmeden böyle verir).
 *  - Adres standart değilse (kodlanmamış özel karakter) kullanıcı bilgisi son "@" işaretine göre ayrıştırılır.
 * Hata mesajlarında şifre hiçbir zaman yer almaz.
 */
export interface ParsedConn { url: URL; username: string; password: string }

/** Kodlanmış görünen kullanıcı bilgisini çözer; çözülemiyorsa (ör. "100%") olduğu gibi bırakır. */
function decodeMaybe(v: string) {
  try { return decodeURIComponent(v); } catch { return v; }
}

export function parseConnUrl(raw: string, label = 'Bağlantı adresi'): ParsedConn {
  const s = raw.trim();
  const m = /^([a-z][a-z0-9+.-]*):\/\/(.*)$/is.exec(s);
  if (!m) throw new Error(`${label} geçersiz (biçim: şema://kullanıcı:şifre@sunucu:port/ad)`);
  const [, scheme, rest] = m;
  // Sunucu kısmı, kullanıcı bilgisinden sonraki son "@" işaretinden başlar
  const authEnd = (() => { const i = rest.search(/[/?#]/); return i === -1 ? rest.length : i; })();
  const at = rest.lastIndexOf('@');
  let username = '';
  let password = '';
  if (at !== -1) {
    const info = rest.slice(0, at);
    const colon = info.indexOf(':');
    const user = colon >= 0 ? info.slice(0, colon) : info;
    const pass = colon >= 0 ? info.slice(colon + 1) : '';
    if (at < authEnd) {
      // Standart adres: özel karakterler yüzde kodlanmış olabilir
      username = decodeMaybe(user);
      password = decodeMaybe(pass);
    } else {
      // Şifrede kodlanmamış / ? # var: olduğu gibi kullanılır
      username = user;
      password = pass;
    }
  }
  let url: URL;
  try {
    url = new URL(`${scheme}://${at !== -1 ? rest.slice(at + 1) : rest}`);
  } catch {
    throw new Error(`${label} geçersiz: sunucu, port veya veritabanı kısmı hatalı`);
  }
  if (!url.hostname) throw new Error(`${label} geçersiz: sunucu adı yok`);
  return { url, username, password };
}

export interface DbConn {
  /** Kimlik bilgisi içermeyen adres (postgres://sunucu:port/ad?parametreler) */
  url: string;
  username: string;
  password: string;
  host: string;
  port: number;
  database: string;
}

export function dbConn(): DbConn {
  const c = config();
  const p = parseConnUrl(c.DATABASE_URL, 'DATABASE_URL');
  const password = c.DATABASE_PASSWORD !== undefined && c.DATABASE_PASSWORD !== '' ? c.DATABASE_PASSWORD : p.password;
  return {
    url: p.url.toString(),
    username: p.username,
    password,
    host: p.url.hostname.replace(/^\[|\]$/g, ''),
    port: Number(p.url.port || 5432),
    database: decodeURIComponent(p.url.pathname.replace(/^\//, '')),
  };
}

/** pg_dump gibi araçlar için: kullanıcı adı adreste, şifre ayrı (PGPASSWORD). */
export function dbUrlForTools(): { url: string; password: string } {
  const d = dbConn();
  const u = new URL(d.url);
  if (d.username) u.username = encodeURIComponent(d.username);
  return { url: u.toString(), password: d.password };
}

/** ioredis seçenekleri: adres ayrıştırması ioredis'e bırakılmaz (özel karakterli şifre güvenle aktarılır). */
export function redisConnOptions(): RedisOptions {
  const c = config();
  const p = parseConnUrl(c.REDIS_URL, 'REDIS_URL');
  const password = c.REDIS_PASSWORD !== undefined && c.REDIS_PASSWORD !== '' ? c.REDIS_PASSWORD : p.password;
  const db = Number(p.url.pathname.replace(/^\//, '') || 0);
  return {
    host: p.url.hostname.replace(/^\[|\]$/g, ''),
    port: Number(p.url.port || 6379),
    db: Number.isInteger(db) && db >= 0 ? db : 0,
    ...(p.username ? { username: p.username } : {}),
    ...(password ? { password } : {}),
    ...(p.url.protocol === 'rediss:' ? { tls: {} } : {}),
  };
}
