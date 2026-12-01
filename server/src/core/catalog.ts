import { db } from './db';
import { decryptJson } from './crypto';
import { getTemplate, effectiveConfig } from './providers/registry';

/** Motor ve panelin ortak kullandığı yapılandırma okuması. */
export interface ProviderRow {
  id: number;
  slug: string;
  kind: string;
  name: string;
  enabled: boolean;
  priority: number;
  mode: 'always' | 'fallback';
  config: Record<string, any>;
  credentials: Record<string, string>;
  delay_seconds: number;
  spec: any;
  updated_at: Date;
}

export interface SymbolRow {
  id: number;
  code: string;
  name: string;
  asset_class: string;
  exchange: string;
  country?: string;
  market?: string | null;
  base_asset: string;
  quote_asset: string;
  timezone: string | null;
  session: string | null;
  stale_after_seconds: number | null;
  is_active: boolean;
  is_synthetic: boolean;
  formula: string | null;
  custom_priority: boolean;
  price_precision: number;
}

export interface SourceRow {
  symbol_id: number;
  provider_id: number;
  provider_symbol: string;
  enabled: boolean;
  priority: number | null;
  transform: { invert?: boolean; multiply?: number; divide?: number };
}

export interface AssetClassRow { id: string; name: string; stale_after_seconds: number; session: string; timezone: string; provider_order: number[] }

export async function loadProviders(): Promise<ProviderRow[]> {
  const rows = await db()<any[]>`select id, slug, kind, name, enabled, priority, mode, config, credentials_enc, delay_seconds, spec, updated_at from providers order by priority, id`;
  return rows.map((r) => {
    const t = getTemplate(r.kind);
    const config = t ? effectiveConfig(t, r.config ?? {}) : r.config ?? {};
    if (r.kind === 'generic' && r.spec) config.spec = r.spec;
    return { ...r, config, credentials: decryptJson<Record<string, string>>(r.credentials_enc, {}) } as ProviderRow;
  });
}

export async function loadSymbols(): Promise<SymbolRow[]> {
  return db()<SymbolRow[]>`select id, code, name, asset_class, exchange, country, market, base_asset, quote_asset, timezone, session, stale_after_seconds, is_active, is_synthetic, formula, custom_priority, price_precision from symbols`;
}

export async function loadSources(): Promise<SourceRow[]> {
  return db()<SourceRow[]>`select symbol_id, provider_id, provider_symbol, enabled, priority, transform from symbol_sources`;
}

export async function loadAssetClasses(): Promise<AssetClassRow[]> {
  return db()<AssetClassRow[]>`select id, name, stale_after_seconds, session, timezone, provider_order from asset_classes order by sort`;
}

/**
 * Bir sembol için kaynak öncelik sırası:
 * 1) Sembole özel sıralama açıksa sembolün kendi sırası,
 * 2) Varlık sınıfının sağlayıcı sırası tanımlıysa o,
 * 3) Aksi halde genel sağlayıcı sırası.
 */
export function orderCandidates(symbol: SymbolRow, sources: SourceRow[], providers: Map<number, ProviderRow>, cls?: AssetClassRow): SourceRow[] {
  const usable = sources.filter((s) => s.enabled && providers.get(s.provider_id)?.enabled);
  const global = (s: SourceRow) => providers.get(s.provider_id)?.priority ?? 9999;
  if (symbol.custom_priority) {
    return usable.sort((a, b) => (a.priority ?? 9999) - (b.priority ?? 9999) || global(a) - global(b));
  }
  const order = cls?.provider_order ?? [];
  if (order.length) {
    const idx = (s: SourceRow) => { const i = order.indexOf(s.provider_id); return i < 0 ? 1000 + global(s) : i; };
    return usable.sort((a, b) => idx(a) - idx(b));
  }
  return usable.sort((a, b) => global(a) - global(b) || a.provider_id - b.provider_id);
}

export function applyTransform(p: number, t: SourceRow['transform'] | undefined): number {
  if (!t) return p;
  let v = p;
  if (t.invert) v = v ? 1 / v : NaN;
  if (t.multiply && Number.isFinite(t.multiply)) v *= t.multiply;
  if (t.divide && Number.isFinite(t.divide) && t.divide !== 0) v /= t.divide;
  return v;
}
