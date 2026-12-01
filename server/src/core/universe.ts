import { db } from './db';
import { decryptJson } from './crypto';
import { getTemplate } from './providers/registry';
import { createAdapter, maskSecrets, withTimeout } from './providers/factory';
import type { CatalogItem } from './providers/types';
import { pairName } from './assets';
import { getSettings } from './settings';
import { logEvent } from './events';
import { publish } from './bus';
import { logger } from './logger';

/**
 * Birleşik katalog: sağlayıcıların sembol listeleri ortak bir koda (USDTRY, BTCUSDT, THYAO…) indirgenir.
 * Parite eklenirken buradan seçilir; kaynaklar kod eşleşmesiyle otomatik bağlanır.
 */
export interface CanonItem {
  provider_symbol: string;
  code: string;
  name: string;
  asset_class: string;
  base: string;
  quote: string;
  exchange: string;
  country: string;
  precision: number | null;
}

const METALS = new Set(['XAU', 'XAG', 'XPT', 'XPD']);
const BIST_EXCHANGES = new Set(['BIST', 'IST', 'XIST', 'ISTANBUL', 'BORSA ISTANBUL']);
const CLASSES = new Set(['crypto', 'forex', 'metal', 'stock', 'bist', 'index', 'commodity', 'etf', 'fund', 'bond', 'futures', 'macro', 'other']);
const CRYPTO_QUOTES = ['FDUSD', 'USDT', 'USDC', 'BUSD', 'TUSD', 'DAI', 'TRY', 'EUR', 'USD', 'GBP', 'BRL', 'BTC', 'ETH', 'BNB'];
const DEFAULT_PRECISION: Record<string, number> = { forex: 4, metal: 2, crypto: 2, bist: 2, stock: 2, index: 2, etf: 2, commodity: 2, futures: 2, fund: 4, bond: 3 };

const up = (v: unknown) => String(v ?? '').trim().toUpperCase();

/** Sağlayıcının tür bilgisinden (crypto, CURRENCY, EQUITY…) sınıf tahmini. */
function classFromType(type: string): string {
  const t = type.toLowerCase();
  if (CLASSES.has(t)) return t;
  if (/crypto|digital|coin/.test(t)) return 'crypto';
  if (/forex|currency|^fx/.test(t)) return 'forex';
  if (/etf/.test(t)) return 'etf';
  if (/index/.test(t)) return 'index';
  if (/fund/.test(t)) return 'fund';
  if (/futures|future/.test(t)) return 'futures';
  if (/commodity/.test(t)) return 'commodity';
  if (/bond/.test(t)) return 'bond';
  if (/stock|equity|share/.test(t)) return 'stock';
  return 'other';
}

