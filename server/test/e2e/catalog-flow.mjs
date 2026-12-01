// Birleşik katalog akışı: sağlayıcı listesinin eşitlenmesi, aranması, tek tıkla parite ekleme,
// kaynakların otomatik bağlanması, yeni sağlayıcının mevcut paritelere bağlanması, kur tablosu ve canlı akış.
//   node test/e2e/catalog-flow.mjs   (admin + gateway + worker çalışırken)
import http from 'node:http';
import { networkInterfaces } from 'node:os';
import { ADMIN, Session, check, sleep, summary, waitFor } from './lib.mjs';

const RUN = Date.now().toString(36).slice(-5).toUpperCase().replace(/[^A-Z]/g, 'X');
const hostIp = Object.values(networkInterfaces()).flat().find((a) => a && a.family === 'IPv4' && !a.internal)?.address ?? '127.0.0.1';
const A = `Q${RUN}`; // kripto: A + USDT
const B = `W${RUN}`;
const cleanup = [];

// Sahte sağlayıcılar: biri tam liste (katalog) verir, diğeri farklı sembol biçimi kullanır
const list1 = { data: [
  { s: `${A}USDT`, n: `${A}/USDT`, b: A, q: 'USDT', t: 'crypto' },
  { s: `${B}USDT`, n: `${B}/USDT`, b: B, q: 'USDT', t: 'crypto' },
  { s: `${A}TRY`, n: `${A}/TRY`, b: A, q: 'TRY', t: 'crypto' },
] };
const list2 = { data: [{ s: `${A}-USDT`, n: `${A} Tether`, b: A, q: 'USDT', t: 'crypto' }] };
let price = 1.2345;
const mock = http.createServer((req, res) => {
  const u = new URL(req.url, 'http://x');
  res.setHeader('content-type', 'application/json');
  if (u.pathname === '/one/list') return res.end(JSON.stringify(list1));
  if (u.pathname === '/two/list') return res.end(JSON.stringify(list2));
  if (u.pathname.endsWith('/q')) {
    const syms = String(u.searchParams.get('s') ?? '').split(',').filter(Boolean);
    price += 0.0001;
    return res.end(JSON.stringify({ data: syms.map((s) => ({ sym: s, last: price, ts: Date.now() })) }));
  }
  res.statusCode = 404; res.end('{}');
}).listen(4561);

const spec = (prefix, withList = true) => ({
  baseUrl: `http://${hostIp}:4561`,
  quotes: { path: `/${prefix}/q?s={symbols}`, batch: 20, list: 'data', map: { symbol: 'sym', price: 'last', time: 'ts', timeUnit: 'ms' } },
  ...(withList ? { catalog: { path: `/${prefix}/list`, list: 'data', map: { symbol: 's', name: 'n', base: 'b', quote: 'q', type: 't' } } } : {}),
});

