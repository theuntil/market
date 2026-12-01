import type { FastifyInstance } from 'fastify';
import { getSettings } from '../core/settings';
import { RESOLUTIONS } from '../core/time';

/** OpenAPI 3.1 şeması (Türkçe) ve sade dokümantasyon sayfası. */
export function openapi(siteName: string, baseUrl: string) {
  const sym = { name: 'symbol', in: 'path', required: true, schema: { type: 'string' }, example: 'BTCUSDT' };
  const ok = (desc: string, example: unknown) => ({ 200: { description: desc, content: { 'application/json': { example } } }, 401: { $ref: '#/components/responses/Unauthorized' }, 429: { $ref: '#/components/responses/RateLimited' } });
  return {
    openapi: '3.1.0',
    info: { title: `${siteName} Piyasa Veri API`, version: '1.0.0', description: 'Döviz, kripto, borsa, emtia ve endeks verileri. Tüm zamanlar Unix milisaniye (UTC). Yanıtlar `{ data, meta }` biçimindedir; hatalar `{ error: { code, message } }`.' },
    servers: [{ url: baseUrl || '/' }],
    security: [{ bearer: [] }],
    components: {
      securitySchemes: { bearer: { type: 'http', scheme: 'bearer', description: 'Panelden aldığınız proje anahtarı: `Authorization: Bearer mk_live_...`. Alternatif: `x-api-key` başlığı veya `?apikey=` parametresi.' } },
      responses: {
        Unauthorized: { description: 'Anahtar eksik/geçersiz', content: { 'application/json': { example: { error: { code: 'INVALID_KEY', message: 'Geçersiz API anahtarı' } } } } },
        RateLimited: { description: 'Limit aşıldı (Retry-After başlığına bakın)', content: { 'application/json': { example: { error: { code: 'RATE_LIMITED', message: 'Dakikalık istek limiti aşıldı' } } } } },
      },
    },
    paths: {
      '/v1/symbols': { get: { summary: 'Parite listesi', tags: ['Pariteler'], parameters: [
        { name: 'q', in: 'query', schema: { type: 'string' }, description: 'Kod veya ada göre arama' },
        { name: 'type', in: 'query', schema: { type: 'string' }, description: 'Varlık sınıfı: crypto, forex, metal, stock, bist, index, commodity...' },
        { name: 'exchange', in: 'query', schema: { type: 'string' } }, { name: 'tag', in: 'query', schema: { type: 'string' } },
        { name: 'limit', in: 'query', schema: { type: 'integer', default: 100, maximum: 1000 } }, { name: 'offset', in: 'query', schema: { type: 'integer', default: 0 } },
      ], responses: ok('Pariteler', { data: [{ symbol: 'USDTRY', name: 'Dolar / Türk Lirası', shortName: 'USD/TRY', type: 'forex', base: 'USD', quote: 'TRY', pricePrecision: 4, logo: 'https://cdn.site.com/img/usd.webp' }], meta: { total: 1, limit: 100, offset: 0 } }) } },
      '/v1/symbols/{symbol}': { get: { summary: 'Parite detayı', tags: ['Pariteler'], parameters: [sym], responses: ok('Parite', { data: { symbol: 'BTCUSDT', name: 'Bitcoin / Tether', type: 'crypto' } }) } },
      '/v1/asset-classes': { get: { summary: 'Varlık sınıfları', tags: ['Pariteler'], responses: ok('Sınıflar', { data: [{ id: 'forex', name: 'Döviz', symbols: 42 }] }) } },
      '/v1/quotes': { get: { summary: 'Anlık fiyatlar (çoklu)', tags: ['Fiyatlar'], parameters: [{ name: 'symbols', in: 'query', required: true, schema: { type: 'string' }, example: 'BTCUSDT,USDTRY,XAUUSD,GAUTRY' }],
        responses: ok('Fiyatlar', { data: [{ symbol: 'USDTRY', price: 42.1234, bid: 42.12, ask: 42.13, time: 1764230400000, open: 42.0, high: 42.2, low: 41.95, volume: null, prevClose: 42.05, change: 0.0734, changePercent: 0.1746, marketOpen: true, marketStatus: 'open', market: 'FX', priceSource: 'live' }] }), description: 'Piyasa kapalıyken son bilinen fiyat döner (priceSource: last/history). marketStatus: open, pre, post, break, closed, holiday.' } },
      '/v1/quotes/{symbol}': { get: { summary: 'Anlık fiyat', tags: ['Fiyatlar'], parameters: [sym], responses: ok('Fiyat', { data: { symbol: 'BTCUSDT', price: 97123.5 } }) } },
      '/v1/candles/{symbol}': { get: { summary: 'Mum (OHLCV) geçmişi', tags: ['Fiyatlar'], parameters: [sym,
        { name: 'resolution', in: 'query', schema: { type: 'string', enum: RESOLUTIONS.map((r) => r.id), default: '1d' } },
        { name: 'range', in: 'query', schema: { type: 'string', enum: ['1D', '5D', '1W', '1M', '3M', '6M', '1Y', '5Y', 'ALL'] }, description: 'Son kayıtlı mumdan geriye hazır aralık (kapalı piyasada son seans)' },
        { name: 'from', in: 'query', schema: { type: 'string' }, description: 'Unix sn/ms veya ISO tarih' }, { name: 'to', in: 'query', schema: { type: 'string' }, description: 'Varsayılan: şimdi' },
        { name: 'limit', in: 'query', schema: { type: 'integer', default: 500, maximum: 5000 }, description: 'Aralığın sonundan en fazla bu kadar mum' },
      ], responses: ok('Mumlar (eskiden yeniye)', { data: [{ t: 1764201600000, o: 42.0, h: 42.2, l: 41.95, c: 42.12, v: 0 }], meta: { symbol: 'USDTRY', resolution: '1d', count: 1, marketStatus: 'closed' } }),
        description: 'from verilmezse son veriden geriye sayılır. Aralık boşsa meta.nextTime en yakın eski mumun zamanıdır.' } },
      '/v1/markets': { get: { summary: 'Piyasa saatleri ve anlık durum', tags: ['Piyasalar'], responses: ok('Piyasalar', { data: [{ id: 'BIST', name: 'Borsa İstanbul', status: 'open', open: true, label: 'Açık', nextOpen: 1764313200000, nextClose: 1764255000000, timezone: 'Europe/Istanbul', today: { day: '2026-11-27', sessions: [{ kind: 'regular', from: 1764226800000, to: 1764255000000, local: '10:00–18:00' }] }, symbols: 120 }] }) } },
      '/v1/markets/{id}': { get: { summary: 'Piyasa detayı: haftalık program ve tatiller', tags: ['Piyasalar'], parameters: [{ name: 'id', in: 'path', required: true, schema: { type: 'string' }, example: 'BIST' }],
        responses: ok('Piyasa', { data: { id: 'NYSE', week: [{ day: 1, name: 'Pazartesi', sessions: [{ kind: 'regular', from: '09:30', to: '16:00' }] }], holidays: [{ date: '2026-11-26', type: 'closed', close: null, name: 'Şükran Günü' }, { date: '2026-11-27', type: 'early', close: '13:00', name: 'Şükran Günü sonrası (erken kapanış)' }] } }) } },
      '/v1/news/timeline': { get: { summary: 'Haber zaman çizelgesi (grafik işaretleri)', tags: ['Haberler'], parameters: [
        { name: 'symbol', in: 'query', required: true, schema: { type: 'string' }, example: 'USDTRY' }, { name: 'resolution', in: 'query', schema: { type: 'string', default: '1h' } },
        { name: 'from', in: 'query', schema: { type: 'string' } }, { name: 'to', in: 'query', schema: { type: 'string' } },
        { name: 'importance', in: 'query', schema: { type: 'string', enum: ['primary', 'all'], default: 'primary' } },
      ], responses: ok('Mum zamanına göre gruplanmış haberler', { data: [{ t: 1764226800000, count: 2, items: [{ id: 1, title: 'TCMB faiz kararını açıkladı', url: 'https://...', source: 'AA', publishedAt: 1764227100000 }] }] }) } },
      '/v1/news': { get: { summary: 'Haberler', tags: ['Haberler'], parameters: [
        { name: 'symbols', in: 'query', schema: { type: 'string' }, example: 'USDTRY,XAUUSD' }, { name: 'q', in: 'query', schema: { type: 'string' } },
        { name: 'lang', in: 'query', schema: { type: 'string' }, example: 'tr' }, { name: 'before', in: 'query', schema: { type: 'string' }, description: 'Sayfalama: meta.next değeri' },
        { name: 'importance', in: 'query', schema: { type: 'string', enum: ['primary'] }, description: 'primary: yalnızca başlıkta geçen/etiketlenen pariteler' },
        { name: 'from', in: 'query', schema: { type: 'string' } }, { name: 'to', in: 'query', schema: { type: 'string' } },
        { name: 'limit', in: 'query', schema: { type: 'integer', default: 30, maximum: 100 } },
      ], responses: ok('Haberler', { data: [{ id: 1, title: 'Dolar güne yükselişle başladı', url: 'https://...', source: 'GDELT', publishedAt: 1764230400000, symbols: ['USDTRY'] }], meta: { next: 1764230000000 } }) } },
      '/v1/convert': { get: { summary: 'Döviz/varlık çevirici', tags: ['Araçlar'], parameters: [
        { name: 'from', in: 'query', required: true, schema: { type: 'string' }, example: 'USD' }, { name: 'to', in: 'query', required: true, schema: { type: 'string' }, example: 'TRY' },
        { name: 'amount', in: 'query', schema: { type: 'number', default: 1 } },
      ], responses: ok('Sonuç', { data: { from: 'USD', to: 'TRY', amount: 100, rate: 42.1234, result: 4212.34, path: ['USDTRY'] } }) } },
      '/v1/rates': { get: { summary: 'Kur tablosu (dolar, euro, altın, bitcoin… kaç TL)', tags: ['Araçlar'], description: 'Her birimin seçilen birim karşılığı. Doğrudan parite yoksa ters veya çapraz kur hesaplanır; changePct önceki kapanışa göre değişimdir.', parameters: [
        { name: 'quote', in: 'query', schema: { type: 'string', default: 'TRY' }, example: 'TRY' },
        { name: 'assets', in: 'query', schema: { type: 'string' }, example: 'USD,EUR,GBP,XAU,GAU,BTC', description: 'Virgülle ayrılmış birimler (en fazla 100). Boşsa popüler birimler.' },
      ], responses: ok('Kurlar', { data: [{ asset: 'USD', name: 'ABD Doları', type: 'fiat', rate: 42.1234, changePct: 0.12, path: ['USDTRY'], time: 1764230400000 }, { asset: 'GAU', name: 'Gram Altın', type: 'metal', rate: 5512.4, changePct: -0.4, path: ['GAUTRY'], time: 1764230400000 }], meta: { quote: 'TRY' } }) } },
      '/v1/me': { get: { summary: 'Anahtar bilgisi ve bugünkü kullanım', tags: ['Hesap'], responses: ok('Bilgi', { data: { project: 'Haber Sitesi', scopes: ['quotes'], limits: { rpm: 600, rpd: 500000 }, usage: { today: 1234 } } }) } },
      '/v1/ingest': { post: { summary: 'Bot veri gönderimi (push sağlayıcı)', tags: ['Veri gönderme'], security: [], description: '`Authorization: Bearer mcpush_...` ile.', requestBody: { content: { 'application/json': { example: { ticks: [{ s: 'BENIM_SEMBOLUM', p: 123.45, b: 123.4, a: 123.5, t: 1764230400000 }] } } } }, responses: { 200: { description: 'Kabul edildi' } } } },
      '/v1/ingest/news': { post: { summary: 'Haber gönderimi (push haber kaynağı)', tags: ['Veri gönderme'], security: [], requestBody: { content: { 'application/json': { example: { items: [{ id: 'h1', title: 'Başlık', summary: 'Özet', url: 'https://...', image: 'https://...', publishedAt: '2026-11-27T10:00:00Z', symbols: ['USDTRY'] }] } } } }, responses: { 200: { description: 'Kaydedildi' } } } },
    },
    tags: [{ name: 'Pariteler' }, { name: 'Fiyatlar' }, { name: 'Piyasalar' }, { name: 'Haberler' }, { name: 'Araçlar' }, { name: 'Hesap' }, { name: 'Veri gönderme' }],
  };
}

