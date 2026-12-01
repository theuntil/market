import { db } from './db';
import { K, redis } from './redis';
import { enqueue } from './queues';
import { getSettings } from './settings';
import { normalizeIp } from './ip';
import { assertBlockable, pickDuration } from './ipapi';
import { publishAlert } from './alerts';
import { logEvent } from './events';

const bad = (m: string) => Object.assign(new Error(m), { statusCode: 400 });

/** Engeli kaydeder ve (sunucu seviyesindeyse) IP API kuyruğuna ekler. Gateway de bu fonksiyonu kullanır. */
export async function createBlock(o: { ip: string; level: 'app' | 'server'; minutes: number | null; reason: string; source: 'auto' | 'manual'; userId?: string | null; score?: number; details?: any }) {
  const sql = db();
  const ip = normalizeIp(o.ip);
  if (!ip) throw bad('Geçersiz IP adresi');
  const expires = o.minutes ? new Date(Date.now() + o.minutes * 60_000) : null;
  let remoteDuration: string | null = null;
  if (o.level === 'server') {
    await assertBlockable(ip);
    remoteDuration = pickDuration(o.minutes ? o.minutes * 60 : null);
  }
  const [b] = await sql<any[]>`insert into ip_blocks (ip, reason, source, level, score, details, expires_at, remote_status, remote_duration, created_by)
    values (${ip}, ${o.reason.slice(0, 300)}, ${o.source}, ${o.level}, ${o.score ?? null}, ${o.details ? sql.json(o.details) : null}, ${expires},
      ${o.level === 'server' ? 'pending' : null}, ${remoteDuration}, ${o.userId ?? null}) returning id`;
  const r = redis();
  await r.sadd(K.blockSet, ip);
  const val = JSON.stringify({ id: b.id, reason: o.reason, until: expires?.getTime() ?? null });
  if (expires) await r.set(K.ipBlock(ip), val, 'PX', Math.max(1000, +expires - Date.now()));
  else await r.set(K.ipBlock(ip), val);
  await r.publish(K.security, JSON.stringify({ t: 'block', ip }));
  if (o.level === 'server') {
    const ipApi = await getSettings('ipApi');
    if (ipApi.enabled) await enqueue('ipapi', 'block', { blockId: b.id }, { attempts: 6, backoff: { type: 'custom' } });
    else await sql`update ip_blocks set remote_status = 'skipped', remote_error = 'IP API kapalı' where id = ${b.id}`;
  }
  logEvent({ level: 'warn', category: 'security', message: `${ip} engellendi (${o.level === 'server' ? 'sunucu + Cloudflare' : 'uygulama'}): ${o.reason}`, details: { source: o.source, minutes: o.minutes } });
  await publishAlert({ type: 'ip_blocked', key: ip, title: `${ip} engellendi`, text: `Sebep: ${o.reason}\nSeviye: ${o.level === 'server' ? 'Sunucu + Cloudflare' : 'Uygulama'}\nSüre: ${o.minutes ? `${o.minutes} dakika` : 'kalıcı'}\nKaynak: ${o.source === 'auto' ? 'Akıllı engelleme' : 'Yönetici'}`, match: { level: o.level } });
  return b.id as string;
}

export async function liftBlock(id: string, userId: string | null, reason: string) {
  const sql = db();
  const [b] = await sql<any[]>`update ip_blocks set lifted_at = now(), lifted_by = ${userId}, lift_reason = ${reason} where id = ${id} and lifted_at is null returning *`;
  if (!b) return null;
  const [other] = await sql`select 1 from ip_blocks where ip = ${b.ip} and lifted_at is null limit 1`;
  if (!other) {
    await redis().srem(K.blockSet, b.ip);
    await redis().del(K.ipBlock(b.ip));
  }
  await redis().publish(K.security, JSON.stringify({ t: 'unblock', ip: b.ip }));
  if (b.level === 'server' && ['synced', 'pending', 'failed'].includes(b.remote_status)) {
    const [otherServer] = await sql`select 1 from ip_blocks where ip = ${b.ip} and lifted_at is null and level = 'server' limit 1`;
    if (!otherServer) {
      if (b.remote_status === 'synced') {
        await sql`update ip_blocks set remote_status = 'removing' where id = ${id}`;
        await enqueue('ipapi', 'unblock', { blockId: id }, { attempts: 6, backoff: { type: 'custom' } });
      } else await sql`update ip_blocks set remote_status = 'removed' where id = ${id}`;
    }
  }
  return b;
}

/** İzin/yasak listesini Redis'e yansıtır (gateway her istekte buradan okur). */
export async function syncRules() {
  const rows = await db()<{ ip: string; kind: string }[]>`select ip, kind from ip_rules`;
  const r = redis();
  const pipe = r.pipeline();
  pipe.del(K.allowSet);
  pipe.del('mc:deny');
  for (const x of rows) pipe.sadd(x.kind === 'allow' ? K.allowSet : 'mc:deny', x.ip);
  await pipe.exec();
  await r.publish(K.security, JSON.stringify({ t: 'rules' }));
}
