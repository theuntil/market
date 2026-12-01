import { assetInfo } from './assets';

/**
 * Haber eşleştirme için otomatik anahtar kelimeler. Parite adı ve birim adlarından türetilir;
 * yanlış eşleşmeye açık kısa ya da gündelik kelimeler (sol, ada, near, link ...) bilerek eklenmez.
 * Panelde paritenin "Otomatik anahtar kelimeler" seçeneği kapatılarak devre dışı bırakılabilir.
 */
const SAFE_CODES = new Set(['BTC', 'ETH', 'XRP', 'BNB', 'LTC', 'TRX', 'XLM', 'XMR', 'BCH', 'USDT', 'USDC', 'DOGE', 'SHIB', 'AVAX', 'PEPE', 'TON']);
const RISKY_NAMES = new Set(['near', 'sui', 'pepe', 'dai', 'optimism', 'cosmos', 'polygon', 'stellar', 'avalanche', 'tron']);
const LEGAL_SUFFIX = /\b(a\.?\s?ş\.?|a\.?\s?o\.?|t\.?\s?a\.?\s?ş\.?|inc\.?|corp\.?|corporation|ltd\.?|limited|plc|s\.?a\.?|ag|n\.?v\.?|se|co\.?|company|holdings?|class [a-c]|common stock|ordinary shares)\s*$/i;
const COMMON_WORDS = new Set(['target', 'block', 'visa', 'shell', 'ford', 'apple', 'meta', 'snap', 'gap', 'match', 'carnival', 'progressive', 'general', 'united', 'american', 'international', 'global', 'first', 'energy', 'enerji', 'bank', 'banka', 'yatırım', 'holding', 'sanayi', 'ticaret', 'group', 'grup']);

const lower = (s: string) => s.toLocaleLowerCase('tr-TR');

function cleanCompany(name: string): string {
  let n = name.replace(/\s+/g, ' ').trim();
  for (let i = 0; i < 3; i++) { const next = n.replace(LEGAL_SUFFIX, '').replace(/[\s,.-]+$/, '').trim(); if (next === n) break; n = next; }
  return n;
}

export interface KeywordInput {
  code: string; name: string; short_name?: string | null; asset_class: string; base_asset?: string | null; quote_asset?: string | null; news_auto?: boolean | null;
}

export function autoKeywords(s: KeywordInput): string[] {
  if (s.news_auto === false) return [];
  const out = new Set<string>();
  const base = String(s.base_asset ?? '').toUpperCase();
  const quote = String(s.quote_asset ?? '').toUpperCase();
  const bi = assetInfo(base);
  const qi = assetInfo(quote);
  switch (s.asset_class) {
    case 'crypto': {
      if (bi?.kind === 'crypto') {
        if (bi.name.length >= 5 && !RISKY_NAMES.has(lower(bi.name))) out.add(bi.name);
        if (SAFE_CODES.has(base)) out.add(base);
      }
      break;
    }
    case 'forex': {
      if (!bi) break;
      if (quote === 'TRY') {
        out.add(bi.short);
        if (bi.name !== bi.short) out.add(bi.name);
        out.add(`${bi.short} kuru`);
        out.add(`${base}/TRY`);
        out.add(`${base}/TL`);
        out.add(`${bi.short}/TL`);
      } else if (qi) {
        out.add(`${base}/${quote}`);
        out.add(`${bi.short}/${qi.short}`);
        out.add(`${base}${quote}`);
      }
      break;
    }
    case 'metal': {
      const M: Record<string, string[]> = { XAU: ['altın', 'ons altın', 'altın fiyatları', 'gold'], GAU: ['gram altın'], XAG: ['gümüş', 'ons gümüş', 'silver'], GAG: ['gram gümüş'], XPT: ['platin', 'platinum'], XPD: ['paladyum', 'palladium'] };
      if (base === 'GAU' || base === 'GAG' || quote === 'USD' || quote === 'TRY') (M[base] ?? []).forEach((k) => out.add(k));
      else (M[base] ?? []).slice(0, 1).forEach((k) => out.add(`${k}/${qi?.short ?? quote}`));
      break;
    }
    case 'index': {
      const n = cleanCompany(s.name);
      if (n.length >= 4) out.add(n);
      break;
    }
    default: {
      const n = cleanCompany(s.name);
      const words = n.split(' ').filter(Boolean);
      if (n.length >= 4 && (words.length >= 2 || (n.length >= 5 && !COMMON_WORDS.has(lower(n))))) {
        if (!(words.length === 1 && COMMON_WORDS.has(lower(words[0])))) out.add(n);
      }
      const short = String(s.short_name ?? '').trim();
      if (short && short.toUpperCase() !== s.code.toUpperCase() && short.length >= 5 && !COMMON_WORDS.has(lower(short))) out.add(short);
    }
  }
  return [...out].filter((k) => k.trim().length >= 3);
}
