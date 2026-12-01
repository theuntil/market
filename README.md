# MarketCore

Kendi piyasa veri sağlayıcınız: döviz, kripto, BIST ve dünya hisseleri, endeksler, altın ve emtia, tahvil ve makro veriler. Fiyatlar birçok kaynaktan toplanır, tek bir veritabanında sizin verinizmiş gibi saklanır ve kendi projelerinize (grafik platformu, haber siteleri, mobil uygulamalar) tek bir API'den dağıtılır.

## Neler var?

- **Çok kaynaklı veri:** TradingView botu, Binance, Yahoo Finance, TCMB, TCMB EVDS, Twelve Data, SiftingIO, Stooq, istfin ve hazır şablonlu 20'den fazla sağlayıcı. Yeni bir sağlayıcı için kod gerekmez: şablonu seçip anahtarı girmeniz yeterli. Şablonu olmayan servisler için panelden JSON tarifi tanımlanır.
- **Birleşik katalog, tek tıkla parite:** Sağlayıcıların sembol listeleri (Binance, TCMB, Twelve Data…) otomatik çekilip tek katalogda birleşir; listesi olmayanlarda (Yahoo, TradingView) canlı arama yapılır. "dolar", "BTC", "THYAO" yazıp seçersiniz: ad, tür ve uygun tüm kaynaklar kendiliğinden gelir, sembol adı yazmanız gerekmez. Yeni bir sağlayıcı eklediğinizde karşılığı olan tüm mevcut paritelere kendiliğinden bağlanır.
- **Kurlar:** Dolar, euro, altın, bitcoin… kaç TL (veya dolar/euro). Doğrudan parite yoksa ters ya da çapraz kur hesaplanır; panelde çevirici, siteleriniz için `GET /v1/rates`.
- **Canlı panel:** Genel bakışta seçtiğiniz paritenin canlı grafiği, günün yükselen/düşenleri ve 24 saatlik küçük grafikler; parite sayfasında en üstte aralık seçilebilen (1 gün – tüm geçmiş) canlı grafik. Fiyatlar sayfayı yenilemeden anlık güncellenir.
- **Kaynaklar birbirinin yedeği:** Genel bir öncelik sırası, gerekirse varlık sınıfına veya pariteye özel sıra. Öncelikli kaynak susarsa saniyeler içinde sıradakine geçilir, toparlanınca geri dönülür. Şüpheli fiyat sıçramaları yayınlanmaz.
- **Kendi veri arşiviniz:** Milisaniye zaman damgalı anlık fiyatlar, WebSocket akışı, 1 dakikadan 1 aya kadar mumlar. Geçmiş koruyucu her pariteye kaynağın verebildiği kadar (varsayılan 30 yıl günlük, 2 yıl saatlik, 7 gün dakikalık) geçmişi kendiliğinden indirir, kesinti boşluklarını onarır ve gün sonunda kapanışları kaynaktan doğrular. Piyasa kapalıyken (hafta sonu, tatil, gece) API ve grafikler son bilinen fiyatı ve son seansı gösterir; boş yanıt dönmez.
- **Piyasa saatleri:** Borsa İstanbul, TCMB, Forex, madenler, CME, NYSE, Nasdaq, Londra, Frankfurt, Euronext, Tokyo, Hong Kong, Şanghay ve kripto için açılış-kapanış saatleri, açılış/kapanış seansları, öğle araları, tatiller ve arife yarım günleri. Fiyatlarda `marketStatus`, panelde canlı geri sayım, `GET /v1/markets` ve TradingView'da doğru seans/tatil bilgisi.
- **Grafikte haberler:** Bir paritede gerçekten haber varsa (başlıkta geçiyor ya da kaynak etiketlemiş) grafiğin zaman ekseninde işaret çıkar; üzerine gelince başlıklar görünür. Siteleriniz için `GET /v1/news/timeline`, TradingView `marks`/`timescale_marks` ve canlı `news:SEMBOL` akışı.
- **Kendi botlarınız:** Sunucunuzdaki botlar fiyatları `POST /v1/ingest` veya WebSocket ile gönderir.
- **Haberler:** RSS, Yahoo, GDELT, Finnhub, Marketaux, NewsAPI, istfin KAP ve kendi haber API'niz; haberler paritelerle otomatik eşleşir (parite adından üretilen anahtar kelimeler dahil).
- **Projeler ve anahtarlar:** Her site/uygulama için ayrı proje, gizli ve herkese açık anahtarlar, limitler, izinli siteler ve IP'ler, kullanım istatistikleri.
- **Güvenlik:** İki adımlı doğrulama, rol ve yetkiler, denetim kaydı, akıllı IP engelleme ve IP Management API ile sunucu + Cloudflare seviyesinde engelleme.
- **Bildirimler:** Bir şey uzun süre durursa Communication Hub üzerinden e-posta, SMS veya WhatsApp (onaylı şablonla), kendi botunuzla Telegram'dan haber verir. Teslim durumları (iletildi/okundu/başarısız) imzalı webhook ile panelde görünür; tekrar denemelerde mesaj iki kez gitmez. Şifre sıfırlama telefona doğrulama koduyla da yapılabilir.
- **Depolama:** Logolar, görseller, log arşivleri ve yedekler Cloudflare R2'de.
- **Panel:** Türkçe, açık/koyu tema, mobil uyumlu. Tüm anahtar ve bağlantı bilgileri panelden girilir; sunucuda yalnızca 3 ortam değişkeni vardır.

