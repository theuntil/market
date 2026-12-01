import { db } from '../core/db';
import { encryptJson } from '../core/crypto';
import { getSettings } from '../core/settings';
import { enqueue } from '../core/queues';
import { publish } from '../core/bus';

/**
 * Başlangıç paketi: anahtarsız ücretsiz kaynaklar + en çok kullanılan pariteler + gram altın gibi sentetikler.
 * Kurulum sihirbazında isteğe bağlıdır; her şey sonradan panelden değiştirilebilir/silinebilir.
 */
type Src = Partial<Record<'tradingview' | 'binance' | 'yahoo' | 'tcmb', string>>;
interface StarterSymbol {
  code: string; name: string; short: string; cls: string; exchange?: string; base?: string; quote?: string; currency?: string; precision: number;
  src?: Src; formula?: string; keywords?: string[]; color?: string;
}

const S: StarterSymbol[] = [
  { code: 'BTCUSDT', name: 'Bitcoin / Tether', short: 'BTC', cls: 'crypto', exchange: 'BINANCE', base: 'BTC', quote: 'USDT', currency: 'USDT', precision: 2, src: { binance: 'BTCUSDT', tradingview: 'BINANCE:BTCUSDT' }, keywords: ['bitcoin', 'BTC'], color: '#F7931A' },
  { code: 'ETHUSDT', name: 'Ethereum / Tether', short: 'ETH', cls: 'crypto', exchange: 'BINANCE', base: 'ETH', quote: 'USDT', currency: 'USDT', precision: 2, src: { binance: 'ETHUSDT', tradingview: 'BINANCE:ETHUSDT' }, keywords: ['ethereum', 'ether'], color: '#627EEA' },
  { code: 'BNBUSDT', name: 'BNB / Tether', short: 'BNB', cls: 'crypto', exchange: 'BINANCE', base: 'BNB', quote: 'USDT', currency: 'USDT', precision: 2, src: { binance: 'BNBUSDT', tradingview: 'BINANCE:BNBUSDT' }, color: '#F3BA2F' },
  { code: 'SOLUSDT', name: 'Solana / Tether', short: 'SOL', cls: 'crypto', exchange: 'BINANCE', base: 'SOL', quote: 'USDT', currency: 'USDT', precision: 2, src: { binance: 'SOLUSDT', tradingview: 'BINANCE:SOLUSDT' }, keywords: ['solana'], color: '#9945FF' },
  { code: 'XRPUSDT', name: 'XRP / Tether', short: 'XRP', cls: 'crypto', exchange: 'BINANCE', base: 'XRP', quote: 'USDT', currency: 'USDT', precision: 4, src: { binance: 'XRPUSDT', tradingview: 'BINANCE:XRPUSDT' }, keywords: ['ripple'], color: '#23292F' },
  { code: 'DOGEUSDT', name: 'Dogecoin / Tether', short: 'DOGE', cls: 'crypto', exchange: 'BINANCE', base: 'DOGE', quote: 'USDT', currency: 'USDT', precision: 5, src: { binance: 'DOGEUSDT', tradingview: 'BINANCE:DOGEUSDT' }, keywords: ['dogecoin'], color: '#C2A633' },
  { code: 'BTCTRY', name: 'Bitcoin / Türk Lirası', short: 'BTC/TRY', cls: 'crypto', exchange: 'BINANCE', base: 'BTC', quote: 'TRY', currency: 'TRY', precision: 0, src: { binance: 'BTCTRY', tradingview: 'BINANCE:BTCTRY' }, color: '#F7931A' },
  { code: 'USDTTRY', name: 'Tether / Türk Lirası', short: 'USDT/TRY', cls: 'crypto', exchange: 'BINANCE', base: 'USDT', quote: 'TRY', currency: 'TRY', precision: 3, src: { binance: 'USDTTRY', tradingview: 'BINANCE:USDTTRY' }, color: '#26A17B' },
  { code: 'USDTRY', name: 'Dolar / Türk Lirası', short: 'USD/TRY', cls: 'forex', base: 'USD', quote: 'TRY', currency: 'TRY', precision: 4, src: { tradingview: 'FX_IDC:USDTRY', yahoo: 'USDTRY=X', tcmb: 'USD' }, keywords: ['dolar', 'dolar/TL', 'USD/TRY', 'dolar kuru'], color: '#2E7D32' },
  { code: 'EURTRY', name: 'Euro / Türk Lirası', short: 'EUR/TRY', cls: 'forex', base: 'EUR', quote: 'TRY', currency: 'TRY', precision: 4, src: { tradingview: 'FX_IDC:EURTRY', yahoo: 'EURTRY=X', tcmb: 'EUR' }, keywords: ['euro', 'avro', 'EUR/TRY'], color: '#1565C0' },
  { code: 'GBPTRY', name: 'Sterlin / Türk Lirası', short: 'GBP/TRY', cls: 'forex', base: 'GBP', quote: 'TRY', currency: 'TRY', precision: 4, src: { tradingview: 'FX_IDC:GBPTRY', yahoo: 'GBPTRY=X', tcmb: 'GBP' }, keywords: ['sterlin'], color: '#6A1B9A' },
  { code: 'EURUSD', name: 'Euro / Dolar', short: 'EUR/USD', cls: 'forex', base: 'EUR', quote: 'USD', currency: 'USD', precision: 5, src: { tradingview: 'FX:EURUSD', yahoo: 'EURUSD=X' }, keywords: ['parite', 'EUR/USD'], color: '#1565C0' },
  { code: 'GBPUSD', name: 'Sterlin / Dolar', short: 'GBP/USD', cls: 'forex', base: 'GBP', quote: 'USD', currency: 'USD', precision: 5, src: { tradingview: 'FX:GBPUSD', yahoo: 'GBPUSD=X' }, color: '#6A1B9A' },
  { code: 'USDJPY', name: 'Dolar / Japon Yeni', short: 'USD/JPY', cls: 'forex', base: 'USD', quote: 'JPY', currency: 'JPY', precision: 3, src: { tradingview: 'FX:USDJPY', yahoo: 'USDJPY=X' }, color: '#C62828' },
  { code: 'XAUUSD', name: 'Ons Altın / Dolar', short: 'Ons Altın', cls: 'metal', base: 'XAU', quote: 'USD', currency: 'USD', precision: 2, src: { tradingview: 'OANDA:XAUUSD' }, keywords: ['altın', 'ons altın', 'gold', 'altın fiyatları'], color: '#D4AF37' },
  { code: 'XAGUSD', name: 'Ons Gümüş / Dolar', short: 'Ons Gümüş', cls: 'metal', base: 'XAG', quote: 'USD', currency: 'USD', precision: 3, src: { tradingview: 'OANDA:XAGUSD' }, keywords: ['gümüş', 'silver'], color: '#9E9E9E' },
  { code: 'GAUTRY', name: 'Gram Altın / TL', short: 'Gram Altın', cls: 'metal', base: 'GAU', quote: 'TRY', currency: 'TRY', precision: 2, formula: 'XAUUSD * USDTRY / 31.1034768', keywords: ['gram altın'], color: '#D4AF37' },
  { code: 'GAGTRY', name: 'Gram Gümüş / TL', short: 'Gram Gümüş', cls: 'metal', base: 'GAG', quote: 'TRY', currency: 'TRY', precision: 2, formula: 'XAGUSD * USDTRY / 31.1034768', keywords: ['gram gümüş'], color: '#9E9E9E' },
  { code: 'XAUEUR', name: 'Ons Altın / Euro', short: 'Altın/EUR', cls: 'metal', base: 'XAU', quote: 'EUR', currency: 'EUR', precision: 2, formula: 'XAUUSD / EURUSD', color: '#D4AF37' },
  { code: 'XAUGBP', name: 'Ons Altın / Sterlin', short: 'Altın/GBP', cls: 'metal', base: 'XAU', quote: 'GBP', currency: 'GBP', precision: 2, formula: 'XAUUSD / GBPUSD', color: '#D4AF37' },
  { code: 'BRENT', name: 'Brent Petrol', short: 'Brent', cls: 'commodity', currency: 'USD', precision: 2, src: { tradingview: 'TVC:UKOIL', yahoo: 'BZ=F' }, keywords: ['brent', 'petrol'], color: '#37474F' },
  { code: 'WTI', name: 'WTI Ham Petrol', short: 'WTI', cls: 'commodity', currency: 'USD', precision: 2, src: { tradingview: 'TVC:USOIL', yahoo: 'CL=F' }, keywords: ['WTI', 'ham petrol'], color: '#37474F' },
  { code: 'XU100', name: 'BIST 100 Endeksi', short: 'BIST 100', cls: 'index', exchange: 'BIST', currency: 'TRY', precision: 2, src: { tradingview: 'BIST:XU100', yahoo: 'XU100.IS' }, keywords: ['BIST 100', 'Borsa İstanbul', 'borsa'], color: '#E30A17' },
  { code: 'SPX', name: 'S&P 500 Endeksi', short: 'S&P 500', cls: 'index', exchange: 'SP', currency: 'USD', precision: 2, src: { tradingview: 'SP:SPX', yahoo: '^GSPC' }, keywords: ['S&P 500'], color: '#0D47A1' },
  { code: 'NDX', name: 'Nasdaq 100 Endeksi', short: 'Nasdaq 100', cls: 'index', exchange: 'NASDAQ', currency: 'USD', precision: 2, src: { tradingview: 'NASDAQ:NDX', yahoo: '^NDX' }, keywords: ['Nasdaq'], color: '#0D47A1' },
  { code: 'DXY', name: 'Dolar Endeksi', short: 'DXY', cls: 'index', exchange: 'ICE', currency: 'USD', precision: 3, src: { tradingview: 'TVC:DXY', yahoo: 'DX-Y.NYB' }, keywords: ['dolar endeksi', 'DXY'], color: '#2E7D32' },
  ...['THYAO:Türk Hava Yolları:THY', 'ASELS:Aselsan:', 'GARAN:Garanti BBVA:Garanti', 'AKBNK:Akbank:', 'BIMAS:BİM Mağazalar:BİM', 'EREGL:Ereğli Demir Çelik:Erdemir', 'KCHOL:Koç Holding:', 'SISE:Şişecam:', 'TUPRS:Tüpraş:', 'FROTO:Ford Otosan:'].map((x): StarterSymbol => {
    const [code, name, alias] = x.split(':');
    return { code, name, short: code, cls: 'bist', exchange: 'BIST', currency: 'TRY', precision: 2, src: { tradingview: `BIST:${code}`, yahoo: `${code}.IS` }, keywords: [name, ...(alias ? [alias] : [])] };
  }),
  ...['AAPL:Apple', 'MSFT:Microsoft', 'NVDA:NVIDIA', 'TSLA:Tesla', 'AMZN:Amazon', 'GOOGL:Alphabet'].map((x): StarterSymbol => {
    const [code, name] = x.split(':');
    return { code, name, short: code, cls: 'stock', exchange: 'NASDAQ', currency: 'USD', precision: 2, src: { tradingview: `NASDAQ:${code}`, yahoo: code }, keywords: [name] };
  }),
];

