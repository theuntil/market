import { db } from '../core/db';
import { decryptJson } from '../core/crypto';
import { cleanText, fetchNews, httpUrl, SymbolMatcher, type NewsItem } from '../core/news';
import { logEvent } from '../core/events';
import { logger } from '../core/logger';
import { autoKeywords } from '../core/keywords';
import { K, redis } from '../core/redis';

interface SourceRow { id: number; kind: string; name: string; enabled: boolean; config: any; credentials_enc: string | null; poll_seconds: number; last_run_at: Date | null; language: string }

let matcher: { m: SymbolMatcher; at: number; codes: Map<string, number>; byId: Map<number, string> } | null = null;

async function getMatcher(fresh = false) {
  if (!fresh && matcher && Date.now() - matcher.at < 5 * 60_000) return matcher;
  const raw = await db()<any[]>`select id, code, name, short_name, asset_class, base_asset, quote_asset, keywords, news_auto from symbols where is_active`;
  const rows = raw.map((r) => ({ id: r.id as number, code: r.code as string, keywords: [...new Set([...(r.keywords ?? []), ...autoKeywords(r)])] }));
  const srcs = await db()<{ symbol_id: number; provider_symbol: string }[]>`select symbol_id, provider_symbol from symbol_sources`;
  const codes = new Map<string, number>();
  for (const r of rows) codes.set(r.code.toUpperCase(), r.id);
  for (const s of srcs) if (!codes.has(s.provider_symbol.toUpperCase())) codes.set(s.provider_symbol.toUpperCase(), s.symbol_id);
  matcher = { m: new SymbolMatcher(rows), at: Date.now(), codes, byId: new Map(rows.map((r) => [r.id, r.code])) };
  return matcher;
}

export function invalidateNewsMatcher() { matcher = null; }

/** Haber-parite eşleşmesi: başlıkta geçen ya da kaynağın etiketlediği pariteler birincildir; yalnızca özette geçenler ikincil. */
export function linkNews(m: SymbolMatcher, codes: Map<string, number>, title: string, summary: string | null | undefined, tickers: string[]) {
  const primary = new Set<number>(m.match(title));
  for (const t of tickers) {
    const id = codes.get(t.toUpperCase()) ?? codes.get(t.toUpperCase().replace(/^[A-Z_]+:/, ''));
    if (id) primary.add(id);
  }
  const all = new Set<number>([...primary, ...m.match(summary ?? '')]);
  return { all: [...all], primary: [...primary] };
}

const sameSet = (a: number[], b: number[]) => a.length === b.length && a.every((x) => b.includes(x));

/** Son N günün haberlerini güncel anahtar kelimelerle yeniden eşler (yalnızca değişenler yazılır). */
export async function retagNews(days = 30): Promise<number> {
  const { m, codes } = await getMatcher(true);
  const sql = db();
  let lastId: number | null = null;
  let changed = 0;
  for (let guard = 0; guard < 500; guard++) {
    const rows: any[] = await sql`select id, title, summary, tickers, symbols, primary_symbols from news_items
      where published_at > now() - make_interval(days => ${days}) ${lastId != null ? sql`and id < ${lastId}` : sql``} order by id desc limit 1000`;
    if (!rows.length) break;
    lastId = Number(rows[rows.length - 1].id);
    const upd: { id: number; s: number[]; p: number[] }[] = [];
    for (const r of rows) {
      const l = linkNews(m, codes, r.title, r.summary, r.tickers ?? []);
      if (!sameSet(l.all, r.symbols ?? []) || !sameSet(l.primary, r.primary_symbols ?? [])) upd.push({ id: Number(r.id), s: l.all, p: l.primary });
    }
    if (upd.length) {
      await sql`update news_items n set symbols = array(select jsonb_array_elements_text(x.s)::int), primary_symbols = array(select jsonb_array_elements_text(x.p)::int)
        from jsonb_to_recordset(${sql.json(upd as any)}) as x(id bigint, s jsonb, p jsonb) where n.id = x.id`;
      changed += upd.length;
    }
    if (rows.length < 1000) break;
  }
  return changed;
}