## Hızlı başlangıç (Dokploy)

1. Depoyu Dokploy'da **Compose** servisi olarak ekleyin (Compose Path: `./docker-compose.yml`).
2. **Environment** sekmesine `POSTGRES_PASSWORD`, `REDIS_PASSWORD`, `MASTER_KEY` girin (`.env.example`).
3. **Domains** sekmesinde `admin` servisine panel alan adınızı (port 3000), `gateway` servisine API alan adınızı (port 3001) bağlayın.
4. Deploy edin. `admin` servisinin loglarında görünen **İLK KURULUM KODU** ile panelde ilk yönetici hesabını oluşturun.

Ayrıntılar: [docs/KURULUM.md](docs/KURULUM.md)

## Belgeler

| Belge | İçerik |
|---|---|
| [KURULUM.md](docs/KURULUM.md) | Dokploy kurulumu, alan adları, ilk kurulum, güncelleme, yedekten dönüş |
| [API.md](docs/API.md) | REST uç noktaları, WebSocket akışı, TradingView UDF, bot gönderimi, hata kodları |
| [SAGLAYICILAR.md](docs/SAGLAYICILAR.md) | Hazır sağlayıcılar, yeni sağlayıcı ekleme, JSON tarif biçimi, botlar |
| [MIMARI.md](docs/MIMARI.md) | Servisler, veri akışı, yedeğe geçiş, saklama, ölçekleme |
| [GUVENLIK.md](docs/GUVENLIK.md) | Güvenlik modeli, akıllı engelleme, IP Management API kuralları, yapılan testler |

## Geliştirme

```bash
pnpm install
# PostgreSQL ve Redis çalışırken:
export DATABASE_URL=postgres://... REDIS_URL=redis://... MASTER_KEY=$(openssl rand -base64 48)
pnpm --filter marketcore-server dev:admin     # panel API'si  :3000
pnpm --filter marketcore-server dev:gateway   # dış API       :3001
pnpm --filter marketcore-server dev:worker    # veri motoru
pnpm --filter marketcore-panel dev            # panel (Vite)  :5173
```

Testler (çalışan sisteme karşı):

| Komut | Kapsam | Son sonuç |
|---|---|---|
| `pnpm --filter marketcore-server test` | Birim: formül, IP, imza, maskeleme, içerik temizliği, katalog kodları, kur hesaplama, bağlantı adresleri, piyasa takvimi ve tatiller, haber anahtar kelimeleri | 77/77 |
| `node server/test/e2e/engine-flow.mjs` | Sağlayıcı testi, yedeğe geçiş, geçmiş doldurma, API, UDF | 23/23 |
| `node server/test/e2e/comms-flow.mjs` | Communication Hub (sahte hub): ping, gönderim, webhook, telefonla sıfırlama | 31/31 |
| `node server/test/e2e/catalog-flow.mjs` | Katalog eşitleme, arama, tek tıkla ekleme, kaynakların otomatik bağlanması, kurlar, canlı akış | 19/19 |
| `node server/test/e2e/history-flow.mjs` | Geçmiş koruyucu (kaynak sınırı, desteklenmeyen çözünürlük), kapalı piyasada son fiyat ve mumlar, piyasa takvimi, haber eşleşmesi, zaman çizelgesi, TradingView işaretleri, canlı haber akışı | 42/42 |
| `node server/test/security/run.mjs` | 124 saldırı senaryosu | 124/124 |
| `node server/test/load/run.mjs` | REST ~5.000–9.000 istek/sn, 1.000 WebSocket istemcisine %100 teslim, bot gönderimi ~170.000 fiyat/sn (tek makinede) | — |
