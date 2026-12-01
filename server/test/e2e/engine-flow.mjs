// Motor akış testi: bot (push) → motor → REST/WS, yedeğe geçiş, geri dönüş, mumlar, sentetik parite.
import http from 'node:http';
import { networkInterfaces } from 'node:os';
import WebSocket from 'ws';
import { API, Session, api, check, sleep, summary, waitFor } from './lib.mjs';

const EMAIL = process.env.TEST_EMAIL ?? 'admin@test.com';
const PASS = process.env.TEST_PASS ?? 'Guclu-Sifre-2026!';
const s = new Session();
await s.login(EMAIL, PASS);
console.log('Motor akış testi');

// 1) Sahte REST sağlayıcı (yedek kaynak): sabit fiyat 200
let mockHits = 0;
// Yönetici adreslerinde loopback engelli (SSRF); sahte sağlayıcıya ağ IP'si üzerinden erişilir
const hostIp = Object.values(networkInterfaces()).flat().find((a) => a && a.family === 'IPv4' && !a.internal)?.address ?? '127.0.0.1';
const mock = http.createServer((req, res) => {
  mockHits++;
  if (req.url.startsWith('/q')) { res.setHeader('content-type', 'application/json'); return res.end(JSON.stringify({ data: [{ sym: 'TESTUSD', last: 200, ts: Date.now() }] })); }
  if (req.url.startsWith('/bars')) {
    const now = Math.floor(Date.now() / 86400000) * 86400000;
    const bars = Array.from({ length: 10 }, (_, i) => ({ t: (now - (9 - i) * 86400000) / 1000, o: 190 + i, h: 195 + i, l: 185 + i, c: 192 + i, v: 1000 }));
    res.setHeader('content-type', 'application/json'); return res.end(JSON.stringify({ bars }));
  }
  res.statusCode = 404; res.end('{}');
}).listen(4555);

// Ayarlar: hızlı geri dönüş
await s.put('/api/settings/data', { failover: { switchBackSeconds: 5, spikePercent: 30 } });

// 2) Sağlayıcılar
const push = await s.post('/api/providers', { kind: 'push', name: 'Test Botu', mode: 'always' });
check('Push sağlayıcı oluşturuldu ve belirteç üretildi', push.status === 200 && push.json.generatedToken?.startsWith('mcpush_'), JSON.stringify(push.json));
const gen = await s.post('/api/providers', {
  kind: 'generic', name: 'Sahte REST', mode: 'fallback', enabled: true, config: { pollSeconds: 2 },
  spec: {
    baseUrl: `http://${hostIp}:4555`,
    quotes: { path: '/q?s={symbols}', batch: 10, list: 'data', map: { symbol: 'sym', price: 'last', time: 'ts', timeUnit: 'ms' } },
    bars: { path: '/bars?s={symbol}&from={fromS}&to={toS}', intervals: { '1d': 'd' }, limit: 1000, list: 'bars', map: { t: 't', o: 'o', h: 'h', l: 'l', c: 'c', v: 'v', timeUnit: 's' } },
  },
});
check('Özel REST sağlayıcı (tarif) oluşturuldu', gen.status === 200, JSON.stringify(gen.json));
const test = await s.post(`/api/providers/${gen.json.id}/test`, { symbol: 'TESTUSD' });
check('Sağlayıcı testi: fiyat + mum adımları başarılı', test.json?.ok === true, JSON.stringify(test.json?.steps));

