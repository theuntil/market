import { attachProvider, invalidateFacets, providersDueForSync, requestSync, syncCatalog } from '../core/universe';
import { db } from '../core/db';
import { logger } from '../core/logger';

/**
 * Katalog eşitleyici (yalnızca lider worker): sağlayıcıların sembol listelerini günde bir,
 * sağlayıcı eklenince/açılınca ve panelden istenince çeker. Aynı anda tek eşitleme çalışır.
 */
export function startCatalogScheduler(isLeader: () => boolean) {
  let running = false;
  let again = false;
  const run = async () => {
    if (!isLeader()) return;
    if (running) { again = true; return; }
    running = true;
    try {
      // Yarıda kalmış (worker yeniden başladı) eşitlemeler tekrar sıraya alınır
      await db()`update catalog_sync set status = 'pending' where status = 'running' and requested_at < now() - interval '20 minutes'`;
      for (let i = 0; i < 20; i++) {
        const due = await providersDueForSync();
        if (!due.length) break;
        await syncCatalog(due[0]);
        invalidateFacets();
      }
    } catch (e) {
      logger.warn({ err: (e as Error).message }, 'Katalog eşitleme hatası');
    } finally {
      running = false;
      if (again) { again = false; setTimeout(() => void run(), 1000); }
    }
  };
  const t = setInterval(() => void run(), 5 * 60_000);
  setTimeout(() => void run(), 20_000);
  return {
    stop: () => clearInterval(t),
    /** Panelden "Şimdi eşitle" */
    trigger: () => void run(),
    /** Sağlayıcı eklendi/açıldı/anahtarı değişti: kurallarla hemen bağla, listesi varsa eşitlemeyi sıraya al */
    async providerChanged(id?: number) {
      if (!id || !isLeader()) return;
      try {
        const [row] = await db()<{ enabled: boolean; synced_at: Date | null }[]>`select p.enabled, cs.synced_at from providers p left join catalog_sync cs on cs.provider_id = p.id where p.id = ${id}`;
        if (!row?.enabled) return;
        await attachProvider(id);
        if (!row.synced_at || Date.now() - new Date(row.synced_at).getTime() > 6 * 3600_000) { await requestSync(id); void run(); }
      } catch (e) {
        logger.warn({ err: (e as Error).message, provider: id }, 'Sağlayıcı bağlama hatası');
      }
    },
  };
}
