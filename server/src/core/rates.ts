import { ASSETS, USD_LIKE, assetInfo } from './assets';

/**
 * Kur hesaplama: doğrudan parite (USDTRY), ters parite (TRYUSD → 1/x) ya da ara birim üzerinden çapraz kur
 * (GBP → USD → TRY). Kripto karşılık birimleri (USDT…) başka yol yoksa USD'ye eşit kabul edilir.
 */
export interface PricePoint { p: number; pc: number | null; t: number }
export type PriceFn = (code: string) => Promise<PricePoint | null>;

export interface RateResult { rate: number; prev: number | null; path: string[]; t: number }

const VIA = ['USD', 'USDT', 'EUR', 'TRY'];

async function direct(a: string, b: string, price: PriceFn): Promise<RateResult | null> {
  const d = await price(`${a}${b}`);
  if (d && d.p > 0) return { rate: d.p, prev: d.pc && d.pc > 0 ? d.pc : null, path: [`${a}${b}`], t: d.t };
  const inv = await price(`${b}${a}`);
  if (inv && inv.p > 0) return { rate: 1 / inv.p, prev: inv.pc && inv.pc > 0 ? 1 / inv.pc : null, path: [`${b}${a} (ters)`], t: inv.t };
  return null;
}

function chain(a: RateResult, b: RateResult): RateResult {
  return { rate: a.rate * b.rate, prev: a.prev != null && b.prev != null ? a.prev * b.prev : null, path: [...a.path, ...b.path], t: Math.min(a.t, b.t) };
}

export async function crossRate(from: string, to: string, price: PriceFn): Promise<RateResult | null> {
  if (from === to) return { rate: 1, prev: 1, path: [], t: Date.now() };
  const d = await direct(from, to, price);
  if (d) return d;
  for (const via of VIA) {
    if (via === from || via === to) continue;
    const a = await direct(from, via, price);
    const b = a ? await direct(via, to, price) : null;
    if (a && b) return chain(a, b);
  }
  // Son çare: kripto dolarlar (USDT, USDC…) USD'ye eşit kabul edilir (ör. BTCUSDT ve USDTRY varken BTC → TRY)
  const ident: RateResult = { rate: 1, prev: 1, path: [], t: Date.now() };
  for (const x of USD_LIKE) {
    // from → x ≈ USD → to
    if (to !== x) {
      const a = from === x ? ident : await direct(from, x, price);
      const b = a ? (to === 'USD' ? ident : await direct('USD', to, price)) : null;
      if (a && b) return chain(chain(a, { ...ident, path: [`${x}≈USD`] }), b);
    }
    // from → USD ≈ x → to
    if (from !== x) {
      const a = from === 'USD' ? ident : await direct(from, 'USD', price);
      const b = a ? (to === x ? ident : await direct(x, to, price)) : null;
      if (a && b) return chain(chain(a, { ...ident, path: [`USD≈${x}`] }), b);
    }
  }
  return null;
}

export interface BoardRow {
  asset: string; name: string; kind: string; sign: string | null; color: string | null;
  rate: number; changePct: number | null; path: string[]; time: number; precision: number;
}

const ORDER = new Map(ASSETS.map((a, i) => [a.code, i]));

/** Varlıkların bir birim karşılığındaki değerleri (ör. her birimin TL karşılığı). */
export async function ratesBoard(quote: string, assets: string[], priceFn: PriceFn): Promise<BoardRow[]> {
  const out: BoardRow[] = [];
  // Aynı hesaplamada aynı fiyat bir kez okunur
  const memo = new Map<string, Promise<PricePoint | null>>();
  const price: PriceFn = (code) => { let v = memo.get(code); if (!v) { v = priceFn(code); memo.set(code, v); } return v; };
  const Q = quote.toUpperCase();
  for (const code of [...new Set(assets.map((a) => a.toUpperCase()))]) {
    if (code === Q) continue;
    const r = await crossRate(code, Q, price);
    if (!r) continue;
    const info = assetInfo(code);
    const precision = r.rate >= 1000 ? 2 : r.rate >= 1 ? Math.max(info?.precision ?? 4, 2) : r.rate >= 0.01 ? 6 : 8;
    out.push({
      asset: code, name: info?.name ?? code, kind: info?.kind ?? 'other', sign: info?.sign ?? null, color: info?.color ?? null,
      rate: Number(r.rate.toPrecision(10)), changePct: r.prev ? Number((((r.rate - r.prev) / r.prev) * 100).toFixed(4)) : null,
      path: r.path, time: r.t, precision,
    });
  }
  const kindOrder: Record<string, number> = { fiat: 0, metal: 1, crypto: 2, other: 3 };
  return out.sort((a, b) => (kindOrder[a.kind] ?? 9) - (kindOrder[b.kind] ?? 9) || (ORDER.get(a.asset) ?? 999) - (ORDER.get(b.asset) ?? 999) || a.asset.localeCompare(b.asset));
}

export const DEFAULT_BOARD = ['USD', 'EUR', 'GBP', 'CHF', 'JPY', 'SAR', 'AED', 'RUB', 'CNY', 'XAU', 'GAU', 'XAG', 'BTC', 'ETH'];