// 3) Parite: önce bot, sonra REST (özel sıralama)
const sym = await s.post('/api/symbols', { code: 'TESTUSD', name: 'Test / Dolar', asset_class: 'crypto', base_asset: 'TEST', quote_asset: 'USD', price_precision: 2, stale_after_seconds: 5, backfill: false });
check('Parite oluşturuldu', sym.status === 200, JSON.stringify(sym.json));
const srcs = await s.put(`/api/symbols/${sym.json.id}/sources`, { customPriority: true, sources: [
  { providerId: push.json.id, providerSymbol: 'TESTUSD', enabled: true, transform: {} },
  { providerId: gen.json.id, providerSymbol: 'TESTUSD', enabled: true, transform: {} },
] });
check('Kaynak sıralaması kaydedildi', srcs.status === 200);
const syn = await s.post('/api/symbols', { code: 'TESTX2', name: 'Test x2', asset_class: 'other', is_synthetic: true, formula: 'TESTUSD * 2', backfill: false });
check('Sentetik parite oluşturuldu', syn.status === 200, JSON.stringify(syn.json));

// 4) Proje ve anahtar
const proj = await s.post('/api/projects', { name: `E2E ${Date.now()}`, limits: { rpm: 100000, rpd: 10000000 } });
check('Proje + varsayılan anahtar oluşturuldu', proj.status === 200 && proj.json.key?.startsWith('mk_live_'));
const KEY = proj.json.key;
await sleep(2500); // motorun yeniden yüklemesi

// 5) WebSocket aboneliği
const ws = new WebSocket(`${API.replace('http', 'ws')}/v1/stream?apikey=${KEY}`);
const got = [];
ws.on('message', (m) => got.push(JSON.parse(m.toString())));
await new Promise((r, j) => { ws.on('open', r); ws.on('error', j); });
ws.send(JSON.stringify({ op: 'subscribe', channels: ['quotes:TESTUSD', 'candles:TESTUSD:1m', 'quotes:TESTX2'], throttle: 0 }));
const ack = await waitFor(() => got.find((m) => m.type === 'ack'), 5000);
check('WS abonelik onayı', ack && ack.channels.length === 3, JSON.stringify(got).slice(0, 400));

// 6) Bot fiyat gönderir
let price = 100;
let pushing = true;
const pusher = (async () => {
  while (pushing) {
    price += 0.01;
    await fetch(`${API}/v1/ingest`, { method: 'POST', headers: { authorization: `Bearer ${push.json.generatedToken}`, 'content-type': 'application/json' }, body: JSON.stringify({ ticks: [{ s: 'TESTUSD', p: Number(price.toFixed(2)), q: 1, t: Date.now() }] }) });
    await sleep(200);
  }
})();
const q1 = await waitFor(async () => { const r = await api('/v1/quotes?symbols=TESTUSD,TESTX2', KEY); const d = r.json?.data; return d?.[0]?.price > 99 && d?.[1]?.price ? d : null; }, 15000);
check('REST: bot fiyatı yayında', q1 && q1[0].price >= 100 && q1[0].price < 150, JSON.stringify(q1));
check('Sentetik = 2 × kaynak', q1 && Math.abs(q1[1].price - q1[0].price * 2) < 0.2, JSON.stringify(q1));
const wsQ = await waitFor(() => got.filter((m) => m.type === 'quote' && m.data.symbol === 'TESTUSD' && m.data.price >= 100).length >= 3, 8000);
check('WS: canlı fiyatlar geliyor (milisaniyelik)', !!wsQ, `alınan: ${got.length}`);
const wsC = await waitFor(() => got.find((m) => m.type === 'candle' && m.symbol === 'TESTUSD'), 8000);
check('WS: canlı mum güncellemesi', !!wsC, JSON.stringify(wsC));

// 7) Bot susar → yedek (REST, 200) devreye girer
pushing = false;
await pusher;
const fo = await waitFor(async () => { const r = await api('/v1/quotes/TESTUSD', KEY); return r.json?.data?.price === 200 ? r.json.data : null; }, 25000);
check('Yedeğe geçiş: bot susunca REST kaynağına geçildi', !!fo, `mock istek: ${mockHits}`);
const logs = await waitFor(async () => { const r = await s.get(`/api/logs?symbol=${sym.json.id}&limit=20`); return Array.isArray(r.json) && r.json.some((l) => /kaynak/.test(l.message)) ? r.json : null; }, 6000);
check('Olay günlüğünde kaynak değişimi kaydı', !!logs);

