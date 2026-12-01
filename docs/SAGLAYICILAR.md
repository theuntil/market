# Sağlayıcılar

Sağlayıcı, fiyat ve geçmiş verinin alındığı kaynaktır. MarketCore'da sağlayıcılar birbirinin yedeğidir: bir paritede birden fazla kaynak eşlenir, öncelikli kaynak veri veremezse saniyeler içinde sıradakine geçilir.

## Öncelik nasıl belirlenir?

Bir paritenin kaynakları şu sırayla dizilir (ilk eşleşen kullanılır):

1. **Pariteye özel sıra** — parite sayfası → Kaynaklar → "Bu pariteye özel sıralama"
2. **Varlık sınıfı sırası** — Ayarlar → Varlık sınıfları (ör. BIST için istfin önce, Yahoo sonra)
3. **Genel sıra** — Sağlayıcılar sayfasındaki sürükle-bırak sırası

Kural:

- Her zaman en yüksek öncelikli **sağlıklı** kaynak yayınlanır.
- Canlı akış bağlantısı kopan bir kaynakta yaklaşık 10 saniye içinde sıradaki kaynağa geçilir.
- Bir kaynak paritenin "bayat sayılma süresi" boyunca (varsayılan: kripto 90 sn, döviz ve hisse 5 dk, emtia 10 dk; Ayarlar → Varlık sınıfları) veri göndermezse sıradakine geçilir.
- Öncelikli kaynak geri gelip "geri dönüş bekleme süresi" (varsayılan 90 sn) boyunca sorunsuz çalışırsa ona dönülür; böylece kaynaklar arasında sürekli gidip gelinmez.
- Bir kaynağın fiyatı diğer kaynaklardan şüpheli oranda (varsayılan %30) saparsa yayınlanmaz ve loglanır.
- Seans dışında (ör. BIST akşam) veri gelmemesi hata sayılmaz; "Piyasa kapalı" görünür.

## Çalışma şekli: "Sürekli" ve "Sadece yedek"

- **Sürekli:** Eşlenen tüm pariteler için sürekli veri alır. Yedeğe geçiş anlıktır (sıcak yedek). Ücretsiz ve limitsiz kaynaklar için idealdir.
- **Sadece yedek:** Yalnızca üstteki kaynaklar veri veremediğinde ilgili pariteler için çalışır. Kotası düşük ücretli API'ler için kota tasarrufu sağlar.

## Hazır şablonlar

Şablon seçip bilgilerinizi girdiğinizde sağlayıcı çalışmaya başlar; kod değişikliği gerekmez. "Kodlu" şablonlar özel bir uyarlayıcıyla, "tarifli" şablonlar aşağıdaki JSON tarif motoruyla çalışır. Tarifli şablonları ilk eklediğinizde **Test et** ile doğrulayın; sağlayıcı adresini veya alan adlarını değiştirirse tarif panelden düzeltilebilir.

