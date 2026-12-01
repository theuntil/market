import { describe, expect, it, beforeAll } from 'vitest';

beforeAll(() => {
  process.env.DATABASE_URL ??= 'postgres://x';
  process.env.REDIS_URL ??= 'redis://x';
  process.env.MASTER_KEY ??= 'unit-test-master-key-0123456789-abcdefghijkl';
});

describe('formül ayrıştırıcı', async () => {
  const { compileFormula } = await import('../src/core/formula');
  it('gram altın formülü', () => {
    const f = compileFormula('XAUUSD * USDTRY / 31.1034768');
    expect(f.deps.sort()).toEqual(['USDTRY', 'XAUUSD']);
    expect(f.evaluate({ XAUUSD: 2000, USDTRY: 40 })).toBeCloseTo(2572.06, 1);
  });
  it('öncelik ve parantez', () => {
    expect(compileFormula('{A} + {B} * 2').evaluate({ A: 1, B: 3 })).toBe(7);
    expect(compileFormula('({A} + {B}) * 2').evaluate({ A: 1, B: 3 })).toBe(8);
    expect(compileFormula('-{A} ^ 2').evaluate({ A: 3 })).toBe(-9);
    expect(compileFormula('2 ^ 3 ^ 2 + 0 * {A}').evaluate({ A: 1 })).toBe(512);
  });
  it('fonksiyonlar ve önekli kodlar', () => {
    expect(compileFormula('max({BINANCE:BTCUSDT}, {OKX:BTCUSDT})').evaluate({ 'BINANCE:BTCUSDT': 10, 'OKX:BTCUSDT': 12 })).toBe(12);
    expect(compileFormula('round({A} / 3, 2)').evaluate({ A: 10 })).toBe(3.33);
  });
  it('eksik değer ve sıfıra bölme NaN döner', () => {
    expect(compileFormula('{A} / {B}').evaluate({ A: 1, B: 0 })).toBeNaN();
    expect(compileFormula('{A} * 2').evaluate({})).toBeNaN();
  });
  it('geçersiz ifadeler reddedilir (kod çalıştırma yok)', () => {
    expect(() => compileFormula('process.exit()')).toThrow();
    expect(() => compileFormula('A +')).toThrow();
    expect(() => compileFormula('(A')).toThrow();
    expect(() => compileFormula('A ; B')).toThrow();
    expect(() => compileFormula('42')).toThrow();
  });
});

describe('seans ve saat dilimi', async () => {
  const t = await import('../src/core/time');
  it('BIST seansı', () => {
    const open = Date.UTC(2026, 10, 25, 9, 0); // Çarşamba 12:00 İstanbul
    const closed = Date.UTC(2026, 10, 25, 17, 0); // 20:00 İstanbul
    const weekend = Date.UTC(2026, 10, 28, 9, 0); // Cumartesi
    expect(t.isSessionOpen('12345@10:00-18:10', 'Europe/Istanbul', open)).toBe(true);
    expect(t.isSessionOpen('12345@10:00-18:10', 'Europe/Istanbul', closed)).toBe(false);
    expect(t.isSessionOpen('12345@10:00-18:10', 'Europe/Istanbul', weekend)).toBe(false);
  });
  it('forex 24x5: Cuma 17:00 NY kapanır, Pazar 17:00 açılır', () => {
    const fx = '7@17:00-24:00,1234@00:00-24:00,5@00:00-17:00';
    expect(t.isSessionOpen(fx, 'America/New_York', Date.UTC(2026, 10, 27, 20, 0))).toBe(true); // Cuma 15:00 NY
    expect(t.isSessionOpen(fx, 'America/New_York', Date.UTC(2026, 10, 27, 23, 0))).toBe(false); // Cuma 18:00 NY
    expect(t.isSessionOpen(fx, 'America/New_York', Date.UTC(2026, 10, 29, 23, 0))).toBe(true); // Pazar 18:00 NY
  });
  it('gün başlangıcı saat dilimine göre', () => {
    const ms = Date.UTC(2026, 10, 27, 2, 30); // 05:30 İstanbul
    expect(new Date(t.startOfDay(ms, 'Europe/Istanbul')).toISOString()).toBe('2026-11-26T21:00:00.000Z');
    expect(new Date(t.startOfDay(ms, 'UTC')).toISOString()).toBe('2026-11-27T00:00:00.000Z');
  });
  it('çözünürlük ayrıştırma (UDF dahil)', () => {
    expect(t.parseResolution('240')?.id).toBe('4h');
    expect(t.parseResolution('1D')?.id).toBe('1d');
    expect(t.parseResolution('W')?.id).toBe('1w');
    expect(t.parseResolution('xx')).toBeNull();
  });
  it('seans doğrulama', () => {
    expect(t.isValidSession('24x7')).toBe(true);
    expect(t.isValidSession('12345@09:30-16:00')).toBe(true);
    expect(t.isValidSession('pzt 09:30')).toBe(false);
  });
});

