// Yük testi: REST verimi/gecikmesi, WebSocket yayılımı (fan-out) ve bot gönderim verimi.
//   node test/load/run.mjs
// Ortam değişkenleri: DURATION (sn, varsayılan 15), CONNECTIONS (HTTP eşzamanlı bağlantı, 100),
// WS_CLIENTS (WebSocket istemcisi, 1000), TICK_RATE (saniyede gönderilen fiyat, 200)
// Not: İstemci ve sunucu aynı makinede çalışırsa sonuçlar sunucunun gerçek kapasitesinin altında kalır.
import autocannon from 'autocannon';
import WebSocket from 'ws';
import { API, Session, sleep } from '../e2e/lib.mjs';

const DURATION = Number(process.env.DURATION ?? 15);
const CONNECTIONS = Number(process.env.CONNECTIONS ?? 100);
const WS_CLIENTS = Number(process.env.WS_CLIENTS ?? 1000);
const TICK_RATE = Number(process.env.TICK_RATE ?? 200);
const RUN = Date.now().toString(36).toUpperCase();
const results = [];
const cleanup = [];

function pct(arr, p) { if (!arr.length) return null; const s = [...arr].sort((a, b) => a - b); return s[Math.min(s.length - 1, Math.floor((p / 100) * s.length))]; }

async function http(title, path, key) {
  const r = await autocannon({ url: API + path, connections: CONNECTIONS, duration: DURATION, headers: { authorization: `Bearer ${key}` }, pipelining: 1 });
  const row = { test: title, 'istek/sn': Math.round(r.requests.average), 'p50 ms': r.latency.p50, 'p99 ms': r.latency.p99, hata: r.errors + r.non2xx, toplam: r.requests.total };
  results.push(row);
  console.log(`  ${title}: ${row['istek/sn']} istek/sn, p50 ${row['p50 ms']} ms, p99 ${row['p99 ms']} ms, hata ${row.hata}`);
}

