# API

Projeleriniz verileri `https://api.alanadiniz.com` adresinden alır. Canlı ve etkileşimli dokümantasyon `/docs`, OpenAPI tanımı `/openapi.json` adresindedir.

Tüm yanıtlar JSON'dur ve `{ "data": ..., "meta": ... }` biçimindedir. Zamanlar Unix **milisaniye** cinsindendir.

## Kimlik doğrulama

Anahtar şu üç yoldan biriyle gönderilir (öncelik sırasıyla):

```
Authorization: Bearer mk_live_...
X-Api-Key: mk_live_...
?apikey=mk_live_...          (yalnızca WebSocket ve TradingView için önerilir)
```

| Anahtar türü | Önek | Nerede kullanılır |
|---|---|---|
| Gizli | `mk_live_` | Yalnızca sunucunuzda. Asla tarayıcıya veya uygulamaya koymayın. |
| Herkese açık | `mk_pub_` | Tarayıcı ve mobil uygulama. Yalnızca izinli sitelerden (`Origin`) veya izinli uygulamalardan (`X-App-Id: app:com.sirket.uygulama`) çalışır. |

Her anahtarın yetkileri (scope) vardır: `symbols`, `quotes`, `candles`, `stream`, `news`, `convert`, `udf`. Limitler anahtar → proje → genel varsayılan sırasıyla uygulanır.

Yanıt başlıkları: `RateLimit-Limit`, `RateLimit-Remaining`, `RateLimit-Reset`; limit aşılırsa `429` ve `Retry-After` (saniye). Bu başlıklar tarayıcıdan da okunabilir (CORS `Access-Control-Expose-Headers`); hata yanıtları da izinli siteye CORS başlıklarıyla döner, böylece sitenizdeki kod hata kodunu ve bekleme süresini görebilir.

## REST uç noktaları

### `GET /v1/me`
Anahtarın projesi, yetkileri, limitleri ve bugünkü kullanımı.

### `GET /v1/asset-classes`
Varlık sınıfları ve parite sayıları: `crypto`, `forex`, `bist`, `stock`, `index`, `metal`, `commodity`, `bond`, `macro`…

### `GET /v1/symbols`
| Parametre | Açıklama |
|---|---|
| `q` | Kod veya adda arama (`dolar`, `BTC`, `THYAO`) |
| `type` | Varlık sınıfı (`forex`, `crypto`…) |
| `exchange` | Borsa (`BIST`, `NASDAQ`, `BINANCE`…) |
| `market` | Piyasa (`BIST`, `FX`, `NYSE`, `CRYPTO`…; bkz. `GET /v1/markets`) |
| `tag` | Panelde verdiğiniz etiket (`POPULER`, `ANASAYFA`…) |
| `limit`, `offset` | Sayfalama (en fazla 1000) |

```json
{
  "data": [{
    "symbol": "USDTRY", "name": "Dolar / Türk Lirası", "shortName": "USD/TRY", "type": "forex",
    "base": "USD", "quote": "TRY", "pricePrecision": 4, "minTick": 0.0001,
    "timezone": "Europe/Istanbul", "session": "24x7",
    "logo": "https://cdn.../usd.svg", "logoDark": "https://cdn.../usd-dark.svg", "tags": ["POPULER"],
    "market": "FX", "marketName": "Döviz piyasası (Forex)"
  }],
  "meta": { "total": 43, "limit": 100, "offset": 0 }
}
```

### `GET /v1/symbols/{symbol}`
Tek paritenin bilgileri.

### `GET /v1/quotes?symbols=USDTRY,GAUTRY,BTCUSDT`
Anlık fiyatlar (tek istekte varsayılan en fazla 200 parite).

```json
{
  "data": [{
    "symbol": "USDTRY", "price": 41.2385, "bid": 41.2301, "ask": 41.2469, "time": 1764230400123,
    "open": 41.10, "high": 41.29, "low": 41.05, "volume": null,
    "prevClose": 41.12, "change": 0.1185, "changePercent": 0.2882,
    "marketOpen": true, "marketStatus": "open", "market": "FX", "priceSource": "live"
  }]
}
```

