import { z } from 'zod';
import { db } from './db';
import { decrypt, encrypt, secretHint } from './crypto';
import { publish } from './bus';

/**
 * Tüm ayarlar panelden yönetilir. Varsayılanlar burada; veritabanında yalnızca değişen alanlar durur.
 * Gizli alanlar (anahtar, şifre) MASTER_KEY ile şifrelenir ve panele asla geri gönderilmez.
 */
const durations = ['30m', '24h', '7d', 'permanent'] as const;

const varName = z.string().regex(/^[A-Za-z_][A-Za-z0-9_]{0,40}$/, 'Değişken adı harf ile başlamalı; yalnızca harf, rakam ve _ içerebilir');
const templateName = z.string().max(100).regex(/^[A-Za-z0-9_.-]*$/, 'Şablon adı yalnızca harf, rakam, _ . - içerebilir');

/** Boş veya http(s) adresi (e-posta bağlantıları ve panel bağlantıları için; javascript: vb. reddedilir). */
const zHttpOrEmpty = (max: number) => z.string().trim().max(max).refine((v) => !v || /^https?:\/\/[^\s<>"'`]+$/i.test(v), 'http:// veya https:// ile başlayan bir adres girin');
/** Boş, http(s) veya yüklenen dosya (/files/...) adresi. */
const zAssetOrEmpty = (max: number) => z.string().trim().max(max).refine((v) => !v || /^(https?:\/\/|\/files\/)[^\s<>"'`]*$/i.test(v), 'Geçersiz görsel adresi');

export const settingsSchemas = {
  general: z.object({
    siteName: z.string().min(1).max(60),
    panelUrl: zHttpOrEmpty(200),
    apiUrl: zHttpOrEmpty(200),
    timezone: z.string().max(60),
    logoLight: zAssetOrEmpty(500),
    logoDark: zAssetOrEmpty(500),
    supportEmail: z.string().max(200),
  }),
  security: z.object({
    require2fa: z.boolean(),
    sessionHours: z.number().int().min(1).max(720),
    idleMinutes: z.number().int().min(5).max(1440 * 7),
    loginMaxAttempts: z.number().int().min(3).max(20),
    lockMinutes: z.number().int().min(1).max(1440),
    passwordMinLength: z.number().int().min(8).max(64),
    adminIpAllowlist: z.array(z.string().max(64)).max(200),
    newIpLoginAlert: z.boolean(),
  }),
  protection: z.object({
    enabled: z.boolean(),
    mode: z.enum(['monitor', 'block']),
    behindCloudflare: z.boolean(),
    trustedProxies: z.array(z.string().max(64)).max(100),
    limits: z.object({
      perIpRps: z.number().int().min(1).max(100000),
      perIpRpm: z.number().int().min(1).max(10000000),
      authFailPerMin: z.number().int().min(1).max(10000),
      notFoundPerMin: z.number().int().min(1).max(100000),
      wsConnPerIp: z.number().int().min(1).max(10000),
    }),
    scoreThreshold: z.number().min(10).max(100000),
    blockMinutes: z.number().int().min(1).max(60 * 24 * 30),
    escalate: z.object({
      enabled: z.boolean(),
      offenses: z.number().int().min(1).max(100),
      windowHours: z.number().int().min(1).max(24 * 30),
      duration: z.enum(durations),
    }),
  }),
  ipApi: z.object({
    enabled: z.boolean(),
    url: zHttpOrEmpty(300),
    apiKey: z.string().max(500),
    protectedIps: z.array(z.string().max(64)).max(200),
    syncManualBlocks: z.boolean(),
  }),
  comms: z.object({
    enabled: z.boolean(),
    baseUrl: z.string().max(300).refine((v) => !v || /^https?:\/\/[^\s]+$/i.test(v), 'Adres http:// veya https:// ile başlamalı'),
    apiKey: z.string().max(1000),
    timeoutMs: z.number().int().min(1000).max(60000),
    language: z.enum(['tr', 'en']),
    /** Uyarılarda kullanılabilecek kanallar (Telegram kendi botunuzla ayrıca). */
    alertChannels: z.object({ email: z.boolean(), sms: z.boolean(), whatsapp: z.boolean() }),
    /** Şablonlu gönderimlerde değişken adları (Communication Hub şablonundaki {{...}} adları). */
    vars: z.object({ title: varName, text: varName, link: varName }),
    whatsapp: z.object({ template: templateName }),
    sms: z.object({ template: templateName }),
    email: z.object({ template: templateName }),
    /** Webhook imza anahtarı (Communication Hub → Proje → Webhook'lar). */
    webhookSecret: z.string().max(500),
    /** Webhook yoksa teslim durumlarını kısa aralıklarla sorgula (message.read izni gerekir). */
    statusPolling: z.boolean(),
    /** Telefonla şifre sıfırlama (OTP). */
    otpReset: z.object({ enabled: z.boolean(), channel: z.enum(['whatsapp', 'sms', 'telegram']), fallback: z.enum(['none', 'sms', 'whatsapp']) }),
    telegram: z.object({ enabled: z.boolean(), botToken: z.string().max(200) }),
  }),
  storage: z.object({
    driver: z.enum(['local', 'r2']),
    maxUploadMb: z.number().min(0.5).max(50),
    r2: z.object({
      accountId: z.string().max(100),
      accessKeyId: z.string().max(200),
      secretAccessKey: z.string().max(500),
      bucket: z.string().max(100),
      publicUrl: zHttpOrEmpty(300),
      privateBucket: z.string().max(100),
    }),
  }),
  data: z.object({
    tickStorage: z.boolean(),
    tickRetentionDays: z.number().int().min(1).max(90),
    retention1mDays: z.number().int().min(0).max(36500),
    retention1hDays: z.number().int().min(0).max(36500),
    retention1dDays: z.number().int().min(0).max(36500),
    backfill: z.object({
      auto: z.boolean(),
      days1m: z.number().int().min(0).max(3650),
      days1h: z.number().int().min(0).max(36500),
      years1d: z.number().int().min(0).max(100),
      /** Geçmiş koruyucu: tüm pariteleri tarar, eksik geçmişi ve boşlukları kendiliğinden doldurur */
      keeper: z.boolean(),
      /** Gün sonu mutabakatı: kapanıştan sonra son günlerin günlük mumlarını kaynaktan doğrular */
      reconcile: z.boolean(),
    }),
    failover: z.object({
      switchBackSeconds: z.number().int().min(5).max(86400),
      spikePercent: z.number().min(1).max(1000),
    }),
    gapRepair: z.boolean(),
    /** Yeni eklenen/açılan sağlayıcıyı karşılığı olan mevcut paritelere otomatik kaynak olarak bağla */
    autoAttachSources: z.boolean(),
  }),
  api: z.object({
    defaultLimits: z.object({
      rpm: z.number().int().min(1).max(10000000),
      rpd: z.number().int().min(1).max(1000000000),
      wsConnections: z.number().int().min(1).max(1000000),
      wsSubscriptions: z.number().int().min(1).max(100000),
    }),
    publicDocs: z.boolean(),
    maxQuoteSymbols: z.number().int().min(1).max(1000),
    maxCandles: z.number().int().min(100).max(50000),
    streamMinIntervalMs: z.number().int().min(0).max(60000),
  }),
  backup: z.object({
    enabled: z.boolean(),
    hour: z.number().int().min(0).max(23),
    keepDays: z.number().int().min(1).max(365),
  }),
  logs: z.object({
    retentionDays: z.number().int().min(1).max(3650),
    auditRetentionDays: z.number().int().min(30).max(3650),
    archive: z.boolean(),
  }),
} as const;

export type SettingsGroup = keyof typeof settingsSchemas;
export type Settings<G extends SettingsGroup> = z.infer<(typeof settingsSchemas)[G]>;


export const settingsDefaults: { [G in SettingsGroup]: Settings<G> } = {
  general: { siteName: 'MarketCore', panelUrl: '', apiUrl: '', timezone: 'Europe/Istanbul', logoLight: '', logoDark: '', supportEmail: '' },
  security: { require2fa: false, sessionHours: 12, idleMinutes: 120, loginMaxAttempts: 5, lockMinutes: 15, passwordMinLength: 10, adminIpAllowlist: [], newIpLoginAlert: true },
  protection: {
    enabled: true,
    mode: 'block',
    behindCloudflare: true,
    trustedProxies: [],
    limits: { perIpRps: 40, perIpRpm: 1200, authFailPerMin: 15, notFoundPerMin: 120, wsConnPerIp: 25 },
    scoreThreshold: 100,
    blockMinutes: 30,
    escalate: { enabled: false, offenses: 3, windowHours: 24, duration: '24h' },
  },
  ipApi: { enabled: false, url: 'https://ip-api.rovandcloud.com', apiKey: '', protectedIps: ['72.61.80.106', '2a02:4780:41:8bde::1'], syncManualBlocks: true },
  comms: {
    enabled: false,
    baseUrl: 'https://comms-api.rovandcloud.com',
    apiKey: '',
    timeoutMs: 15000,
    language: 'tr',
    alertChannels: { email: true, sms: true, whatsapp: true },
    vars: { title: 'baslik', text: 'mesaj', link: 'baglanti' },
    whatsapp: { template: '' },
    sms: { template: '' },
    email: { template: '' },
    webhookSecret: '',
    statusPolling: true,
    otpReset: { enabled: false, channel: 'whatsapp', fallback: 'sms' },
    telegram: { enabled: false, botToken: '' },
  },
  storage: { driver: 'local', maxUploadMb: 5, r2: { accountId: '', accessKeyId: '', secretAccessKey: '', bucket: '', publicUrl: '', privateBucket: '' } },
  data: {
    tickStorage: true,
    tickRetentionDays: 3,
    retention1mDays: 730,
    retention1hDays: 3650,
    retention1dDays: 0,
    backfill: { auto: true, days1m: 7, days1h: 730, years1d: 30, keeper: true, reconcile: true },
    failover: { switchBackSeconds: 90, spikePercent: 30 },
    gapRepair: true,
    autoAttachSources: true,
  },
  api: { defaultLimits: { rpm: 600, rpd: 500000, wsConnections: 50, wsSubscriptions: 500 }, publicDocs: true, maxQuoteSymbols: 200, maxCandles: 5000, streamMinIntervalMs: 0 },
  backup: { enabled: true, hour: 4, keepDays: 14 },
  logs: { retentionDays: 30, auditRetentionDays: 365, archive: true },
};

/** Gizli alan yolları (nokta ile). */
export const secretPaths: Partial<Record<SettingsGroup, string[]>> = {
  ipApi: ['apiKey'],
  comms: ['apiKey', 'telegram.botToken', 'webhookSecret'],
  storage: ['r2.secretAccessKey'],
};

interface EncValue { __enc: string; hint: string }
const isEnc = (v: unknown): v is EncValue => !!v && typeof v === 'object' && '__enc' in (v as object);

function getPath(obj: any, path: string): any {
  return path.split('.').reduce((o, k) => (o == null ? undefined : o[k]), obj);
}
function setPath(obj: any, path: string, value: unknown) {
  const parts = path.split('.');
  let o = obj;
  for (let i = 0; i < parts.length - 1; i++) {
    if (o[parts[i]] == null || typeof o[parts[i]] !== 'object') o[parts[i]] = {};
    o = o[parts[i]];
  }
  o[parts[parts.length - 1]] = value;
}

export function deepMerge<T>(base: T, patch: any): T {
  if (patch === undefined) return base;
  if (Array.isArray(base) || Array.isArray(patch) || typeof base !== 'object' || base === null || typeof patch !== 'object' || patch === null) {
    return (patch === undefined ? base : patch) as T;
  }
  const out: any = { ...base };
  for (const [k, v] of Object.entries(patch)) {
    if (v === undefined || k === '__proto__' || k === 'constructor' || k === 'prototype') continue;
    out[k] = k in out ? deepMerge(out[k], v) : v;
  }
  return out;
}

const cache = new Map<SettingsGroup, { raw: any; at: number }>();
const TTL = 15_000;

async function loadRaw(group: SettingsGroup): Promise<any> {
  const hit = cache.get(group);
  if (hit && Date.now() - hit.at < TTL) return hit.raw;
  const rows = await db()<{ value: any }[]>`select value from settings where key = ${group}`;
  const raw = rows[0]?.value ?? {};
  cache.set(group, { raw, at: Date.now() });
  return raw;
}

export function invalidateSettings(group?: string) {
  if (group) cache.delete(group as SettingsGroup);
  else cache.clear();
}

/** Sunucu tarafında kullanılmak üzere (gizli alanlar çözülmüş) ayarları döndürür. */
export async function getSettings<G extends SettingsGroup>(group: G): Promise<Settings<G>> {
  const raw = structuredClone(await loadRaw(group));
  for (const p of secretPaths[group] ?? []) {
    const v = getPath(raw, p);
    if (isEnc(v)) {
      try { setPath(raw, p, decrypt(v.__enc)); } catch { setPath(raw, p, ''); }
    }
  }
  return deepMerge(structuredClone(settingsDefaults[group]), raw) as Settings<G>;
}

/** Panele gönderilecek hali: gizli alanlar boş, yanında ipucu. */
export async function getSettingsForClient(group: SettingsGroup) {
  const raw = structuredClone(await loadRaw(group));
  const secrets: Record<string, { set: boolean; hint: string }> = {};
  for (const p of secretPaths[group] ?? []) {
    const v = getPath(raw, p);
    secrets[p] = isEnc(v) ? { set: true, hint: v.hint } : { set: false, hint: '' };
    setPath(raw, p, '');
  }
  const value = deepMerge(structuredClone(settingsDefaults[group]), raw);
  for (const p of secretPaths[group] ?? []) setPath(value, p, '');
  return { value, secrets };
}

/**
 * Ayarları günceller. Gizli alanlar için: dolu metin = yeni değer, null/undefined = mevcut kalsın, '' = sil.
 * Döndürdüğü değer, denetim kaydı için değişen anahtarların listesidir.
 */
export async function updateSettings(group: SettingsGroup, input: any, userId?: string | null): Promise<string[]> {
  const current = structuredClone(await loadRaw(group));
  const secretInputs = new Map<string, unknown>();
  const plainInput = structuredClone(input ?? {});
  for (const p of secretPaths[group] ?? []) {
    const v = getPath(plainInput, p);
    secretInputs.set(p, v);
    if (v !== undefined) setPath(plainInput, p, undefined);
  }
  const nextPlain = deepMerge(current, plainInput);
  // Doğrulama: gizli alanların yerine geçici boş metin koyarak tüm şemayı kontrol et
  const probe = deepMerge(structuredClone(settingsDefaults[group]), structuredClone(nextPlain));
  for (const p of secretPaths[group] ?? []) setPath(probe, p, '');
  const parsed = settingsSchemas[group].safeParse(probe);
  if (!parsed.success) {
    const issue = parsed.error.issues[0];
    const err = new Error(`Kaydedilemedi: ${issue.message}`) as Error & { statusCode?: number; code?: string; fields?: Record<string, string> };
    err.statusCode = 400;
    err.code = 'VALIDATION';
    // Panel her alanın altında kendi hatasını gösterir
    err.fields = Object.fromEntries(parsed.error.issues.slice(0, 20).map((i) => [i.path.join('.'), i.message]));
    throw err;
  }
  for (const [p, v] of secretInputs) {
    if (v === undefined || v === null) continue;
    if (v === '') setPath(nextPlain, p, '');
    else if (typeof v === 'string') setPath(nextPlain, p, { __enc: encrypt(v), hint: secretHint(v) } satisfies EncValue);
  }
  const cleaned = pruneUnknown(nextPlain, settingsSchemas[group]);
  const changed = diffKeys(current, cleaned);
  await db()`insert into settings (key, value, updated_at, updated_by) values (${group}, ${db().json(cleaned)}, now(), ${userId ?? null})
    on conflict (key) do update set value = excluded.value, updated_at = now(), updated_by = excluded.updated_by`;
  invalidateSettings(group);
  await publish({ t: 'settings.changed', group });
  return changed;
}

/** Şemada artık olmayan (eski sürümlerden kalan) alanları atar; şifreli değer nesnelerine dokunmaz. */
function pruneUnknown(v: any, schema: z.ZodTypeAny): any {
  if (schema instanceof z.ZodObject && v && typeof v === 'object' && !Array.isArray(v) && !isEnc(v)) {
    const out: any = {};
    for (const [k, sub] of Object.entries(schema.shape as Record<string, z.ZodTypeAny>)) if (k in v) out[k] = pruneUnknown(v[k], sub);
    return out;
  }
  return v;
}

function diffKeys(a: any, b: any, prefix = ''): string[] {
  const keys = new Set([...Object.keys(a ?? {}), ...Object.keys(b ?? {})]);
  const out: string[] = [];
  for (const k of keys) {
    const pa = a?.[k];
    const pb = b?.[k];
    const path = prefix ? `${prefix}.${k}` : k;
    if (isEnc(pa) || isEnc(pb)) {
      if (JSON.stringify(pa) !== JSON.stringify(pb)) out.push(path);
    } else if (pa && pb && typeof pa === 'object' && typeof pb === 'object' && !Array.isArray(pa)) {
      out.push(...diffKeys(pa, pb, path));
    } else if (JSON.stringify(pa) !== JSON.stringify(pb)) {
      out.push(path);
    }
  }
  return out;
}
