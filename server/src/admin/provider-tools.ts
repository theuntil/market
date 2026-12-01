import { getTemplate } from '../core/providers/registry';
import { createAdapter, maskSecrets, withTimeout, type ProviderDef } from '../core/providers/factory';
import type { CatalogItem, ProviderAdapter, RawTick } from '../core/providers/types';

/**
 * Panel araçları: bir sağlayıcıyı kaydetmeden önce/sonra test etmek, sembol aramak, katalog getirmek.
 * Admin servisinde geçici bir adaptör örneği oluşturulur; motoru etkilemez.
 */
export type DraftProvider = ProviderDef;

function makeAdapter(p: DraftProvider, onTick?: (t: RawTick[]) => void, logs?: string[]): ProviderAdapter {
  return createAdapter(p, { onTick, logs });
}

export interface TestStep { name: string; ok: boolean; ms: number; message: string; sample?: unknown }


export async function testProvider(p: DraftProvider, symbol: string): Promise<{ ok: boolean; steps: TestStep[]; logs: string[] }> {
  const t = getTemplate(p.kind);
  if (!t) throw new Error('Bilinmeyen sağlayıcı türü');
  const steps: TestStep[] = [];
  const logs: string[] = [];
  let firstTick: RawTick | null = null;
  const adapter = makeAdapter(p, (ticks) => { if (!firstTick) firstTick = ticks.find((x) => x.s.toUpperCase() === symbol.toUpperCase()) ?? ticks[0]; }, logs);
  const run = async (name: string, fn: () => Promise<{ message: string; sample?: unknown }>) => {
    const started = Date.now();
    try {
      const r = await fn();
      steps.push({ name, ok: true, ms: Date.now() - started, ...r });
    } catch (e) {
      steps.push({ name, ok: false, ms: Date.now() - started, message: (e as Error).message });
    }
  };
  try {
    if (adapter.fetchQuotes) {
      await run('Anlık fiyat', async () => {
        const ticks = await withTimeout(adapter.fetchQuotes!([symbol]), 25_000, 'Anlık fiyat');
        if (!ticks.length) throw new Error('Fiyat dönmedi (sembol yanlış olabilir)');
        const x = ticks[0];
        return { message: `${x.s}: ${x.p}${x.b ? ` (alış ${x.b} / satış ${x.a})` : ''} · ${new Date(x.t).toLocaleString('tr-TR', { timeZone: 'Europe/Istanbul' })}`, sample: x };
      });
    }
    if (adapter.fetchBars && t.capabilities.candles.length) {
      const res = t.capabilities.candles.includes('1d') ? '1d' : t.capabilities.candles[0];
      const span = res === '1d' ? 20 * 86400_000 : res === '1h' ? 3 * 86400_000 : 3 * 3600_000;
      await run(`Geçmiş mumlar (${res})`, async () => {
        const bars = await withTimeout(adapter.fetchBars!(symbol, res, Date.now() - span, Date.now()), 45_000, 'Geçmiş');
        if (!bars.length) throw new Error('Mum dönmedi');
        const last = bars[bars.length - 1];
        return { message: `${bars.length} mum · son: A ${last.o} Y ${last.h} D ${last.l} K ${last.c}`, sample: bars.slice(-3) };
      });
    }
    if (adapter.setStreamSymbols && t.capabilities.stream && p.config?.useStream !== false) {
      await run('Canlı akış', async () => {
        adapter.setStreamSymbols!([symbol]);
        const started = Date.now();
        while (!firstTick && Date.now() - started < 12_000) await new Promise((r) => setTimeout(r, 200));
        const ft = firstTick as RawTick | null;
        if (!ft) throw new Error('12 sn içinde akıştan fiyat gelmedi (piyasa kapalı veya plan izin vermiyor olabilir)');
        return { message: `${Date.now() - started} ms içinde ilk fiyat: ${ft.p}`, sample: ft };
      });
    }
  } finally {
    await adapter.stop?.().catch(() => {});
  }
  if (!steps.length) steps.push({ name: 'Test', ok: true, ms: 0, message: 'Bu sağlayıcı veri gönderen (push) türünde; test için botunuzdan bir fiyat gönderin.' });
  // Sağlayıcı hata mesajında anahtarı geri yansıtsa bile panelde görünmesin
  const mask = (text: string) => maskSecrets(text, p.credentials);
  const safeSteps = steps.map((st) => ({ ...st, message: mask(st.message), sample: st.sample === undefined ? undefined : JSON.parse(mask(JSON.stringify(st.sample))) }));
  return { ok: steps.every((s) => s.ok), steps: safeSteps, logs: logs.slice(-20).map(mask) };
}

const catalogCache = new Map<string, { at: number; items: CatalogItem[] }>();

export async function providerCatalog(p: DraftProvider & { id: number }, q: string): Promise<CatalogItem[]> {
  const adapter = makeAdapter(p);
  try {
    if (q && adapter.search) {
      const t = getTemplate(p.kind)!;
      if (!t.capabilities.catalog || !adapter.listSymbols) return await withTimeout(adapter.search(q), 30_000, 'Arama');
    }
    if (adapter.listSymbols) {
      const key = `${p.id}`;
      let hit = catalogCache.get(key);
      if (!hit || Date.now() - hit.at > 10 * 60_000) {
        hit = { at: Date.now(), items: await withTimeout(adapter.listSymbols(), 60_000, 'Katalog') };
        catalogCache.set(key, hit);
      }
      if (!q) return hit.items;
      const Q = q.toUpperCase();
      return hit.items.filter((x) => x.symbol.toUpperCase().includes(Q) || (x.name ?? '').toUpperCase().includes(Q) || x.base === Q);
    }
    if (adapter.search && q) return await withTimeout(adapter.search(q), 30_000, 'Arama');
    return [];
  } finally {
    await adapter.stop?.().catch(() => {});
  }
}
