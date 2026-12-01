// Geçmiş, piyasa ve haber akış testi:
// geçmiş koruyucu (kaynak sınırı, desteklenmeyen çözünürlük), kapalı piyasada son fiyat ve mumlar,
// piyasa takvimi (özel tatil), haber-parite eşleşmesi, haber zaman çizelgesi, TradingView işaretleri, canlı haber akışı.
import http from 'node:http';
import { networkInterfaces } from 'node:os';
import { execFileSync } from 'node:child_process';
import WebSocket from 'ws';
import { API, Session, api, check, sleep, summary, waitFor } from './lib.mjs';

const EMAIL = process.env.TEST_EMAIL ?? 'admin@test.com';
const PASS = process.env.TEST_PASS ?? 'Guclu-Sifre-2026!';
const REDIS_PORT = process.env.REDIS_PORT ?? '6380';
const s = new Session();
await s.login(EMAIL, PASS);
console.log('Geçmiş, piyasa ve haber akış testi');

const DAY = 86_400_000;
const LISTED = Math.floor((Date.now() - 6 * 365 * DAY) / DAY) * DAY; // kaynağın verebildiği en eski gün (~6 yıl)
const H_LIMIT = Date.now() - 60 * DAY; // saatlik veri yalnızca son 60 gün
const hostIp = Object.values(networkInterfaces()).flat().find((a) => a && a.family === 'IPv4' && !a.internal)?.address ?? '127.0.0.1';
let barsHits = 0;
const mock = http.createServer((req, res) => {
  const u = new URL(req.url, 'http://x');
  res.setHeader('content-type', 'application/json');
  if (u.pathname === '/q') return res.end(JSON.stringify({ data: [{ sym: 'HISTTEST', last: 150.5, ts: Date.now() }] }));
  if (u.pathname === '/bars') {
    barsHits++;
    const iv = u.searchParams.get('i');
    const from = Number(u.searchParams.get('from')) * 1000;
    const to = Number(u.searchParams.get('to')) * 1000;
    const step = iv === 'h' ? 3_600_000 : DAY;
    const start = Math.max(from, iv === 'h' ? H_LIMIT : LISTED);
    const bars = [];
    for (let t = Math.ceil(start / step) * step; t <= to && bars.length < 5000; t += step) {
      const wd = new Date(t).getUTCDay();
      if (wd === 0 || wd === 6) continue; // hafta sonu işlem yok
      const base = 100 + ((t / DAY) % 50);
      bars.push({ t: t / 1000, o: base, h: base + 2, l: base - 2, c: base + 1, v: 1000 });
    }
    return res.end(JSON.stringify({ bars }));
  }
  res.statusCode = 404; res.end('{}');
}).listen(4556);

