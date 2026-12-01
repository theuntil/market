# Mimari

```
                    Cloudflare (DNS, TLS, DDoS)
                               │
                    Traefik (Dokploy, HTTPS)
               ┌───────────────┴────────────────┐
        panel.alanadiniz.com             api.alanadiniz.com
               │                                 │
         ┌─────┴─────┐                    ┌──────┴──────┐
         │   admin   │                    │   gateway   │  (N süreç, cluster)
         │ panel+API │                    │ REST · WS · │
         └─────┬─────┘                    │ UDF · ingest│
               │                          └──────┬──────┘
               │      ┌──────────────────────────┤
               ▼      ▼                          ▼
        ┌────────────────────┐   yayın kanalı  ┌─────────┐
        │ PostgreSQL         │◄───────────────►│  Redis  │
        │ + TimescaleDB      │                 │         │
        └─────────▲──────────┘                 └────▲────┘
                  │                                 │
                  └──────────────┬──────────────────┘
                          ┌──────┴──────┐
                          │   worker    │  (tek lider, yedek kopya bekler)
                          │ veri motoru │
                          └──────┬──────┘
          ┌──────────┬───────────┼───────────┬──────────────┐
       Binance   TradingView   Yahoo   TCMB/EVDS ...   kendi botlarınız
       (WS)      (WS, gömülü)  (REST)  (REST)          (POST /v1/ingest)
```

## Servisler

**worker (veri motoru).** Sağlayıcılara bağlanır, fiyatları normalleştirir, hangi kaynağın yayınlanacağına karar verir, mumları üretir ve yazar. Lider kilidiyle tek kopya aktif çalışır; ikinci bir kopya çalıştırılırsa yedekte bekler ve lider durursa en geç 20 saniye içinde devralır. Geçmiş doldurma, IP API senkronu, bildirim gönderimi ve bakım işleri BullMQ kuyruklarıyla yürür.

**gateway (dış API).** Durumsuzdur; Node cluster ile CPU başına bir süreç çalışır ve yatayda çoğaltılabilir. Anlık fiyatları Redis'ten okur, mumları PostgreSQL'den sorgular, canlı akışı Redis yayın kanalından alıp abonelere dağıtır. Anahtar doğrulama, limitler ve akıllı engelleme burada yapılır.

**admin (panel).** React paneli ve panel API'si. Oturum, yetki, denetim kaydı ve tüm ayarlar.

## Bir fiyatın yolculuğu

1. Sağlayıcı fiyat gönderir (WebSocket) veya yoklanır (REST). Bot fiyatları `gateway → Redis → worker` yoluyla gelir.
2. Fiyat, parite eşlemesindeki dönüşümden geçer (ters çevirme, çarpan) ve zaman damgası milisaniyeye çevrilir.
3. **Hakem (arbiter)** paritenin kaynak sırasına bakar: en yüksek öncelikli taze kaynak aktiftir. Aktif olmayan kaynakların fiyatları da izlenir (yedeğin hazır olduğu bilinsin diye) ama yayınlanmaz.
4. **Sıçrama filtresi:** Fiyat bir öncekinden ve diğer kaynaklardan eşik oranından fazla saparsa bekletilir; ikinci bir onay gelmezse yayınlanmaz.
5. Yayınlanan fiyat Redis'teki anlık görüntüye yazılır, `mc:t:KOD` kanalına basılır ve dakikalık mumu günceller. Formüllü pariteler (ör. gram altın = XAUUSD × USDTRY / 31,1035) bağımlı oldukları paritelerden anında yeniden hesaplanır.
6. Gateway kanaldaki mesajı o pariteye abone tüm WebSocket istemcilerine gönderir (istemci başına kısıtlama/throttle ve geri basınç denetimiyle).
7. Mumlar 2 saniyede bir toplu olarak yazılır: dakikalık, saatlik ve günlük tablolar ayrı tutulur; 3dk–4sa ve haftalık–aylık çözünürlükler sorgu anında bunlardan üretilir. Borsa ve tezgâh üstü piyasalarda piyasa kapalıyken gelen fiyatlar (ör. "şimdi" damgalı yoklama yanıtları) yeni mum oluşturmaz; kapanıştan sonraki 20 dakika gecikmeli fiyatlar için açık kalır.
8. Son fiyatlar 30 saniyede bir `last_quotes` tablosuna da yazılır. Redis boşalsa (ilk kurulum, sıfırlama) bile motor açılışta son fiyatları buradan ya da kayıtlı mumlardan geri yükler; API ve panel kapalı piyasada da son fiyatı gösterir.