**Piyasa kapalıyken de fiyat döner.** Hafta sonu, tatil ya da gece kapanışında son bilinen fiyat gelir:

| Alan | Açıklama |
|---|---|
| `marketOpen` | Normal seans şu an açık mı |
| `marketStatus` | `open` (açık), `pre` (açılış seansı / seans öncesi), `post` (kapanış seansı / seans sonrası), `break` (öğle arası, günlük ara), `closed` (kapalı), `holiday` (tatil) |
| `market` | Piyasa kimliği (`BIST`, `NYSE`, `FX`, `CRYPTO`…). Saatler için `GET /v1/markets/{market}` |
| `priceSource` | `live` canlı akış; `last` son bilinen fiyat (kalıcı kayıt); `history` kayıtlı mumlardan (son kapanış) |

`price: null` yalnızca paritenin hiç verisi yoksa döner. `GET /v1/quotes/{symbol}` tek parite içindir.

### `GET /v1/candles/{symbol}`
| Parametre | Açıklama |
|---|---|
| `resolution` | `1m 3m 5m 15m 30m 45m 1h 2h 3h 4h 1d 1w 1M` (varsayılan `1d`) |
| `range` | Hazır aralık: `1D 5D 1W 1M 3M 6M 1Y 5Y ALL`. **Son kayıtlı mumdan** geriye sayılır; çözünürlük verilmezse aralığa uygun olanı seçilir (1D → 5m, 1M → 4h, 1Y → 1d, 5Y → 1w) |
| `from`, `to` | Milisaniye, saniye veya ISO tarih |
| `limit` | En fazla 5000 (varsayılan 500) |

```json
{ "data": [{ "t": 1764201600000, "o": 41.10, "h": 41.29, "l": 41.05, "c": 41.23, "v": 0 }],
  "meta": { "symbol": "USDTRY", "resolution": "1d", "count": 1, "marketOpen": false, "marketStatus": "closed", "market": "FX" } }
```

- `from` verilmezse son `limit` mum **son kayıtlı veriden** geriye sayılır; piyasa kapalıyken (hafta sonu, tatil) son seansın mumları gelir, boş yanıt dönmez.
- `range=1D` ile BIST için son işlem günü, kripto için son 24 saat döner.
- Verilen `from`–`to` aralığında hiç mum yoksa `meta.nextTime` o aralıktan önceki en yakın mumun zamanıdır (ms); grafiğinizi oraya kaydırabilirsiniz.
- Günlük mumlar paritenin saat diliminde gün başına hizalanır (BIST için İstanbul saati). Son mum canlı olarak güncellenir. Piyasa kapalıyken gelen fiyatlar yeni mum oluşturmaz.

### `GET /v1/markets`
Piyasaların anlık durumu, bugünkü seansları ve parite sayıları. Herhangi bir geçerli anahtarla çalışır.

```json
{ "data": [{
  "id": "BIST", "name": "Borsa İstanbul", "short": "BIST", "country": "TR", "timezone": "Europe/Istanbul", "type": "exchange",
  "status": "closed", "open": false, "label": "Kapalı", "nextOpen": 1796022000000, "nextClose": 1796050800000, "holiday": null,
  "today": { "day": "2026-11-28", "holiday": null, "sessions": [] }, "symbols": 11
}], "meta": { "time": 1795855000000 } }
```

Piyasalar: `BIST`, `TCMB`, `FX`, `METALS`, `CME`, `NYSE`, `NASDAQ`, `LSE`, `XETRA`, `EURONEXT`, `TSE`, `HKEX`, `SSE`, `CRYPTO`. `nextOpen` bir sonraki normal seansın başlangıcı, `nextClose` açıksa bu seansın, kapalıysa bir sonrakinin bitişidir (ms). `today.sessions[].kind`: `pre`, `regular`, `post`.

### `GET /v1/markets/{id}`
Tek piyasa: haftalık program (`week`, yerel saat), son 30 gün ve önümüzdeki 13 ayın tatilleri (`holidays[]`: `date`, `type` = `closed` ya da `early`, `close` = erken kapanış saati, `name`).