// 8) Bot geri gelir → 5 sn sonra öncelikli kaynağa dönüş
pushing = true;
const pusher2 = (async () => { while (pushing) { price += 0.01; await fetch(`${API}/v1/ingest`, { method: 'POST', headers: { authorization: `Bearer ${push.json.generatedToken}`, 'content-type': 'application/json' }, body: JSON.stringify({ ticks: [{ s: 'TESTUSD', p: Number(price.toFixed(2)), t: Date.now() }] }) }); await sleep(200); } })();
const back = await waitFor(async () => { const r = await api('/v1/quotes/TESTUSD', KEY); return r.json?.data?.price > 99 && r.json.data.price < 150 ? r.json.data : null; }, 25000);
check('Geri dönüş: öncelikli kaynak toparlanınca geri geçildi', !!back);
pushing = false;
await pusher2;

// 9) Sıçrama filtresi: tek seferlik saçma fiyat yayınlanmamalı
await fetch(`${API}/v1/ingest`, { method: 'POST', headers: { authorization: `Bearer ${push.json.generatedToken}`, 'content-type': 'application/json' }, body: JSON.stringify({ ticks: [{ s: 'TESTUSD', p: 9999, t: Date.now() }] }) });
await sleep(800);
const sp = await api('/v1/quotes/TESTUSD', KEY);
check('Sıçrama filtresi: hatalı tek fiyat yayınlanmadı', sp.json?.data?.price < 1000, JSON.stringify(sp.json?.data));

// 10) Mumlar ve geçmiş doldurma
await sleep(2500);
const c = await api('/v1/candles/TESTUSD?resolution=1m&limit=10', KEY);
check('REST: 1 dk mumlar oluştu', c.status === 200 && c.json.data.length >= 1, JSON.stringify(c.json).slice(0, 200));
const bf = await s.post(`/api/symbols/${sym.json.id}/backfill`, { resolutions: ['1d'], days: 30 });
check('Geçmiş doldurma işi kuyruğa eklendi', bf.status === 200 && bf.json.jobs.length === 1);
const done = await waitFor(async () => { const r = await s.get(`/api/symbols/${sym.json.id}`); const j = r.json?.jobs?.find((x) => x.id === bf.json.jobs[0]); return j?.status === 'done' ? j : null; }, 30000);
check('Geçmiş doldurma tamamlandı (yedek kaynaktan)', done && done.rows >= 9, JSON.stringify(done));
const d1 = await api('/v1/candles/TESTUSD?resolution=1d&limit=50', KEY);
check('Günlük mumlar API\'de', d1.json?.data?.length >= 9);
const w1 = await api('/v1/candles/TESTUSD?resolution=1w&limit=10', KEY);
check('Haftalık birleştirme (1w)', w1.status === 200 && w1.json.data.length >= 1);
const udf = await api(`/udf/k/${KEY}/history?symbol=TESTUSD&resolution=1D&from=${Math.floor(Date.now() / 1000) - 40 * 86400}&to=${Math.floor(Date.now() / 1000)}`);
check('UDF history (TradingView grafik kütüphanesi)', udf.json?.s === 'ok' && udf.json.t.length >= 9, JSON.stringify(udf.json).slice(0, 120));
const conv = await api('/v1/convert?from=TEST&to=USD&amount=10', KEY);
check('Çevirici: TEST → USD', conv.status === 200 && conv.json.data.result > 900, JSON.stringify(conv.json));

ws.close();
mock.close();
// temizlik
await s.del(`/api/symbols/${syn.json.id}`);
await s.del(`/api/symbols/${sym.json.id}`);
await s.del(`/api/providers/${gen.json.id}`);
await s.del(`/api/providers/${push.json.id}`);
await s.del(`/api/projects/${proj.json.id}`);
process.exit(summary('Motor akış testi') ? 0 : 1);