| Sağlayıcı | Kapsam | Anahtar | Canlı akış | Geçmiş | Tür |
|---|---|---|---|---|---|
| TradingView (bot) | Borsa, döviz, emtia, endeks, kripto, BIST | Gerekmez (isteğe bağlı oturum) | Var | 1dk/1sa/1g | Kodlu |
| Binance | Kripto | Gerekmez | Var (ms) | 1dk/1sa/1g | Kodlu |
| Yahoo Finance | Hisse, BIST, endeks, döviz, emtia | Gerekmez | Yoklama | 1dk/1sa/1g | Kodlu |
| TCMB Günlük Kurlar | Döviz | Gerekmez | Günlük | 1g | Kodlu |
| TCMB EVDS | Döviz, faiz, enflasyon, makro | Gerekir (ücretsiz) | — | 1g | Kodlu |
| Twelve Data | Hisse, döviz, kripto, ETF, metal | Gerekir | Var | 1dk/1sa/1g | Kodlu |
| SiftingIO | Kripto, döviz, ABD hisse, emtia | Gerekir | Var | 1dk/1sa/1g | Kodlu |
| Stooq | Dünya borsaları, endeks, döviz | Gerekir (2026'dan beri) | — | 1g | Kodlu |
| istfin | BIST hisse ve endeksler, KAP | Gerekir | Yoklama | 1dk/1sa/1g | Tarifli |
| Finnhub, Massive (Polygon), Alpaca | ABD hisse, ETF, döviz, kripto | Gerekir | Var | 1dk/1sa/1g | Tarifli |
| FMP, Alpha Vantage, EODHD, Tiingo | Hisse, ETF, döviz | Gerekir | — | 1g | Tarifli |
| OKX, Bybit, Coinbase, Kraken, Gate.io, Bitget | Kripto | Gerekmez | Var | 1dk/1sa/1g | Tarifli |
| KuCoin, MEXC | Kripto | Gerekmez | Yoklama | 1dk/1sa/1g | Tarifli |
| CoinGecko | Kripto | Gerekir | Yoklama | — | Tarifli |
| OANDA | Döviz, metal | Gerekir (ücretli) | Yoklama | 1dk/1sa/1g | Tarifli |
| GoldAPI.io | Altın, gümüş | Gerekir | Yoklama | — | Tarifli |
| Özel bot (veri gönderen) | Her şey | Belirteç | Var (ms) | Kendi mumları | Kodlu |
| Özel REST / WebSocket | Her şey | İsteğe bağlı | Var | 1dk/1sa/1g | Tarif |

> **Lisans:** Verileri yeniden dağıtma hakkı sağlayıcının koşullarına bağlıdır. Ücretsiz planların çoğu yalnızca kişisel kullanıma izin verir; BIST verisi lisans gereği genelde 15 dk gecikmeli dağıtılabilir. Sağlayıcı ayarlarındaki "Yayın gecikmesi" ve "Lisans notu" alanlarını bunun için kullanın.

## Yeni bir sağlayıcı eklemek

1. **Sağlayıcılar → Sağlayıcı ekle** → şablonu seçin.
2. API anahtarını ve gerekirse diğer bilgileri girin (şifreli saklanır, bir daha gösterilmez).
3. **Test et** ile örnek bir sembolde anlık fiyat, mum ve canlı akışı deneyin.
4. **Ekle ve başlat.** Sağlayıcının sembol listesi (varsa) otomatik çekilir ve karşılığı olan **tüm mevcut paritelerinize kaynak olarak kendiliğinden bağlanır** (Ayarlar → Veri ve saklama → "Yeni kaynakları otomatik bağla"). Sağlayıcının "Pariteler" sekmesinde listenin durumu, toplam sembol sayısı ve **Şimdi eşitle** düğmesi bulunur.
5. Sağlayıcıyı listede sürükleyerek önceliğini belirleyin. Yeni sağlayıcı listenin sonuna eklenir; böylece mevcut paritelerin birincil kaynağı değişmez, yalnızca yedek artar.

## Geçmiş veri: hangi kaynak ne kadar geriye gider?

Geçmiş koruyucu her parite için kaynak sırasındaki sağlayıcılardan geçmiş ister; ilki vermezse sıradakini dener. Kaynağın verebildiği en eski tarih bir kez öğrenildikten sonra tekrar istenmez ("Kaynak sınırında"). Tipik derinlikler:

| Kaynak | Günlük | Saatlik | Dakikalık |
|---|---|---|---|
| Binance | listelendiği günden (BTC 2017) | tamamı | tamamı |
| Yahoo Finance | onlarca yıl | son ~2 yıl | son ~7 gün |
| TCMB / EVDS | onlarca yıl | yok | yok |
| Twelve Data | plana göre (istek başına 5.000 mum) | plana göre | plana göre |
| Stooq | onlarca yıl | yok | yok |
| TradingView (bot) | botunuzun verdiği kadar | aynı | aynı |
| Özel tarif (JSON) | tarifteki `bars.intervals` hangi çözünürlükleri içeriyorsa | | |

Bir çözünürlüğü hiçbir kaynağı vermeyen parite Geçmiş veriler sayfasında "Kaynak vermiyor" görünür (ör. yalnızca TCMB kaynaklı kurlarda dakikalık veri). Daha derin geçmiş için o paritelere ikinci bir kaynak ekleyin; koruyucu yeni kaynağı kendiliğinden dener.

## Birleşik katalog: parite eklerken sembol adı yazılmaz

Her sağlayıcı aynı varlığı farklı adlandırır: dolar/TL Yahoo'da `USDTRY=X`, TradingView'de `FX_IDC:USDTRY`, TCMB'de `USD`; bitcoin Binance'te `BTCUSDT`, Yahoo'da `BTC-USD`. MarketCore bunları ortak bir koda (`USDTRY`, `BTCUSDT`, `THYAO`, `XAUUSD`) indirger ve tek katalogda birleştirir.

| Sağlayıcı | Katalog |
|---|---|
| Binance, TCMB, Twelve Data (döviz/metal), sembol listesi tanımlı özel REST | Tam liste günde bir çekilir |
| Yahoo Finance, TradingView, arama tanımlı özel REST | Parite eklerken canlı arama yapılır, bulunanlar kataloğa eklenir |
| Stooq, SiftingIO, TCMB EVDS | Liste yok; kaynaklar sağlayıcının sembol kuralıyla bağlanır |

**Parite ekle** penceresinde "dolar", "altın", "BTC", "THYAO" yazıp seçmeniz yeterli: ad, tür, baz/karşılık birim ve ondalık basamak katalogdan gelir; listesinde bulunan her sağlayıcı kaynak olarak bağlanır. Filtreyle toplu ekleme de yapılabilir (ör. Binance'teki tüm USDT pariteleri, en fazla 500). Mevcut bir paritede **Kaynaklar → Otomatik bul** eksik kaynakları ekler; **Kaynak ekle** ise seçilen sağlayıcıdaki uygun sembolleri listeler. Listede olmayan bir sembol için elle yazma seçeneği her zaman vardır.

Mevcut bir sağlayıcının anahtarını değiştirmek, kapatmak veya silmek projelerinizi etkilemez: pariteler diğer kaynaklardan beslenmeye devam eder.

## Kendi botlarınız

Sunucunuzda çalışan botlar (ör. TradingView-API tabanlı botlar, kendi kazıyıcılarınız) iki şekilde bağlanır:

- **Gönderen bot (push):** Bot fiyatları `POST /v1/ingest` veya `wss://.../v1/ingest/stream` ile gönderir (bkz. [API.md](API.md)). Panelde "Özel bot" sağlayıcısı ekleyip belirteci bota verin, sonra paritelerin kaynaklarına bu sağlayıcıyı ekleyip botun gönderdiği sembol adını yazın. Bot 5 dakika veri göndermezse "Beklemede" görünür ve bildirim kuralınız varsa haber verilir.
- **TradingView (bot):** [Mathieu2301/TradingView-API](https://github.com/Mathieu2301/TradingView-API) kütüphanesi veri motorunun içine gömülüdür; ayrı bir bot çalıştırmanız gerekmez. Sembol biçimi `BORSA:SEMBOL` (ör. `BIST:THYAO`, `FX_IDC:USDTRY`, `OANDA:XAUUSD`, `BINANCE:BTCUSDT`). İsteğe bağlı olarak TradingView oturum çerezlerinizi (`sessionid`, `sessionid_sign`) girerek hesabınızın erişebildiği verileri alabilirsiniz.

## JSON tarif biçimi (Özel REST / WebSocket)

Şablonu olmayan bir servisi kod yazmadan bağlamak için **Özel REST / WebSocket** şablonunu seçip tarif yazın. Hazır tarifli şablonların hepsi aynı motoru kullanır.

```json
{
  "baseUrl": "https://api.ornek.com",
  "headers": { "Authorization": "Bearer {cred.apiKey}" },
  "quotes": {
    "path": "/v1/quote?symbols={symbols}",
    "batch": 50,
    "list": "data",
    "map": { "symbol": "s", "price": "p", "bid": "b", "ask": "a", "time": "t", "timeUnit": "ms" }
  },
  "bars": {
    "path": "/v1/candles?symbol={symbol}&interval={interval}&from={fromS}&to={toS}&limit={limit}",
    "intervals": { "1m": "1min", "1h": "1hour", "1d": "1day" },
    "limit": 1000,
    "list": "candles",
    "map": { "t": "time", "o": "open", "h": "high", "l": "low", "c": "close", "v": "volume", "timeUnit": "s" }
  },
  "stream": {
    "url": "wss://stream.ornek.com/ws?token={cred.apiKey}",
    "subscribe": "{\"action\":\"subscribe\",\"symbols\":{symbolsJson}}",
    "unsubscribe": "{\"action\":\"unsubscribe\",\"symbols\":{symbolsJson}}",
    "batch": 100,
    "ping": { "intervalSec": 20, "message": "{\"action\":\"ping\"}" },
    "filter": { "path": "type", "equals": "trade" },
    "map": { "symbol": "s", "price": "p", "size": "q", "time": "t", "timeUnit": "ms" }
  }
}
```

**Değişkenler:** `{symbol}` `{symbols}` `{interval}` `{limit}` `{fromMs}` `{toMs}` `{fromS}` `{toS}` `{fromIso}` `{toIso}` `{fromDate}` `{toDate}` `{cred.ALAN}`; WebSocket'te ayrıca `{symbolsJson}` ve `{items}`.

**Yol sözdizimi:** `data.items[0].price`, `quote["05. price"]`. `list` yanıttaki dizinin yolu; yanıt sembol anahtarlı bir nesneyse `"keyed": true`; mumlar sütun dizileri halindeyse `"columnar": true`; anahtarları tarih olan nesneler için `"timeKeyed": true`.

**Zaman birimleri:** `s`, `ms`, `ns`, `iso`, `date`.

**İsteğe bağlı bölümler:** `search` (sağlayıcıda sembol arama) ve `catalog` (otomatik eşleştirme için tüm sembol listesi).

Tarifi kaydetmeden önce **Test et** düğmesi her adımı (anlık fiyat, mum, akış) ham yanıtıyla birlikte gösterir.