const s = new Session();
try {
  await s.login(process.env.ADMIN_EMAIL ?? 'admin@test.com', process.env.ADMIN_PASS ?? 'Guclu-Sifre-2026!');
  console.log('Birleşik katalog akışı\n');

  // 1) Listesi olan sağlayıcı eklenince katalog kendiliğinden eşitlenir
  const p1 = await s.post('/api/providers', { kind: 'generic', name: `Katalog A ${RUN}`, mode: 'always', enabled: true, config: { pollSeconds: 2 }, spec: spec('one') });
  check('Listesi olan sağlayıcı eklendi', p1.status === 200 && p1.json?.id, JSON.stringify(p1.json).slice(0, 200));
  cleanup.push(() => s.del(`/api/providers/${p1.json.id}`));
  const st1 = await waitFor(async () => {
    const r = await s.get('/api/catalog/status');
    const row = r.json?.find((x) => x.id === p1.json.id);
    return row?.status === 'ok' ? row : null;
  }, 45000);
  check('Katalog kendiliğinden eşitlendi (sembol listesi çekildi)', st1?.items === 3, JSON.stringify(st1));

  // 2) Arama: ortak kod, okunur ad, sağlayıcı bilgisi
  const sr = await s.get(`/api/catalog/search?q=${A}&live=0`);
  const g = sr.json?.items?.find((x) => x.code === `${A}USDT`);
  check('Aramada ortak kod ve okunur ad görünür', !!g && g.name === `${A} / Tether` && g.assetClass === 'crypto' && g.providers.some((p) => p.id === p1.json.id && p.symbol === `${A}USDT`), JSON.stringify(sr.json).slice(0, 300));
  check('Henüz eklenmemiş parite işaretli değil', g?.symbolId === null);
  const fc = await s.get('/api/catalog/facets');
  check('Filtre seçenekleri (sınıf, sağlayıcı, karşılık birim) hesaplanır', fc.status === 200 && fc.json.classes.some((c) => c.id === 'crypto') && fc.json.quotes.some((q) => q.id === 'USDT'));
  const inj = await s.get(`/api/catalog/search?q=${encodeURIComponent("%' or 1=1 --")}&live=0`);
  check('Arama girdisi güvenli (SQL ve joker karakter)', inj.status === 200 && inj.json.total === 0, `${inj.status} ${inj.json?.total}`);

  // 3) Tek tıkla ekleme: bilgiler ve kaynak otomatik
  const act = await s.post('/api/catalog/activate', { codes: [`${A}USDT`], backfill: false });
  check('Katalogdan parite eklendi, kaynak otomatik bağlandı', act.status === 200 && act.json.created === 1 && act.json.sources >= 1, JSON.stringify(act.json));
  const sid = act.json.ids?.[0];
  cleanup.unshift(() => s.del(`/api/symbols/${sid}`));
  const sym = await s.get(`/api/symbols/${sid}`);
  check('Parite bilgileri katalogdan doldu (ad, sınıf, baz/karşılık)', sym.json?.name === `${A} / Tether` && sym.json.asset_class === 'crypto' && sym.json.base_asset === A && sym.json.quote_asset === 'USDT', JSON.stringify(sym.json).slice(0, 200));
  check('Kaynakta sağlayıcının kendi sembolü kullanıldı', sym.json?.sources?.some((x) => x.provider_id === p1.json.id && x.provider_symbol === `${A}USDT`));
  const again = await s.post('/api/catalog/activate', { codes: [`${A}USDT`], backfill: false });
  check('Aynı parite ikinci kez eklenmez', again.json.created === 0 && again.json.existing === 1, JSON.stringify(again.json));
  const live = await waitFor(async () => { const r = await s.get(`/api/symbols/${sid}`); return r.json?.quote?.p > 0 ? r.json.quote : null; }, 20000);
  check('Eklenen pariteye hemen fiyat akıyor', live?.p > 1, JSON.stringify(live));

  // 4) Yeni sağlayıcı eklenince mevcut paritelere kendiliğinden bağlanır
  const p2 = await s.post('/api/providers', { kind: 'generic', name: `Katalog B ${RUN}`, mode: 'fallback', enabled: true, config: { pollSeconds: 2 }, spec: spec('two') });
  cleanup.splice(1, 0, () => s.del(`/api/providers/${p2.json.id}`));
  const attached = await waitFor(async () => {
    const r = await s.get(`/api/symbols/${sid}`);
    return r.json?.sources?.find((x) => x.provider_id === p2.json.id) ?? null;
  }, 45000);
  check('Yeni sağlayıcı mevcut pariteye kendiliğinden bağlandı (farklı sembol biçimiyle)', attached?.provider_symbol === `${A}-USDT`, JSON.stringify(attached));
  const auto = await s.post(`/api/symbols/${sid}/auto-sources`);
  check('"Kaynakları otomatik bul" eksik kaynak yoksa bir şey eklemez', auto.status === 200 && auto.json.added === 0, JSON.stringify(auto.json));
  const opts = await s.get(`/api/symbols/${sid}/source-options?provider=${p1.json.id}&q=${A}`);
  check('Kaynak eklerken sağlayıcıdaki semboller listelenir (yazmak gerekmez)', opts.status === 200 && opts.json.items.some((x) => x.symbol === `${A}TRY`), JSON.stringify(opts.json).slice(0, 200));

  // 5) Toplu ekleme: filtreyle
  const bulk = await s.post('/api/catalog/activate', { filter: { q: B, provider: p1.json.id }, backfill: false });
  check('Filtreyle toplu ekleme', bulk.status === 200 && bulk.json.created === 1, JSON.stringify(bulk.json));
  for (const id of bulk.json.ids ?? []) if (id !== sid) cleanup.unshift(() => s.del(`/api/symbols/${id}`));

  // 6) Kur tablosu ve canlı akış
  const rates = await s.get('/api/rates?quote=TRY');
  check('Kur tablosu yanıt verir', rates.status === 200 && Array.isArray(rates.json.items));
  const sse = await new Promise((resolve) => {
    const req = http.get(`${ADMIN}/api/live?codes=${A}USDT`, { headers: { cookie: s.cookie } }, (res) => {
      let buf = '';
      const t = setTimeout(() => { req.destroy(); resolve({ status: res.statusCode, buf }); }, 6000);
      res.on('data', (d) => { buf += d; if (/data: \{/.test(buf)) { clearTimeout(t); req.destroy(); resolve({ status: res.statusCode, type: res.headers['content-type'], buf }); } });
    });
    req.on('error', () => resolve({ status: 0, buf: '' }));
  });
  check('Canlı fiyat akışı (SSE) veri gönderir', sse.status === 200 && /text\/event-stream/.test(sse.type ?? '') && sse.buf.includes(`${A}USDT`), `${sse.status} ${String(sse.buf).slice(0, 120)}`);
  const anon = await fetch(`${ADMIN}/api/live?codes=${A}USDT`);
  check('Canlı akış oturumsuz kapalı', anon.status === 401, `${anon.status}`);
  const anonCat = await fetch(`${ADMIN}/api/catalog/search?q=a`);
  check('Katalog araması oturumsuz kapalı', anonCat.status === 401, `${anonCat.status}`);
} catch (e) {
  console.error(e);
  check('Test betiği hatasız tamamlandı', false, e.message);
} finally {
  for (const f of cleanup) { try { await f(); } catch { /* yok say */ } }
  mock.close();
}
await sleep(200);
const ok = summary('Katalog akışı');
process.exit(ok ? 0 : 1);