const PAGE = (title: string) => `<!doctype html><html lang="tr"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${title}</title>
<style>
:root{--bg:#f2f2f7;--card:#fff;--text:#111;--muted:#6b6b70;--line:#e5e5ea;--accent:#4f46e5;--code:#f6f6f9}
@media(prefers-color-scheme:dark){:root{--bg:#000;--card:#1c1c1e;--text:#f5f5f7;--muted:#9a9aa0;--line:#2c2c2e;--accent:#8b85ff;--code:#121214}}
*{box-sizing:border-box}body{margin:0;background:var(--bg);color:var(--text);font:15px/1.55 -apple-system,BlinkMacSystemFont,"Segoe UI",Inter,Roboto,sans-serif}
.wrap{max-width:980px;margin:0 auto;padding:32px 18px 80px}h1{font-size:30px;margin:0 0 6px;letter-spacing:-.02em}.lead{color:var(--muted);margin:0 0 28px}
.card{background:var(--card);border-radius:18px;padding:20px 22px;margin:14px 0}h2{font-size:13px;text-transform:uppercase;letter-spacing:.06em;color:var(--muted);margin:34px 0 8px}
.ep{display:flex;gap:10px;align-items:center;flex-wrap:wrap}.m{font:600 12px ui-monospace,monospace;padding:3px 8px;border-radius:7px;background:#e8f5e9;color:#1b5e20}.m.post{background:#fff3e0;color:#e65100}
@media(prefers-color-scheme:dark){.m{background:#12301a;color:#7ee2a0}.m.post{background:#3a2410;color:#ffb36b}}
.p{font:600 14px ui-monospace,monospace}.s{color:var(--muted);margin:6px 0 0}table{width:100%;border-collapse:collapse;margin-top:12px;font-size:13px}td{border-top:1px solid var(--line);padding:7px 6px;vertical-align:top}
td:first-child{font-family:ui-monospace,monospace;white-space:nowrap;width:1%}pre{background:var(--code);border-radius:12px;padding:12px 14px;overflow:auto;font-size:12.5px;margin:12px 0 0}
code{font-family:ui-monospace,SFMono-Regular,Menlo,monospace}.req{color:#d32f2f;font-size:11px}</style></head><body><div class="wrap" id="app">Yükleniyor…</div>
<script src="/docs/app.js"></script></body></html>`;

