import { LRUCache } from 'lru-cache';
import { db } from './db';
import { K, redis } from './redis';

/** Redis'te tutulan fiyat kaydı (motorun yazdığı biçim) */
export interface StoredQuote {
  s: string; p: number; b: number | null; a: number | null; t: number;
  o: number | null; h: number | null; l: number | null; v: number | null;
  pc: number | null; ch: number | null; chp: number | null; src: string | null;
  /** 'history': kayıtlı mumlardan türetildi; 'last': veritabanındaki son bilinen fiyat */
  from?: 'history' | 'last';
}

const fallbackCache = new LRUCache<number, { q: StoredQuote | null }>({ max: 50_000, ttl: 30_000 });

export function forgetFallback(symbolId: number) { fallbackCache.delete(symbolId); }

function parse(v: string | null): StoredQuote | null {
  if (!v) return null;
  try { const q = JSON.parse(v); return q && q.p > 0 ? q : null; } catch { return null; }
}

/**
 * Pariteler için son fiyatlar: önce Redis (canlı), yoksa veritabanındaki son bilinen fiyat,
 * o da yoksa kayıtlı mumlardan (son günlük/dakikalık kapanış). Piyasa kapalıyken de veri döner.
 */
export async function getQuotes(list: { id: number; code: string }[]): Promise<(StoredQuote | null)[]> {
  if (!list.length) return [];
  const vals = await redis().mget(...list.map((s) => K.quote(s.code))).catch(() => list.map(() => null));
  const out = vals.map(parse);
  const missing = list.filter((_, i) => !out[i]);
  if (missing.length) {
    const fb = await fallbackQuotes(missing).catch(() => new Map<number, StoredQuote | null>());
    list.forEach((s, i) => { if (!out[i]) out[i] = fb.get(s.id) ?? null; });
  }
  return out;
}

export async function getQuote(s: { id: number; code: string }) {
  return (await getQuotes([s]))[0];
}

/** Redis'te olmayan pariteler için veritabanından son fiyat (30 sn önbellekli, olmayanlar da önbelleğe alınır). */
export async function fallbackQuotes(list: { id: number; code: string }[], fresh = false): Promise<Map<number, StoredQuote | null>> {
  const res = new Map<number, StoredQuote | null>();
  const need: { id: number; code: string }[] = [];
  for (const s of list) {
    const c = fresh ? undefined : fallbackCache.get(s.id);
    if (c) res.set(s.id, c.q);
    else need.push(s);
  }
  if (!need.length) return res;
  const sql = db();
  for (let i = 0; i < need.length; i += 500) {
    const part = need.slice(i, i + 500);
    const ids = part.map((s) => s.id);
    const rows = await sql<{ symbol_id: number; data: StoredQuote }[]>`select symbol_id, data from last_quotes where symbol_id = any(${ids}::int[])`;
    const got = new Map(rows.map((r) => [r.symbol_id, r.data]));
    const still = part.filter((s) => !got.get(s.id)?.p);
    const hist = still.length ? await fromHistory(still) : new Map<number, StoredQuote>();
    for (const s of part) {
      const q = got.get(s.id)?.p ? { ...got.get(s.id)!, s: s.code, from: 'last' as const } : hist.get(s.id) ?? null;
      fallbackCache.set(s.id, { q });
      res.set(s.id, q);
    }
  }
  return res;
}

/** Son günlük mum ve son dakikalık/saatlik mumdan fiyat kaydı üretir. */
async function fromHistory(list: { id: number; code: string }[]): Promise<Map<number, StoredQuote>> {
  const sql = db();
  const ids = list.map((s) => s.id);
  const rows = await sql<any[]>`
    select s.id,
      d.ts as d_ts, d.o as d_o, d.h as d_h, d.l as d_l, d.c as d_c, d.v as d_v, d.pc as d_pc,
      coalesce(m.ts, hh.ts) as m_ts, coalesce(m.c, hh.c) as m_c, case when m.ts is not null then 60000 else 3600000 end as m_step
    from unnest(${ids}::int[]) as s(id)
    left join lateral (
      select ts, o, h, l, c, v, pc from (
        select ts, o, h, l, c, v, lag(c) over (order by ts) as pc from (select ts, o, h, l, c, v from candles_1d where symbol_id = s.id order by ts desc limit 2) x
      ) y order by ts desc limit 1
    ) d on true
    left join lateral (select ts, c from candles_1m where symbol_id = s.id order by ts desc limit 1) m on true
    left join lateral (select ts, c from candles_1h where symbol_id = s.id and m.ts is null order by ts desc limit 1) hh on true`;
  const now = Date.now();
  const out = new Map<number, StoredQuote>();
  const code = new Map(list.map((s) => [s.id, s.code]));
  for (const r of rows) {
    const dTs = r.d_ts ? new Date(r.d_ts).getTime() : null;
    const mTs = r.m_ts ? new Date(r.m_ts).getTime() : null;
    let p: number | null = null, t = 0, pc: number | null = null, o: number | null = null, h: number | null = null, l: number | null = null, v: number | null = null;
    if (mTs != null && (dTs == null || mTs >= dTs) && r.m_c > 0) {
      p = Number(r.m_c);
      t = Math.min(now, mTs + Number(r.m_step));
      if (dTs != null && mTs < dTs + 86_400_000) { pc = r.d_pc != null ? Number(r.d_pc) : null; o = Number(r.d_o); h = Number(r.d_h); l = Number(r.d_l); v = Number(r.d_v); }
      else if (dTs != null) pc = Number(r.d_c);
    } else if (dTs != null && r.d_c > 0) {
      p = Number(r.d_c);
      t = Math.min(now, dTs + 86_400_000 - 1000);
      pc = r.d_pc != null ? Number(r.d_pc) : null;
      o = Number(r.d_o); h = Number(r.d_h); l = Number(r.d_l); v = Number(r.d_v);
    }
    if (!(p != null && p > 0)) continue;
    out.set(r.id, {
      s: code.get(r.id)!, p, b: null, a: null, t, o, h: h != null ? Math.max(h, p) : null, l: l != null ? Math.min(l, p) : null, v,
      pc, ch: pc ? p - pc : null, chp: pc ? ((p - pc) / pc) * 100 : null, src: 'history', from: 'history',
    });
  }
  return out;
}

/** Son fiyatları kalıcı tabloya yazar (motor 30 sn'de bir çağırır). */
export async function persistQuotes(items: { id: number; json: string; t: number }[]) {
  if (!items.length) return;
  const sql = db();
  for (let i = 0; i < items.length; i += 1000) {
    const part = items.slice(i, i + 1000);
    await sql`insert into last_quotes (symbol_id, data, ts)
      select id, data::jsonb, to_timestamp(t / 1000.0) from unnest(${part.map((x) => x.id)}::int[], ${part.map((x) => x.json)}::text[], ${part.map((x) => x.t)}::float8[]) as u(id, data, t)
      where exists (select 1 from symbols where symbols.id = u.id)
      on conflict (symbol_id) do update set data = excluded.data, ts = excluded.ts, updated_at = now()`;
  }
}
