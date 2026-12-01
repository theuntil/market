import type { BaseRes } from '../time';
import type { ProviderHttp } from './http';

/** Sağlayıcıdan gelen ham fiyat (sağlayıcının kendi sembolüyle). */
export interface RawTick {
  /** sağlayıcı sembolü */
  s: string;
  /** fiyat */
  p: number;
  b?: number;
  a?: number;
  /** işlem miktarı (mum hacmi için) */
  q?: number;
  /** günlük hacim (varsa) */
  dv?: number;
  /** zaman (ms) */
  t: number;
}

export interface Bar { t: number; o: number; h: number; l: number; c: number; v: number }

export interface CatalogItem {
  symbol: string;
  name?: string;
  assetClass?: string;
  exchange?: string;
  base?: string;
  quote?: string;
  currency?: string;
  type?: string;
  precision?: number;
  country?: string;
}

export interface FieldDef {
  key: string;
  label: string;
  type: 'text' | 'secret' | 'number' | 'boolean' | 'select' | 'url' | 'textarea';
  required?: boolean;
  placeholder?: string;
  help?: string;
  options?: { value: string; label: string }[];
  default?: string | number | boolean;
}

export interface CanonicalSymbol {
  code: string;
  assetClass: string;
  base: string;
  quote: string;
  exchange: string;
}

export interface Capabilities {
  quotes: boolean;
  stream: boolean;
  candles: BaseRes[];
  search: boolean;
  catalog: boolean;
}

export interface ProviderRuntimeStatus {
  state: 'idle' | 'running' | 'connecting' | 'error' | 'stopped' | 'disabled';
  connected?: boolean;
  streams?: number;
  message?: string;
  lastOkAt?: number;
  lastErrorAt?: number;
  lastError?: string;
}

export interface AdapterContext {
  providerId: number;
  slug: string;
  config: Record<string, any>;
  credentials: Record<string, string>;
  http: ProviderHttp;
  log(level: 'info' | 'warn' | 'error', message: string, details?: Record<string, unknown>): void;
  emit(ticks: RawTick[]): void;
  status(patch: Partial<ProviderRuntimeStatus>): void;
}

export interface ProviderAdapter {
  start?(): Promise<void>;
  stop?(): Promise<void>;
  /** Akış sağlayıcıları: abone olunacak sembol listesi (tam liste; fark adaptörde hesaplanır). */
  setStreamSymbols?(symbols: string[]): void;
  /** Yoklama: son fiyatlar. */
  fetchQuotes?(symbols: string[]): Promise<RawTick[]>;
  /** Geçmiş mumlar [fromMs, toMs]. Eskiden yeniye sıralı döner. */
  fetchBars?(symbol: string, res: BaseRes, fromMs: number, toMs: number): Promise<Bar[]>;
  search?(q: string): Promise<CatalogItem[]>;
  listSymbols?(): Promise<CatalogItem[]>;
}

export interface ProviderTemplate {
  kind: string;
  name: string;
  description: string;
  website: string;
  docsUrl: string;
  categories: string[];
  pricing: 'free' | 'freemium' | 'paid';
  keyless: boolean;
  /** Canlı ortamda doğrulandı mı (değilse panelde "Test et ile doğrulayın" uyarısı) */
  verified: boolean;
  color: string;
  credentialFields: FieldDef[];
  configFields: FieldDef[];
  defaults: {
    mode: 'always' | 'fallback';
    pollSeconds: number;
    rate: { perSecond?: number; perMinute?: number; perDay?: number };
  };
  capabilities: Capabilities;
  /** Sağlayıcının yaklaşık geçmiş derinliği (gün) */
  maxHistoryDays?: Partial<Record<BaseRes, number>>;
  symbolHint: string;
  symbolHelp?: string;
  notes?: string;
  autoMap?(s: CanonicalSymbol): string | null;
  create(ctx: AdapterContext): ProviderAdapter;
}

export class ProviderError extends Error {
  constructor(message: string, public code: 'auth' | 'rate' | 'quota' | 'not_found' | 'network' | 'parse' | 'unsupported' | 'other' = 'other', public retryAfterMs?: number) {
    super(message);
  }
}