describe('günlük mum normalleştirme', async () => {
  const { normalizeDaily } = await import('../src/core/candles');
  it('farklı sağlayıcı zamanları aynı güne düşer', () => {
    const tz = 'America/New_York';
    const utcMidnight = Date.UTC(2026, 10, 25); // TCMB/EVDS tarzı
    const nyOpen = Date.UTC(2026, 10, 25, 14, 30); // Yahoo tarzı 09:30 NY
    const fxStart = Date.UTC(2026, 10, 24, 22, 0); // 17:00 NY (önceki gün) → 25'ine ait
    const a = normalizeDaily(utcMidnight, tz), b = normalizeDaily(nyOpen, tz), c = normalizeDaily(fxStart, tz);
    expect(a).toBe(b);
    expect(b).toBe(c);
  });
});

describe('IP çözümleme ve aralıklar', async () => {
  const ip = await import('../src/core/ip');
  const o = { trustedProxies: [], behindCloudflare: true, cloudflareRanges: ip.CLOUDFLARE_RANGES };
  it('doğrudan bağlantıda başlıklar yok sayılır (taklit engellenir)', () => {
    expect(ip.resolveClientIp('203.0.113.9', { 'x-forwarded-for': '1.2.3.4', 'cf-connecting-ip': '5.6.7.8' }, o)).toBe('203.0.113.9');
  });
  it('Traefik → Cloudflare → istemci zinciri', () => {
    expect(ip.resolveClientIp('172.18.0.5', { 'x-forwarded-for': '88.1.2.3, 172.71.10.10', 'cf-connecting-ip': '88.1.2.3' }, o)).toBe('88.1.2.3');
  });
  it('Cloudflare dışı vekil üzerinden CF başlığı kabul edilmez', () => {
    expect(ip.resolveClientIp('172.18.0.5', { 'x-forwarded-for': '45.9.9.9', 'cf-connecting-ip': '1.1.1.1' }, o)).toBe('45.9.9.9');
  });
  it('IPv4-mapped IPv6 normalleşir', () => {
    expect(ip.normalizeIp('::ffff:8.8.8.8')).toBe('8.8.8.8');
    expect(ip.normalizeIp('[2001:db8::1]')).toBe('2001:db8::1');
    expect(ip.normalizeIp('not-an-ip')).toBeNull();
  });
  it('özel aralıklar ve CIDR eşleşmesi', () => {
    expect(ip.ipInRanges('10.1.2.3', ip.PRIVATE_RANGES)).toBe(true);
    expect(ip.ipInRanges('8.8.8.8', ip.PRIVATE_RANGES)).toBe(false);
    expect(ip.ipInRanges('104.16.1.1', ip.CLOUDFLARE_RANGES)).toBe(true);
    expect(ip.isValidIpOrCidr('192.168.0.0/16')).toBe(true);
    expect(ip.isValidIpOrCidr('300.1.1.1')).toBe(false);
  });
});

describe('IP API kuralları', async () => {
  const { pickDuration } = await import('../src/core/ipapi');
  it('süre eşleme (doküman Bölüm 9 kural 3)', () => {
    expect(pickDuration(600)).toBe('30m');
    expect(pickDuration(1800)).toBe('30m');
    expect(pickDuration(3600)).toBe('24h');
    expect(pickDuration(86400 * 3)).toBe('7d');
    expect(pickDuration(86400 * 30)).toBe('permanent');
    expect(pickDuration(null)).toBe('permanent');
  });
});

describe('şifreleme', async () => {
  const c = await import('../src/core/crypto');
  it('AES-GCM gidiş-dönüş ve kurcalama tespiti', () => {
    const e = c.encrypt('gizli-anahtar-123');
    expect(e.startsWith('v1.')).toBe(true);
    expect(c.decrypt(e)).toBe('gizli-anahtar-123');
    const raw = Buffer.from(e.slice(3), 'base64url');
    raw[raw.length - 1] ^= 1;
    expect(() => c.decrypt('v1.' + raw.toString('base64url'))).toThrow();
  });
  it('her şifreleme farklı IV kullanır', () => {
    expect(c.encrypt('x')).not.toBe(c.encrypt('x'));
  });
  it('ipucu son 4 karakteri gösterir', () => {
    expect(c.secretHint('abcdefghijkl')).toBe('••••ijkl');
    expect(c.secretHint('kisa')).toBe('••••');
  });
});