/** Sağlayıcının sembolünü ortak koda ve sınıfa çevirir. Parite olmayan öğeler (veri grupları vb.) için null. */
export function canonicalize(item: CatalogItem): CanonItem | null {
  if (!item?.symbol || item.type === 'datagroup') return null;
  const raw = String(item.symbol).trim();
  if (!raw || raw.length > 120) return null;
  let cls = CLASSES.has(String(item.assetClass)) ? String(item.assetClass) : 'other';
  if (cls === 'other' && item.type) cls = classFromType(String(item.type));
  let exchange = up(item.exchange);
  let base = up(item.base);
  let quote = up(item.quote);
  let core = raw.toUpperCase();
  // Borsa önekli semboller: BIST:THYAO, FX_IDC:USDTRY, BINANCE:BTCUSDT
  const colon = core.lastIndexOf(':');
  if (colon > 0) {
    if (!exchange) exchange = core.slice(0, colon);
    core = core.slice(colon + 1);
  }
  // Yahoo biçimleri
  if (core.endsWith('=X')) {
    core = core.slice(0, -2);
    if (cls === 'other' || cls === 'stock') cls = 'forex';
    if (core.length === 3) { base ||= 'USD'; quote ||= core; } else if (core.length === 6) { base ||= core.slice(0, 3); quote ||= core.slice(3); }
  } else if (core.endsWith('.IS')) {
    core = core.slice(0, -3);
    exchange = 'BIST';
  } else if (/^[A-Z0-9]{2,12}-(USD|EUR|TRY|USDT|BTC|ETH|GBP)$/.test(core) && (cls === 'crypto' || cls === 'other')) {
    [base, quote] = core.split('-');
    cls = 'crypto';
  } else if (core.endsWith('=F')) {
    core = core.slice(0, -2);
    if (cls === 'other') cls = 'futures';
  }
  if (core.startsWith('^')) core = core.slice(1);
  // "EUR/USD" biçimi
  if (core.includes('/')) {
    const [b, q] = core.split('/');
    base ||= b;
    quote ||= q;
  }
  // Sınıf düzeltmeleri
  if (BIST_EXCHANGES.has(exchange) && (cls === 'stock' || cls === 'other')) cls = 'bist';
  if ((cls === 'forex' || cls === 'commodity' || cls === 'other') && METALS.has(base || core.slice(0, 3))) cls = 'metal';
  // Baz/karşılık tahmini
  const flat = core.replace(/[/\-_\s.]/g, '');
  if ((!base || !quote) && (cls === 'forex' || cls === 'metal') && /^[A-Z]{6}$/.test(flat)) { base = flat.slice(0, 3); quote = flat.slice(3); }
  if ((!base || !quote) && cls === 'crypto') {
    const q = CRYPTO_QUOTES.find((x) => flat.endsWith(x) && flat.length - x.length >= 2);
    if (q) { base = flat.slice(0, -q.length); quote = q; }
  }
  // Ortak kod
  let code = base && quote && (cls === 'forex' || cls === 'crypto' || cls === 'metal') ? base + quote : core;
  code = code.replace(/[^A-Z0-9._!-]/g, '').replace(/^[^A-Z0-9]+/, '').slice(0, 40);
  if (!code) return null;
  const name = (base && quote && (cls === 'forex' || cls === 'crypto' || cls === 'metal') ? pairName(base, quote) : null)
    ?? String(item.name ?? '').trim().slice(0, 160) ?? code;
  return {
    provider_symbol: raw.slice(0, 120),
    code,
    name: name || code,
    asset_class: cls,
    base: base.slice(0, 20),
    quote: quote.slice(0, 20),
    exchange: exchange.slice(0, 40),
    country: String(item.country ?? '').slice(0, 40),
    precision: Number.isInteger(item.precision) ? Math.max(0, Math.min(12, Number(item.precision))) : DEFAULT_PRECISION[cls] ?? null,
  };
}

async function upsertItems(providerId: number, items: CanonItem[], origin: 'list' | 'search') {
  const sql = db();
  for (let i = 0; i < items.length; i += 1000) {
    const rows = items.slice(i, i + 1000).map((x) => ({ provider_id: providerId, ...x, origin }));
    if (origin === 'list') {
      await sql`insert into catalog_items ${sql(rows, 'provider_id', 'provider_symbol', 'code', 'name', 'asset_class', 'base', 'quote', 'exchange', 'country', 'precision', 'origin')}
        on conflict (provider_id, provider_symbol) do update set code = excluded.code, name = excluded.name, asset_class = excluded.asset_class, base = excluded.base,
          quote = excluded.quote, exchange = excluded.exchange, country = excluded.country, precision = excluded.precision, origin = 'list', seen_at = now()`;
    } else {
      // Arama sonuçları listeden gelen kaydı ezmez, yalnızca görülme zamanını yeniler
      await sql`insert into catalog_items ${sql(rows, 'provider_id', 'provider_symbol', 'code', 'name', 'asset_class', 'base', 'quote', 'exchange', 'country', 'precision', 'origin')}
        on conflict (provider_id, provider_symbol) do update set seen_at = now()`;
    }
  }
}

function dedupe(items: (CanonItem | null)[]) {
  const m = new Map<string, CanonItem>();
  for (const x of items) if (x && !m.has(x.provider_symbol)) m.set(x.provider_symbol, x);
  return [...m.values()];
}

async function loadProvider(id: number) {
  const [p] = await db()<any[]>`select id, slug, kind, name, enabled, config, credentials_enc, spec from providers where id = ${id}`;
  if (!p) return null;
  return { ...p, credentials: decryptJson<Record<string, string>>(p.credentials_enc, {}) };
}