const APP_JS = `(async function(){
var spec=await (await fetch('/openapi.json')).json();var el=document.getElementById('app');
function esc(s){return String(s==null?'':s).replace(/[&<>"]/g,function(c){return{'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;'}[c]})}
var base=(spec.servers&&spec.servers[0]&&spec.servers[0].url)||location.origin;if(base==='/')base=location.origin;
var h='<h1>'+esc(spec.info.title)+'</h1><p class="lead">'+esc(spec.info.description)+'</p>';
h+='<div class="card"><b>Kimlik doğrulama</b><p class="s">Her istekte <code>Authorization: Bearer mk_live_...</code> başlığı gönderin. Tarayıcıdan kullanacağınız siteler için panelden <b>herkese açık</b> (mk_pub_) anahtar oluşturup izinli siteleri girin.</p><pre>curl -H "Authorization: Bearer ANAHTARINIZ" "'+esc(base)+'/v1/quotes?symbols=USDTRY,GAUTRY,BTCUSDT"</pre></div>';
h+='<div class="card"><b>Canlı akış (WebSocket)</b><p class="s">Adres: <code>'+esc(base.replace(/^http/,'ws'))+'/v1/stream?apikey=ANAHTAR</code></p><pre>{"op":"subscribe","channels":["quotes:BTCUSDT","quotes:USDTRY","candles:XAUUSD:1m"],"throttle":250}\\n\\n// sunucudan:\\n{"type":"quote","data":{"symbol":"BTCUSDT","price":97123.5,"time":1764230400123,...}}\\n{"type":"candle","symbol":"XAUUSD","resolution":"1m","data":{"t":...,"o":...,"h":...,"l":...,"c":...,"v":...}}</pre><p class="s">throttle: 0 = her fiyat değişimi (milisaniye), 250 = en fazla 4/sn. 30 sn içinde bir <code>{"op":"ping"}</code> gönderin.</p></div>';
h+='<div class="card"><b>TradingView grafik kütüphanesi (UDF)</b><p class="s">Datafeed adresi: <code>'+esc(base)+'/udf/k/HERKESE_ACIK_ANAHTAR</code></p></div>';
var groups={};Object.keys(spec.paths).forEach(function(p){Object.keys(spec.paths[p]).forEach(function(m){var o=spec.paths[p][m];var t=(o.tags&&o.tags[0])||'Diğer';(groups[t]=groups[t]||[]).push({p:p,m:m,o:o})})});
Object.keys(groups).forEach(function(g){h+='<h2>'+esc(g)+'</h2>';groups[g].forEach(function(e){
h+='<div class="card"><div class="ep"><span class="m '+e.m+'">'+e.m.toUpperCase()+'</span><span class="p">'+esc(e.p)+'</span></div><p class="s">'+esc(e.o.summary)+(e.o.description?' — '+esc(e.o.description):'')+'</p>';
if(e.o.parameters&&e.o.parameters.length){h+='<table>';e.o.parameters.forEach(function(x){h+='<tr><td>'+esc(x.name)+(x.required?' <span class="req">zorunlu</span>':'')+'</td><td>'+esc(x.description||'')+(x.example?' Örn: <code>'+esc(x.example)+'</code>':'')+(x.schema&&x.schema.enum?' ('+esc(x.schema.enum.join(', '))+')':'')+'</td></tr>'});h+='</table>'}
var rb=e.o.requestBody&&e.o.requestBody.content['application/json'];if(rb)h+='<pre>'+esc(JSON.stringify(rb.example,null,2))+'</pre>';
var r=e.o.responses&&e.o.responses[200]&&e.o.responses[200].content;if(r)h+='<pre>'+esc(JSON.stringify(r['application/json'].example,null,2))+'</pre>';h+='</div>'})});
h+='<h2>Hata kodları</h2><div class="card"><table><tr><td>401</td><td>MISSING_KEY, INVALID_KEY, KEY_REVOKED, KEY_EXPIRED</td></tr><tr><td>403</td><td>SCOPE, IP_NOT_ALLOWED, ORIGIN_NOT_ALLOWED, PROJECT_PAUSED, BLOCKED</td></tr><tr><td>404</td><td>SYMBOL_NOT_FOUND, NO_RATE</td></tr><tr><td>429</td><td>RATE_LIMITED (Retry-After başlığı), dakikalık ve günlük limitler: RateLimit-Limit / RateLimit-Remaining</td></tr></table></div>';
el.innerHTML=h})();`;

export default async function docsRoutes(app: FastifyInstance) {
  app.get('/openapi.json', async (req, reply) => {
    const g = await getSettings('general');
    const a = await getSettings('api');
    if (!a.publicDocs) return reply.status(404).send({ error: { code: 'NOT_FOUND', message: 'Bulunamadı' } });
    return openapi(g.siteName, g.apiUrl);
  });
  app.get('/docs', async (req, reply) => {
    const g = await getSettings('general');
    const a = await getSettings('api');
    if (!a.publicDocs) return reply.status(404).send({ error: { code: 'NOT_FOUND', message: 'Bulunamadı' } });
    reply.header('content-security-policy', "default-src 'self'; style-src 'unsafe-inline'; script-src 'self'; frame-ancestors 'none'");
    return reply.type('text/html; charset=utf-8').send(PAGE(`${g.siteName} API`));
  });
  app.get('/docs/app.js', async (_req, reply) => reply.type('application/javascript; charset=utf-8').header('cache-control', 'public, max-age=300').send(APP_JS));
}