/** Haberleri kaydeder ve paritelerle eşler. */
export async function storeNews(sourceId: number, items: NewsItem[], language: string, sourceName = '') {
  if (!items.length) return 0;
  const { m, codes, byId: codeOf } = await getMatcher();
  const rows = items.map((i) => ({ ...i, title: cleanText(String(i.title ?? '')), summary: i.summary ? cleanText(String(i.summary)) : undefined }))
    .filter((i) => i.title && Number.isFinite(i.publishedAt)).map((i) => {
    const linked = linkNews(m, codes, i.title, i.summary, i.tickers);
    return {
      source_id: sourceId, external_id: String(i.externalId).slice(0, 300), url: httpUrl(i.url), title: i.title.slice(0, 500),
      summary: i.summary?.slice(0, 2000) || null, image_url: httpUrl(i.image), author: i.author ? cleanText(String(i.author)).slice(0, 200) : null,
      published_at: new Date(Math.min(i.publishedAt, Date.now() + 60_000)), language: i.language ?? language, symbols: linked.all, primary_symbols: linked.primary,
      tickers: i.tickers.slice(0, 20), categories: (i.categories ?? []).slice(0, 10),
    };
  });
  let inserted = 0;
  for (let k = 0; k < rows.length; k += 500) {
    const r: any[] & { count: number } = await db()`insert into news_items ${db()(rows.slice(k, k + 500), 'source_id', 'external_id', 'url', 'title', 'summary', 'image_url', 'author', 'published_at', 'language', 'symbols', 'primary_symbols', 'tickers', 'categories')}
      on conflict (source_id, external_id) do nothing returning id, title, url, image_url, published_at, symbols, primary_symbols`;
    inserted += r.count;
    // Canlı yayın: grafiklerdeki haber işaretleri anında güncellensin (yalnızca son 6 saatin haberleri)
    const pub = redis();
    for (const row of r) {
      if (!row.primary_symbols?.length || Date.now() - new Date(row.published_at).getTime() > 6 * 3_600_000) continue;
      const payload = {
        id: Number(row.id), title: row.title, url: row.url, image: row.image_url, source: sourceName, publishedAt: new Date(row.published_at).getTime(),
        symbols: (row.primary_symbols as number[]).map((x) => codeOf.get(x)).filter(Boolean),
      };
      pub.publish(K.newsChannel, JSON.stringify(payload)).catch(() => {});
    }
  }
  return inserted;
}

export async function runNewsSource(id: number) {
  const sql = db();
  const [src] = await sql<SourceRow[]>`select * from news_sources where id = ${id}`;
  if (!src || src.kind === 'push') return { inserted: 0 };
  await sql`update news_sources set last_run_at = now() where id = ${id}`;
  try {
    let yahooSymbols: string[] | undefined;
    if (src.kind === 'yahoo') {
      const rows = await sql<{ provider_symbol: string }[]>`select ss.provider_symbol from symbol_sources ss join providers p on p.id = ss.provider_id join symbols s on s.id = ss.symbol_id where p.kind = 'yahoo' and s.is_active order by s.sort, s.id limit 40`;
      yahooSymbols = rows.map((r) => r.provider_symbol);
    }
    const items = await fetchNews(src.kind, { config: src.config ?? {}, credentials: decryptJson(src.credentials_enc, {}), yahooSymbols });
    const inserted = await storeNews(id, items, src.language, src.name);
    await sql`update news_sources set last_ok_at = now(), last_error = null where id = ${id}`;
    return { inserted, fetched: items.length };
  } catch (e) {
    const msg = (e as Error).message;
    await sql`update news_sources set last_error = ${msg.slice(0, 500)} where id = ${id}`;
    logEvent({ level: 'warn', category: 'news', message: `${src.name}: ${msg}` });
    return { inserted: 0, error: msg };
  }
}

export function startNewsScheduler(isLeader: () => boolean) {
  const running = new Set<number>();
  const tick = async () => {
    if (!isLeader()) return;
    try {
      const due = await db()<{ id: number }[]>`select id from news_sources where enabled and kind <> 'push' and poll_seconds > 0
        and (last_run_at is null or last_run_at < now() - make_interval(secs => poll_seconds)) order by last_run_at nulls first limit 5`;
      for (const d of due) {
        if (running.has(d.id)) continue;
        running.add(d.id);
        void runNewsSource(d.id).finally(() => running.delete(d.id));
      }
    } catch (e) { logger.warn({ err: (e as Error).message }, 'Haber zamanlayıcı hatası'); }
  };
  const t = setInterval(() => void tick(), 30_000);
  setTimeout(() => void tick(), 20_000);
  return () => clearInterval(t);
}
