import { ProviderHttp } from './http';
import { getTemplate, effectiveConfig } from './registry';
import type { ProviderAdapter, RawTick } from './types';

/** Kaydedilmiş ya da taslak bir sağlayıcının bilgileri. */
export interface ProviderDef { id?: number; slug?: string; kind: string; config: Record<string, any>; credentials: Record<string, string>; spec?: any }

/**
 * Motor dışında kısa süreli bir adaptör örneği oluşturur (test, katalog, arama).
 * Motoru etkilemez; iş bitince stop() çağrılmalıdır.
 */
export function createAdapter(p: ProviderDef, opts: { onTick?: (t: RawTick[]) => void; logs?: string[]; perSecond?: number; timeoutMs?: number } = {}): ProviderAdapter {
  const t = getTemplate(p.kind);
  if (!t) throw new Error('Bilinmeyen sağlayıcı türü');
  const config = effectiveConfig(t, p.config ?? {});
  if (p.kind === 'generic') config.spec = p.spec;
  return t.create({
    providerId: p.id ?? 0, slug: p.slug ?? 'test', config, credentials: p.credentials ?? {},
    http: new ProviderHttp({ perSecond: opts.perSecond ?? 5 }, { timeoutMs: opts.timeoutMs ?? 20_000 }),
    log: (level, message) => { opts.logs?.push(`[${level}] ${message}`); },
    emit: (ticks) => opts.onTick?.(ticks),
    status: () => {},
  });
}

export const withTimeout = <T>(p: Promise<T>, ms: number, label: string) =>
  Promise.race([p, new Promise<T>((_, rej) => setTimeout(() => rej(new Error(`${label}: ${Math.round(ms / 1000)} sn içinde yanıt yok`)), ms))]);

/** Sağlayıcı hata mesajı anahtarı geri yansıtsa bile maskelenir. */
export function maskSecrets(text: string, credentials: Record<string, string> | undefined) {
  const secrets = Object.values(credentials ?? {}).filter((v): v is string => typeof v === 'string' && v.length >= 6);
  return secrets.reduce((t, sec) => t.split(sec).join('••••').split(encodeURIComponent(sec)).join('••••'), text);
}
