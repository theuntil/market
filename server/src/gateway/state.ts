import { LRUCache } from 'lru-cache';
import { db } from '../core/db';
import { mac } from '../core/crypto';
import { K, createSubscriber, redis } from '../core/redis';
import { onBus } from '../core/bus';
import { getSettings, invalidateSettings, type Settings } from '../core/settings';
import { CLOUDFLARE_RANGES, ipInRanges } from '../core/ip';
import { logger } from '../core/logger';
import { marketFor, type MarketDef } from '../core/markets';
import { loadCustomHolidays } from '../core/market-store';

/** Gateway süreç içi önbellekleri: semboller, API anahtarları, engel/izin listeleri, ayarlar. */
export interface SymbolMeta {
  id: number; code: string; name: string; short_name: string; description: string; asset_class: string; exchange: string; country: string;
  base_asset: string; quote_asset: string; currency: string; price_precision: number; volume_precision: number; min_tick: number | null;
  timezone: string; session: string; logo_light: string | null; logo_dark: string | null; color: string | null; tags: string[]; is_synthetic: boolean;
  /** Piyasa takvimi (seans, tatil, durum) */
  mkt: MarketDef;
}

export interface KeyInfo {
  id: string; projectId: string; projectName: string; type: 'secret' | 'public'; scopes: string[]; status: string; expiresAt: number | null;
  projectStatus: string; allowedIps: string[]; allowedOrigins: string[]; allowedClasses: string[];
  limits: { rpm: number; rpd: number; wsConnections: number; wsSubscriptions: number };
}

class GatewayState {
  symbols = new Map<string, SymbolMeta>();
  symbolsById = new Map<number, SymbolMeta>();
  classes: { id: string; name: string }[] = [];
  private keys = new LRUCache<string, KeyInfo | 'none'>({ max: 50_000, ttl: 60_000 });
  blocked = new Set<string>();
  allow: string[] = [];
  deny: string[] = [];
  cfRanges: string[] = CLOUDFLARE_RANGES;
  protection!: Settings<'protection'>;
  api!: Settings<'api'>;
  private lastUsed = new Map<string, { at: Date; ip: string }>();

  async init() {
    await Promise.all([this.loadSymbols(), this.loadSecurity(), this.loadSettings(), loadCustomHolidays().catch((e) => logger.warn({ err: (e as Error).message }, 'Özel piyasa günleri yüklenemedi'))]);
    await onBus(async (ev) => {
      if (ev.t === 'symbols.changed' || ev.t === 'providers.changed') await this.loadSymbols();
      else if (ev.t === 'markets.changed') await loadCustomHolidays().catch(() => {});
      else if (ev.t === 'keys.changed') { if (ev.hash) this.keys.delete(ev.hash); else this.keys.clear(); }
      else if (ev.t === 'projects.changed') this.keys.clear();
      else if (ev.t === 'settings.changed') { invalidateSettings(ev.group); if (ev.group === 'protection' || ev.group === 'api') await this.loadSettings(); }
    });
    const sec = createSubscriber();
    await sec.subscribe(K.security);
    sec.on('message', (_c, msg) => {
      try {
        const m = JSON.parse(msg);
        if (m.t === 'block' && m.ip) this.blocked.add(m.ip);
        else if (m.t === 'unblock' && m.ip) this.blocked.delete(m.ip);
        else void this.loadSecurity();
      } catch { /* yok say */ }
    });
    setInterval(() => void this.loadSecurity().catch(() => {}), 30_000).unref();
    setInterval(() => void this.loadSymbols().catch(() => {}), 120_000).unref();
    setInterval(() => void this.flushLastUsed(), 60_000).unref();
  }

  async loadSettings() {
    this.protection = await getSettings('protection');
    this.api = await getSettings('api');
  }

  async loadSymbols() {
    const rows = await db()<any[]>`select s.id, s.code, s.name, s.short_name, s.description, s.asset_class, s.exchange, s.country, s.base_asset, s.quote_asset, s.currency,
      s.price_precision, s.volume_precision, s.min_tick, coalesce(s.timezone, a.timezone) as timezone, coalesce(s.session, a.session) as session,
      s.logo_light, s.logo_dark, s.color, s.tags, s.is_synthetic, s.market, s.session as own_session, a.session as class_session,
      array(select p.kind from symbol_sources ss join providers p on p.id = ss.provider_id where ss.symbol_id = s.id and ss.enabled) as kinds
      from symbols s join asset_classes a on a.id = s.asset_class where s.is_active order by s.sort, s.code`;
    for (const r of rows) {
      r.mkt = marketFor({ market: r.market, exchange: r.exchange, asset_class: r.asset_class, country: r.country, kinds: r.kinds, own_session: r.own_session, session: r.class_session, timezone: r.timezone });
      delete r.kinds; delete r.own_session; delete r.class_session; delete r.market;
    }
    const m = new Map<string, SymbolMeta>();
    const byId = new Map<number, SymbolMeta>();
    for (const r of rows) { m.set(r.code.toUpperCase(), r); byId.set(r.id, r); }
    this.symbols = m;
    this.symbolsById = byId;
    this.classes = await db()<{ id: string; name: string }[]>`select id, name from asset_classes order by sort`;
  }