describe('genel sağlayıcı motoru (JSON tarifi)', async () => {
  const g = await import('../src/core/providers/generic');
  it('yol sözdizimi', () => {
    const o = { a: { b: [{ c: 5 }] }, 'Global Quote': { '05. price': '12.5' } };
    expect(g.getPath(o, 'a.b[0].c')).toBe(5);
    expect(g.getPath(o, '["Global Quote"]["05. price"]')).toBe('12.5');
    expect(g.getPath([[1, 2]], '[0][1]')).toBe(2);
  });
  it('zaman birimleri', () => {
    expect(g.toMs(1700000000, 's')).toBe(1700000000000);
    expect(g.toMs('2026-11-27', 'date')).toBe(Date.UTC(2026, 10, 27));
    expect(g.toMs(1700000000000000000, 'ns')).toBe(1700000000000);
  });
  it('şablon kodlama ve raw değişkenler', () => {
    expect(g.renderTpl('/a/{symbol}', { symbol: 'EUR/USD' })).toBe('/a/EUR%2FUSD');
    expect(g.renderTpl('/a/{raw.symbol}', { symbol: 'XAU/USD' })).toBe('/a/XAU/USD');
  });
  it('alış/satıştan orta fiyat', () => {
    const t = g.parseTickItem({ s: 'X', b: '1.0', a: '1.2' }, { symbol: 's', bid: 'b', ask: 'a' });
    expect(t?.p).toBeCloseTo(1.1);
  });
});

describe('haber eşleştirme', async () => {
  const { SymbolMatcher, parseFeed } = await import('../src/core/news');
  it('anahtar kelime ve kodlarla eşleşme (Türkçe)', () => {
    const m = new SymbolMatcher([{ id: 1, code: 'THYAO', keywords: ['Türk Hava Yolları'] }, { id: 2, code: 'USDTRY', keywords: ['dolar'] }, { id: 3, code: 'XAUUSD', keywords: ['ons altın', 'altın'] }]);
    expect(m.match('TÜRK HAVA YOLLARI yeni uçak aldı').sort()).toEqual([1]);
    expect(m.match('Dolar ve altın güne yükselişle başladı').sort()).toEqual([2, 3]);
    expect(m.match('thyao hisseleri')).toEqual([1]);
    expect(m.match('Altınordu maçı')).toEqual([]);
  });
  it('RSS ayrıştırma', () => {
    const items = parseFeed(`<?xml version="1.0"?><rss><channel><item><title>Başlık &amp; test</title><link>https://x.com/1</link><pubDate>Fri, 27 Nov 2026 10:00:00 GMT</pubDate><description>&lt;p&gt;Özet&lt;/p&gt;</description></item></channel></rss>`);
    expect(items).toHaveLength(1);
    expect(items[0].title).toBe('Başlık & test');
    expect(items[0].summary).toBe('Özet');
    expect(items[0].publishedAt).toBe(Date.UTC(2026, 10, 27, 10));
  });
});

describe('UDF seans dönüşümü', async () => {
  const { toUdfSession } = await import('../src/gateway/udf');
  it('gün numaralandırması TradingView biçiminde', () => {
    expect(toUdfSession('24x7')).toBe('24x7');
    expect(toUdfSession('12345@09:30-16:00')).toBe('0930-1600:23456');
  });
});

describe('SVG güvenlik denetimi', async () => {
  const { sanitizeSvg } = await import('../src/admin/routes/uploads');
  it('temiz SVG kabul', () => {
    expect(sanitizeSvg('<svg xmlns="http://www.w3.org/2000/svg"><circle r="5"/></svg>')).toContain('<circle');
  });
  it('betik ve olay öznitelikleri reddedilir', () => {
    expect(() => sanitizeSvg('<svg><script>alert(1)</script></svg>')).toThrow();
    expect(() => sanitizeSvg('<svg onload="alert(1)"></svg>')).toThrow();
    expect(() => sanitizeSvg('<svg><a href="javascript:alert(1)">x</a></svg>')).toThrow();
    expect(() => sanitizeSvg('<svg><foreignObject><div/></foreignObject></svg>')).toThrow();
    expect(() => sanitizeSvg('<svg><image href="https://evil.com/x.png"/></svg>')).toThrow();
  });
});

describe('sağlayıcı şablonları', async () => {
  const { TEMPLATES } = await import('../src/core/providers/registry');
  it('her şablon eksiksiz ve otomatik eşleme çalışıyor', () => {
    const kinds = new Set<string>();
    for (const t of TEMPLATES) {
      expect(kinds.has(t.kind)).toBe(false);
      kinds.add(t.kind);
      expect(t.name.length).toBeGreaterThan(1);
      expect(t.description.length).toBeGreaterThan(10);
    }
    expect(TEMPLATES.length).toBeGreaterThanOrEqual(25);
    const bin = TEMPLATES.find((t) => t.kind === 'binance')!;
    expect(bin.autoMap!({ code: 'BTCUSDT', assetClass: 'crypto', base: 'BTC', quote: 'USDT', exchange: '' })).toBe('BTCUSDT');
    const tv = TEMPLATES.find((t) => t.kind === 'tradingview')!;
    expect(tv.autoMap!({ code: 'THYAO', assetClass: 'bist', base: '', quote: '', exchange: 'BIST' })).toBe('BIST:THYAO');
    const tcmb = TEMPLATES.find((t) => t.kind === 'tcmb')!;
    expect(tcmb.autoMap!({ code: 'USDTRY', assetClass: 'forex', base: 'USD', quote: 'TRY', exchange: '' })).toBe('USD');
    expect(tcmb.autoMap!({ code: 'EURUSD', assetClass: 'forex', base: 'EUR', quote: 'USD', exchange: '' })).toBeNull();
  });
});

