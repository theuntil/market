import { pollDeliveryStatuses } from '../core/deliveries';
import { spawn } from 'node:child_process';
import { createReadStream, createWriteStream } from 'node:fs';
import { mkdir, readdir, rm, stat, readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { gzipSync } from 'node:zlib';
import { db, hasTimescale } from '../core/db';
import { getSettings } from '../core/settings';
import { logEvent } from '../core/events';
import { putPrivate, deletePrivate, deletePublic } from '../core/storage';
import { config } from '../core/config';
import { dbUrlForTools } from '../core/conn';
import { K, redis } from '../core/redis';
import { httpFetch } from '../core/net';
import { publishAlert } from '../core/alerts';
import { enqueue } from '../core/queues';
import { zonedParts } from '../core/time';
import { logger } from '../core/logger';

/** Günlük bakım: saklama süreleri, log arşivi, yedekleme, Cloudflare IP listesi, engel süreleri. */
export async function runRetention() {
  const sql = db();
  const d = await getSettings('data');
  const l = await getSettings('logs');
  const ts = hasTimescale();
  const drop = async (table: string, days: number) => {
    if (!days) return;
    if (ts) await sql`select drop_chunks(${table}, older_than => now() - make_interval(days => ${days}))`.catch(async () => {
      await sql`delete from ${sql(table)} where ts < now() - make_interval(days => ${days})`;
    });
    else {
      for (;;) {
        const r = await sql`delete from ${sql(table)} where ctid in (select ctid from ${sql(table)} where ts < now() - make_interval(days => ${days}) limit 20000)`;
        if (r.count < 20000) break;
      }
    }
  };
  if (l.archive) await archiveLogs(l.retentionDays).catch((e) => logEvent({ level: 'warn', category: 'storage', message: `Log arşivi yazılamadı: ${(e as Error).message}` }));
  await drop('ticks', d.tickRetentionDays);
  await drop('candles_1m', d.retention1mDays);
  await drop('candles_1h', d.retention1hDays);
  await drop('candles_1d', d.retention1dDays);
  await drop('event_logs', l.retentionDays);
  await drop('security_events', Math.max(30, l.retentionDays));
  // Kullanılmayan yüklemeler, yarım kalmış geçici dosyalar ve eski başarısız yedek kayıtları temizlenir
  await sweepOrphanFiles().catch((e) => logger.warn({ err: (e as Error).message }, 'Dosya temizliği hatası'));
  await sweepTemp().catch(() => {});
  await sql`delete from backups where status = 'failed' and started_at < now() - interval '30 days'`.catch(() => {});
  // Aramayla bulunup hiç kullanılmayan katalog kayıtları 90 günde silinir
  await sql`delete from catalog_items ci where ci.origin = 'search' and ci.seen_at < now() - interval '90 days'
    and not exists (select 1 from symbol_sources ss where ss.provider_id = ci.provider_id and ss.provider_symbol = ci.provider_symbol)`.catch(() => {});
  await drop('usage_minutely', 400);
  await drop('metrics_minutely', 180);
  await sql`delete from audit_logs where ts < now() - make_interval(days => ${l.auditRetentionDays})`;
  await sql`delete from news_items where published_at < now() - interval '365 days'`;
  await sql`delete from notify_deliveries where ts < now() - interval '180 days'`;
  await sql`delete from incidents where resolved_at < now() - interval '180 days'`;
  await sql`delete from sessions where expires_at < now() - interval '7 days' or revoked_at < now() - interval '7 days'`;
  await sql`delete from password_resets where expires_at < now() - interval '7 days'`;
  await sql`delete from backfill_jobs where finished_at < now() - interval '30 days'`;
  logEvent({ level: 'info', category: 'system', message: 'Günlük bakım tamamlandı (saklama süreleri uygulandı)' });
}

async function archiveLogs(retentionDays: number) {
  const sql = db();
  const rows = await sql<{ day: string }[]>`select distinct to_char(date_trunc('day', ts), 'YYYY-MM-DD') as day from event_logs where ts < now() - make_interval(days => ${retentionDays}) order by 1 limit 30`;
  for (const { day } of rows) {
    const items = await sql`select ts, level, category, message, provider_id, symbol_id, project_id, count, details from event_logs where ts >= ${day}::date and ts < ${day}::date + 1`;
    const body = gzipSync(Buffer.from(items.map((i) => JSON.stringify(i)).join('\n')));
    await putPrivate(`logs/events-${day}.ndjson.gz`, body, 'application/gzip');
  }
}

/**
 * Hiçbir yerde kullanılmayan yüklemeleri (değiştirilen/silinen logolar) siler. Yüklenip henüz kaydedilmemiş
 * formlar için 24 saat beklenir. Yerel disk ve R2 için aynı çalışır; dosya kayıtları "files" tablosundadır.
 */
export async function sweepOrphanFiles(): Promise<{ files: number; bytes: number }> {
  const sql = db();
  const rows = await sql<{ id: string; key: string; url: string; driver: 'local' | 'r2'; size: number }[]>`
    select f.id, f.key, f.url, f.driver, f.size from files f
    where f.created_at < now() - interval '24 hours'
      and not exists (select 1 from users u where u.avatar_url = f.url)
      and not exists (select 1 from providers p where p.logo_light = f.url or p.logo_dark = f.url)
      and not exists (select 1 from symbols s where s.logo_light = f.url or s.logo_dark = f.url)
      and not exists (select 1 from projects pr where pr.logo_light = f.url or pr.logo_dark = f.url)
      and not exists (select 1 from news_sources n where n.logo_light = f.url or n.logo_dark = f.url)
      and not exists (select 1 from settings st where st.key = 'general' and (st.value->>'logoLight' = f.url or st.value->>'logoDark' = f.url))
    order by f.created_at limit 1000`;
  let files = 0;
  let bytes = 0;
  for (const r of rows) {
    try {
      await deletePublic(r.key, r.driver);
      await sql`delete from files where id = ${r.id}`;
      files++;
      bytes += r.size;
    } catch (e) {
      logger.warn({ err: (e as Error).message, key: r.key }, 'Kullanılmayan dosya silinemedi');
    }
  }
  if (files) logEvent({ level: 'info', category: 'storage', message: `${files} kullanılmayan dosya silindi (${(bytes / 1024 / 1024).toFixed(1)} MB)` });
  return { files, bytes };
}

/** Yarıda kalmış yedek gibi geçici dosyalar (1 günden eski) silinir. */
async function sweepTemp() {
  const dir = join(config().DATA_DIR, 'tmp');
  const names = await readdir(dir).catch(() => [] as string[]);
  for (const n of names) {
    const p = join(dir, n);
    const st = await stat(p).catch(() => null);
    if (st && Date.now() - st.mtimeMs > 86400_000) await rm(p, { force: true, recursive: true }).catch(() => {});
  }
}

export async function runBackup() {
  const s = await getSettings('backup');
  const sql = db();
  const tmpDir = join(config().DATA_DIR, 'tmp');
  await mkdir(tmpDir, { recursive: true });
  const stamp = new Date().toISOString().replace(/[:T]/g, '-').slice(0, 16);
  const file = join(tmpDir, `marketcore-${stamp}.dump`);
  const [rec] = await sql<{ id: string }[]>`insert into backups (status) values ('running') returning id`;
  try {
    await new Promise<void>((resolve, reject) => {
      // Şifre komut satırında görünmesin diye ortam değişkeniyle verilir
      const { url, password } = dbUrlForTools();
      const p = spawn('pg_dump', ['--format=custom', '--compress=6', '--no-owner', '--exclude-table-data=ticks', `--dbname=${url}`], {
        stdio: ['ignore', 'pipe', 'pipe'],
        env: { ...process.env, ...(password ? { PGPASSWORD: password } : {}) },
      });
      const out = createWriteStream(file);
      let err = '';
      p.stdout.pipe(out);
      p.stderr.on('data', (d) => { err += d.toString(); });
      p.on('error', reject);
      p.on('close', (code) => (code === 0 ? out.on('close', () => resolve()) : reject(new Error(`pg_dump çıkış kodu ${code}: ${err.slice(-400)}`))));
    });
    const st = await stat(file);
    let key = `backups/marketcore-${stamp}.dump`;
    let driver: 'local' | 'r2' = 'local';
    if (st.size < 512 * 1024 * 1024) {
      const obj = await putPrivate(key, await readFile(file), 'application/octet-stream');
      driver = obj.driver;
      key = obj.key;
    } else {
      const dest = join(config().DATA_DIR, 'private', key);
      await mkdir(join(config().DATA_DIR, 'private', 'backups'), { recursive: true });
      await new Promise<void>((res, rej) => createReadStream(file).pipe(createWriteStream(dest)).on('finish', () => res()).on('error', rej));
      logEvent({ level: 'warn', category: 'storage', message: `Yedek ${Math.round(st.size / 1024 / 1024)} MB; 512 MB üstü yedekler yerel diskte tutulur` });
    }
    await sql`update backups set status = 'done', key = ${key}, driver = ${driver}, size = ${st.size}, finished_at = now() where id = ${rec.id}`;
    logEvent({ level: 'info', category: 'storage', message: `Veritabanı yedeği alındı (${(st.size / 1024 / 1024).toFixed(1)} MB, ${driver === 'r2' ? 'R2' : 'yerel disk'})` });
    const old = await sql<{ id: string; key: string; driver: 'local' | 'r2' }[]>`select id, key, driver from backups where status = 'done' and started_at < now() - make_interval(days => ${s.keepDays})`;
    for (const o of old) { await deletePrivate(o.key, o.driver).catch(() => {}); await sql`delete from backups where id = ${o.id}`; }
  } catch (e) {
    await sql`update backups set status = 'failed', error = ${(e as Error).message}, finished_at = now() where id = ${rec.id}`;
    logEvent({ level: 'error', category: 'storage', message: `Yedekleme başarısız: ${(e as Error).message}` });
    await publishAlert({ type: 'backup_failed', key: 'backup', title: 'Veritabanı yedeği alınamadı', text: (e as Error).message });
    throw e;
  } finally {
    await rm(file, { force: true });
  }
}

export async function refreshCloudflareRanges() {
  try {
    const [v4, v6] = await Promise.all([
      httpFetch('https://www.cloudflare.com/ips-v4', { timeoutMs: 15_000 }),
      httpFetch('https://www.cloudflare.com/ips-v6', { timeoutMs: 15_000 }),
    ]);
    if (!v4.ok || !v6.ok) return;
    const list = [...v4.text().split(/\s+/), ...v6.text().split(/\s+/)].filter((x) => /\//.test(x));
    if (list.length > 10) await redis().set(K.cfRanges, JSON.stringify(list), 'EX', 7 * 86400);
  } catch (e) {
    logger.warn({ err: (e as Error).message }, 'Cloudflare IP listesi güncellenemedi');
  }
}

/** Süresi dolan engelleri kaldırır; sunucu seviyesindekileri IP API'den de kaldırır (yalnızca bizimkileri). */
export async function expireBlocks() {
  const sql = db();
  const expired = await sql<{ id: string; ip: string; level: string; remote_status: string | null; remote_duration: string | null }[]>`
    update ip_blocks set lifted_at = now(), lift_reason = 'süre doldu' where lifted_at is null and expires_at is not null and expires_at <= now()
    returning id, ip, level, remote_status, remote_duration`;
  for (const b of expired) {
    await redis().srem(K.blockSet, b.ip);
    await redis().del(K.ipBlock(b.ip));
    if (b.level === 'server' && b.remote_status === 'synced') {
      const [other] = await sql`select 1 from ip_blocks where ip = ${b.ip} and lifted_at is null and level = 'server' limit 1`;
      if (other) continue;
      if (b.remote_duration === '30m') { await sql`update ip_blocks set remote_status = 'removed' where id = ${b.id}`; continue; }
      await sql`update ip_blocks set remote_status = 'removing' where id = ${b.id}`;
      await enqueue('ipapi', 'unblock', { blockId: b.id }, { attempts: 6, backoff: { type: 'custom' } });
    }
  }
  if (expired.length) await redis().publish(K.security, JSON.stringify({ t: 'sync' }));
}

/** Basit zamanlayıcı: her dakika kontrol eder, günlük işleri İstanbul saatine göre çalıştırır. */
export function startScheduler(isLeader: () => boolean) {
  let lastRetention = '';
  let lastBackup = '';
  let lastCf = 0;
  const tick = async () => {
    if (!isLeader()) return;
    const now = Date.now();
    const p = zonedParts(now, 'Europe/Istanbul');
    const day = `${p.year}-${p.month}-${p.day}`;
    try { await expireBlocks(); } catch (e) { logger.warn({ err: (e as Error).message }, 'Engel süresi kontrolü hatası'); }
    pollDeliveryStatuses().catch((e) => logger.warn({ err: (e as Error).message }, 'Teslim durumu sorgusu hatası'));
    if (now - lastCf > 86400_000) { lastCf = now; void refreshCloudflareRanges(); }
    if (p.hour === 3 && p.minute >= 30 && lastRetention !== day) {
      lastRetention = day;
      runRetention().catch((e) => logEvent({ level: 'error', category: 'system', message: `Bakım hatası: ${(e as Error).message}` }));
    }
    const b = await getSettings('backup');
    if (b.enabled && p.hour === b.hour && lastBackup !== day) {
      lastBackup = day;
      runBackup().catch(() => {});
    }
  };
  const t = setInterval(() => void tick(), 60_000);
  setTimeout(() => void tick(), 10_000);
  return () => clearInterval(t);
}