## Piyasa takvimi

`core/markets.ts` 14 piyasayı (BIST, TCMB, Forex, kıymetli madenler, CME, NYSE, Nasdaq, LSE, Xetra, Euronext, Tokyo, Hong Kong, Şanghay, kripto) seans fazlarıyla (açılış seansı, normal seans, kapanış seansı, öğle arası) ve tatilleriyle tanımlar. Tatiller kurallarla üretilir (Paskalya hesabı, "ayın üçüncü pazartesisi", gözlenen tatiller, Japonya'nın telafi ve halk tatilleri); Ramazan ve Kurban Bayramı Diyanet takviminden tablo olarak gelir (2025–2027). Panelden eklenen özel günler (`market_holidays`) yerleşik takvimin üzerine yazar ve tüm servislere anında dağıtılır.

Her parite bir piyasaya bağlanır: elle seçilen, yoksa borsa koduna (BIST, NASDAQ, XETR…), varlık sınıfına (döviz → Forex, kripto → 7/24) ve kaynaklarına (yalnızca TCMB → resmî kur) göre otomatik. Paritede özel seans yazılıysa o geçerlidir. Piyasa durumu veri motorunda (bayatlık alarmı yalnızca seans açıkken), fiyat yanıtlarında (`marketStatus`), TradingView sembol bilgisinde (`session`, `session_holidays`, `corrections`) ve panelde kullanılır. Durum 30 saniyeye kadar önbellekte tutulur; bir sonraki değişim anında yenilenir.

## Geçmiş koruyucu

Lider worker iki dakikada bir her aktif parite ve çözünürlük (`1d`, `1h`, `1m`) için `history_state` kaydına bakar:

- Kayıtlı ilk mum hedef derinlikten (varsayılan günlük 30 yıl, saatlik 730 gün, dakikalık 7 gün) yeniyse eski geçmişi indirtir.
- Son mumdan bu yana piyasa takvimine göre işlem saati geçmişse (kesinti, kapalı kalan sunucu) yakın geçmişi indirtir.
- Kaynak istenen tarihten daha yeniden başlatırsa (ör. Binance 2017) bu tarih `floor_ts` olarak kaydedilir ve tekrar istenmez; durum "kaynak sınırında" olur.
- Hiçbir kaynağı o çözünürlüğü vermeyen parite "kaynak vermiyor" olarak işaretlenir (ör. TCMB dakikalık); kaynak eklenince yeniden denenir.
- Hatalarda 15 dk → 1 sa → 6 sa → 1 gün → 3 gün aralıklarla yeniden dener; kuyrukta 40'tan fazla iş varsa yeni iş eklemez (sağlayıcı limitleri korunur). İşler öncelik sırasıyla işlenir: elle istenenler, yeni pariteler, koruyucu, mutabakat.
- **Gün sonu mutabakatı:** piyasa kapandıktan 45 dakika sonra son 7 günün günlük mumları kaynaktan yeniden alınır ve canlı akıştan oluşan mumlar resmî kapanışlarla düzeltilir (kripto için UTC 00:30 sonrası).

Formüllü pariteler, bağımlı paritelerin geçmişi hazır olunca kendi geçmişlerini bunlardan hesaplar.

## Haber-parite eşleşmesi ve grafik işaretleri

Haberler kaydedilirken pariteye bağlanır: anahtar kelimeler (elle girilen + parite adından otomatik: "Dolar", "Bitcoin", "gram altın", şirket adı), parite kodu ve kaynağın verdiği semboller. Başlıkta geçen ya da kaynağın etiketlediği eşleşmeler **birincil** (`primary_symbols`), yalnızca özette geçenler ikincildir. Grafik işaretleri ve `importance=primary` yalnızca birincil eşleşmeleri kullanır; böylece haber gerçekten o pariteyle ilgiliyse grafikte görünür. Anahtar kelimeler değişince son 30 günün haberleri yeniden eşlenir. Yeni haberler Redis `mc:news` kanalıyla anında panele (SSE) ve API istemcilerine (`news:SEMBOL` WebSocket kanalı) iletilir.

## Birleşik katalog

Sağlayıcıların sembol listeleri `catalog_items` tablosunda ortak koda (USDTRY, BTCUSDT, THYAO…) indirgenmiş olarak tutulur. Lider worker listeleri sağlayıcı eklenince/açılınca, panelden istenince ve günde bir eşitler (aynı anda tek eşitleme). Eşitlemeden sonra sağlayıcı, kataloğunda karşılığı olan mevcut paritelere kaynak olarak bağlanır; listesi olmayan sağlayıcılar (Yahoo, TradingView) için parite eklenirken canlı arama yapılır ve sonuçlar kataloğa yazılır, kaynaklar sağlayıcının sembol kuralıyla bağlanır. Tam listesi olan bir sağlayıcıda listede bulunmayan sembol için kural denenmez (olmayan sembole istek atılmaz).

## Panel canlı verisi

Panel fiyatları ve grafik haberlerini sayfa yenilemeden Server-Sent Events (`/api/live`) ile alır: admin servisi veri motorunun Redis'e yayınladığı fiyatları tek bir abonelikten dinler ve her pariteye saniyede en fazla 4 güncelleme iletir. Sekme gizliyken bağlantı kapanır. Kur tablosu (`/api/rates`, `/v1/rates`) her istekte Redis'teki son fiyatlardan hesaplanır.

## Veri saklama

| Tablo | İçerik | Varsayılan saklama |
|---|---|---|
| `candles_1m` | Dakikalık mumlar | 730 gün |
| `candles_1h` | Saatlik mumlar | 3650 gün |
| `candles_1d` | Günlük mumlar | süresiz |
| `ticks` | Ham fiyatlar (isteğe bağlı) | 3 gün |
| `last_quotes` | Her paritenin son bilinen fiyatı | süresiz (parite silinince silinir) |
| `history_state` | Geçmiş kapsamı ve doldurma durumu | süresiz |
| `market_holidays` | Panelden eklenen özel piyasa günleri | süresiz |
| `events`, `audit_logs` | Olay günlüğü, denetim kaydı | 30 / 365 gün (arşivlenerek) |

TimescaleDB varsa mum tabloları hypertable olur ve eski parçalar sıkıştırılır (yaklaşık 10-20 kat yer tasarrufu). TimescaleDB yoksa sistem düz PostgreSQL ile de çalışır.

**Boyut tahmini:** 1.000 parite × 10 yıl günlük mum ≈ 3,6 milyon satır (sıkıştırılmış birkaç yüz MB). 1.000 parite × 2 yıl dakikalık mum ≈ 1 milyar satır; sıkıştırmayla 20-40 GB. Saklama süreleri Ayarlar → Veri ve saklama'dan değiştirilebilir.

## Dayanıklılık

- **Yedeğe geçiş:** Akış bağlantısı kopan kaynakta ~10 sn, susan kaynakta paritenin bayat sayılma süresi sonunda.
- **Geri dönüş:** Öncelikli kaynak toparlanıp 90 sn sorunsuz çalışınca (ayarlanabilir).
- **Boşluk onarımı:** Bir kaynak 1 dakikadan uzun koptuysa, bağlantı gelince o aralığın mumları geçmişten tamamlanır.
- **Günlük mum hizalama:** Farklı sağlayıcıların gün başlangıçları (UTC/yerel saat) paritenin saat dilimine göre hizalanır; kaynak değişince grafikte kayma olmaz.
- **Sağlayıcı limitleri:** Her sağlayıcı için saniye/dakika/gün limitleri istek sırasıyla korunur; 429 alınırsa sağlayıcının istediği süre beklenir.
- **Yeniden başlatma:** Redis AOF ile kuyruklar kaybolmaz; motor açılışta son durumdan devam eder, açılıştaki 30 saniyede öncelikli kaynaklara bağlanma şansı verir (yedekler gereksiz yere devreye girmez).
- **Kendini izleme:** Servisler 5 sn'de bir kalp atışı yazar; sağlayıcı sağlık puanı, gecikme, hata ve veri akışı dakikalık metrik olarak saklanır; bildirim kuralları bunlara bakar.
- **Bildirim teslimi:** Uyarılar `notify` kuyruğundan Communication Hub'a, alıcı ve kanal başına sabit bir tekrar anahtarıyla (`Idempotency-Key`) gönderilir. Yalnızca geçici hatalar (429, 5xx, ağ) yeniden denenir; daha önce kabul edilmiş alıcıya tekrar gönderilmez. Teslim durumu hub'ın imzalı webhook'uyla, webhook yoksa bakım işinin dakikalık sorgusuyla güncellenir (sıra: kuyrukta → gönderildi → iletildi → okundu; durum geriye gitmez).

## Ölçek

Ölçülen değerler (2 vCPU sanal makine; istemci, sunucu, veritabanı ve Redis aynı makinede; tek gateway süreci):

| Test | Sonuç |
|---|---|
| `GET /v1/quotes/{parite}` | ~9.100 istek/sn, p99 12 ms |
| `GET /v1/quotes` (20 parite) | ~5.400 istek/sn, p99 23 ms |
| `GET /v1/candles` (500 mum) | ~6.200 istek/sn, p99 16 ms |
| WebSocket: 1.000 istemci | 20.000 mesaj/sn, %100 teslim, uçtan uca p99 46 ms |
| WebSocket: 3.000 istemci | 59.000 mesaj/sn, %100 teslim, uçtan uca p99 98 ms |
| Bot gönderimi | ~164.000 fiyat/sn kabul, p99 11 ms |

KVM 8'de (8 vCPU) 4 gateway süreciyle bunların birkaç katı beklenir. 10 milyon kullanıcıya hizmet için önerilen yol: son kullanıcılar doğrudan bu API'ye değil, sitelerinizin/uygulamalarınızın sunucularına bağlanır; o sunucular API'den tek bir WebSocket bağlantısıyla fiyat alıp kendi ziyaretçilerine dağıtır. Böylece ziyaretçi sayısı bu sistemin yükünü artırmaz. Tarayıcıdan doğrudan bağlantı gerekirse gateway başka sunuculara çoğaltılır (hepsi aynı Redis'e bağlanır) ve Cloudflare yük dengeler.

## Kod düzeni

```
server/src/core        ortak: veritabanı, Redis, şifreleme, ayarlar, depolama, iletişim, IP API, sağlayıcı motoru
server/src/core/providers   şablonlar (registry, specs), uyarlayıcılar (adapters), JSON tarif motoru (generic)
server/src/core/markets.ts  piyasa takvimi (seanslar, tatiller, durum)
server/src/worker      veri motoru, hakem, mumlar, geçmiş doldurma ve koruyucu, uyarılar, haberler, bakım
server/src/gateway     dış API, WebSocket, UDF, bot gönderimi, koruma
server/src/admin       panel API'si ve rotaları
server/migrations      veritabanı şeması (otomatik uygulanır)
panel/src              React paneli (sayfalar, ortak bileşenler, tasarım belirteçleri)
```