describe('EVDS tarih biçimleri', async () => {
  const { parseEvdsDate } = await import('../src/core/providers/adapters/evds');
  it('günlük, aylık, çeyreklik, yıllık', () => {
    expect(parseEvdsDate('04-09-2026')).toBe(Date.UTC(2026, 8, 4));
    expect(parseEvdsDate('2026-9')).toBe(Date.UTC(2026, 8, 1));
    expect(parseEvdsDate('2026-Q3')).toBe(Date.UTC(2026, 6, 1));
    expect(parseEvdsDate('2026')).toBe(Date.UTC(2026, 0, 1));
  });
});

describe('Türkçe sayı biçimi', async () => {
  const { num } = await import('../src/core/providers/http');
  it('virgüllü sayılar', () => {
    expect(num('1.234,56')).toBe(1234.56);
    expect(num('34,1234')).toBe(34.1234);
    expect(num('48.2326')).toBe(48.2326);
    expect(num('')).toBeNaN();
  });
});

describe('Communication Hub yardımcıları', async () => {
  const { createHmac } = await import('node:crypto');
  const { verifyCommsSignature } = await import('../src/core/deliveries');
  const { idemKey, waParam, normalizeHubStatus } = await import('../src/core/comms');
  const secret = 'whsec_birim_testi';
  const body = '{"event":"message.delivered","data":{"id":"m1"}}';
  const now = 1_790_000_000_000;
  const ts = String(Math.floor(now / 1000));
  const sig = `sha256=${createHmac('sha256', secret).update(`${ts}.${body}`).digest('hex')}`;
  it('geçerli webhook imzası kabul edilir', () => expect(verifyCommsSignature(body, ts, sig, secret, now).ok).toBe(true));
  it('gövde değişirse imza reddedilir', () => expect(verifyCommsSignature(`${body} `, ts, sig, secret, now)).toEqual({ ok: false, reason: 'signature' }));
  it('5 dakikadan eski istek reddedilir (tekrar oynatma)', () => expect(verifyCommsSignature(body, ts, sig, secret, now + 301_000)).toEqual({ ok: false, reason: 'stale' }));
  it('eksik başlık veya bozuk imza reddedilir', () => {
    expect(verifyCommsSignature(body, undefined, sig, secret, now).ok).toBe(false);
    expect(verifyCommsSignature(body, ts, 'sha256=zz', secret, now).ok).toBe(false);
    expect(verifyCommsSignature(body, ts, sig, '', now).ok).toBe(false);
  });
  it('tekrar deneme anahtarı kararlı, 8-128 karakter', () => {
    const a = idemKey('kural', 1, 'email', 'x@y.com');
    expect(a).toBe(idemKey('kural', 1, 'email', 'x@y.com'));
    expect(a).not.toBe(idemKey('kural', 2, 'email', 'x@y.com'));
    expect(a.length).toBeGreaterThanOrEqual(8);
    expect(a.length).toBeLessThanOrEqual(128);
  });
  it('WhatsApp değişkeninde satır sonu kalmaz', () => expect(waParam('a\nb\tc')).toBe('a · b · c'));
  it('hub durumları eşlenir', () => {
    expect(normalizeHubStatus('processing')).toBe('queued');
    expect(normalizeHubStatus('cancelled')).toBe('failed');
    expect(normalizeHubStatus('DELIVERED')).toBe('delivered');
    expect(normalizeHubStatus('bilinmeyen')).toBe('queued');
  });
});

describe('içerik ve log güvenliği', async () => {
  const { sanitizePath } = await import('../src/gateway/protection');
  const { cleanText, httpUrl } = await import('../src/core/news');
  it('loglarda API anahtarı maskelenir', () => {
    expect(sanitizePath('/v1/quotes?symbols=BTC&api_key=mc_live_abc')).toBe('/v1/quotes?symbols=BTC&api_key=***');
    expect(sanitizePath('/udf/k/mc_pub_123/history?symbol=X')).toBe('/udf/k/***/history?symbol=X');
    expect(sanitizePath('/v1/quotes')).toBe('/v1/quotes');
  });
  it('haber bağlantılarında yalnız http(s) kabul edilir', () => {
    expect(httpUrl('javascript:alert(1)')).toBeNull();
    expect(httpUrl('JaVaScRiPt:alert(1)')).toBeNull();
    expect(httpUrl('data:text/html,x')).toBeNull();
    expect(httpUrl(' https://ornek.com/a?b=1 ')).toBe('https://ornek.com/a?b=1');
  });
  it('HTML ve kodlanmış etiketler temizlenir, düz metin korunur', () => {
    expect(cleanText('<b>Altın</b> &amp; dolar')).toBe('Altın & dolar');
    expect(cleanText('&lt;img src=x onerror=alert(1)&gt;Haber')).toBe('Haber');
    expect(cleanText('Başlık <img src=x onerror=alert(1)')).not.toMatch(/<[a-z]/i);
    expect(cleanText('BIST 100 > 10.000 ve 5 < 6')).toBe('BIST 100 > 10.000 ve 5 < 6');
  });
});