async function main() {
  console.log(`Yük testi (süre ${DURATION} sn, ${CONNECTIONS} HTTP bağlantısı, ${WS_CLIENTS} WebSocket istemcisi)\n`);
  const admin = new Session();
  await admin.login(process.env.ADMIN_EMAIL ?? 'admin@test.com', process.env.ADMIN_PASS ?? 'Guclu-Sifre-2026!');

  // Hazırlık: bot sağlayıcı + 20 parite + yüksek limitli anahtar
  const push = await admin.post('/api/providers', { kind: 'push', name: `Yük botu ${RUN}` });
  cleanup.push(() => admin.del(`/api/providers/${push.json.id}`));
  const codes = [];
  for (let i = 0; i < 20; i++) {
    const code = `LD${RUN.slice(-5)}${i}`.slice(0, 20);
    const s = await admin.post('/api/symbols', { code, name: `Yük ${i}`, asset_class: 'crypto', backfill: false });
    cleanup.push(() => admin.del(`/api/symbols/${s.json.id}`));
    await admin.put(`/api/symbols/${s.json.id}/sources`, { customPriority: false, sources: [{ providerId: push.json.id, providerSymbol: code, enabled: true, transform: {} }] });
    codes.push(code);
  }
  const proj = await admin.post('/api/projects', { name: `Yük testi ${RUN}`, createKey: false });
  cleanup.push(() => admin.del(`/api/projects/${proj.json.id}`));
  const k = await admin.post(`/api/projects/${proj.json.id}/keys`, { name: 'yük', type: 'secret', scopes: ['symbols', 'quotes', 'candles', 'stream', 'news', 'convert', 'udf'], limits: { rpm: 10_000_000, rpd: 1_000_000_000, wsConnections: 100_000, wsSubscriptions: 1000 } });
  const key = k.json.key;
  const token = push.json.generatedToken;
  await sleep(3000);
  // ilk fiyatlar
  await fetch(`${API}/v1/ingest`, { method: 'POST', headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' }, body: JSON.stringify({ ticks: codes.map((s) => ({ s, p: 100 })) }) });
  await sleep(1500);

  console.log('REST');
  await http('GET /v1/quotes (20 parite)', `/v1/quotes?symbols=${codes.join(',')}`, key);
  await http('GET /v1/quotes/{tek}', `/v1/quotes/${codes[0]}`, key);
  await http('GET /v1/symbols', '/v1/symbols?limit=100', key);
  await http('GET /v1/candles (1m, 500)', `/v1/candles/${codes[0]}?resolution=1m&limit=500`, key);

  console.log('\nWebSocket yayılımı');
  const lat = [];
  let received = 0;
  const clients = [];
  const t0 = Date.now();
  await Promise.all(Array.from({ length: WS_CLIENTS }, (_, i) => new Promise((resolve) => {
    const ws = new WebSocket(`${API.replace('http', 'ws')}/v1/stream?apikey=${key}`);
    ws.on('error', () => resolve());
    ws.on('open', () => { ws.send(JSON.stringify({ op: 'subscribe', channels: [`quotes:${codes[i % 5]}`] })); clients.push(ws); resolve(); });
    ws.on('message', (m) => {
      const d = JSON.parse(m.toString());
      if (d.type === 'quote' && !d.snapshot && d.data?.time) { received++; lat.push(Date.now() - d.data.time); }
    });
  })));
  const connectMs = Date.now() - t0;
  console.log(`  ${clients.length}/${WS_CLIENTS} bağlantı ${connectMs} ms içinde açıldı`);
  await sleep(1500);
  // TICK_RATE fiyat/sn, 5 paritede; her fiyat ~WS_CLIENTS/5 istemciye gider
  const sendFor = Math.min(DURATION, 10);
  let sent = 0;
  const end = Date.now() + sendFor * 1000;
  let price = 100;
  while (Date.now() < end) {
    const batch = [];
    for (let i = 0; i < TICK_RATE / 10; i++) { price += 0.01; batch.push({ s: codes[i % 5], p: Number(price.toFixed(2)), t: Date.now() }); }
    sent += batch.length;
    void fetch(`${API}/v1/ingest`, { method: 'POST', headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' }, body: JSON.stringify({ ticks: batch }) });
    await sleep(100);
  }
  await sleep(2000);
  const expected = sent * (WS_CLIENTS / 5);
  const row = { test: `WebSocket: ${clients.length} istemci, ${TICK_RATE} fiyat/sn`, 'mesaj/sn': Math.round(received / sendFor), 'p50 ms': pct(lat, 50), 'p99 ms': pct(lat, 99), teslim: `%${Math.round((received / Math.max(1, expected)) * 100)}` };
  results.push(row);
  console.log(`  ${row['mesaj/sn']} mesaj/sn istemcilere ulaştı, uçtan uca gecikme p50 ${row['p50 ms']} ms, p99 ${row['p99 ms']} ms (gönderilen ${sent} fiyat, beklenen en çok ${expected} mesaj, ulaşan ${received})`);
  for (const ws of clients) ws.close();

  console.log('\nBot gönderim verimi');
  const ing = await autocannon({
    url: `${API}/v1/ingest`, method: 'POST', connections: 20, duration: Math.min(DURATION, 10),
    headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
    body: JSON.stringify({ ticks: codes.map((s, i) => ({ s, p: 100 + i })) }),
  });
  const ingRow = { test: 'POST /v1/ingest (20 fiyatlık paket)', 'istek/sn': Math.round(ing.requests.average), 'fiyat/sn': Math.round(ing.requests.average * 20), 'p50 ms': ing.latency.p50, 'p99 ms': ing.latency.p99, hata: ing.errors + ing.non2xx };
  results.push(ingRow);
  console.log(`  ${ingRow['istek/sn']} istek/sn = ${ingRow['fiyat/sn']} fiyat/sn, p99 ${ingRow['p99 ms']} ms, hata ${ingRow.hata}`);
}

try { await main(); } catch (e) { console.error('Yük testi hatası:', e); process.exitCode = 1; } finally {
  for (const f of cleanup.reverse()) { try { await f(); } catch { /* yok say */ } }
}
console.log('\nÖzet');
console.table(results);
process.exit(process.exitCode ?? 0);
