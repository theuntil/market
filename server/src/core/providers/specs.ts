import { createGenericAdapter, type GenericSpec } from './generic';
import type { CanonicalSymbol, FieldDef, ProviderTemplate } from './types';

/**
 * Hazır sağlayıcı şablonları (bildirimsel). Panelden "Sağlayıcı ekle" → şablon seç → anahtarı gir.
 * Adresler değişirse kod güncellemeden sağlayıcı ayarlarından "Taban adres" değiştirilebilir.
 */
type Meta = Omit<ProviderTemplate, 'create' | 'capabilities'> & { spec: GenericSpec };

const key = (label = 'API anahtarı', help?: string): FieldDef => ({ key: 'apiKey', label, type: 'secret', required: true, help });
const baseUrlField = (def: string): FieldDef => ({ key: 'baseUrl', label: 'Taban adres', type: 'url', default: def, help: 'Sağlayıcı adres değiştirirse buradan güncelleyin' });

function tpl(m: Meta): ProviderTemplate {
  const { spec, ...meta } = m;
  return {
    ...meta,
    capabilities: {
      quotes: !!spec.quotes,
      stream: !!spec.stream,
      candles: spec.bars ? (Object.keys(spec.bars.intervals) as any) : [],
      search: !!spec.search || !!spec.catalog,
      catalog: !!spec.catalog,
    },
    create(ctx) {
      const s: GenericSpec = { ...spec, baseUrl: ctx.config.baseUrl || spec.baseUrl };
      return createGenericAdapter(ctx, s);
    },
  };
}

const usStock = (s: CanonicalSymbol) => (s.assetClass === 'stock' || s.assetClass === 'etf') && ['NASDAQ', 'NYSE', 'AMEX', 'ARCA', ''].includes(s.exchange);
const cryptoPair = (sep: string, quotes = ['USDT', 'USDC', 'USD', 'EUR', 'BTC', 'ETH', 'TRY']) => (s: CanonicalSymbol) =>
  s.assetClass === 'crypto' && s.base && quotes.includes(s.quote) ? `${s.base}${sep}${s.quote}` : null;

const KLINE = { t: '[0]', o: '[1]', h: '[2]', l: '[3]', c: '[4]', v: '[5]', timeUnit: 'ms' as const };

const COINGECKO_IDS: Record<string, string> = {
  BTC: 'bitcoin', ETH: 'ethereum', BNB: 'binancecoin', SOL: 'solana', XRP: 'ripple', ADA: 'cardano', DOGE: 'dogecoin', TRX: 'tron',
  AVAX: 'avalanche-2', DOT: 'polkadot', LINK: 'chainlink', LTC: 'litecoin', USDT: 'tether', USDC: 'usd-coin', TON: 'the-open-network',
  SHIB: 'shiba-inu', XLM: 'stellar', ATOM: 'cosmos', BCH: 'bitcoin-cash', NEAR: 'near', APT: 'aptos', ARB: 'arbitrum', OP: 'optimism', SUI: 'sui',
};

