import { readdirSync, readFileSync, existsSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import postgres from 'postgres';
import { config } from './config';
import { dbConn } from './conn';
import { logger } from './logger';

export type Sql = postgres.Sql;

let instance: Sql | null = null;
let timescale = false;

export function db(): Sql {
  if (!instance) {
    const c = config();
    const conn = dbConn();
    instance = postgres(conn.url, {
      username: conn.username,
      password: conn.password,
      max: c.DB_POOL,
      idle_timeout: 30,
      connect_timeout: 15,
      max_lifetime: 60 * 30,
      prepare: true,
      onnotice: () => {},
      transform: { undefined: null },
      connection: { application_name: `marketcore-${process.env.MC_SERVICE || 'core'}` },
    });
  }
  return instance;
}

export const hasTimescale = () => timescale;

export async function closeDb() {
  if (instance) await instance.end({ timeout: 5 });
  instance = null;
}

function migrationsDir(): string {
  const candidates = [
    process.env.MIGRATIONS_DIR,
    resolve(dirname(fileURLToPath(import.meta.url)), '../migrations'),
    resolve(dirname(fileURLToPath(import.meta.url)), '../../migrations'),
    resolve(process.cwd(), 'migrations'),
  ].filter(Boolean) as string[];
  for (const c of candidates) if (existsSync(c)) return c;
  throw new Error('migrations klasörü bulunamadı');
}

/** Veritabanını bekler (konteyner açılış sırası için). */
export async function waitForDb(maxSeconds = 90) {
  const started = Date.now();
  for (;;) {
    try {
      await db()`select 1`;
      return;
    } catch (err) {
      if (Date.now() - started > maxSeconds * 1000) throw err;
      logger.warn({ err: (err as Error).message }, 'Veritabanı bekleniyor...');
      await new Promise((r) => setTimeout(r, 2000));
    }
  }
}

/**
 * Migrasyonları sırayla ve tek seferde çalıştırır. Birden fazla servis aynı anda açılsa da
 * advisory lock sayesinde yalnızca biri uygular. ts_ önekli dosyalar yalnızca TimescaleDB varsa çalışır.
 */
export async function migrate() {
  const sql = db();
  await sql`create table if not exists schema_migrations (version text primary key, applied_at timestamptz not null default now())`;
  const [{ available }] = await sql<{ available: boolean }[]>`select exists(select 1 from pg_available_extensions where name = 'timescaledb') as available`;
  timescale = available;
  const dir = migrationsDir();
  const files = readdirSync(dir).filter((f) => f.endsWith('.sql')).sort((a, b) => {
    const ka = a.startsWith('ts_') ? `1_${a}` : `0_${a}`;
    const kb = b.startsWith('ts_') ? `1_${b}` : `0_${b}`;
    return ka.localeCompare(kb);
  });
  await sql.begin(async (tx) => {
    await tx`select pg_advisory_xact_lock(84726123)`;
    const done = new Set((await tx<{ version: string }[]>`select version from schema_migrations`).map((r) => r.version));
    for (const file of files) {
      if (done.has(file)) continue;
      if (file.startsWith('ts_') && !available) continue;
      const text = readFileSync(join(dir, file), 'utf8');
      logger.info({ file }, 'Migrasyon uygulanıyor');
      await tx.unsafe(text);
      await tx`insert into schema_migrations (version) values (${file})`;
    }
  });
  if (available) {
    const [{ installed }] = await sql<{ installed: boolean }[]>`select exists(select 1 from pg_extension where extname = 'timescaledb') as installed`;
    timescale = installed;
    if (installed) await updateTimescaleExtension();
  }
}

/**
 * Docker imajı yeni bir TimescaleDB sürümüyle güncellendiğinde eklentiyi de yükseltir.
 * Bu komut oturumdaki ilk komut olmalıdır; bu yüzden tip sorgusu yapmayan ayrı, tek bağlantı kullanılır.
 */
async function updateTimescaleExtension() {
  const sql = db();
  const [v] = await sql<{ def: string; inst: string }[]>`select default_version as def, installed_version as inst from pg_available_extensions where name = 'timescaledb'`;
  if (!v || !v.inst || v.def === v.inst) return;
  const conn = dbConn();
  const one = postgres(conn.url, { username: conn.username, password: conn.password, max: 1, fetch_types: false, onnotice: () => {} });
  try {
    await one.unsafe('ALTER EXTENSION timescaledb UPDATE');
    logger.info({ from: v.inst, to: v.def }, 'TimescaleDB eklentisi yükseltildi');
  } catch (e) {
    logger.warn({ err: (e as Error).message, from: v.inst, to: v.def }, 'TimescaleDB eklentisi yükseltilemedi; eski sürümle devam ediliyor');
  } finally {
    await one.end({ timeout: 5 }).catch(() => {});
  }
}

/** Basit sayfalama yardımcıları */
export function clampLimit(v: unknown, def = 50, max = 500): number {
  const n = Number(v);
  if (!Number.isFinite(n) || n <= 0) return def;
  return Math.min(max, Math.floor(n));
}
