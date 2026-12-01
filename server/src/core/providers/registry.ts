import { binanceTemplate } from './adapters/binance';
import { yahooTemplate } from './adapters/yahoo';
import { tcmbTemplate } from './adapters/tcmb';
import { evdsTemplate } from './adapters/evds';
import { twelveDataTemplate } from './adapters/twelvedata';
import { stooqTemplate } from './adapters/stooq';
import { tradingViewTemplate } from './adapters/tradingview';
import { siftingTemplate } from './adapters/sifting';
import { specTemplates } from './specs';
import { createGenericAdapter, type GenericSpec } from './generic';
import type { ProviderTemplate } from './types';
import { ProviderError } from './types';

/** Kendi botlarımız: veriyi bize gönderen (push) kaynak. Gateway /v1/ingest ucundan gelir. */
export const pushTemplate: ProviderTemplate = {
  kind: 'push',
  name: 'Özel bot (veri gönderen)',
  description: 'Kendi sunucunuzdaki bot/scraper fiyatları bize gönderir: HTTP POST /v1/ingest veya WebSocket /v1/ingest/stream. Gizli belirteçle korunur.',
  website: '',
  docsUrl: '',
  categories: ['custom'],
  pricing: 'free',
  keyless: false,
  verified: true,
  color: '#64748B',
  credentialFields: [{ key: 'token', label: 'Gönderim belirteci', type: 'secret', required: true, help: 'Oluştururken otomatik üretilir; botunuz Authorization: Bearer <belirteç> ile gönderir' }],
  configFields: [],
  defaults: { mode: 'always', pollSeconds: 0, rate: {} },
  capabilities: { quotes: false, stream: true, candles: [], search: false, catalog: false },
  symbolHint: 'BENIM_SEMBOLUM',
  symbolHelp: 'Botun gönderdiği sembol adı (serbest)',
  create: () => ({}),
};

/** Panelden tarif (JSON) ile tanımlanan özel REST/WebSocket sağlayıcı. */
export const genericTemplate: ProviderTemplate = {
  kind: 'generic',
  name: 'Özel REST / WebSocket',
  description: 'Kod yazmadan herhangi bir JSON API\'yi bağlayın: adres şablonları ve alan eşlemesi ile fiyat, mum ve akış.',
  website: '',
  docsUrl: '',
  categories: ['custom'],
  pricing: 'free',
  keyless: false,
  verified: true,
  color: '#475569',
  credentialFields: [
    { key: 'apiKey', label: 'API anahtarı', type: 'secret', help: 'Tarifte {cred.apiKey} olarak kullanılır' },
    { key: 'secret', label: 'Ek gizli değer', type: 'secret', help: 'Tarifte {cred.secret}' },
  ],
  configFields: [],
  defaults: { mode: 'fallback', pollSeconds: 30, rate: { perSecond: 2, perMinute: 60 } },
  capabilities: { quotes: true, stream: true, candles: ['1m', '1h', '1d'], search: true, catalog: true },
  symbolHint: 'SEMBOL',
  create(ctx) {
    const spec = ctx.config.spec as GenericSpec | undefined;
    if (!spec?.baseUrl) throw new ProviderError('Özel sağlayıcı tarifi (spec) tanımlı değil', 'other');
    return createGenericAdapter(ctx, spec);
  },
};

export const TEMPLATES: ProviderTemplate[] = [
  tradingViewTemplate,
  binanceTemplate,
  yahooTemplate,
  tcmbTemplate,
  evdsTemplate,
  twelveDataTemplate,
  siftingTemplate,
  stooqTemplate,
  ...specTemplates,
  pushTemplate,
  genericTemplate,
];

const byKind = new Map(TEMPLATES.map((t) => [t.kind, t]));

export function getTemplate(kind: string): ProviderTemplate | undefined {
  return byKind.get(kind);
}

/** Panelde gösterilecek katalog (fonksiyonlar hariç). */
export function catalogForClient() {
  return TEMPLATES.map((t) => ({
    kind: t.kind,
    name: t.name,
    description: t.description,
    website: t.website,
    docsUrl: t.docsUrl,
    categories: t.categories,
    pricing: t.pricing,
    keyless: t.keyless,
    verified: t.verified,
    color: t.color,
    credentialFields: t.credentialFields,
    configFields: t.configFields,
    defaults: t.defaults,
    capabilities: t.capabilities,
    maxHistoryDays: t.maxHistoryDays ?? {},
    symbolHint: t.symbolHint,
    symbolHelp: t.symbolHelp ?? '',
    canAutoMap: !!t.autoMap,
  }));
}

/** Şablon varsayılanlarını kullanıcı ayarlarıyla birleştirir. */
export function effectiveConfig(t: ProviderTemplate, config: Record<string, any>) {
  const out: Record<string, any> = {};
  for (const f of t.configFields) if (f.default !== undefined) out[f.key] = f.default;
  return { ...out, ...config };
}