/** Listesi (kataloğu) olan bir sağlayıcının tüm sembollerini çeker ve mevcut paritelere kaynak olarak bağlar. */
export async function syncCatalog(providerId: number): Promise<{ ok: boolean; items: number; attached: number; message?: string }> {
  const p = await loadProvider(providerId);
  if (!p) return { ok: false, items: 0, attached: 0, message: 'Sağlayıcı bulunamadı' };
  const sql = db();
  const started = Date.now();
  const adapter = createAdapter({ id: p.id, slug: p.slug, kind: p.kind, config: p.config, credentials: p.credentials, spec: p.spec }, { perSecond: 2, timeoutMs: 60_000 });
  try {
    if (!adapter.listSymbols) {
      await sql`insert into catalog_sync (provider_id, status, synced_at) values (${p.id}, 'unsupported', now())
        on conflict (provider_id) do update set status = 'unsupported', synced_at = now(), error = null`;
      const attached = await attachProvider(p.id);
      return { ok: true, items: 0, attached, message: 'Bu sağlayıcının sembol listesi yok; arama ve kurallarla eşlenir.' };
    }
    await sql`insert into catalog_sync (provider_id, status, requested_at) values (${p.id}, 'running', now())
      on conflict (provider_id) do update set status = 'running'`;
    const raw = await withTimeout(adapter.listSymbols(), 180_000, 'Katalog');
    const items = dedupe(raw.slice(0, 200_000).map(canonicalize));
    const syncStart = new Date(started);
    await upsertItems(p.id, items, 'list');
    // Listeden kalkan (işlem görmeyen) semboller silinir; aramayla bulunanlara dokunulmaz
    if (items.length) await sql`delete from catalog_items where provider_id = ${p.id} and origin = 'list' and seen_at < ${syncStart}`;
    const attached = await attachProvider(p.id);
    const ms = Date.now() - started;
    await sql`update catalog_sync set status = 'ok', items = ${items.length}, attached = ${attached}, error = null, synced_at = now(), duration_ms = ${ms} where provider_id = ${p.id}`;
    logEvent({ level: 'info', category: 'provider', providerId: p.id, message: `${p.name} kataloğu eşitlendi: ${items.length.toLocaleString('tr-TR')} sembol${attached ? `, ${attached} mevcut pariteye kaynak olarak bağlandı` : ''}` });
    return { ok: true, items: items.length, attached };
  } catch (e) {
    const message = maskSecrets((e as Error).message, p.credentials).slice(0, 500);
    await sql`insert into catalog_sync (provider_id, status, error, synced_at, duration_ms) values (${p.id}, 'error', ${message}, now(), ${Date.now() - started})
      on conflict (provider_id) do update set status = 'error', error = excluded.error, synced_at = now(), duration_ms = excluded.duration_ms`;
    logEvent({ level: 'warn', category: 'provider', providerId: p.id, message: `${p.name} kataloğu eşitlenemedi: ${message}` });
    return { ok: false, items: 0, attached: 0, message };
  } finally {
    await adapter.stop?.().catch(() => {});
  }
}

/** Sağlayıcının tam listesinin kapsadığı sınıflar (bu sınıflarda listede olmayan sembol için kural kullanılmaz). */
async function listClasses(): Promise<Map<number, Set<string>>> {
  const rows = await db()<{ provider_id: number; classes: string[] }[]>`select provider_id, array_agg(distinct asset_class) as classes from catalog_items where origin = 'list' group by provider_id`;
  return new Map(rows.map((r) => [r.provider_id, new Set(r.classes)]));
}

export interface SymbolLike { id?: number; code: string; asset_class: string; base_asset: string; quote_asset: string; exchange: string; is_synthetic?: boolean }
export interface SourceCandidate { providerId: number; providerName: string; enabled: boolean; providerSymbol: string; via: 'catalog' | 'rule' }

/**
 * Bir parite için uygun kaynaklar: önce katalogdaki kod eşleşmesi, yoksa sağlayıcının sembol kuralı.
 * Tam listesi olan sağlayıcıda (ör. Binance) listede olmayan sembol için kural denenmez.
 */
export async function sourceCandidates(s: SymbolLike): Promise<SourceCandidate[]> {
  const sql = db();
  const providers = await sql<any[]>`select id, kind, name, enabled from providers order by priority, id`;
  const existing = s.id ? new Set((await sql<{ provider_id: number }[]>`select provider_id from symbol_sources where symbol_id = ${s.id}`).map((r) => r.provider_id)) : new Set<number>();
  const rows = await sql<{ provider_id: number; provider_symbol: string; origin: string }[]>`select provider_id, provider_symbol, origin from catalog_items where code = ${s.code}
    order by (origin = 'list') desc, length(provider_symbol)`;
  const classes = await listClasses();
  const out: SourceCandidate[] = [];
  for (const p of providers) {
    if (existing.has(p.id)) continue;
    const hit = rows.find((r) => r.provider_id === p.id);
    if (hit) { out.push({ providerId: p.id, providerName: p.name, enabled: p.enabled, providerSymbol: hit.provider_symbol, via: 'catalog' }); continue; }
    if (classes.get(p.id)?.has(s.asset_class)) continue;
    const t = getTemplate(p.kind);
    const ps = t?.autoMap?.({ code: s.code, assetClass: s.asset_class, base: s.base_asset, quote: s.quote_asset, exchange: s.exchange }) ?? null;
    if (ps) out.push({ providerId: p.id, providerName: p.name, enabled: p.enabled, providerSymbol: ps, via: 'rule' });
  }
  return out;
}