const PROVIDERS: { kind: keyof Src; name: string; mode: 'always' | 'fallback'; priority: number; description: string }[] = [
  { kind: 'binance', name: 'Binance', mode: 'always', priority: 10, description: 'Kripto için birincil kaynak (milisaniyelik akış).' },
  { kind: 'tradingview', name: 'TradingView (bot)', mode: 'always', priority: 20, description: 'Sunucumuzda çalışan TradingView-API botu.' },
  { kind: 'yahoo', name: 'Yahoo Finance', mode: 'always', priority: 30, description: 'Hisse, endeks ve döviz için yedek kaynak.' },
  { kind: 'tcmb', name: 'TCMB Günlük Kurlar', mode: 'fallback', priority: 40, description: 'TL kurları için son çare kaynak.' },
];

export async function installStarter(userId: string | null) {
  const sql = db();
  const pids: Partial<Record<keyof Src, number>> = {};
  for (const p of PROVIDERS) {
    const [row] = await sql<{ id: number }[]>`insert into providers (slug, kind, name, description, enabled, priority, mode, config, credentials_enc)
      values (${p.kind}, ${p.kind}, ${p.name}, ${p.description}, true, ${p.priority}, ${p.mode}, '{}', ${encryptJson({})})
      on conflict (slug) do update set slug = excluded.slug returning id`;
    pids[p.kind] = row.id;
  }
  const ids: number[] = [];
  let sort = 0;
  for (const s of S) {
    const [row] = await sql<{ id: number }[]>`insert into symbols (code, name, short_name, asset_class, exchange, base_asset, quote_asset, currency, price_precision, keywords, color, is_synthetic, formula, sort)
      values (${s.code}, ${s.name}, ${s.short}, ${s.cls}, ${s.exchange ?? ''}, ${s.base ?? ''}, ${s.quote ?? ''}, ${s.currency ?? ''}, ${s.precision}, ${s.keywords ?? []}, ${s.color ?? null}, ${!!s.formula}, ${s.formula ?? null}, ${sort++})
      on conflict (code) do nothing returning id`;
    if (!row) continue;
    ids.push(row.id);
    for (const [kind, ps] of Object.entries(s.src ?? {})) {
      const pid = pids[kind as keyof Src];
      if (pid && ps) await sql`insert into symbol_sources (symbol_id, provider_id, provider_symbol) values (${row.id}, ${pid}, ${ps}) on conflict do nothing`;
    }
  }
  await sql`insert into news_sources (slug, kind, name, enabled, config, poll_seconds, language) values
    ('yahoo-haber', 'yahoo', 'Yahoo Finance haberleri', true, '{"region":"US","lang":"en-US"}', 900, 'en'),
    ('gdelt-turkce', 'gdelt', 'GDELT (Türkçe ekonomi)', true, ${sql.json({ query: '(borsa OR dolar OR altın OR enflasyon OR faiz) sourcelang:turkish', max: 50 })}, 900, 'tr')
    on conflict (slug) do nothing`;
  await publish({ t: 'providers.changed' });
  await publish({ t: 'symbols.changed' });
  // Geçmiş doldurma: önce sentetik olmayanlar, sentetikler en sonda (bağımlı veriler hazır olsun)
  const d = await getSettings('data');
  if (d.backfill.auto) {
    const rows = await sql<{ id: number; is_synthetic: boolean }[]>`select id, is_synthetic from symbols where id = any(${ids}::int[]) order by is_synthetic, id`;
    for (const r of rows) await queueDefaultBackfill(r.id, userId, r.is_synthetic ? 15 * 60_000 : 0);
  }
  return { providers: Object.keys(pids).length, symbols: ids.length };
}

/** Ayarlardaki varsayılan derinliklerle geçmiş doldurma işleri oluşturur. */
export async function queueDefaultBackfill(symbolId: number, userId: string | null, delayMs = 0) {
  const d = await getSettings('data');
  const now = Date.now();
  const plan: [string, number][] = [];
  if (d.backfill.years1d > 0) plan.push(['1d', now - d.backfill.years1d * 365 * 86400_000]);
  if (d.backfill.days1h > 0) plan.push(['1h', now - d.backfill.days1h * 86400_000]);
  if (d.backfill.days1m > 0) plan.push(['1m', now - d.backfill.days1m * 86400_000]);
  for (const [res, from] of plan) {
    const [job] = await db()<{ id: string }[]>`insert into backfill_jobs (symbol_id, resolution, from_ts, to_ts, reason, requested_by) values (${symbolId}, ${res}, ${new Date(from)}, ${new Date(now)}, 'auto', ${userId}) returning id`;
    await enqueue('backfill', 'auto', { jobId: job.id }, { delay: delayMs, attempts: 2, backoff: { type: 'exponential', delay: 60_000 } });
  }
}