describe('bağlantı adresi (özel karakterli şifreler)', async () => {
  const { parseConnUrl } = await import('../src/core/conn');
  const cases: [string, string, string, string, string][] = [
    ['postgres://marketcore:abc123@postgres:5432/marketcore', 'marketcore', 'abc123', 'postgres', '5432'],
    ['postgres://marketcore:ab/cd+ef=@postgres:5432/marketcore', 'marketcore', 'ab/cd+ef=', 'postgres', '5432'],
    ['postgres://marketcore:12/cd@postgres:5432/marketcore', 'marketcore', '12/cd', 'postgres', '5432'],
    ['postgres://marketcore:p/q?r#s@t:u%v w@db.example.com:6543/x', 'marketcore', 'p/q?r#s@t:u%v w', 'db.example.com', '6543'],
    ['postgres://marketcore:p%40ss%2Fw@postgres/marketcore', 'marketcore', 'p@ss/w', 'postgres', ''],
    ['postgres://marketcore:100%@postgres/marketcore', 'marketcore', '100%', 'postgres', ''],
    ['redis://:x/y#z@redis:6379/0', '', 'x/y#z', 'redis', '6379'],
    ['redis://redis:6379/0', '', '', 'redis', '6379'],
    ['postgres://u:sifre9@[::1]:5432/db', 'u', 'sifre9', '[::1]', '5432'],
  ];
  for (const [raw, user, pass, host, port] of cases) {
    it(`çözülür: ${raw.replace(/:[^@]*@/, ':***@')}`, () => {
      const r = parseConnUrl(raw);
      expect(r.username).toBe(user);
      expect(r.password).toBe(pass);
      expect(r.url.hostname).toBe(host);
      expect(r.url.port).toBe(port);
      expect(r.url.toString()).not.toContain(pass || '\u0000');
    });
  }
  it('hatalı adreste şifre mesaja yazılmaz', () => {
    expect(() => parseConnUrl('postgres://u:gizli-sifre@sunucu:abc/db', 'DATABASE_URL')).toThrow(/DATABASE_URL geçersiz/);
    try { parseConnUrl('postgres://u:gizli-sifre@sunucu:abc/db'); } catch (e) { expect((e as Error).message).not.toContain('gizli-sifre'); }
    expect(() => parseConnUrl('sadece-metin')).toThrow();
  });
});

describe('birleşik katalog (ortak kod)', async () => {
  const { canonicalize } = await import('../src/core/universe');
  const c = (item: any) => canonicalize(item);
  it('Binance kripto paritesi', () => {
    const r = c({ symbol: 'BTCUSDT', base: 'BTC', quote: 'USDT', assetClass: 'crypto', exchange: 'BINANCE', precision: 2 })!;
    expect([r.code, r.asset_class, r.base, r.quote, r.name]).toEqual(['BTCUSDT', 'crypto', 'BTC', 'USDT', 'Bitcoin / Tether']);
  });
  it('TCMB kuru (sembol yalnızca birim kodu)', () => {
    const r = c({ symbol: 'USD', base: 'USD', quote: 'TRY', assetClass: 'forex', name: 'ABD DOLARI / TL', exchange: 'TCMB' })!;
    expect([r.code, r.name, r.provider_symbol]).toEqual(['USDTRY', 'Dolar / Türk Lirası', 'USD']);
  });
  it('Yahoo biçimleri', () => {
    expect(c({ symbol: 'USDTRY=X', assetClass: 'forex' })!.code).toBe('USDTRY');
    expect(c({ symbol: 'TRY=X', assetClass: 'forex' })!.code).toBe('USDTRY');
    const bist = c({ symbol: 'THYAO.IS', assetClass: 'stock', name: 'Turk Hava Yollari' })!;
    expect([bist.code, bist.asset_class, bist.exchange]).toEqual(['THYAO', 'bist', 'BIST']);
    expect(c({ symbol: 'BTC-USD', assetClass: 'crypto' })!.code).toBe('BTCUSD');
    expect(c({ symbol: '^GSPC', assetClass: 'index' })!.code).toBe('GSPC');
  });
  it('TradingView borsa önekli semboller', () => {
    const t = c({ symbol: 'BIST:THYAO', exchange: 'BIST', assetClass: 'bist' })!;
    expect([t.code, t.asset_class]).toEqual(['THYAO', 'bist']);
    const fx = c({ symbol: 'FX_IDC:USDTRY', assetClass: 'forex' })!;
    expect([fx.code, fx.base, fx.quote]).toEqual(['USDTRY', 'USD', 'TRY']);
    const cr = c({ symbol: 'BINANCE:ETHUSDT', type: 'spot', assetClass: 'crypto' })!;
    expect([cr.code, cr.base, cr.quote]).toEqual(['ETHUSDT', 'ETH', 'USDT']);
  });
  it('Twelve Data ve metaller', () => {
    const g = c({ symbol: 'XAU/USD', base: 'XAU', quote: 'USD', assetClass: 'forex' })!;
    expect([g.code, g.asset_class, g.name]).toEqual(['XAUUSD', 'metal', 'Ons Altın / Dolar']);
  });
  it('tür bilgisinden sınıf ve parite olmayan öğeler', () => {
    expect(c({ symbol: 'ABCUSDT', base: 'ABC', quote: 'USDT', type: 'crypto' })!.asset_class).toBe('crypto');
    expect(c({ symbol: 'bie_dkdovytl', type: 'datagroup' })).toBeNull();
    expect(c({ symbol: '' })).toBeNull();
  });
});

