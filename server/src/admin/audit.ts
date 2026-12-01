import type { FastifyRequest } from 'fastify';
import { db } from '../core/db';
import { clientIp } from './http';

const SECRET_KEYS = /pass|secret|token|key|credential|hash|totp|recovery/i;

function scrub(v: any): any {
  if (v == null || typeof v !== 'object') return v;
  if (Array.isArray(v)) return v.map(scrub);
  const out: any = {};
  for (const [k, val] of Object.entries(v)) out[k] = SECRET_KEYS.test(k) && val ? '[gizli]' : scrub(val);
  return out;
}

/** Önceki ve sonraki halden yalnızca değişen alanları çıkarır. */
export function diff(before: Record<string, any> | null, after: Record<string, any> | null): Record<string, { from: any; to: any }> {
  const out: Record<string, { from: any; to: any }> = {};
  const keys = new Set([...Object.keys(before ?? {}), ...Object.keys(after ?? {})]);
  for (const k of keys) {
    if (['updated_at', 'created_at'].includes(k)) continue;
    const a = before?.[k];
    const b = after?.[k];
    if (JSON.stringify(a) !== JSON.stringify(b)) out[k] = SECRET_KEYS.test(k) ? { from: a ? '[gizli]' : null, to: b ? '[gizli]' : null } : { from: scrub(a), to: scrub(b) };
  }
  return out;
}

export async function audit(req: FastifyRequest | null, action: string, target: { type?: string; id?: string | number | null; name?: string | null } = {}, changes?: unknown, meta?: Record<string, unknown>) {
  try {
    const u = req?.auth?.user;
    const ip = req ? await clientIp(req) : null;
    await db()`insert into audit_logs (user_id, user_email, action, target_type, target_id, target_name, ip, user_agent, changes, meta)
      values (${u?.id ?? null}, ${u?.email ?? null}, ${action}, ${target.type ?? null}, ${target.id != null ? String(target.id) : null}, ${target.name ?? null},
        ${ip}, ${req ? String(req.headers['user-agent'] ?? '').slice(0, 300) : null}, ${changes ? db().json(scrub(changes)) : null}, ${meta ? db().json(scrub(meta) as any) : null})`;
  } catch {
    /* denetim kaydı yazılamazsa işlem durmaz; sistem logunda görünür */
  }
}