Tatiller kurallarla hesaplanır (ABD, İngiltere, Almanya, Euronext, Japonya, Türkiye'nin sabit tatilleri); Ramazan ve Kurban Bayramı Diyanet takviminden gelir. Panelden eklenen özel günler (kapalı, erken kapanış ya da tatil iptali) bu listeye de yansır.

### `GET /v1/news`
| Parametre | Açıklama |
|---|---|
| `symbols` | Pariteye bağlı haberler (`USDTRY,THYAO`) |
| `importance` | `primary`: yalnızca birincil eşleşmeler (parite başlıkta geçiyor ya da kaynak etiketlemiş). Boşsa özette geçenler de gelir |
| `from`, `to` | Yayın zamanı aralığı |
| `q` | Başlıkta arama |
| `lang` | `tr`, `en`… |
| `before` | Sayfalama: önceki yanıttaki `meta.next` |
| `limit` | En fazla 100 |

Her haberde `symbols` (tüm eşleşmeler) ve `primarySymbols` (birincil eşleşmeler) bulunur. Başlık, özet ve yazar düz metindir (HTML temizlenmiş); `url` ve `image_url` yalnızca `http(s)` adresidir veya `null`. Yine de sitenizde metni HTML olarak değil, metin olarak basın (React'te `{title}`, düz JS'te `textContent`).

### `GET /v1/news/timeline?symbol=USDTRY&resolution=1h&from=…&to=…`
Grafik haber işaretleri için: paritenin haberleri mum zamanlarına göre gruplanır. Varsayılan son 7 gün, en fazla 10 yıl; yalnızca birincil eşleşmeler (`importance=all` ile tümü). `perBucket` (1–20) her gruptaki haber sayısını sınırlar. Yetki: `news`.

```json
{ "data": [
  { "t": 1795802400000, "count": 2, "items": [
    { "id": 9812, "title": "TCMB faiz kararını açıkladı", "url": "https://…", "image": null, "source": "AA Ekonomi", "sourceLogo": null, "publishedAt": 1795803120000 }
  ] }
], "meta": { "symbol": "USDTRY", "resolution": "1h", "from": 1795250000000, "to": 1795855000000, "count": 2 } }
```

`t`, ilgili mumun başlangıcıdır; kendi grafiğinizde bu zamandaki muma işaret koyup üzerine gelince `items` listesini gösterebilirsiniz. Lightweight Charts örneği:

```js
const { data } = await (await fetch(`${API}/v1/news/timeline?symbol=USDTRY&resolution=1h`, { headers: { authorization: `Bearer ${KEY}` } })).json();
LightweightCharts.createSeriesMarkers(series, data.map((e) => ({ time: e.t / 1000, position: 'belowBar', shape: 'circle', color: '#2F6BFF', text: String(e.count) })));
```

### `GET /v1/convert?from=USD&to=TRY&amount=100`
Çevirici. Doğrudan parite yoksa ters parite veya USD/USDT/EUR/TRY üzerinden zincirleme hesaplar ve kullanılan yolu `path` alanında döner. Başka yol yoksa kripto dolarlar (USDT, USDC…) USD'ye eşit kabul edilir (`path` içinde `USDT≈USD`).

### `GET /v1/rates?quote=TRY&assets=USD,EUR,GBP,XAU,GAU,BTC`
Kur tablosu: her birimin seçilen birim karşılığı (haber sitelerindeki "Piyasalar" kutusu için). `assets` boşsa popüler birimler döner; en fazla 100 birim. `changePct` önceki kapanışa göre yüzde değişimdir (hesaplanamıyorsa `null`). Yetki: `quotes`.

```json
{ "data": [
  { "asset": "USD", "name": "ABD Doları", "type": "fiat", "rate": 42.3812, "changePct": 0.14, "path": ["USDTRY"], "time": 1764230400000 },
  { "asset": "GAU", "name": "Gram Altın", "type": "metal", "rate": 5651.02, "changePct": -0.31, "path": ["GAUTRY"], "time": 1764230400000 },
  { "asset": "BTC", "name": "Bitcoin", "type": "crypto", "rate": 4089727.7, "changePct": -0.49, "path": ["BTCUSDT", "USDT≈USD", "USDTRY"], "time": 1764230400000 }
], "meta": { "quote": "TRY" } }
```

## Canlı akış (WebSocket)

```
wss://api.alanadiniz.com/v1/stream?apikey=ANAHTAR
```

Anahtarı adreste göndermek istemezseniz bağlandıktan sonraki 5 saniye içinde `{"op":"auth","key":"..."}` gönderin.

**Gönderilen mesajlar**

```json
{ "op": "subscribe", "channels": ["quotes:USDTRY", "quotes:BTCUSDT", "candles:BTCUSDT:1m"] }
{ "op": "subscribe", "channels": ["news:USDTRY", "markets"] }
{ "op": "subscribe", "channels": ["quotes:USDTRY"], "throttle": 250 }
{ "op": "unsubscribe", "channels": ["quotes:BTCUSDT"] }
{ "op": "list" }
{ "op": "ping" }
```

`throttle` (milisaniye): aynı paritenin en sık hangi aralıkla gönderileceği. 0 = her değişim anında.

**Gelen mesajlar**

```json
{ "type": "welcome", "time": 1764230400000, "limits": { "subscriptions": 500 }, "project": "Haber sitesi" }
{ "type": "ack", "op": "subscribe", "channels": ["quotes:USDTRY"] }
{ "type": "quote", "snapshot": true, "data": { "symbol": "USDTRY", "price": 41.2385, "time": 1764230400123, ... } }
{ "type": "quote", "data": { "symbol": "USDTRY", "price": 41.2391, ... } }
{ "type": "candle", "symbol": "BTCUSDT", "resolution": "1m", "data": { "t": ..., "o": ..., "h": ..., "l": ..., "c": ..., "v": ... } }
{ "type": "news", "symbol": "USDTRY", "data": { "id": 9813, "title": "...", "url": "...", "source": "...", "publishedAt": 1795855000000, "symbols": ["USDTRY"] } }
{ "type": "markets", "snapshot": true, "data": [{ "id": "BIST", "status": "closed", "nextOpen": 1796022000000, ... }] }
{ "type": "market", "data": { "id": "BIST", "status": "open", "label": "Açık", "nextClose": 1796050800000, ... } }
{ "type": "error", "code": "RATE_LIMITED", "message": "..." }
```

- `news:SEMBOL`: paritenin birincil eşleşen yeni haberleri anında gelir (grafikte işaret eklemek için). Anahtarda `news` yetkisi gerekir.
- `markets`: abone olunca tüm piyasaların durumu, sonra her açılış/kapanış/tatil değişiminde `market` mesajı gelir.

Abonelikten hemen sonra mevcut değer `snapshot: true` ile gelir; piyasa kapalıyken son bilinen fiyat gönderilir. Bağlantı koparsa yeniden bağlanıp aynı abonelikleri tekrar gönderin (önerilen bekleme: 1, 2, 5, 10 sn).

```js
function connect() {
  const ws = new WebSocket('wss://api.alanadiniz.com/v1/stream?apikey=mk_pub_...');
  ws.onopen = () => ws.send(JSON.stringify({ op: 'subscribe', channels: ['quotes:USDTRY', 'quotes:GAUTRY'] }));
  ws.onmessage = (e) => {
    const m = JSON.parse(e.data);
    if (m.type === 'quote') fiyatiGuncelle(m.data.symbol, m.data.price);
  };
  ws.onclose = () => setTimeout(connect, 2000);
}
connect();
```

## TradingView grafik kütüphanesi (UDF)

TradingView Charting Library veya Advanced Charts için UDF uyumlu adres:

```
https://api.alanadiniz.com/udf/k/ANAHTAR
```

```js
new TradingView.widget({
  datafeed: new Datafeeds.UDFCompatibleDatafeed('https://api.alanadiniz.com/udf/k/mk_pub_...'),
  symbol: 'USDTRY', interval: '60', ...
});
```

Desteklenen uç noktalar: `/config`, `/time`, `/symbols`, `/search`, `/history`, `/marks`, `/timescale_marks`. Çözünürlükler: 1, 3, 5, 15, 30, 45, 60, 120, 180, 240, 1D, 1W, 1M. Canlı güncellemeler için WebSocket akışını kullanın.

- **Seanslar ve tatiller:** sembol bilgisinde `session` piyasa takviminden gelir; `session_holidays` (tatil günleri) ve `corrections` (yarım günler, ör. BIST arifeleri 12:40) doludur. TradingView kapalı günleri boşluk olarak çizmez.
- **Kapalı piyasa:** istenen aralıkta mum yoksa `{"s":"no_data","nextTime":…}` döner; grafik en yakın eski veriye kayar ("No data here" görünmez).
- **Haber işaretleri:** `supports_marks` ve `supports_timescale_marks` açıktır. `/marks` mumun üzerinde, `/timescale_marks` zaman ekseninde işaret çizer; üzerine gelince haber başlıkları görünür. Anahtarda `news` yetkisi yoksa boş liste döner. Metinler HTML'e karşı kaçışlıdır.

## Kendi botlarınızdan veri gönderme

Panelde **Sağlayıcılar → Sağlayıcı ekle → Özel bot (veri gönderen)** ile bir gönderim belirteci alın.

**HTTP (toplu)**

```bash
curl -X POST https://api.alanadiniz.com/v1/ingest \
  -H "Authorization: Bearer mcpush_..." -H "Content-Type: application/json" \
  -d '{"ticks":[{"s":"XAUUSD","p":2650.35,"t":1764230400123},{"s":"USDTRY","p":41.2385,"b":41.23,"a":41.24}]}'
```

Alanlar: `s` sembol (sağlayıcıdaki adı, parite eşlemesinde yazdığınız), `p` fiyat, isteğe bağlı `b` alış, `a` satış, `q` işlem miktarı, `v` hacim, `t` zaman (ms veya sn). Tek istekte en fazla 5000 fiyat.

**WebSocket (yüksek frekans)**

```
wss://api.alanadiniz.com/v1/ingest/stream?token=mcpush_...
```

Her mesaj aynı JSON biçimindedir. Milisaniye düzeyinde akış için önerilir.

**Haber gönderme**: Haberler → Kaynak ekle → "Gönderilen haberler" ile belirteç alın:

```bash
curl -X POST https://api.alanadiniz.com/v1/ingest/news -H "Authorization: Bearer mcnews_..." \
  -H "Content-Type: application/json" \
  -d '{"items":[{"id":"123","title":"Merkez Bankası faiz kararını açıkladı","url":"https://...","publishedAt":"2026-11-27T11:00:00Z","symbols":["USDTRY"]}]}'
```

Gönderilen haberlerde HTML etiketleri silinir; `http(s)` olmayan `url`/`image` değerleri kaydedilmez. Aynı `id` ile tekrar gönderilen haber yok sayılır (çoğaltılmaz). Yeni belirteç oluşturulduğu anda çalışır.

## Hata kodları

| HTTP | Kod | Anlamı |
|---|---|---|
| 400 | `BAD_REQUEST`, `BAD_RESOLUTION`, `BAD_RANGE`, `TOO_MANY` | Parametre hatası |
| 401 | `MISSING_KEY`, `INVALID_KEY`, `KEY_REVOKED`, `KEY_EXPIRED` | Anahtar yok veya geçersiz |
| 403 | `SCOPE`, `IP_NOT_ALLOWED`, `ORIGIN_NOT_ALLOWED`, `PROJECT_PAUSED`, `BLOCKED` | Yetki veya erişim kısıtı |
| 404 | `SYMBOL_NOT_FOUND`, `NO_RATE` | Parite yok veya çevrim yapılamadı |
| 429 | `RATE_LIMITED` | Limit aşıldı (`Retry-After`) |

Hata gövdesi: `{ "error": { "code": "RATE_LIMITED", "message": "Dakikalık istek limiti aşıldı" } }`

## Sürüm uyumluluğu

`/v1` altındaki alanlar kaldırılmaz ve anlamı değiştirilmez; yalnızca yeni alanlar eklenir. Veri kaynaklarında yaptığınız değişiklikler (sağlayıcı ekleme, çıkarma, öncelik) projelerinizin kullandığı parite kodlarını ve yanıt biçimini değiştirmez.