describe('kur hesaplama', async () => {
  const { crossRate, ratesBoard } = await import('../src/core/rates');
  const book: Record<string, { p: number; pc: number | null; t: number }> = {
    USDTRY: { p: 40, pc: 39.6, t: 1 }, EURUSD: { p: 1.1, pc: 1.1, t: 2 }, BTCUSDT: { p: 100000, pc: 98000, t: 3 }, XAUUSD: { p: 2500, pc: null, t: 4 },
  };
  const price = async (code: string) => book[code] ?? null;
  it('doğrudan, ters ve çapraz kur', async () => {
    expect((await crossRate('USD', 'TRY', price))!.rate).toBe(40);
    expect((await crossRate('TRY', 'USD', price))!.rate).toBeCloseTo(0.025, 6);
    const eur = (await crossRate('EUR', 'TRY', price))!;
    expect(eur.rate).toBeCloseTo(44, 6);
    expect(eur.path).toEqual(['EURUSD', 'USDTRY']);
  });
  it('kripto dolar (USDT) USD kabul edilir', async () => {
    const btc = (await crossRate('BTC', 'TRY', price))!;
    expect(btc.rate).toBeCloseTo(4_000_000, 2);
    expect(btc.path).toContain('USDT≈USD');
  });
  it('kur bulunamazsa null; kur tablosu değişimi hesaplar', async () => {
    expect(await crossRate('JPY', 'TRY', price)).toBeNull();
    const board = await ratesBoard('TRY', ['USD', 'EUR', 'XAU', 'JPY'], price);
    expect(board.map((r) => r.asset)).toEqual(['USD', 'EUR', 'XAU']);
    expect(board[0].changePct).toBeCloseTo(1.0101, 3);
    expect(board.find((r) => r.asset === 'XAU')!.changePct).toBeNull();
  });
});