  async loadSecurity() {
    const r = redis();
    const [blocked, allow, deny, cf] = await Promise.all([r.smembers(K.blockSet), r.smembers(K.allowSet), r.smembers('mc:deny'), r.get(K.cfRanges)]);
    // Redis kümesi güncel değilse veritabanından tamamla (ör. Redis yeniden başladıysa)
    if (!blocked.length) {
      const rows = await db()<{ ip: string }[]>`select distinct ip from ip_blocks where lifted_at is null and (expires_at is null or expires_at > now())`;
      if (rows.length) { await r.sadd(K.blockSet, ...rows.map((x) => x.ip)); blocked.push(...rows.map((x) => x.ip)); }
    }
    this.blocked = new Set(blocked);
    this.allow = allow;
    this.deny = deny;
    if (cf) { try { this.cfRanges = JSON.parse(cf); } catch { /* yok say */ } }
  }

  isBlocked(ip: string) {
    if (this.blocked.has(ip)) return true;
    return this.deny.length > 0 && ipInRanges(ip, this.deny);
  }

  isAllowed(ip: string) {
    return this.allow.length > 0 && ipInRanges(ip, this.allow);
  }

  async resolveKey(raw: string): Promise<KeyInfo | null> {
    if (!raw || raw.length > 120 || !/^mk_(live|pub)_[A-Za-z0-9_-]+$/.test(raw)) return null;
    const hash = mac(`ak:${raw}`);
    const hit = this.keys.get(hash);
    if (hit) return hit === 'none' ? null : hit;
    const rows = await db()<any[]>`select k.id, k.project_id, k.type, k.scopes, k.status, k.expires_at, k.limits, k.allowed_ips, k.allowed_origins,
      p.name as project_name, p.status as project_status, p.limits as project_limits, p.allowed_ips as project_ips, p.allowed_origins as project_origins, p.allowed_asset_classes
      from api_keys k join projects p on p.id = k.project_id where k.key_hash = ${hash}`;
    const r = rows[0];
    if (!r) { this.keys.set(hash, 'none'); return null; }
    const d = this.api.defaultLimits;
    const pick = (k: keyof typeof d) => Number(r.limits?.[k] ?? r.project_limits?.[k] ?? d[k]) || d[k];
    const info: KeyInfo = {
      id: r.id, projectId: r.project_id, projectName: r.project_name, type: r.type, scopes: r.scopes, status: r.status,
      expiresAt: r.expires_at ? new Date(r.expires_at).getTime() : null, projectStatus: r.project_status,
      allowedIps: [...(r.allowed_ips ?? []), ...(r.project_ips ?? [])], allowedOrigins: [...(r.allowed_origins ?? []), ...(r.project_origins ?? [])],
      allowedClasses: r.allowed_asset_classes ?? [],
      limits: { rpm: pick('rpm'), rpd: pick('rpd'), wsConnections: pick('wsConnections'), wsSubscriptions: pick('wsSubscriptions') },
    };
    this.keys.set(hash, info);
    return info;
  }

  touchKey(id: string, ip: string) { this.lastUsed.set(id, { at: new Date(), ip }); }

  private async flushLastUsed() {
    if (!this.lastUsed.size) return;
    const items = [...this.lastUsed.entries()];
    this.lastUsed.clear();
    try {
      for (const [id, v] of items) await db()`update api_keys set last_used_at = ${v.at}, last_used_ip = ${v.ip} where id = ${id}`;
    } catch (e) { logger.warn({ err: (e as Error).message }, 'Anahtar kullanım zamanı yazılamadı'); }
  }

  symbolVisible(s: SymbolMeta | undefined, key: KeyInfo | null): s is SymbolMeta {
    if (!s) return false;
    if (key && key.allowedClasses.length && !key.allowedClasses.includes(s.asset_class)) return false;
    return true;
  }
}

export const state = new GatewayState();

/** Köken eşleşmesi: https://site.com, *.site.com, site.com, app:com.uygulama.id ya da * */
export function originAllowed(origin: string | undefined, allowed: string[], appId?: string): boolean {
  if (!allowed.length) return true;
  if (allowed.includes('*')) return true;
  if (appId && allowed.includes(`app:${appId}`)) return true;
  if (!origin) return false;
  let host: string;
  try { host = new URL(origin).host.toLowerCase(); } catch { return false; }
  return allowed.some((a) => {
    const x = a.toLowerCase();
    if (x.startsWith('http')) { try { return new URL(x).host === host; } catch { return false; } }
    if (x.startsWith('*.')) return host.endsWith(x.slice(1)) || host === x.slice(2);
    return host === x;
  });
}