export const specTemplates: ProviderTemplate[] = [
  tpl({
    kind: 'istfin', name: 'istfin', description: 'Borsa İstanbul hisseleri, endeksler, temel veriler ve KAP bildirimleri. Canlı planda fiyat gerçek zamanlı.',
    website: 'https://istfin.com', docsUrl: 'https://api.istfin.com/docs', categories: ['bist', 'index'], pricing: 'paid', keyless: false, verified: true, color: '#E30A17',
    credentialFields: [key('API anahtarı', 'istfin panelinde oluşturulan istfin_live_... anahtarı')],
    configFields: [baseUrlField('https://api.istfin.com')],
    defaults: { mode: 'always', pollSeconds: 15, rate: { perSecond: 2, perMinute: 60 } },
    maxHistoryDays: { '1m': 365, '1h': 3650, '1d': 9000 },
    symbolHint: 'THYAO', symbolHelp: 'Ek almadan BIST kodu: THYAO, GARAN',
    autoMap: (s) => (s.assetClass === 'bist' ? s.code : null),
    spec: {
      baseUrl: 'https://api.istfin.com',
      headers: { Authorization: 'Bearer {cred.apiKey}' },
      quotes: { path: '/v1/quotes?symbols={symbols}', batch: 100, list: 'data', map: { symbol: 'symbol', price: 'price', volume: 'volume', time: 'asOf', timeUnit: 'iso' } },
      bars: { path: '/v1/bars/{symbol}?interval={interval}&from={fromIso}&to={toIso}&limit={limit}', intervals: { '1m': '1m', '1h': '1h', '1d': '1d' }, limit: 5000, list: 'data', map: { t: 't', o: 'o', h: 'h', l: 'l', c: 'c', v: 'v', timeUnit: 's' } },
      search: { path: '/v1/symbols?search={q}', list: 'data', map: { symbol: 'symbol', name: 'name' } },
      catalog: { path: '/v1/symbols', list: 'data', map: { symbol: 'symbol', name: 'name' } },
    },
  }),
  tpl({
    kind: 'finnhub', name: 'Finnhub', description: 'ABD hisseleri, forex ve kripto. Ücretsiz planda gerçek zamanlı işlem akışı (WebSocket) ve anlık fiyat.',
    website: 'https://finnhub.io', docsUrl: 'https://finnhub.io/docs/api', categories: ['stock', 'forex', 'crypto'], pricing: 'freemium', keyless: false, verified: false, color: '#1DB954',
    credentialFields: [key()], configFields: [baseUrlField('https://finnhub.io/api/v1')],
    defaults: { mode: 'fallback', pollSeconds: 30, rate: { perSecond: 25, perMinute: 60 } },
    symbolHint: 'AAPL', symbolHelp: 'AAPL, BINANCE:BTCUSDT, OANDA:EUR_USD',
    autoMap: (s) => (usStock(s) ? s.code : s.assetClass === 'crypto' && s.base && s.quote ? `BINANCE:${s.base}${s.quote}` : s.assetClass === 'forex' ? `OANDA:${s.base}_${s.quote}` : null),
    spec: {
      baseUrl: 'https://finnhub.io/api/v1', query: { token: '{cred.apiKey}' },
      quotes: { path: '/quote?symbol={symbol}', map: { price: 'c', time: 't', timeUnit: 's' } },
      bars: { path: '/stock/candle?symbol={symbol}&resolution={interval}&from={fromS}&to={toS}', intervals: { '1m': '1', '1h': '60', '1d': 'D' }, limit: 5000, columnar: true, map: { t: 't', o: 'o', h: 'h', l: 'l', c: 'c', v: 'v', timeUnit: 's' } },
      stream: {
        url: 'wss://ws.finnhub.io?token={cred.apiKey}', subscribe: '{"type":"subscribe","symbol":"{symbol}"}', unsubscribe: '{"type":"unsubscribe","symbol":"{symbol}"}', batch: 1,
        filter: { path: 'type', equals: 'trade' }, list: 'data', map: { symbol: 's', price: 'p', size: 'v', time: 't', timeUnit: 'ms' },
      },
      search: { path: '/search?q={q}', list: 'result', map: { symbol: 'symbol', name: 'description', type: 'type' } },
    },
  }),
  tpl({
    kind: 'massive', name: 'Massive (Polygon.io)', description: 'ABD hisse, opsiyon, endeks, forex ve kripto. Polygon.io Ekim 2025\'te Massive adını aldı; api.polygon.io da çalışır.',
    website: 'https://massive.com', docsUrl: 'https://massive.com/docs', categories: ['stock', 'etf', 'index'], pricing: 'freemium', keyless: false, verified: false, color: '#5F5CFF',
    credentialFields: [key()], configFields: [baseUrlField('https://api.massive.com'), { key: 'wsUrl', label: 'WebSocket adresi', type: 'url', default: 'wss://socket.massive.com/stocks' }],
    defaults: { mode: 'fallback', pollSeconds: 30, rate: { perMinute: 5 } },
    symbolHint: 'AAPL', autoMap: (s) => (usStock(s) ? s.code : null),
    spec: {
      baseUrl: 'https://api.massive.com', query: { apiKey: '{cred.apiKey}' },
      quotes: { path: '/v2/snapshot/locale/us/markets/stocks/tickers?tickers={symbols}', batch: 50, list: 'tickers', map: { symbol: 'ticker', price: 'lastTrade.p', volume: 'day.v', time: 'lastTrade.t', timeUnit: 'ns' } },
      bars: { path: '/v2/aggs/ticker/{symbol}/range/{raw.interval}/{fromMs}/{toMs}?adjusted=true&sort=asc&limit=50000', intervals: { '1m': '1/minute', '1h': '1/hour', '1d': '1/day' }, limit: 50000, list: 'results', map: { t: 't', o: 'o', h: 'h', l: 'l', c: 'c', v: 'v', timeUnit: 'ms' } },
      stream: {
        url: '{config.wsUrl}', onOpen: ['{"action":"auth","params":"{cred.apiKey}"}'], subscribe: '{"action":"subscribe","params":"{items}"}', unsubscribe: '{"action":"unsubscribe","params":"{items}"}',
        item: 'T.{symbol}', sep: ',', batch: 100, filter: { path: 'ev', equals: 'T' }, map: { symbol: 'sym', price: 'p', size: 's', time: 't', timeUnit: 'ms' },
      },
      search: { path: '/v3/reference/tickers?search={q}&active=true&limit=30', list: 'results', map: { symbol: 'ticker', name: 'name', type: 'market', exchange: 'primary_exchange', currency: 'currency_name' } },
    },
  }),
  tpl({
    kind: 'alpaca', name: 'Alpaca Market Data', description: 'ABD hisseleri ve kripto; ücretsiz IEX akışı, ücretli SIP. REST + WebSocket.',
    website: 'https://alpaca.markets', docsUrl: 'https://docs.alpaca.markets/docs/about-market-data-api', categories: ['stock', 'etf'], pricing: 'freemium', keyless: false, verified: false, color: '#FFD600',
    credentialFields: [{ key: 'keyId', label: 'API Key ID', type: 'secret', required: true }, { key: 'secret', label: 'Secret Key', type: 'secret', required: true }],
    configFields: [baseUrlField('https://data.alpaca.markets'), { key: 'feed', label: 'Veri akışı', type: 'select', default: 'iex', options: [{ value: 'iex', label: 'IEX (ücretsiz)' }, { value: 'sip', label: 'SIP (ücretli, tüm borsalar)' }] }],
    defaults: { mode: 'fallback', pollSeconds: 20, rate: { perMinute: 200 } },
    symbolHint: 'AAPL', autoMap: (s) => (usStock(s) ? s.code : null),
    spec: {
      baseUrl: 'https://data.alpaca.markets', headers: { 'APCA-API-KEY-ID': '{cred.keyId}', 'APCA-API-SECRET-KEY': '{cred.secret}' },
      quotes: { path: '/v2/stocks/trades/latest?symbols={symbols}&feed={config.feed}', batch: 100, list: 'trades', keyed: true, map: { price: 'p', time: 't', timeUnit: 'iso' } },
      bars: { path: '/v2/stocks/bars?symbols={symbol}&timeframe={interval}&start={fromIso}&end={toIso}&limit=10000&adjustment=split&feed={config.feed}', intervals: { '1m': '1Min', '1h': '1Hour', '1d': '1Day' }, limit: 10000, list: 'bars', keyed: true, map: { t: 't', o: 'o', h: 'h', l: 'l', c: 'c', v: 'v', timeUnit: 'iso' } },
      stream: {
        url: 'wss://stream.data.alpaca.markets/v2/{config.feed}', onOpen: ['{"action":"auth","key":"{cred.keyId}","secret":"{cred.secret}"}'],
        subscribe: '{"action":"subscribe","trades":{symbolsJson}}', unsubscribe: '{"action":"unsubscribe","trades":{symbolsJson}}', filter: { path: 'T', equals: 't' },
        map: { symbol: 'S', price: 'p', size: 's', time: 't', timeUnit: 'iso' },
      },
    },
  }),
  tpl({
    kind: 'fmp', name: 'Financial Modeling Prep', description: 'Hisse, ETF, forex, kripto fiyatları ve temel veriler. "stable" uç noktaları.',
    website: 'https://financialmodelingprep.com', docsUrl: 'https://site.financialmodelingprep.com/developer/docs', categories: ['stock', 'etf', 'forex', 'crypto'], pricing: 'freemium', keyless: false, verified: false, color: '#0D47A1',
    credentialFields: [key()], configFields: [baseUrlField('https://financialmodelingprep.com')],
    defaults: { mode: 'fallback', pollSeconds: 60, rate: { perMinute: 10, perDay: 250 } },
    symbolHint: 'AAPL', autoMap: (s) => (usStock(s) ? s.code : s.assetClass === 'forex' ? `${s.base}${s.quote}` : null),
    spec: {
      baseUrl: 'https://financialmodelingprep.com', query: { apikey: '{cred.apiKey}' },
      quotes: { path: '/stable/batch-quote?symbols={symbols}', batch: 50, list: '', map: { symbol: 'symbol', price: 'price', volume: 'volume', time: 'timestamp', timeUnit: 's' } },
      bars: { path: '/stable/historical-price-eod/full?symbol={symbol}&from={fromDate}&to={toDate}', intervals: { '1d': 'd' }, limit: 5000, list: '', map: { t: 'date', o: 'open', h: 'high', l: 'low', c: 'close', v: 'volume', timeUnit: 'date' } },
      search: { path: '/stable/search-symbol?query={q}', list: '', map: { symbol: 'symbol', name: 'name', exchange: 'exchange', currency: 'currency' } },
    },
  }),
  tpl({
    kind: 'alphavantage', name: 'Alpha Vantage', description: 'Hisse, forex ve kripto; ücretsiz planda günde 25 istek. Geçmiş günlük veri için uygun.',
    website: 'https://www.alphavantage.co', docsUrl: 'https://www.alphavantage.co/documentation/', categories: ['stock', 'forex'], pricing: 'freemium', keyless: false, verified: false, color: '#5E35B1',
    credentialFields: [key()], configFields: [baseUrlField('https://www.alphavantage.co')],
    defaults: { mode: 'fallback', pollSeconds: 3600, rate: { perMinute: 5, perDay: 25 } },
    symbolHint: 'IBM', autoMap: (s) => (usStock(s) ? s.code : null),
    spec: {
      baseUrl: 'https://www.alphavantage.co', query: { apikey: '{cred.apiKey}' },
      quotes: { path: '/query?function=GLOBAL_QUOTE&symbol={symbol}', list: '["Global Quote"]', map: { symbol: '["01. symbol"]', price: '["05. price"]', volume: '["06. volume"]', time: '["07. latest trading day"]', timeUnit: 'date' } },
      bars: { path: '/query?function=TIME_SERIES_DAILY&symbol={symbol}&outputsize=full', intervals: { '1d': 'daily' }, limit: 200000, list: '["Time Series (Daily)"]', timeKeyed: true, map: { t: '$key', o: '["1. open"]', h: '["2. high"]', l: '["3. low"]', c: '["4. close"]', v: '["5. volume"]', timeUnit: 'date' } },
      search: { path: '/query?function=SYMBOL_SEARCH&keywords={q}', list: 'bestMatches', map: { symbol: '["1. symbol"]', name: '["2. name"]', type: '["3. type"]', currency: '["8. currency"]' } },
    },
  }),
  tpl({
    kind: 'eodhd', name: 'EODHD', description: '70+ borsa (BIST dahil) günlük geçmiş, gecikmeli anlık fiyat, forex ve kripto.',
    website: 'https://eodhd.com', docsUrl: 'https://eodhd.com/financial-apis/', categories: ['stock', 'bist', 'forex', 'crypto', 'index'], pricing: 'freemium', keyless: false, verified: false, color: '#00897B',
    credentialFields: [key('API token')], configFields: [baseUrlField('https://eodhd.com/api')],
    defaults: { mode: 'fallback', pollSeconds: 60, rate: { perMinute: 60, perDay: 20 } },
    symbolHint: 'AAPL.US', symbolHelp: 'AAPL.US, THYAO.IS, EURUSD.FOREX, BTC-USD.CC',
    autoMap: (s) => (usStock(s) ? `${s.code}.US` : s.assetClass === 'bist' ? `${s.code}.IS` : s.assetClass === 'forex' ? `${s.base}${s.quote}.FOREX` : s.assetClass === 'crypto' && s.quote === 'USD' ? `${s.base}-USD.CC` : null),
    spec: {
      baseUrl: 'https://eodhd.com/api', query: { api_token: '{cred.apiKey}', fmt: 'json' },
      quotes: { path: '/real-time/{symbol}', map: { symbol: 'code', price: 'close', volume: 'volume', time: 'timestamp', timeUnit: 's' } },
      bars: { path: '/eod/{symbol}?from={fromDate}&to={toDate}&period=d', intervals: { '1d': 'd' }, limit: 20000, list: '', map: { t: 'date', o: 'open', h: 'high', l: 'low', c: 'close', v: 'volume', timeUnit: 'date' } },
      search: { path: '/search/{q}', list: '', map: { symbol: 'Code', name: 'Name', type: 'Type', exchange: 'Exchange', currency: 'Currency' } },
    },
  }),
  tpl({
    kind: 'tiingo', name: 'Tiingo', description: 'ABD hisseleri (IEX anlık), günlük geçmiş ve kripto.',
    website: 'https://www.tiingo.com', docsUrl: 'https://www.tiingo.com/documentation/general/overview', categories: ['stock', 'etf'], pricing: 'freemium', keyless: false, verified: false, color: '#283593',
    credentialFields: [key('API token')], configFields: [baseUrlField('https://api.tiingo.com')],
    defaults: { mode: 'fallback', pollSeconds: 60, rate: { perMinute: 50, perDay: 1000 } },
    symbolHint: 'aapl', autoMap: (s) => (usStock(s) ? s.code.toLowerCase() : null),
    spec: {
      baseUrl: 'https://api.tiingo.com', headers: { Authorization: 'Token {cred.apiKey}' },
      quotes: { path: '/iex/?tickers={symbols}', batch: 100, list: '', map: { symbol: 'ticker', price: 'tngoLast', volume: 'volume', time: 'timestamp', timeUnit: 'iso' } },
      bars: { path: '/tiingo/daily/{symbol}/prices?startDate={fromDate}&endDate={toDate}', intervals: { '1d': 'daily' }, limit: 20000, list: '', map: { t: 'date', o: 'open', h: 'high', l: 'low', c: 'close', v: 'volume', timeUnit: 'iso' } },
      search: { path: '/tiingo/utilities/search?query={q}', list: '', map: { symbol: 'ticker', name: 'name', type: 'assetType' } },
    },
  }),
  tpl({
    kind: 'coingecko', name: 'CoinGecko', description: '15.000+ kripto parite fiyatı. Demo anahtarla ücretsiz. Sağlayıcı sembolü CoinGecko kimliğidir (bitcoin).',
    website: 'https://www.coingecko.com', docsUrl: 'https://docs.coingecko.com', categories: ['crypto'], pricing: 'freemium', keyless: false, verified: false, color: '#8DC63F',
    credentialFields: [key('API anahtarı (Demo veya Pro)')],
    configFields: [
      baseUrlField('https://api.coingecko.com/api/v3'),
      { key: 'headerName', label: 'Anahtar başlığı', type: 'select', default: 'x-cg-demo-api-key', options: [{ value: 'x-cg-demo-api-key', label: 'Demo' }, { value: 'x-cg-pro-api-key', label: 'Pro (pro-api.coingecko.com)' }] },
      { key: 'vs', label: 'Karşılık para birimi', type: 'text', default: 'usd' },
    ],
    defaults: { mode: 'fallback', pollSeconds: 60, rate: { perMinute: 25 } },
    symbolHint: 'bitcoin', autoMap: (s) => (s.assetClass === 'crypto' && ['USD', 'USDT'].includes(s.quote) && COINGECKO_IDS[s.base] ? COINGECKO_IDS[s.base] : null),
    spec: {
      baseUrl: 'https://api.coingecko.com/api/v3', headers: { '{config.headerName}': '{cred.apiKey}' },
      quotes: { path: '/simple/price?ids={symbols}&vs_currencies={config.vs}&include_24hr_vol=true&include_last_updated_at=true', batch: 100, keyed: true, list: '', map: { price: '{config.vs}', volume: '{config.vs}_24h_vol', time: 'last_updated_at', timeUnit: 's' } },
      search: { path: '/search?query={q}', list: 'coins', map: { symbol: 'id', name: 'name' } },
    },
  }),
  tpl({
    kind: 'okx', name: 'OKX', description: 'Kripto spot; anahtarsız REST ve WebSocket ticker akışı.',
    website: 'https://www.okx.com', docsUrl: 'https://www.okx.com/docs-v5/en/', categories: ['crypto'], pricing: 'free', keyless: true, verified: false, color: '#000000',
    credentialFields: [], configFields: [baseUrlField('https://www.okx.com')],
    defaults: { mode: 'fallback', pollSeconds: 15, rate: { perSecond: 8 } },
    symbolHint: 'BTC-USDT', autoMap: cryptoPair('-'),
    spec: {
      baseUrl: 'https://www.okx.com',
      quotes: { path: '/api/v5/market/tickers?instType=SPOT', batch: 100000, list: 'data', map: { symbol: 'instId', price: 'last', bid: 'bidPx', ask: 'askPx', volume: 'vol24h', time: 'ts', timeUnit: 'ms' } },
      bars: { path: '/api/v5/market/history-candles?instId={symbol}&bar={interval}&after={toMsInc}&limit=100', intervals: { '1m': '1m', '1h': '1H', '1d': '1Dutc' }, limit: 100, list: 'data', map: KLINE },
      stream: {
        url: 'wss://ws.okx.com:8443/ws/v5/public', subscribe: '{"op":"subscribe","args":[{items}]}', unsubscribe: '{"op":"unsubscribe","args":[{items}]}',
        item: '{"channel":"tickers","instId":"{symbol}"}', batch: 50, ping: { intervalSec: 25, message: 'ping' }, filter: { path: 'arg.channel', equals: 'tickers' },
        list: 'data', map: { symbol: 'instId', price: 'last', bid: 'bidPx', ask: 'askPx', volume: 'vol24h', time: 'ts', timeUnit: 'ms' },
      },
      catalog: { path: '/api/v5/public/instruments?instType=SPOT', list: 'data', filter: { path: 'state', equals: 'live' }, map: { symbol: 'instId', base: 'baseCcy', quote: 'quoteCcy' } },
    },
  }),
  tpl({
    kind: 'bybit', name: 'Bybit', description: 'Kripto spot; anahtarsız REST ve WebSocket.',
    website: 'https://www.bybit.com', docsUrl: 'https://bybit-exchange.github.io/docs/v5/intro', categories: ['crypto'], pricing: 'free', keyless: true, verified: false, color: '#F7A600',
    credentialFields: [], configFields: [baseUrlField('https://api.bybit.com')],
    defaults: { mode: 'fallback', pollSeconds: 15, rate: { perSecond: 10 } },
    symbolHint: 'BTCUSDT', autoMap: cryptoPair(''),
    spec: {
      baseUrl: 'https://api.bybit.com',
      quotes: { path: '/v5/market/tickers?category=spot', batch: 100000, list: 'result.list', map: { symbol: 'symbol', price: 'lastPrice', bid: 'bid1Price', ask: 'ask1Price', volume: 'volume24h' } },
      bars: { path: '/v5/market/kline?category=spot&symbol={symbol}&interval={interval}&start={fromMs}&end={toMs}&limit=1000', intervals: { '1m': '1', '1h': '60', '1d': 'D' }, limit: 1000, list: 'result.list', map: KLINE },
      stream: {
        url: 'wss://stream.bybit.com/v5/public/spot', subscribe: '{"op":"subscribe","args":[{items}]}', unsubscribe: '{"op":"unsubscribe","args":[{items}]}',
        item: '"tickers.{symbol}"', batch: 10, ping: { intervalSec: 20, message: '{"op":"ping"}' }, symbolFrom: { path: 'topic', regex: '^tickers\\.(.+)$' },
        list: 'data', map: { symbol: 'symbol', price: 'lastPrice', volume: 'volume24h' },
      },
      catalog: { path: '/v5/market/instruments-info?category=spot', list: 'result.list', filter: { path: 'status', equals: 'Trading' }, map: { symbol: 'symbol', base: 'baseCoin', quote: 'quoteCoin' } },
    },
  }),
  tpl({
    kind: 'coinbase', name: 'Coinbase Exchange', description: 'Kripto spot (USD/EUR çiftleri); anahtarsız REST ve WebSocket.',
    website: 'https://www.coinbase.com', docsUrl: 'https://docs.cdp.coinbase.com/exchange/docs/welcome', categories: ['crypto'], pricing: 'free', keyless: true, verified: false, color: '#0052FF',
    credentialFields: [], configFields: [baseUrlField('https://api.exchange.coinbase.com')],
    defaults: { mode: 'fallback', pollSeconds: 15, rate: { perSecond: 8 } },
    symbolHint: 'BTC-USD', autoMap: cryptoPair('-', ['USD', 'USDC', 'EUR', 'USDT', 'BTC']),
    spec: {
      baseUrl: 'https://api.exchange.coinbase.com', headers: { 'User-Agent': 'marketcore/1.0' },
      quotes: { path: '/products/{symbol}/ticker', map: { price: 'price', bid: 'bid', ask: 'ask', volume: 'volume', time: 'time', timeUnit: 'iso' } },
      bars: { path: '/products/{symbol}/candles?granularity={interval}&start={fromIso}&end={toIso}', intervals: { '1m': '60', '1h': '3600', '1d': '86400' }, limit: 300, list: '', map: { t: '[0]', l: '[1]', h: '[2]', o: '[3]', c: '[4]', v: '[5]', timeUnit: 's' } },
      stream: {
        url: 'wss://ws-feed.exchange.coinbase.com', subscribe: '{"type":"subscribe","product_ids":{symbolsJson},"channels":["ticker"]}', unsubscribe: '{"type":"unsubscribe","product_ids":{symbolsJson},"channels":["ticker"]}',
        filter: { path: 'type', equals: 'ticker' }, map: { symbol: 'product_id', price: 'price', bid: 'best_bid', ask: 'best_ask', size: 'last_size', volume: 'volume_24h', time: 'time', timeUnit: 'iso' },
      },
      catalog: { path: '/products', list: '', map: { symbol: 'id', base: 'base_currency', quote: 'quote_currency' } },
    },
  }),
  tpl({
    kind: 'kraken', name: 'Kraken', description: 'Kripto spot; anahtarsız WebSocket v2 ticker akışı ve OHLC geçmişi.',
    website: 'https://www.kraken.com', docsUrl: 'https://docs.kraken.com/api/', categories: ['crypto'], pricing: 'free', keyless: true, verified: false, color: '#5741D9',
    credentialFields: [], configFields: [baseUrlField('https://api.kraken.com')],
    defaults: { mode: 'fallback', pollSeconds: 30, rate: { perSecond: 1 } },
    symbolHint: 'BTC/USD', autoMap: cryptoPair('/', ['USD', 'EUR', 'USDT', 'USDC']),
    spec: {
      baseUrl: 'https://api.kraken.com',
      bars: { path: '/0/public/OHLC?pair={symbol}&interval={interval}&since={fromS}', intervals: { '1m': '1', '1h': '60', '1d': '1440' }, limit: 720, list: 'result', keyed: true, map: { t: '[0]', o: '[1]', h: '[2]', l: '[3]', c: '[4]', v: '[6]', timeUnit: 's' } },
      stream: {
        url: 'wss://ws.kraken.com/v2', subscribe: '{"method":"subscribe","params":{"channel":"ticker","symbol":{symbolsJson}}}', unsubscribe: '{"method":"unsubscribe","params":{"channel":"ticker","symbol":{symbolsJson}}}',
        ping: { intervalSec: 30, message: '{"method":"ping"}' }, filter: { path: 'channel', equals: 'ticker' }, list: 'data', map: { symbol: 'symbol', price: 'last', bid: 'bid', ask: 'ask', volume: 'volume' },
      },
    },
  }),
  tpl({
    kind: 'gateio', name: 'Gate.io', description: 'Kripto spot; anahtarsız REST ve WebSocket.',
    website: 'https://www.gate.io', docsUrl: 'https://www.gate.io/docs/developers/apiv4/', categories: ['crypto'], pricing: 'free', keyless: true, verified: false, color: '#2354E6',
    credentialFields: [], configFields: [baseUrlField('https://api.gateio.ws/api/v4')],
    defaults: { mode: 'fallback', pollSeconds: 15, rate: { perSecond: 10 } },
    symbolHint: 'BTC_USDT', autoMap: cryptoPair('_'),
    spec: {
      baseUrl: 'https://api.gateio.ws/api/v4',
      quotes: { path: '/spot/tickers', batch: 100000, list: '', map: { symbol: 'currency_pair', price: 'last', bid: 'highest_bid', ask: 'lowest_ask', volume: 'base_volume' } },
      bars: { path: '/spot/candlesticks?currency_pair={symbol}&interval={interval}&from={fromS}&to={toS}', intervals: { '1m': '1m', '1h': '1h', '1d': '1d' }, limit: 1000, list: '', map: { t: '[0]', v: '[6]', c: '[2]', h: '[3]', l: '[4]', o: '[5]', timeUnit: 's' } },
      stream: {
        url: 'wss://api.gateio.ws/ws/v4/', subscribe: '{"time":{now},"channel":"spot.tickers","event":"subscribe","payload":{symbolsJson}}', unsubscribe: '{"time":{now},"channel":"spot.tickers","event":"unsubscribe","payload":{symbolsJson}}',
        ping: { intervalSec: 20, message: '{"channel":"spot.ping"}' }, filter: { path: 'event', equals: 'update' }, list: 'result', map: { symbol: 'currency_pair', price: 'last', bid: 'highest_bid', ask: 'lowest_ask', volume: 'base_volume' },
      },
    },
  }),
  tpl({
    kind: 'bitget', name: 'Bitget', description: 'Kripto spot; anahtarsız REST ve WebSocket.',
    website: 'https://www.bitget.com', docsUrl: 'https://www.bitget.com/api-doc/common/intro', categories: ['crypto'], pricing: 'free', keyless: true, verified: false, color: '#00F0FF',
    credentialFields: [], configFields: [baseUrlField('https://api.bitget.com')],
    defaults: { mode: 'fallback', pollSeconds: 15, rate: { perSecond: 10 } },
    symbolHint: 'BTCUSDT', autoMap: cryptoPair(''),
    spec: {
      baseUrl: 'https://api.bitget.com',
      quotes: { path: '/api/v2/spot/market/tickers', batch: 100000, list: 'data', map: { symbol: 'symbol', price: 'lastPr', bid: 'bidPr', ask: 'askPr', volume: 'baseVolume', time: 'ts', timeUnit: 'ms' } },
      bars: { path: '/api/v2/spot/market/candles?symbol={symbol}&granularity={interval}&startTime={fromMs}&endTime={toMs}&limit=1000', intervals: { '1m': '1min', '1h': '1h', '1d': '1Dutc' }, limit: 1000, list: 'data', map: KLINE },
      stream: {
        url: 'wss://ws.bitget.com/v2/ws/public', subscribe: '{"op":"subscribe","args":[{items}]}', unsubscribe: '{"op":"unsubscribe","args":[{items}]}',
        item: '{"instType":"SPOT","channel":"ticker","instId":"{symbol}"}', batch: 50, ping: { intervalSec: 25, message: 'ping' }, filter: { path: 'arg.channel', equals: 'ticker' },
        list: 'data', map: { symbol: 'instId', price: 'lastPr', bid: 'bidPr', ask: 'askPr', volume: 'baseVolume', time: 'ts', timeUnit: 'ms' },
      },
    },
  }),
  tpl({
    kind: 'kucoin', name: 'KuCoin', description: 'Kripto spot; anahtarsız REST (tüm fiyatlar tek istekte).',
    website: 'https://www.kucoin.com', docsUrl: 'https://www.kucoin.com/docs-new', categories: ['crypto'], pricing: 'free', keyless: true, verified: false, color: '#23AF91',
    credentialFields: [], configFields: [baseUrlField('https://api.kucoin.com')],
    defaults: { mode: 'fallback', pollSeconds: 15, rate: { perSecond: 5 } },
    symbolHint: 'BTC-USDT', autoMap: cryptoPair('-'),
    spec: {
      baseUrl: 'https://api.kucoin.com',
      quotes: { path: '/api/v1/market/allTickers', batch: 100000, list: 'data.ticker', map: { symbol: 'symbol', price: 'last', bid: 'buy', ask: 'sell', volume: 'vol' } },
      bars: { path: '/api/v1/market/candles?type={interval}&symbol={symbol}&startAt={fromS}&endAt={toS}', intervals: { '1m': '1min', '1h': '1hour', '1d': '1day' }, limit: 1500, list: 'data', map: { t: '[0]', o: '[1]', c: '[2]', h: '[3]', l: '[4]', v: '[5]', timeUnit: 's' } },
    },
  }),
  tpl({
    kind: 'mexc', name: 'MEXC', description: 'Kripto spot; Binance uyumlu anahtarsız REST.',
    website: 'https://www.mexc.com', docsUrl: 'https://mexcdevelop.github.io/apidocs/spot_v3_en/', categories: ['crypto'], pricing: 'free', keyless: true, verified: false, color: '#1972F5',
    credentialFields: [], configFields: [baseUrlField('https://api.mexc.com')],
    defaults: { mode: 'fallback', pollSeconds: 15, rate: { perSecond: 10 } },
    symbolHint: 'BTCUSDT', autoMap: cryptoPair(''),
    spec: {
      baseUrl: 'https://api.mexc.com',
      quotes: { path: '/api/v3/ticker/bookTicker', batch: 100000, list: '', map: { symbol: 'symbol', bid: 'bidPrice', ask: 'askPrice' } },
      bars: { path: '/api/v3/klines?symbol={symbol}&interval={interval}&startTime={fromMs}&endTime={toMs}&limit=1000', intervals: { '1m': '1m', '1h': '60m', '1d': '1d' }, limit: 1000, list: '', map: KLINE },
    },
  }),
  tpl({
    kind: 'oanda', name: 'OANDA', description: 'Forex ve değerli metaller; kurumsal kalite alış/satış fiyatları ve mum geçmişi.',
    website: 'https://www.oanda.com', docsUrl: 'https://developer.oanda.com/rest-live-v20/introduction/', categories: ['forex', 'metal'], pricing: 'paid', keyless: false, verified: false, color: '#1B1B1B',
    credentialFields: [{ key: 'token', label: 'API token', type: 'secret', required: true }, { key: 'accountId', label: 'Hesap numarası', type: 'secret', required: true }],
    configFields: [baseUrlField('https://api-fxtrade.oanda.com')],
    defaults: { mode: 'fallback', pollSeconds: 5, rate: { perSecond: 20 } },
    symbolHint: 'EUR_USD', autoMap: (s) => (['forex', 'metal'].includes(s.assetClass) && s.base && s.quote ? `${s.base}_${s.quote}` : null),
    spec: {
      baseUrl: 'https://api-fxtrade.oanda.com', headers: { Authorization: 'Bearer {cred.token}' },
      quotes: { path: '/v3/accounts/{cred.accountId}/pricing?instruments={symbols}', batch: 50, list: 'prices', map: { symbol: 'instrument', bid: 'bids[0].price', ask: 'asks[0].price', time: 'time', timeUnit: 'iso' } },
      bars: { path: '/v3/instruments/{symbol}/candles?granularity={interval}&from={fromIso}&to={toIso}&price=M', intervals: { '1m': 'M1', '1h': 'H1', '1d': 'D' }, limit: 4900, list: 'candles', map: { t: 'time', o: 'mid.o', h: 'mid.h', l: 'mid.l', c: 'mid.c', v: 'volume', timeUnit: 'iso' } },
    },
  }),
  tpl({
    kind: 'goldapi', name: 'GoldAPI.io', description: 'Altın, gümüş, platin, paladyum spot fiyatları (alış/satış).',
    website: 'https://www.goldapi.io', docsUrl: 'https://www.goldapi.io/dashboard', categories: ['metal'], pricing: 'freemium', keyless: false, verified: false, color: '#C9A227',
    credentialFields: [key('Erişim anahtarı (x-access-token)')], configFields: [baseUrlField('https://www.goldapi.io/api')],
    defaults: { mode: 'fallback', pollSeconds: 900, rate: { perMinute: 10, perDay: 100 } },
    symbolHint: 'XAU/USD', autoMap: (s) => (s.assetClass === 'metal' && s.base && s.quote ? `${s.base}/${s.quote}` : null),
    spec: {
      baseUrl: 'https://www.goldapi.io/api', headers: { 'x-access-token': '{cred.apiKey}' },
      quotes: { path: '/{raw.symbol}', map: { price: 'price', bid: 'bid', ask: 'ask', time: 'timestamp', timeUnit: 's' } },
    },
  }),
];
