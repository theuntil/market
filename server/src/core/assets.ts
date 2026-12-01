/**
 * Varlık (birim) sözlüğü: para birimleri, değerli metaller ve başlıca kripto paralar.
 * Parite adları ("Dolar / Türk Lirası"), kur tablosu ve varsayılan renkler buradan gelir.
 */
export type AssetKind = 'fiat' | 'metal' | 'crypto';

export interface AssetInfo {
  code: string;
  /** Tam ad (kur tablosunda) */
  name: string;
  /** Parite adında kullanılan kısa ad */
  short: string;
  kind: AssetKind;
  /** Para simgesi (₺, $, € …) */
  sign?: string;
  color?: string;
  /** Kur tablosunda gösterilecek ondalık basamak (TRY karşılığı için) */
  precision?: number;
}

const A = (code: string, name: string, short: string, kind: AssetKind, extra: Partial<AssetInfo> = {}): AssetInfo => ({ code, name, short, kind, ...extra });

export const ASSETS: AssetInfo[] = [
  // Para birimleri (TCMB listesindekiler ve başlıcaları)
  A('TRY', 'Türk Lirası', 'Türk Lirası', 'fiat', { sign: '₺', color: '#E30A17' }),
  A('USD', 'ABD Doları', 'Dolar', 'fiat', { sign: '$', color: '#2E7D32', precision: 4 }),
  A('EUR', 'Euro', 'Euro', 'fiat', { sign: '€', color: '#1E40AF', precision: 4 }),
  A('GBP', 'İngiliz Sterlini', 'Sterlin', 'fiat', { sign: '£', color: '#7C3AED', precision: 4 }),
  A('CHF', 'İsviçre Frangı', 'İsviçre Frangı', 'fiat', { sign: 'Fr', color: '#D52B1E', precision: 4 }),
  A('JPY', 'Japon Yeni', 'Japon Yeni', 'fiat', { sign: '¥', color: '#BC002D', precision: 4 }),
  A('CAD', 'Kanada Doları', 'Kanada Doları', 'fiat', { sign: 'C$', color: '#C8102E', precision: 4 }),
  A('AUD', 'Avustralya Doları', 'Avustralya Doları', 'fiat', { sign: 'A$', color: '#00247D', precision: 4 }),
  A('NZD', 'Yeni Zelanda Doları', 'Yeni Zelanda Doları', 'fiat', { sign: 'NZ$', precision: 4 }),
  A('SEK', 'İsveç Kronu', 'İsveç Kronu', 'fiat', { sign: 'kr', color: '#006AA7', precision: 4 }),
  A('NOK', 'Norveç Kronu', 'Norveç Kronu', 'fiat', { sign: 'kr', color: '#BA0C2F', precision: 4 }),
  A('DKK', 'Danimarka Kronu', 'Danimarka Kronu', 'fiat', { sign: 'kr', color: '#C8102E', precision: 4 }),
  A('PLN', 'Polonya Zlotisi', 'Zloti', 'fiat', { sign: 'zł', precision: 4 }),
  A('CZK', 'Çek Korunası', 'Çek Korunası', 'fiat', { sign: 'Kč', precision: 4 }),
  A('HUF', 'Macar Forinti', 'Forint', 'fiat', { sign: 'Ft', precision: 4 }),
  A('RON', 'Rumen Leyi', 'Rumen Leyi', 'fiat', { sign: 'lei', precision: 4 }),
  A('BGN', 'Bulgar Levası', 'Bulgar Levası', 'fiat', { sign: 'лв', precision: 4 }),
  A('RUB', 'Rus Rublesi', 'Ruble', 'fiat', { sign: '₽', color: '#0039A6', precision: 4 }),
  A('UAH', 'Ukrayna Grivnası', 'Grivna', 'fiat', { sign: '₴', precision: 4 }),
  A('CNY', 'Çin Yuanı', 'Yuan', 'fiat', { sign: '¥', color: '#DE2910', precision: 4 }),
  A('HKD', 'Hong Kong Doları', 'Hong Kong Doları', 'fiat', { sign: 'HK$', precision: 4 }),
  A('SGD', 'Singapur Doları', 'Singapur Doları', 'fiat', { sign: 'S$', precision: 4 }),
  A('KRW', 'Güney Kore Wonu', 'Won', 'fiat', { sign: '₩', precision: 6 }),
  A('INR', 'Hindistan Rupisi', 'Rupi', 'fiat', { sign: '₹', precision: 4 }),
  A('PKR', 'Pakistan Rupisi', 'Pakistan Rupisi', 'fiat', { sign: '₨', precision: 4 }),
  A('IRR', 'İran Riyali', 'İran Riyali', 'fiat', { precision: 6 }),
  A('AZN', 'Azerbaycan Manatı', 'Manat', 'fiat', { sign: '₼', precision: 4 }),
  A('KZT', 'Kazak Tengesi', 'Tenge', 'fiat', { sign: '₸', precision: 4 }),
  A('GEL', 'Gürcü Larisi', 'Lari', 'fiat', { sign: '₾', precision: 4 }),
  A('SAR', 'Suudi Arabistan Riyali', 'Riyal', 'fiat', { sign: '﷼', color: '#006C35', precision: 4 }),
  A('AED', 'BAE Dirhemi', 'Dirhem', 'fiat', { sign: 'د.إ', precision: 4 }),
  A('QAR', 'Katar Riyali', 'Katar Riyali', 'fiat', { precision: 4 }),
  A('KWD', 'Kuveyt Dinarı', 'Kuveyt Dinarı', 'fiat', { precision: 4 }),
  A('BHD', 'Bahreyn Dinarı', 'Bahreyn Dinarı', 'fiat', { precision: 4 }),
  A('ILS', 'İsrail Şekeli', 'Şekel', 'fiat', { sign: '₪', precision: 4 }),
  A('EGP', 'Mısır Lirası', 'Mısır Lirası', 'fiat', { precision: 4 }),
  A('ZAR', 'Güney Afrika Randı', 'Rand', 'fiat', { sign: 'R', precision: 4 }),
  A('MXN', 'Meksika Pesosu', 'Meksika Pesosu', 'fiat', { precision: 4 }),
  A('BRL', 'Brezilya Reali', 'Real', 'fiat', { sign: 'R$', precision: 4 }),
  A('ARS', 'Arjantin Pesosu', 'Arjantin Pesosu', 'fiat', { precision: 4 }),
  A('XDR', 'Özel Çekme Hakkı (SDR)', 'SDR', 'fiat', { precision: 4 }),
  // Değerli metaller
  A('XAU', 'Altın (ons)', 'Ons Altın', 'metal', { color: '#C9A227', precision: 2 }),
  A('GAU', 'Gram Altın', 'Gram Altın', 'metal', { color: '#D4AF37', precision: 2 }),
  A('XAG', 'Gümüş (ons)', 'Ons Gümüş', 'metal', { color: '#9EA3AA', precision: 3 }),
  A('GAG', 'Gram Gümüş', 'Gram Gümüş', 'metal', { color: '#A8A9AD', precision: 3 }),
  A('XPT', 'Platin (ons)', 'Platin', 'metal', { color: '#8E9AAF', precision: 2 }),
  A('XPD', 'Paladyum (ons)', 'Paladyum', 'metal', { color: '#7F8C8D', precision: 2 }),
  // Kripto paralar
  A('BTC', 'Bitcoin', 'Bitcoin', 'crypto', { sign: '₿', color: '#F7931A', precision: 2 }),
  A('ETH', 'Ethereum', 'Ethereum', 'crypto', { sign: 'Ξ', color: '#627EEA', precision: 2 }),
  A('USDT', 'Tether', 'Tether', 'crypto', { color: '#26A17B', precision: 4 }),
  A('USDC', 'USD Coin', 'USD Coin', 'crypto', { color: '#2775CA', precision: 4 }),
  A('FDUSD', 'First Digital USD', 'FDUSD', 'crypto', { precision: 4 }),
  A('DAI', 'Dai', 'Dai', 'crypto', { color: '#F5AC37', precision: 4 }),
  A('BNB', 'BNB', 'BNB', 'crypto', { color: '#F3BA2F', precision: 2 }),
  A('SOL', 'Solana', 'Solana', 'crypto', { color: '#9945FF', precision: 2 }),
  A('XRP', 'XRP', 'XRP', 'crypto', { color: '#23292F', precision: 4 }),
  A('ADA', 'Cardano', 'Cardano', 'crypto', { color: '#0033AD', precision: 4 }),
  A('DOGE', 'Dogecoin', 'Dogecoin', 'crypto', { color: '#C2A633', precision: 5 }),
  A('TRX', 'TRON', 'TRON', 'crypto', { color: '#EF0027', precision: 4 }),
  A('TON', 'Toncoin', 'Toncoin', 'crypto', { color: '#0098EA', precision: 3 }),
  A('AVAX', 'Avalanche', 'Avalanche', 'crypto', { color: '#E84142', precision: 2 }),
  A('DOT', 'Polkadot', 'Polkadot', 'crypto', { color: '#E6007A', precision: 3 }),
  A('LINK', 'Chainlink', 'Chainlink', 'crypto', { color: '#2A5ADA', precision: 3 }),
  A('POL', 'Polygon', 'Polygon', 'crypto', { color: '#8247E5', precision: 4 }),
  A('LTC', 'Litecoin', 'Litecoin', 'crypto', { color: '#345D9D', precision: 2 }),
  A('BCH', 'Bitcoin Cash', 'Bitcoin Cash', 'crypto', { color: '#8DC351', precision: 2 }),
  A('SHIB', 'Shiba Inu', 'Shiba Inu', 'crypto', { color: '#E42D04', precision: 8 }),
  A('XLM', 'Stellar', 'Stellar', 'crypto', { precision: 4 }),
  A('ATOM', 'Cosmos', 'Cosmos', 'crypto', { precision: 3 }),
  A('NEAR', 'NEAR Protocol', 'NEAR', 'crypto', { precision: 3 }),
  A('APT', 'Aptos', 'Aptos', 'crypto', { precision: 3 }),
  A('ARB', 'Arbitrum', 'Arbitrum', 'crypto', { precision: 4 }),
  A('OP', 'Optimism', 'Optimism', 'crypto', { precision: 4 }),
  A('SUI', 'Sui', 'Sui', 'crypto', { precision: 4 }),
  A('PEPE', 'Pepe', 'Pepe', 'crypto', { precision: 10 }),
];

const BY_CODE = new Map(ASSETS.map((a) => [a.code, a]));

export const assetInfo = (code: string | null | undefined): AssetInfo | undefined => (code ? BY_CODE.get(code.toUpperCase()) : undefined);

/** Kripto karşılık birimleri (ör. BTCUSDT'deki USDT) — çapraz kur ararken USD gibi davranır. */
export const USD_LIKE = ['USDT', 'USDC', 'FDUSD', 'DAI'];

/** "Dolar / Türk Lirası" gibi okunur parite adı. Birimler bilinmiyorsa null. */
export function pairName(base: string, quote: string): string | null {
  const b = assetInfo(base);
  const q = assetInfo(quote);
  if (!b && !q) return null;
  return `${b?.short ?? base.toUpperCase()} / ${q?.short ?? quote.toUpperCase()}`;
}

/** Bir paritenin varsayılan rengi: baz varlığın rengi. */
export const defaultColor = (base: string): string | null => assetInfo(base)?.color ?? null;
