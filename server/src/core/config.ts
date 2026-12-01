import { hostname, cpus } from 'node:os';
import { z } from 'zod';

/**
 * Ortam değişkenleri. Tasarım gereği yalnızca altyapı bilgileri burada durur;
 * sağlayıcı anahtarları, comms-hub, Cloudflare ve IP API bilgileri panelden girilir
 * ve veritabanında MASTER_KEY ile şifreli saklanır.
 */
const schema = z.object({
  NODE_ENV: z.string().default('production'),
  DATABASE_URL: z.string().min(1, 'DATABASE_URL gerekli'),
  REDIS_URL: z.string().min(1, 'REDIS_URL gerekli'),
  // İsteğe bağlı: verilirse adresteki şifrenin yerine geçer (özel karakterli şifreler için; docker-compose böyle verir)
  DATABASE_PASSWORD: z.string().optional(),
  REDIS_PASSWORD: z.string().optional(),
  MASTER_KEY: z.string().min(32, 'MASTER_KEY en az 32 karakter olmalı (openssl rand -base64 48)'),
  LOG_LEVEL: z.string().default('info'),
  PORT: z.coerce.number().int().positive().optional(),
  HOST: z.string().default('0.0.0.0'),
  DATA_DIR: z.string().default('/data'),
  PANEL_DIST: z.string().default(''),
  GATEWAY_WORKERS: z.coerce.number().int().min(0).default(0),
  WORKER_MODE: z.enum(['all', 'engine', 'collector']).default('all'),
  COLLECTOR_PROVIDERS: z.string().default(''),
  DB_POOL: z.coerce.number().int().positive().default(10),
  INSTANCE_ID: z.string().default(''),
  TRUSTED_PROXIES: z.string().default(''),
});

export type AppConfig = z.infer<typeof schema> & { instanceId: string; gatewayWorkers: number; isDev: boolean };

let cached: AppConfig | null = null;

export function config(): AppConfig {
  if (cached) return cached;
  const parsed = schema.safeParse(process.env);
  if (!parsed.success) {
    const msg = parsed.error.issues.map((i) => `${i.path.join('.')}: ${i.message}`).join('\n');
    console.error(`Yapılandırma hatası:\n${msg}`);
    process.exit(1);
  }
  const c = parsed.data;
  const cpuCount = Math.max(1, cpus().length);
  cached = {
    ...c,
    instanceId: c.INSTANCE_ID || `${hostname()}-${process.pid}`,
    gatewayWorkers: c.GATEWAY_WORKERS > 0 ? c.GATEWAY_WORKERS : Math.min(4, Math.max(1, Math.floor(cpuCount / 2))),
    isDev: c.NODE_ENV !== 'production',
  };
  return cached;
}

/** Testler için önbelleği temizler. */
export function resetConfigForTests() {
  cached = null;
}