/** Pariteye eksik kaynakları ekler (yalnızca açık sağlayıcılar). Eklenen kaynak sayısını döner. */
export async function autoAttachSymbol(symbolId: number): Promise<number> {
  const [s] = await db()<any[]>`select id, code, asset_class, base_asset, quote_asset, exchange, is_synthetic from symbols where id = ${symbolId}`;
  if (!s || s.is_synthetic) return 0;
  let n = 0;
  for (const c of await sourceCandidates(s)) {
    if (!c.enabled) continue;
    n += (await db()`insert into symbol_sources (symbol_id, provider_id, provider_symbol) values (${symbolId}, ${c.providerId}, ${c.providerSymbol}) on conflict do nothing`).count;
  }
  return n;
}

/** Bir sağlayıcının, henüz bağlı olmadığı paritelerdeki karşılıkları (katalog eşleşmesi ya da sembol kuralı). */
export async function proposalsForProvider(providerId: number): Promise<{ symbolId: number; code: string; name: string; providerSymbol: string; via: 'catalog' | 'rule' }[]> {
  const sql = db();
  const [p] = await sql<any[]>`select id, kind from providers where id = ${providerId}`;
  if (!p) return [];
  const t = getTemplate(p.kind);
  const symbols = await sql<any[]>`select s.id, s.code, s.name, s.asset_class, s.base_asset, s.quote_asset, s.exchange from symbols s
    where not s.is_synthetic and not exists (select 1 from symbol_sources ss where ss.symbol_id = s.id and ss.provider_id = ${providerId}) order by s.sort, s.id`;
  if (!symbols.length) return [];
  const rows = await sql<{ code: string; provider_symbol: string }[]>`select code, provider_symbol from catalog_items
    where provider_id = ${providerId} and code = any(${symbols.map((s) => s.code)}::text[]) order by (origin = 'list') desc, length(provider_symbol)`;
  const byCode = new Map<string, string>();
  for (const r of rows) if (!byCode.has(r.code)) byCode.set(r.code, r.provider_symbol);
  const covered = (await listClasses()).get(providerId) ?? new Set<string>();
  const out: { symbolId: number; code: string; name: string; providerSymbol: string; via: 'catalog' | 'rule' }[] = [];
  for (const s of symbols) {
    const hit = byCode.get(s.code);
    if (hit) { out.push({ symbolId: s.id, code: s.code, name: s.name, providerSymbol: hit, via: 'catalog' }); continue; }
    if (covered.has(s.asset_class)) continue;
    const ps = t?.autoMap?.({ code: s.code, assetClass: s.asset_class, base: s.base_asset, quote: s.quote_asset, exchange: s.exchange }) ?? null;
    if (ps) out.push({ symbolId: s.id, code: s.code, name: s.name, providerSymbol: ps, via: 'rule' });
  }
  return out;
}

/** Önerileri kaynak olarak ekler (yalnızca verilen pariteler için, verilmezse hepsi). */
export async function applyProposals(providerId: number, proposals: { symbolId: number; providerSymbol: string }[]): Promise<number> {
  const sql = db();
  let n = 0;
  const rows = proposals.map((x) => ({ symbol_id: x.symbolId, provider_id: providerId, provider_symbol: x.providerSymbol }));
  for (let i = 0; i < rows.length; i += 1000) {
    n += (await sql`insert into symbol_sources ${sql(rows.slice(i, i + 1000), 'symbol_id', 'provider_id', 'provider_symbol')} on conflict do nothing`).count;
  }
  if (n) await publish({ t: 'symbols.changed' });
  return n;
}

/**
 * Bir sağlayıcıyı, karşılığı olan tüm mevcut paritelere kaynak olarak bağlar
 * (Ayarlar → Veri: "Yeni kaynakları mevcut paritelere otomatik bağla" açıksa).
 */