describe('piyasa takvimi', async () => {
  const m = await import('../src/core/markets');
  const M = (id: string) => m.MARKET_BY_ID.get(id)!;
  const t = (s: string) => Date.parse(s);
  const days = (id: string, y: number) => m.holidaysBetween(M(id), t(`${y}-01-01T12:00:00Z`), t(`${y}-12-31T12:00:00Z`));
  it('Paskalya tarihleri', () => {
    expect(m.fmtDay(m.easter(2026))).toBe('2026-04-05');
    expect(m.fmtDay(m.easter(2027))).toBe('2027-03-28');
    expect(m.fmtDay(m.easter(2028))).toBe('2028-04-16');
  });
  it('NYSE 2026 ve 2027 tatilleri resmî takvimle aynı', () => {
    expect(days('NYSE', 2026).filter((h) => h.kind === 'closed').map((h) => h.day)).toEqual(['2026-01-01', '2026-01-19', '2026-02-16', '2026-04-03', '2026-05-25', '2026-06-19', '2026-07-03', '2026-09-07', '2026-11-26', '2026-12-25']);
    expect(days('NYSE', 2026).filter((h) => h.kind === 'early').map((h) => h.day)).toEqual(['2026-11-27', '2026-12-24']);
    expect(days('NYSE', 2027).filter((h) => h.kind === 'closed').map((h) => h.day)).toEqual(['2027-01-01', '2027-01-18', '2027-02-15', '2027-03-26', '2027-05-31', '2027-06-18', '2027-07-05', '2027-09-06', '2027-11-25', '2027-12-24']);
    expect(days('NYSE', 2027).filter((h) => h.kind === 'early').map((h) => h.day)).toEqual(['2027-11-26']);
  });
  it('Borsa İstanbul 2026: bayramlar ve arife yarım günleri', () => {
    const h = days('BIST', 2026);
    expect(h.filter((x) => x.kind === 'closed').map((x) => x.day)).toEqual(['2026-01-01', '2026-03-20', '2026-04-23', '2026-05-01', '2026-05-19', '2026-05-27', '2026-05-28', '2026-05-29', '2026-07-15', '2026-10-29']);
    expect(h.filter((x) => x.kind === 'early').map((x) => x.day)).toEqual(['2026-03-19', '2026-05-26', '2026-10-28']);
  });
  it('Japonya 2026: telafi ve halk tatili kuralları', () => {
    const d = days('TSE', 2026).map((h) => h.day);
    expect(d).toContain('2026-05-06'); // Anayasa Günü pazara denk geldi
    expect(d).toContain('2026-09-22'); // iki tatil arası
    expect(d).toContain('2026-12-31');
  });
  it('Londra 2026: Boxing Day cumartesi → pazartesi', () => {
    expect(days('LSE', 2026).find((h) => h.day === '2026-12-28')?.kind).toBe('closed');
    expect(days('LSE', 2026).find((h) => h.day === '2026-12-24')?.close).toBe('12:30');
  });
  it('anlık durum: açılış seansı, açık, kapanış seansı, kapalı, tatil, öğle arası, günlük ara', () => {
    expect(m.marketState(M('BIST'), t('2026-11-27T09:45:00+03:00')).status).toBe('pre');
    expect(m.marketState(M('BIST'), t('2026-11-27T12:00:00+03:00')).status).toBe('open');
    expect(m.marketState(M('BIST'), t('2026-11-27T18:05:00+03:00')).status).toBe('post');
    expect(m.marketState(M('BIST'), t('2026-11-28T11:00:00+03:00')).status).toBe('closed');
    expect(m.marketState(M('BIST'), t('2026-10-29T11:00:00+03:00')).status).toBe('holiday');
    expect(m.marketState(M('TSE'), t('2026-11-30T03:00:00Z')).status).toBe('break');
    expect(m.marketState(M('METALS'), t('2026-11-30T22:30:00Z')).status).toBe('break');
    expect(m.marketState(M('FX'), t('2026-11-28T12:00:00Z')).status).toBe('closed');
    expect(m.marketState(M('CRYPTO'), t('2026-11-28T12:00:00Z')).open).toBe(true);
  });
  it('yarım gün: BIST arifede 12:40 kapanır', () => {
    const st = m.marketState(M('BIST'), t('2026-10-28T11:00:00+03:00'));
    expect(st.status).toBe('open');
    expect(new Date(st.nextClose!).toISOString()).toBe('2026-10-28T09:30:00.000Z');
    expect(m.marketState(M('BIST'), t('2026-10-28T12:35:00+03:00')).status).toBe('post');
    expect(m.marketState(M('BIST'), t('2026-10-28T13:00:00+03:00')).status).toBe('closed');
  });
  it('bir sonraki açılış/kapanış: Forex hafta sonu ve NYSE erken kapanış', () => {
    const fx = m.marketState(M('FX'), t('2026-11-28T12:00:00Z'));
    expect(new Date(fx.nextOpen!).toISOString()).toBe('2026-11-29T22:00:00.000Z');
    expect(new Date(fx.nextClose!).toISOString()).toBe('2026-12-04T22:00:00.000Z');
    const ny = m.marketState(M('NYSE'), t('2026-11-27T17:30:00Z'));
    expect(ny.open).toBe(true);
    expect(new Date(ny.nextClose!).toISOString()).toBe('2026-11-27T18:00:00.000Z');
  });
  it('yaz saati: Londra açılışı mart ve kasımda doğru UTC', () => {
    expect(new Date(m.marketState(M('LSE'), t('2026-07-01T05:00:00Z')).nextOpen!).toISOString()).toBe('2026-07-01T07:00:00.000Z');
    expect(new Date(m.marketState(M('LSE'), t('2026-11-30T05:00:00Z')).nextOpen!).toISOString()).toBe('2026-11-30T08:00:00.000Z');
  });
  it('özel günler yerleşik takvimin üzerine yazar', () => {
    m.setCustomHolidays([
      { market: 'BIST', day: '2026-12-01', kind: 'closed', close_time: null, name: 'Özel' },
      { market: 'BIST', day: '2026-10-29', kind: 'open', close_time: null, name: '' },
      { market: 'NYSE', day: '2026-12-02', kind: 'early', close_time: '12:00', name: '' },
    ]);
    expect(m.marketState(M('BIST'), t('2026-12-01T12:00:00+03:00')).status).toBe('holiday');
    expect(m.marketState(M('BIST'), t('2026-10-29T12:00:00+03:00')).status).toBe('open');
    expect(new Date(m.marketState(M('NYSE'), t('2026-12-02T15:00:00Z')).nextClose!).toISOString()).toBe('2026-12-02T17:00:00.000Z');
    m.setCustomHolidays([]);
    expect(m.marketState(M('BIST'), t('2026-12-01T12:00:00+03:00')).status).toBe('open');
  });
  it('parite → piyasa eşlemesi', () => {
    expect(m.resolveMarketId({ exchange: 'BIST', asset_class: 'stock' })).toBe('BIST');
    expect(m.resolveMarketId({ exchange: 'NASDAQ', asset_class: 'stock' })).toBe('NASDAQ');
    expect(m.resolveMarketId({ asset_class: 'forex' })).toBe('FX');
    expect(m.resolveMarketId({ asset_class: 'metal' })).toBe('METALS');
    expect(m.resolveMarketId({ asset_class: 'crypto', exchange: 'BINANCE' })).toBe('CRYPTO');
    expect(m.resolveMarketId({ asset_class: 'forex', kinds: ['tcmb'] })).toBe('TCMB');
    expect(m.resolveMarketId({ asset_class: 'stock', country: 'DE' })).toBe('XETRA');
    expect(m.resolveMarketId({ asset_class: 'forex', market: 'BIST' })).toBe('BIST');
    expect(m.marketFor({ asset_class: 'other', session: '12345@09:00-17:00', timezone: 'Europe/Istanbul' }).kind).toBe('custom');
  });
  it('TradingView seans bilgisi', () => {
    const u = m.udfSessionInfo(M('BIST'), t('2026-11-27T12:00:00Z'));
    expect(u.session).toBe('1000-1810:23456');
    expect(u.session_holidays).toContain('20261029');
    expect(u.corrections).toContain('1000-1240:20261028');
    expect(m.udfSessionInfo(M('TSE')).session).toBe('0900-1130,1230-1530:23456');
    expect(m.udfSessionInfo(M('CRYPTO')).session).toBe('24x7');
  });
  it('işlem süresi ve son kapanış', () => {
    expect(m.tradingMsBetween(M('FX'), t('2026-11-27T21:00:00Z'), t('2026-11-30T10:00:00Z')) / 3_600_000).toBe(13);
    expect(new Date(m.lastClose(M('BIST'), t('2026-11-28T10:00:00Z'))!).toISOString()).toBe('2026-11-27T15:00:00.000Z');
  });
});

