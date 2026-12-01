import { mkdir, writeFile, unlink, readFile, readdir, stat } from 'node:fs/promises';
import { dirname, join, normalize } from 'node:path';
import { AwsClient } from 'aws4fetch';
import { config } from './config';
import { getSettings } from './settings';
import { httpFetch } from './net';

/**
 * Depolama: Cloudflare R2 (S3 uyumlu) ya da yerel disk. Panelden seçilir.
 * - Herkese açık dosyalar (logolar): R2 public bucket / özel alan adı ya da /files yolu.
 * - Gizli dosyalar (yedekler, log arşivleri): R2 private bucket ya da yerel disk. Asla public bucket'a yazılmaz.
 */
export interface StoredObject { key: string; url: string; driver: 'local' | 'r2' }

function localRoot() { return join(config().DATA_DIR, 'files'); }
function privateRoot() { return join(config().DATA_DIR, 'private'); }

function safeKey(key: string) {
  const k = normalize(key).replace(/^(\.\.(\/|\\|$))+/, '').replace(/^\/+/, '');
  if (k.includes('..') || !/^[a-zA-Z0-9/_.\-]+$/.test(k)) throw new Error('Geçersiz dosya anahtarı');
  return k;
}

async function r2Client() {
  const s = await getSettings('storage');
  const r = s.r2;
  if (!r.accountId || !r.accessKeyId || !r.secretAccessKey) throw new Error('R2 bilgileri eksik (Ayarlar → Depolama)');
  const client = new AwsClient({ accessKeyId: r.accessKeyId, secretAccessKey: r.secretAccessKey, service: 's3', region: 'auto' });
  const endpoint = `https://${r.accountId}.r2.cloudflarestorage.com`;
  return { client, endpoint, r };
}

async function r2Put(bucket: string, key: string, body: Buffer, contentType: string, cacheControl?: string) {
  const { client, endpoint } = await r2Client();
  const res = await client.fetch(`${endpoint}/${bucket}/${encodeURI(key)}`, {
    method: 'PUT',
    body,
    headers: { 'content-type': contentType, ...(cacheControl ? { 'cache-control': cacheControl } : {}) },
  });
  if (!res.ok) throw new Error(`R2 yükleme hatası: HTTP ${res.status} ${(await res.text()).slice(0, 200)}`);
}

async function r2Delete(bucket: string, key: string) {
  const { client, endpoint } = await r2Client();
  const res = await client.fetch(`${endpoint}/${bucket}/${encodeURI(key)}`, { method: 'DELETE' });
  if (!res.ok && res.status !== 404) throw new Error(`R2 silme hatası: HTTP ${res.status}`);
}

export async function putPublic(key: string, body: Buffer, contentType: string): Promise<StoredObject> {
  key = safeKey(key);
  const s = await getSettings('storage');
  if (s.driver === 'r2') {
    if (!s.r2.bucket) throw new Error('R2 bucket adı eksik');
    await r2Put(s.r2.bucket, key, body, contentType, 'public, max-age=31536000, immutable');
    const base = s.r2.publicUrl.replace(/\/+$/, '');
    if (!base) throw new Error('R2 genel adresi (public URL) eksik');
    return { key, url: `${base}/${key}`, driver: 'r2' };
  }
  const path = join(localRoot(), key);
  await mkdir(dirname(path), { recursive: true });
  await writeFile(path, body);
  return { key, url: `/files/${key}`, driver: 'local' };
}

export async function deletePublic(key: string, driver: 'local' | 'r2') {
  key = safeKey(key);
  if (driver === 'r2') {
    const s = await getSettings('storage');
    await r2Delete(s.r2.bucket, key);
  } else {
    await unlink(join(localRoot(), key)).catch(() => {});
  }
}

/** Gizli dosya yazar. R2 seçiliyse ve private bucket tanımlıysa oraya, değilse yerel diske. */
export async function putPrivate(key: string, body: Buffer, contentType = 'application/octet-stream'): Promise<StoredObject> {
  key = safeKey(key);
  const s = await getSettings('storage');
  if (s.driver === 'r2' && s.r2.privateBucket) {
    await r2Put(s.r2.privateBucket, key, body, contentType);
    return { key, url: `r2://${s.r2.privateBucket}/${key}`, driver: 'r2' };
  }
  const path = join(privateRoot(), key);
  await mkdir(dirname(path), { recursive: true });
  await writeFile(path, body);
  return { key, url: `local://${key}`, driver: 'local' };
}

export async function readPrivate(key: string, driver: 'local' | 'r2'): Promise<Buffer> {
  key = safeKey(key);
  if (driver === 'r2') {
    const { client, endpoint, r } = await r2Client();
    const res = await client.fetch(`${endpoint}/${r.privateBucket}/${encodeURI(key)}`);
    if (!res.ok) throw new Error(`R2 okuma hatası: HTTP ${res.status}`);
    return Buffer.from(await res.arrayBuffer());
  }
  return readFile(join(privateRoot(), key));
}

export async function deletePrivate(key: string, driver: 'local' | 'r2') {
  key = safeKey(key);
  if (driver === 'r2') {
    const s = await getSettings('storage');
    await r2Delete(s.r2.privateBucket, key);
  } else await unlink(join(privateRoot(), key)).catch(() => {});
}

/** Panelden "Bağlantıyı test et": küçük bir dosya yazar, genel adresten okur ve siler. */
export async function testStorage(): Promise<{ ok: boolean; message: string; details?: Record<string, unknown> }> {
  const s = await getSettings('storage');
  const key = `_test/${Date.now()}.txt`;
  const body = Buffer.from('marketcore-storage-test');
  try {
    const obj = await putPublic(key, body, 'text/plain');
    let readable = 'atlandı';
    if (obj.driver === 'r2') {
      try {
        const res = await httpFetch(obj.url, { timeoutMs: 10_000, guard: true });
        readable = res.ok ? 'okunabiliyor' : `HTTP ${res.status}`;
      } catch (e) { readable = (e as Error).message; }
    }
    await deletePublic(key, obj.driver);
    let priv = 'yerel disk';
    if (s.driver === 'r2') {
      if (s.r2.privateBucket) {
        const p = await putPrivate(`_test/${Date.now()}.txt`, body, 'text/plain');
        await deletePrivate(p.key, p.driver);
        priv = `R2: ${s.r2.privateBucket}`;
      } else priv = 'tanımlı değil (yedekler yerel diske yazılır)';
    }
    return { ok: true, message: 'Depolama çalışıyor', details: { driver: obj.driver, publicRead: readable, privateTarget: priv } };
  } catch (e) {
    return { ok: false, message: (e as Error).message };
  }
}

export async function localUsage(): Promise<{ files: number; bytes: number }> {
  let files = 0, bytes = 0;
  async function walk(dir: string) {
    let entries: string[] = [];
    try { entries = await readdir(dir); } catch { return; }
    for (const e of entries) {
      const p = join(dir, e);
      const st = await stat(p).catch(() => null);
      if (!st) continue;
      if (st.isDirectory()) await walk(p);
      else { files++; bytes += st.size; }
    }
  }
  await walk(localRoot());
  await walk(privateRoot());
  return { files, bytes };
}

export function localFilePath(key: string) { return join(localRoot(), safeKey(key)); }