const today = new Date().toISOString().slice(0, 10);
const cleanup = [];
try {
  // 1) Piyasa takvimi: BIST için bugüne özel tatil (testin gün/saatten bağımsız olması için)
  const badDate = await s.post('/api/markets/BIST/holidays', { day: '2026-02-30', kind: 'closed', name: 'x' });
  check('Geçersiz tarih reddedildi', badDate.status === 400);
  const noTime = await s.post('/api/markets/BIST/holidays', { day: today, kind: 'early', name: 'x' });
  check('Erken kapanışta saat zorunlu', noTime.status === 400);
  const crypto = await s.post('/api/markets/CRYPTO/holidays', { day: today, kind: 'closed', name: 'x' });
  check('7/24 piyasaya özel gün eklenemez', crypto.status === 400);
  const hol = await s.post('/api/markets/BIST/holidays', { day: today, kind: 'closed', name: 'Test tatili' });
  check('Özel tatil eklendi', hol.status === 200, JSON.stringify(hol.json));
  cleanup.push(() => s.del(`/api/markets/BIST/holidays/${today}`));
  const mk = await s.get('/api/markets/BIST');
  check('Panel: BIST bugün tatil ve özel gün listede', mk.json?.status === 'holiday' && mk.json?.custom?.some((c) => c.day === today), JSON.stringify({ st: mk.json?.status }));

  // 2) Sağlayıcı ve parite
  const gen = await s.post('/api/providers', {
    kind: 'generic', name: 'Geçmiş Testi', mode: 'always', enabled: true, config: { pollSeconds: 2 },
    spec: {
      baseUrl: `http://${hostIp}:4556`,
      quotes: { path: '/q?s={symbols}', batch: 10, list: 'data', map: { symbol: 'sym', price: 'last', time: 'ts', timeUnit: 'ms' } },
      bars: { path: '/bars?s={symbol}&i={interval}&from={fromS}&to={toS}', intervals: { '1d': 'd', '1h': 'h' }, limit: 5000, list: 'bars', map: { t: 't', o: 'o', h: 'h', l: 'l', c: 'c', v: 'v', timeUnit: 's' } },
    },
  });
  check('Test sağlayıcısı oluşturuldu', gen.status === 200, JSON.stringify(gen.json));
  cleanup.push(() => s.del(`/api/providers/${gen.json.id}`));
  const sym = await s.post('/api/symbols', { code: 'HISTTEST', name: 'Histtest Holding A.Ş.', asset_class: 'bist', exchange: 'BIST', country: 'TR', base_asset: 'HISTTEST', quote_asset: 'TRY', price_precision: 2, backfill: false });
  check('BIST paritesi oluşturuldu', sym.status === 200, JSON.stringify(sym.json));
  const SID = sym.json.id;
  cleanup.push(() => s.del(`/api/symbols/${SID}`));
  await s.put(`/api/symbols/${SID}/sources`, { customPriority: false, sources: [{ providerId: gen.json.id, providerSymbol: 'HISTTEST', enabled: true, transform: {} }] });
  const det0 = await s.get(`/api/symbols/${SID}`);
  check('Piyasa otomatik BIST ve tatil durumunda', det0.json?.market?.id === 'BIST' && det0.json?.market?.auto === true && det0.json?.market?.status === 'holiday', JSON.stringify(det0.json?.market));
  check('Otomatik anahtar kelime şirket adından üretildi', (det0.json?.autoKeywords ?? []).includes('Histtest'), JSON.stringify(det0.json?.autoKeywords));

  // 3) Geçmiş koruyucu: günlük (kaynak ~6 yıl verir), saatlik (60 gün), dakikalık (kaynak vermiyor)
  const stateOf = async () => Object.fromEntries(((await s.get(`/api/symbols/${SID}`)).json?.history ?? []).map((h) => [h.resolution, h]));
  let st = null;
  for (let i = 0; i < 12; i++) {
    await s.post('/api/history/check', { ids: [SID] });
    st = await waitFor(async () => { const x = await stateOf(); return ['partial', 'ok'].includes(x['1d']?.status) && ['partial', 'ok'].includes(x['1h']?.status) && x['1m']?.status === 'unsupported' ? x : null; }, 5000, 500);
    if (st) break;
  }
  check('Günlük geçmiş kaynağın sınırına kadar indirildi (kısmi)', st?.['1d']?.status === 'partial' && Math.abs(new Date(st['1d'].first_ts).getTime() - LISTED) < 5 * DAY, JSON.stringify(st?.['1d']));
  check('Kaynağın verebildiği en eski gün kaydedildi (tekrar istenmez)', !!st?.['1d']?.floor_ts);
  check('Saatlik geçmiş 60 gün sınırında', st?.['1h']?.status === 'partial' && new Date(st['1h'].first_ts).getTime() >= H_LIMIT - 2 * DAY, JSON.stringify(st?.['1h']));
  check('Dakikalık: kaynak desteklemiyor olarak işaretlendi', st?.['1m']?.status === 'unsupported');
  const hitsBefore = barsHits;
  await s.post('/api/history/check', { ids: [SID] });
  await sleep(4000);
  const st2 = await stateOf();
  check('Sınıra ulaşan geçmiş için kaynağa tekrar gidilmedi', barsHits === hitsBefore && ['partial', 'ok'].includes(st2['1d']?.status), `${hitsBefore}→${barsHits}`);
  const ov = await s.get('/api/history/overview');
  check('Arşiv özeti: 5 yıllık kapsam ve sayılar', ov.status === 200 && ov.json.covered5y >= 1 && ov.json.byRes['1d'].partial >= 1, JSON.stringify(ov.json?.byRes?.['1d']));

  // 4) Proje anahtarı
  const proj = await s.post('/api/projects', { name: `Geçmiş testi ${Date.now()}`, limits: { rpm: 100000, rpd: 10000000 } });
  const KEY = proj.json.key;
  cleanup.push(() => s.del(`/api/projects/${proj.json.id}`));
  const keyNoNews = await s.post(`/api/projects/${proj.json.id}/keys`, { name: 'haber yok', type: 'secret', scopes: ['quotes', 'candles', 'symbols', 'stream'] });

  // 5) Kapalı piyasa: fiyat ve mumlar
  await waitFor(async () => (await api('/v1/quotes/HISTTEST', KEY)).json?.data?.price > 0, 15000);
  await s.patch(`/api/providers/${gen.json.id}`, { enabled: false });
  await sleep(1500);
  execFileSync('redis-cli', ['-p', REDIS_PORT, ...(process.env.REDIS_PASSWORD ? ['-a', process.env.REDIS_PASSWORD, '--no-auth-warning'] : []), 'del', 'mc:q:HISTTEST']);
  const q = await api('/v1/quotes/HISTTEST', KEY);
  check('Redis boşken bile son fiyat dönüyor (kalıcı kayıt/mumlar)', q.json?.data?.price > 0 && ['last', 'history'].includes(q.json?.data?.priceSource), JSON.stringify(q.json));
  check('Fiyatta piyasa durumu: tatil, kapalı', q.json?.data?.marketStatus === 'holiday' && q.json?.data?.marketOpen === false && q.json?.data?.market === 'BIST');
  const c1 = await api('/v1/candles/HISTTEST?resolution=1d&limit=5', KEY);
  check('Günlük mumlar son veriden geriye (5 adet)', c1.json?.data?.length === 5, JSON.stringify(c1.json?.meta));
  const cw = await api('/v1/candles/HISTTEST?resolution=1w&limit=10', KEY);
  check('Haftalık birleştirme son veriye göre (10 hafta)', cw.json?.data?.length === 10);
  const cr = await api('/v1/candles/HISTTEST?range=1Y', KEY);
  check('range=1Y: yaklaşık bir yıllık iş günü', cr.json?.data?.length >= 240 && cr.json?.data?.length <= 270 && cr.json?.meta?.range === '1Y', `${cr.json?.data?.length}`);
  const sat = Date.parse('2026-11-28T00:00:00Z'), sun = Date.parse('2026-11-29T23:00:00Z');
  const ce = await api(`/v1/candles/HISTTEST?resolution=1h&from=${sat}&to=${sun}`, KEY);
  check('Boş aralıkta (hafta sonu) en yakın eski mum zamanı (nextTime)', ce.json?.data?.length === 0 && ce.json?.meta?.nextTime > 0 && ce.json.meta.nextTime < sat, JSON.stringify(ce.json?.meta));
  const udf = await api(`/udf/history?symbol=HISTTEST&resolution=60&from=${sat / 1000}&to=${sun / 1000}`, KEY);
  check('UDF: no_data + nextTime (grafik geçmişe kayar)', udf.json?.s === 'no_data' && udf.json?.nextTime > 0, JSON.stringify(udf.json));
  const usym = await api('/udf/symbols?symbol=HISTTEST', KEY);
  check('UDF sembol: BIST seansı, tatiller ve yarım günler', usym.json?.session === '1000-1810:23456' && usym.json?.session_holidays?.includes('20261029') && usym.json?.corrections?.includes('1000-1240:20261028'), JSON.stringify({ s: usym.json?.session, c: usym.json?.corrections?.slice(0, 40) }));
  const markets = await api('/v1/markets', KEY);
  check('API: piyasa listesi (14) ve BIST tatil', markets.json?.data?.length === 14 && markets.json.data.find((m) => m.id === 'BIST')?.status === 'holiday');
  const nyse = await api('/v1/markets/NYSE', KEY);
  check('API: NYSE haftalık program ve 2026 Şükran Günü', nyse.json?.data?.week?.[0]?.sessions?.some((x) => x.kind === 'regular' && x.from === '09:30') && nyse.json.data.holidays.some((h) => h.date === '2026-11-26' && h.type === 'closed'));
  check('API: bilinmeyen piyasa 404', (await api('/v1/markets/NOPE', KEY)).status === 404);
  const bySym = await api('/v1/symbols?market=BIST&limit=1000', KEY);
  check('API: piyasaya göre parite listesi', bySym.json?.data?.some((x) => x.symbol === 'HISTTEST' && x.market === 'BIST') && bySym.json.data.every((x) => x.market === 'BIST'));
  check('API: anahtarsız piyasa isteği reddedildi', (await api('/v1/markets', null)).status === 401);

  // 6) Haberler: push kaynak, eşleşme gücü, zaman çizelgesi, TradingView işaretleri, canlı akış
  const ns = await s.post('/api/news/sources', { kind: 'push', name: 'Test haber botu', language: 'tr' });
  check('Push haber kaynağı oluşturuldu', ns.status === 200 && ns.json.generatedToken?.startsWith('mcnews_'));
  cleanup.push(() => s.del(`/api/news/sources/${ns.json.id}`));
  await sleep(1200); // eşleştirici önbelleği yeni pariteyi görsün
  const pushNews = (items) => fetch(`${API}/v1/ingest/news`, { method: 'POST', headers: { authorization: `Bearer ${ns.json.generatedToken}`, 'content-type': 'application/json' }, body: JSON.stringify({ items }) }).then((r) => r.json());
  const t0 = Date.now() - 3 * 3_600_000;
  const pn = await pushNews([
    { id: 'h1', title: 'HISTTEST hissesinde rekor işlem hacmi', publishedAt: new Date(t0).toISOString() },
    { id: 'h2', title: 'Histtest yeni yatırımını duyurdu', publishedAt: new Date(t0 + 60_000).toISOString() },
    { id: 'h3', title: 'Borsada gün sonu', summary: 'Endekste HISTTEST öne çıktı.', publishedAt: new Date(t0 + 120_000).toISOString() },
    { id: 'h4', title: '<script>alert(1)</script> Kâr < beklenti & bülten', symbols: ['HISTTEST'], publishedAt: new Date(t0 + 180_000).toISOString() },
  ]);
  check('Haberler alındı', pn.inserted === 4, JSON.stringify(pn));
  const all = await api('/v1/news?symbol=HISTTEST&limit=10', KEY);
  const prim = await api('/v1/news?symbol=HISTTEST&importance=primary&limit=10', KEY);
  check('Tüm eşleşmeler (özet dahil) 4 haber', all.json?.data?.length === 4, `${all.json?.data?.length}`);
  check('Birincil eşleşmeler: başlık, otomatik ad ve kaynak etiketi (3)', prim.json?.data?.length === 3 && !prim.json.data.some((x) => x.title === 'Borsada gün sonu'), JSON.stringify(prim.json?.data?.map((x) => x.title)));
  const tl = await api(`/v1/news/timeline?symbol=HISTTEST&resolution=1h&from=${t0 - DAY}&to=${Date.now()}`, KEY);
  check('Zaman çizelgesi: saatlik gruplama', tl.json?.data?.length >= 1 && tl.json.data.reduce((a, e) => a + e.count, 0) === 3 && tl.json.data.every((e) => e.t % 3_600_000 === 0), JSON.stringify(tl.json?.data?.map((e) => [e.t, e.count])));
  check('Zaman çizelgesi haber izni olmayan anahtara kapalı', (await api('/v1/news/timeline?symbol=HISTTEST', keyNoNews.json?.key)).status === 403);
  const marks = await api(`/udf/marks?symbol=HISTTEST&from=${Math.floor((t0 - DAY) / 1000)}&to=${Math.floor(Date.now() / 1000)}&resolution=60`, KEY);
  check('UDF marks: işaret var, betik temizlenmiş ve metin HTML kaçışlı', Array.isArray(marks.json) && marks.json.length >= 1 && marks.json.some((m) => m.text.includes('Kâr &lt; beklenti &amp; bülten')) && !marks.json.some((m) => /<script|alert\(1\)<|<\/script/i.test(m.text)), JSON.stringify(marks.json).slice(0, 300));
  const tmarks = await api(`/udf/timescale_marks?symbol=HISTTEST&from=${Math.floor((t0 - DAY) / 1000)}&to=${Math.floor(Date.now() / 1000)}&resolution=60`, KEY);
  check('UDF zaman ekseni işaretleri: ipucu satırları', Array.isArray(tmarks.json) && tmarks.json[0]?.tooltip?.length >= 1 && tmarks.json[0].label === 'H');
  const chart = await s.get(`/api/symbols/${SID}/chart?range=1M`);
  check('Panel grafiği: mumlar ve haber işaretleri mumlara oturtulmuş', chart.json?.bars?.length > 10 && chart.json?.events?.length >= 1 && chart.json.events.every((e) => chart.json.bars.some((b) => b.t === e.t)), JSON.stringify({ bars: chart.json?.bars?.length, ev: chart.json?.events?.length }));

  // Canlı haber (WebSocket)
  const ws = new WebSocket(`${API.replace('http', 'ws')}/v1/stream`);
  const got = [];
  await new Promise((r) => ws.once('open', r));
  ws.on('message', (d) => got.push(JSON.parse(d.toString())));
  ws.send(JSON.stringify({ op: 'auth', key: KEY }));
  await waitFor(async () => got.some((m) => m.type === 'welcome' || m.op === 'auth'), 3000, 100);
  ws.send(JSON.stringify({ op: 'subscribe', channels: ['news:HISTTEST', 'markets'] }));
  await waitFor(async () => got.some((m) => m.type === 'ack'), 3000, 100);
  const ack = got.find((m) => m.type === 'ack');
  check('WS: haber ve piyasa kanallarına abone olundu', ack?.channels?.includes('news:HISTTEST') && ack.channels.includes('markets'), JSON.stringify(ack));
  check('WS: piyasa anlık görüntüsü geldi', got.some((m) => m.type === 'markets' && m.data?.length === 14));
  await pushNews([{ id: 'h5', title: 'HISTTEST için yeni açıklama', publishedAt: new Date().toISOString() }]);
  const live = await waitFor(async () => got.find((m) => m.type === 'news'), 6000, 100);
  check('WS: yeni haber anında iletildi', live?.symbol === 'HISTTEST' && live?.data?.title === 'HISTTEST için yeni açıklama', JSON.stringify(live));
  ws.close();
  const wsNo = new WebSocket(`${API.replace('http', 'ws')}/v1/stream`);
  const got2 = [];
  await new Promise((r) => wsNo.once('open', r));
  wsNo.on('message', (d) => got2.push(JSON.parse(d.toString())));
  wsNo.send(JSON.stringify({ op: 'auth', key: keyNoNews.json?.key }));
  await sleep(300);
  wsNo.send(JSON.stringify({ op: 'subscribe', channels: ['news:HISTTEST'] }));
  const ack2 = await waitFor(async () => got2.find((m) => m.type === 'ack'), 3000, 100);
  check('WS: haber izni olmayan anahtar haber kanalına abone olamaz', ack2?.errors?.length === 1 && !ack2.channels.length, JSON.stringify(ack2));
  wsNo.close();

  // 7) Otomatik anahtar kelimeyi kapatınca eşleşme yeniden hesaplanır
  await s.patch(`/api/symbols/${SID}`, { news_auto: false });
  const det1 = await s.get(`/api/symbols/${SID}`);
  check('Otomatik anahtar kelimeler kapatıldı', det1.json?.news_auto === false && (det1.json?.autoKeywords ?? []).length === 0);
} finally {
  for (const f of cleanup.reverse()) await f().catch(() => {});
  mock.close();
}
process.exit(summary('Geçmiş/piyasa/haber akışı') ? 0 : 1);