describe('haber anahtar kelimeleri ve zaman çizelgesi', async () => {
  const { autoKeywords } = await import('../src/core/keywords');
  const { bucketStart, snapToBars } = await import('../src/core/news-timeline');
  const { parseResolution } = await import('../src/core/time');
  it('döviz, kripto, maden ve hisse için otomatik kelimeler', () => {
    expect(autoKeywords({ code: 'USDTRY', name: 'Dolar / Türk Lirası', asset_class: 'forex', base_asset: 'USD', quote_asset: 'TRY' })).toEqual(expect.arrayContaining(['Dolar', 'ABD Doları', 'Dolar kuru', 'USD/TRY']));
    expect(autoKeywords({ code: 'EURUSD', name: 'Euro / Dolar', asset_class: 'forex', base_asset: 'EUR', quote_asset: 'USD' })).not.toContain('Euro');
    expect(autoKeywords({ code: 'BTCUSDT', name: 'Bitcoin / Tether', asset_class: 'crypto', base_asset: 'BTC', quote_asset: 'USDT' })).toEqual(['Bitcoin', 'BTC']);
    expect(autoKeywords({ code: 'SOLUSDT', name: 'Solana / Tether', asset_class: 'crypto', base_asset: 'SOL', quote_asset: 'USDT' })).toEqual(['Solana']);
    expect(autoKeywords({ code: 'GAUTRY', name: 'Gram Altın / TL', asset_class: 'metal', base_asset: 'GAU', quote_asset: 'TRY' })).toEqual(['gram altın']);
    expect(autoKeywords({ code: 'THYAO', name: 'Türk Hava Yolları A.O.', asset_class: 'bist' })).toEqual(['Türk Hava Yolları']);
    expect(autoKeywords({ code: 'TGT', name: 'Target Corp.', asset_class: 'stock' })).toEqual([]);
    expect(autoKeywords({ code: 'USDTRY', name: 'x', asset_class: 'forex', base_asset: 'USD', quote_asset: 'TRY', news_auto: false })).toEqual([]);
  });
  it('haber zamanı mum başlangıcına iner (yerel gün)', () => {
    const t = Date.parse('2026-11-27T15:47:00Z');
    expect(new Date(bucketStart(t, parseResolution('1h')!, 'UTC')).toISOString()).toBe('2026-11-27T15:00:00.000Z');
    expect(new Date(bucketStart(t, parseResolution('5m')!, 'UTC')).toISOString()).toBe('2026-11-27T15:45:00.000Z');
    expect(new Date(bucketStart(Date.parse('2026-11-27T22:30:00Z'), parseResolution('1d')!, 'Europe/Istanbul')).toISOString()).toBe('2026-11-27T21:00:00.000Z');
    expect(new Date(bucketStart(t, parseResolution('1w')!, 'UTC')).toISOString()).toBe('2026-11-23T00:00:00.000Z');
  });
  it('işaretler mevcut mumlara oturur (kapalı saatte yayımlanan son muma)', () => {
    const H = 3_600_000;
    const bars = [0, H, 2 * H, 10 * H];
    const item = (id: number, at: number) => ({ id, title: 'x', url: null, image: null, source: 's', sourceLogo: null, publishedAt: at });
    const ev = snapToBars([{ t: H, count: 1, items: [item(1, H + 5)] }, { t: 5 * H, count: 2, items: [item(2, 5 * H), item(3, 5 * H + 1)] }], bars, H);
    expect(ev.map((e) => [e.t, e.count])).toEqual([[H, 1], [2 * H, 2]]);
  });
});