export async function attachProvider(providerId: number, force = false): Promise<number> {
  if (!force && !(await getSettings('data')).autoAttachSources) return 0;
  const [p] = await db()<any[]>`select id, enabled from providers where id = ${providerId}`;
  if (!p || !p.enabled) return 0;
  return applyProposals(providerId, await proposalsForProvider(providerId));
}

// ---- Arama ----------------------------------------------------------------------------
const liveCache = new Map<string, number>();

/**
 * Tam listesi olmayan sağlayıcılarda (Yahoo, TradingView, kendi API'niz) canlı arama yapar ve sonuçları
 * kataloğa ekler; böylece bu sağlayıcılardaki her sembol de aranıp eklenebilir.
 */
export async function liveSearch(q: string, onlyProvider?: number): Promise<void> {
  const term = q.trim();
  if (term.length < 2) return;
  const providers = await db()<any[]>`select id, slug, kind, config, credentials_enc, spec from providers where enabled ${onlyProvider ? db()`and id = ${onlyProvider}` : db()``}`;
  const now = Date.now();
  for (const [k, at] of liveCache) if (now - at > 10 * 60_000) liveCache.delete(k);
  await Promise.all(providers.map(async (p) => {
    const t = getTemplate(p.kind);
    const caps = p.kind === 'generic' ? { search: !!p.spec?.search, catalog: !!p.spec?.catalog } : t?.capabilities;
    if (!caps?.search || caps.catalog) return;
    const key = `${p.id}:${term.toLowerCase()}`;
    if (liveCache.has(key)) return;
    liveCache.set(key, now);
    const credentials = decryptJson<Record<string, string>>(p.credentials_enc, {});
    const adapter = createAdapter({ id: p.id, slug: p.slug, kind: p.kind, config: p.config, credentials, spec: p.spec }, { perSecond: 3, timeoutMs: 8000 });
    try {
      if (!adapter.search) return;
      const found = await withTimeout(adapter.search(term), 9000, 'Arama');
      const items = dedupe(found.slice(0, 60).map(canonicalize));
      if (items.length) await upsertItems(p.id, items, 'search');
    } catch (e) {
      liveCache.delete(key);
      logger.debug({ err: maskSecrets((e as Error).message, credentials), provider: p.id }, 'Katalog araması başarısız');
    } finally {
      await adapter.stop?.().catch(() => {});
    }
  }));
}

export interface CatalogGroup {
  code: string; name: string; assetClass: string; base: string; quote: string; exchange: string; precision: number | null;
  providers: { id: number; name: string; kind: string; symbol: string; enabled: boolean }[];
  symbolId: number | null;
}

export interface CatalogQuery { q?: string; assetClass?: string; providerId?: number; quote?: string; limit?: number; offset?: number; onlyNew?: boolean }

const likeEscape = (s: string) => s.replace(/[\\%_]/g, (m) => `\\${m}`);

/** Katalogda arar; aynı kodlu sembolleri tek satırda (sağlayıcılarıyla) toplar. */
export async function searchCatalog(o: CatalogQuery): Promise<{ total: number; items: CatalogGroup[] }> {
  const sql = db();
  const term = (o.q ?? '').trim().slice(0, 60);
  const Q = term.toUpperCase().replace(/[\s/:\-]/g, '');
  const like = `%${likeEscape(term)}%`;
  const likeQ = `%${likeEscape(Q)}%`;
  const limit = Math.min(Math.max(o.limit ?? 50, 1), 1000);
  const offset = Math.max(o.offset ?? 0, 0);
  const rows = await sql<any[]>`
    select ci.provider_id, ci.provider_symbol, ci.code, ci.name, ci.asset_class, ci.base, ci.quote, ci.exchange, ci.precision, ci.origin,
      p.name as provider_name, p.kind, p.enabled, p.priority
    from catalog_items ci join providers p on p.id = ci.provider_id
    where true
      ${term ? sql`and (ci.code ilike ${likeQ} or ci.name ilike ${like} or ci.base = ${Q} or ci.provider_symbol ilike ${like})` : sql``}
      ${o.assetClass ? sql`and ci.asset_class = ${o.assetClass}` : sql``}
      ${o.providerId ? sql`and ci.provider_id = ${o.providerId}` : sql``}
      ${o.quote ? sql`and ci.quote = ${o.quote.toUpperCase()}` : sql``}
      ${o.onlyNew ? sql`and not exists (select 1 from symbols s where s.code = ci.code)` : sql``}
    order by (ci.code = ${Q}) desc, (ci.base = ${Q}) desc, (ci.code like ${`${likeEscape(Q)}%`}) desc, length(ci.code), ci.code, p.priority
    limit 20000`;
  const groups = new Map<string, CatalogGroup & { rank: number }>();
  for (const r of rows) {
    let g = groups.get(r.code);
    if (!g) {
      g = { code: r.code, name: r.name, assetClass: r.asset_class, base: r.base, quote: r.quote, exchange: r.exchange, precision: r.precision, providers: [], symbolId: null, rank: groups.size };
      groups.set(r.code, g);
    }
    if (!g.providers.some((x) => x.id === r.provider_id)) g.providers.push({ id: r.provider_id, name: r.provider_name, kind: r.kind, symbol: r.provider_symbol, enabled: r.enabled });
    // Tam listeden gelen bilgiler aramadan gelenlere tercih edilir
    if (r.origin === 'list' && (!g.base || !g.quote)) { g.base ||= r.base; g.quote ||= r.quote; }
    if (g.exchange === '' && r.exchange) g.exchange = r.exchange;
  }
  const all = [...groups.values()];
  const page = all.slice(offset, offset + limit);
  if (page.length) {
    const ex = await sql<{ id: number; code: string }[]>`select id, code from symbols where code = any(${page.map((g) => g.code)}::text[])`;
    const m = new Map(ex.map((x) => [x.code, x.id]));
    for (const g of page) g.symbolId = m.get(g.code) ?? null;
  }
  return { total: all.length, items: page.map(({ rank: _r, ...g }) => g) };
}

let facetCache: { at: number; data: unknown } | null = null;

/** Filtre seçenekleri: sınıf, sağlayıcı ve karşılık birim sayıları. */
export async function catalogFacets() {
  if (facetCache && Date.now() - facetCache.at < 60_000) return facetCache.data;
  const sql = db();
  const [classes, providers, quotes, totals] = await Promise.all([
    sql<{ id: string; n: number }[]>`select asset_class as id, count(distinct code)::int as n from catalog_items group by 1 order by 2 desc`,
    sql<{ id: number; name: string; n: number }[]>`select p.id, p.name, count(*)::int as n from catalog_items ci join providers p on p.id = ci.provider_id group by 1, 2 order by 3 desc`,
    sql<{ id: string; n: number }[]>`select quote as id, count(distinct code)::int as n from catalog_items where quote <> '' group by 1 order by 2 desc limit 14`,
    sql<{ n: number }[]>`select count(distinct code)::int as n from catalog_items`,
  ]);
  const data = { classes, providers, quotes, total: totals[0]?.n ?? 0 };
  facetCache = { at: Date.now(), data };
  return data;
}

export function invalidateFacets() { facetCache = null; }

/** Eşitleme gereken sağlayıcı: hiç eşitlenmemiş, istenmiş ya da son eşitleme 24 saatten eski. */
export async function providersDueForSync(): Promise<number[]> {
  const rows = await db()<{ id: number; kind: string; spec: any; status: string | null; synced_at: Date | null; requested_at: Date | null }[]>`
    select p.id, p.kind, p.spec, cs.status, cs.synced_at, cs.requested_at from providers p left join catalog_sync cs on cs.provider_id = p.id
    where p.enabled order by p.priority`;
  const now = Date.now();
  return rows.filter((r) => {
    const t = getTemplate(r.kind);
    const hasList = r.kind === 'generic' ? !!r.spec?.catalog : !!t?.capabilities.catalog;
    if (!hasList) return !r.status; // listesi olmayan: bir kez "unsupported" işaretlenir ve kurallarla bağlanır
    if (r.status === 'running' && r.requested_at && now - new Date(r.requested_at).getTime() < 15 * 60_000) return false;
    if (r.requested_at && (!r.synced_at || new Date(r.requested_at) > new Date(r.synced_at))) return true;
    if (!r.synced_at) return true;
    const age = now - new Date(r.synced_at).getTime();
    return r.status === 'error' ? age > 60 * 60_000 : age > 24 * 3600_000;
  }).map((r) => r.id);
}

/** Eşitleme isteği (panelden "Şimdi eşitle" veya sağlayıcı eklenince/açılınca). */
export async function requestSync(providerId: number) {
  await db()`insert into catalog_sync (provider_id, status, requested_at) values (${providerId}, 'pending', now())
    on conflict (provider_id) do update set requested_at = now(), status = case when catalog_sync.status = 'running' then 'running' else 'pending' end`;
}
