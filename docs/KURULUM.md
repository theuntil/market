# Kurulum (Dokploy + Docker Compose)

Bu rehber MarketCore'u Hostinger KVM 8 gibi tek bir sunucuda, Dokploy ile çalıştırmayı anlatır. Sistem beş konteynerden oluşur:

| Servis | Görev | Port |
|---|---|---|
| `admin` | Yönetim paneli ve panel API'si | 3000 |
| `gateway` | Dış API: REST, WebSocket, TradingView UDF, bot gönderimleri | 3001 |
| `worker` | Veri motoru: sağlayıcılar, yedeğe geçiş, mumlar, haberler, uyarılar, yedekler | — |
| `postgres` | TimescaleDB (PostgreSQL 17) | iç ağ |
| `redis` | Anlık fiyatlar, yayın kanalı, iş kuyrukları, sayaçlar | iç ağ |

Veritabanı ve Redis dışarıya açılmaz. Yalnızca `admin` ve `gateway` alan adlarıyla yayınlanır.

## 1. Hazırlık

**Alan adları.** İki alt alan adı önerilir:

- `panel.alanadiniz.com` → yönetim paneli
- `api.alanadiniz.com` → projelerinizin kullanacağı API

Cloudflare kullanıyorsanız iki kaydı da sunucunuzun IP'sine **proxy açık** (turuncu bulut) olarak yönlendirin. SSL modu "Full (strict)" olmalıdır. WebSocket Cloudflare'de varsayılan olarak açıktır.

**Üç gizli değer üretin.** Şifrelerde her karakter kullanılabilir (`/ ? # @ :` dahil); şifreler bağlantı adresine gömülmeden ayrı aktarılır. Yine de en kolayı aşağıdaki komutlarla üretmektir.

```bash
openssl rand -hex 32     # POSTGRES_PASSWORD
openssl rand -hex 32     # REDIS_PASSWORD
openssl rand -base64 48  # MASTER_KEY
```

> **MASTER_KEY'i güvenli bir yerde saklayın ve sonradan değiştirmeyin.** Paneldeki tüm API anahtarları, R2 bilgileri ve comms hub anahtarı bu değerle şifrelenir. Kaybedilirse kayıtlı anahtarlar çözülemez ve panelden yeniden girilmesi gerekir.

## 2. Dokploy'da servis oluşturma

1. Dokploy → projeniz → **Create Service → Compose**.
2. Kaynak olarak bu depoyu seçin. **Compose Path:** `./docker-compose.yml`, **Compose Type:** Docker Compose.
3. **Environment** sekmesine yazın:

   ```
   POSTGRES_PASSWORD=...
   REDIS_PASSWORD=...
   MASTER_KEY=...
   ```

   İsteğe bağlı ayarlar (varsayılanları KVM 8 için uygundur):

   ```
   GATEWAY_WORKERS=4   # dış API süreç sayısı
   PG_MEMORY=8GB       # veritabanının kullanacağı bellek (ilk kurulumda uygulanır)
   PG_CPUS=4
   ```

4. **Domains** sekmesinde iki alan adı ekleyin:
   - Servis `admin`, port `3000`, alan adı `panel.alanadiniz.com`, HTTPS açık
   - Servis `gateway`, port `3001`, alan adı `api.alanadiniz.com`, HTTPS açık
5. **Deploy** edin. İlk derleme birkaç dakika sürer.

## 3. İlk yönetici hesabı

1. Dokploy → servis → **Logs** → `admin` konteynerinde şu satırı bulun:

   ```
   İLK KURULUM KODU: XXXX-XXXX-XXXX
   ```

2. `https://panel.alanadiniz.com` adresini açın, kodu, adınızı, e-postanızı ve şifrenizi girin.
3. "Hazır kurulum" seçeneği açıksa Binance, Yahoo Finance, TCMB ve TradingView botu sağlayıcıları ile 40'tan fazla popüler parite (USDTRY, EURTRY, gram altın, BTCUSDT, BIST endeksleri…) ve iki haber kaynağı otomatik eklenir. Geçmiş veriler arka planda indirilmeye başlar.
4. **Profilim → İki adımlı doğrulama** bölümünden doğrulayıcı uygulamanızı bağlayın ve kurtarma kodlarını saklayın.

Kurulum kodu yalnızca hiç kullanıcı yokken geçerlidir; ilk hesap oluşturulduktan sonra kalıcı olarak devre dışı kalır.

## 4. Panelden yapılacak ilk ayarlar

| Nereye | Ne |
|---|---|
| Ayarlar → Genel | Panel adresi (`https://panel...`) ve API adresi (`https://api...`). Şifre sıfırlama bağlantıları ve örnek kodlar bunları kullanır. |
| Ayarlar → Depolama | Cloudflare R2: Account ID, erişim anahtarları, herkese açık bucket ve adresi, gizli bucket (yedekler için). "Depolamayı test et" ile doğrulayın. |
| Ayarlar → İletişim servisi | Communication Hub API anahtarı, şablonlar, webhook ve telefonla şifre sıfırlama. Ayrıntılar aşağıda (4.1). |
| Engelleme → Ayarlar | Akıllı koruma eşikleri; IP Management API adresi ve anahtarı. "Bağlantıyı test et" ile doğrulayın. |
| Bildirimler | Kişiler (siz ve ekibiniz) ve kurallar (ör. "Sağlayıcı 5 dk çalışmazsa WhatsApp"). |
| Sağlayıcılar | Anahtar isteyen sağlayıcıları ekleyin, sürükleyerek öncelik sırasını belirleyin. Sembol listeleri otomatik çekilir ve mevcut paritelere kaynak olarak bağlanır. |
| Pariteler → Parite ekle | "dolar", "altın", "BTC", "THYAO" yazıp seçin; ad, tür ve kaynaklar kendiliğinden gelir. Toplu eklemek için filtre seçip "Filtredekilerin tümünü ekle". |
| Projeler | Her site ve uygulama için proje oluşturun, anahtarlarını alın. |
| Geçmiş veriler | Parite ekledikçe geçmiş arka planda kendiliğinden iner; bu sayfada çözünürlük bazında kapsamı, kuyruğu ve sorunlu pariteleri izleyin. Derinlik: Ayarlar → Veri ve saklama. |
| Piyasalar | Borsaların açılış-kapanış saatleri ve tatilleri hazır gelir. Yeni yılın Ramazan ve Kurban Bayramı günlerini Diyanet takvimi açıklanınca buradan ekleyin (2025–2027 hazır; eksik yıl için panel uyarır). Olağanüstü kapanışları da buradan girebilirsiniz. |

### 4.1 Communication Hub (e-posta, SMS, WhatsApp)

Uyarılar ve şifre sıfırlama kodları `https://comms-api.rovandcloud.com` üzerinden gönderilir. Anahtar yalnızca sunucuda, şifreli olarak tutulur; panel veya tarayıcı kodunda hiçbir zaman görünmez.

1. **Anahtar oluşturun.** Communication Hub panelinde Projeler → API anahtarları bölümünden `cm_live_...` anahtarı oluşturun. İzinler:
   - `message.send` (zorunlu): uyarı ve test mesajları
   - `message.read`: webhook kurmazsanız teslim durumlarının sorgulanması
   - `otp.send`: telefonla şifre sıfırlama kodları
2. **Panele girin.** Ayarlar → İletişim servisi → API anahtarı alanına yapıştırıp kaydedin, ardından **Bağlantıyı test et**'e basın. Proje adı ve her iznin verilip verilmediği görünür; eksik izin varsa hangisi olduğu yazar.
3. **WhatsApp şablonu.** WhatsApp, kişi size son 24 saatte yazmadıysa yalnızca Meta onaylı şablonla mesaj kabul eder. Hub'da **Bilgilendirme** türünde bir şablon oluşturun, ör. `sistem_uyarisi`:

   ```
   {{baslik}} — {{mesaj}}
   ```

   Şablon adını ve değişken adlarını (`baslik`, `mesaj`, isteğe bağlı `baglanti`) panele girin. Şablon boş bırakılırsa WhatsApp yalnızca son 24 saatte size yazmış kişilere ulaşır. SMS ve e-postada şablon isteğe bağlıdır; boşsa serbest metin (e-postada "Paneli aç" düğmesiyle) gider.
4. **Teslim durumları (önerilir).** Hub'da Proje → Webhook'lar bölümünde panelde gösterilen adresi ekleyin (`https://panel.alanadiniz.com/api/hooks/comms`), `message.sent`, `message.delivered`, `message.read`, `message.failed` olaylarını seçin ve verilen gizli anahtarı **Webhook gizli anahtarı** alanına girin. İstekler HMAC-SHA256 imzasıyla doğrulanır; 5 dakikadan eski veya imzasız istekler reddedilir. Webhook kurmazsanız "Webhook yoksa durumları sorgula" açık kalsın; bekleyen gönderimler dakikada bir sorgulanır (`message.read` izni gerekir). Panel IP kısıtı webhook'u etkilemez; panel alan adını Cloudflare Access ile koruyorsanız `/api/hooks/*` yolu için bir **Bypass** kuralı ekleyin.
5. **Test.** Sayfanın altındaki **Test gönderimi** ile kendinize e-posta/SMS/WhatsApp gönderin. Sonuç Bildirimler → Gönderimler sekmesinde durumuyla (Kuyrukta → Gönderildi → İletildi → Okundu / Başarısız) görünür; hata varsa hata kodu ve istek kimliği (destek için) yazar.
6. **Telefonla şifre sıfırlama (isteğe bağlı).** "Telefonla kod ile sıfırlamaya izin ver" açılırsa giriş ekranındaki "Şifremi unuttum" sayfasında telefon seçeneği çıkar. Kod, kullanıcının profilindeki telefona seçtiğiniz kanaldan (WhatsApp/SMS/Telegram, yedek kanallı) gider. Hesabın var olup olmadığı yanıtlardan anlaşılamaz; IP ve hesap başına deneme sınırı vardır.
7. **Telegram uyarıları.** Hub Telegram'dan yalnızca doğrulama kodu gönderir. Telegram'a uyarı için @BotFather ile kendi botunuzu oluşturup belirtecini girin; kişiler bota `/start` yazdıktan sonra sohbet kimliklerini Bildirimler → Kişiler'e ekleyin.

Gönderim hataları otomatik ele alınır: 429 ve 5xx yanıtlarında bekleyip yeniden denenir (aynı tekrar anahtarıyla, böylece mesaj iki kez gitmez); geçersiz numara, eksik şablon değişkeni gibi hatalarda yeniden denenmez ve hata gönderim kaydında görünür.

**Önemli:** Panelin güvenli kalması için Ayarlar → Panel güvenliği bölümünden iki adımlı doğrulamayı herkese zorunlu yapmanızı ve mümkünse panel erişimini kendi IP adreslerinizle sınırlamanızı öneririz.

## 5. Güncelleme

Depoya yeni sürüm geldiğinde Dokploy'da **Redeploy** yeterlidir.

- Veritabanı değişiklikleri (migrasyonlar) servisler açılırken otomatik ve tek seferde uygulanır.
- TimescaleDB imajı yeni sürüme geçerse eklenti açılışta otomatik yükseltilir.
- Geçiş sırasında açık kalan panel sekmeleri yeni sürümü algılayıp kendini yeniler.
- Projelerinizin kullandığı API sürümü (`/v1`) geriye dönük uyumlu tutulur; veri kaynaklarında yapılan değişiklikler (sağlayıcı ekleme, çıkarma, sıra değiştirme) API'yi kullanan projeleri etkilemez.

## 6. Yedekler ve geri dönüş

Her gece (varsayılan 04:00) `pg_dump` ile sıkıştırılmış tam yedek alınır. R2 gizli bucket tanımlıysa oraya, değilse `marketcore-data` birimine yazılır. Sistem durumu sayfasından elle yedek alabilir ve indirebilirsiniz.

Geri dönmek için (sunucuda):

```bash
# Yedeği konteynere kopyalayın
docker cp marketcore-2026-01-01.dump $(docker ps -qf name=postgres):/tmp/yedek.dump
# Servisleri durdurun (postgres açık kalsın)
docker stop $(docker ps -qf name=admin) $(docker ps -qf name=gateway) $(docker ps -qf name=worker)
# Geri yükleyin
docker exec -it $(docker ps -qf name=postgres) \
  pg_restore -U marketcore -d marketcore --clean --if-exists --no-owner /tmp/yedek.dump
# Dokploy'dan Redeploy veya Start
```

Ham fiyat kayıtları (ticks) yedeğe alınmaz; mumlar ve tüm ayarlar alınır.

## 7. Kaynak kullanımı ve ölçekleme

Varsayılan sınırlar: admin 1 GB, gateway 3 GB, worker 4 GB bellek. PostgreSQL ilk açılışta `PG_MEMORY` değerine göre ayarlanır.

Trafik büyüdüğünde sırasıyla:

1. `GATEWAY_WORKERS` değerini CPU sayısına kadar artırın.
2. Son kullanıcıların doğrudan API'ye değil, kendi sunucunuza bağlandığı mimariyi tercih edin: siteniz fiyatları bir WebSocket bağlantısıyla alıp kendi ziyaretçilerine dağıtırsa 10 milyon ziyaretçi, API'de birkaç bağlantıya iner. Tarayıcıdan doğrudan bağlanacaksanız herkese açık (izinli siteye kilitli) anahtar kullanın.
3. `gateway` servisini başka sunuculara çoğaltın; hepsi aynı Redis'e bağlanır, canlı akış Redis yayın kanalı üzerinden tüm kopyalara dağılır. `worker` tek kopya çalışır (lider kilidi), ikinci kopya yedekte bekler.

## 8. Sorun giderme

| Belirti | Kontrol |
|---|---|
| Dağıtım "all predefined address pools have been fully subnetted" hatasıyla duruyor | Sunucudaki Docker'ın otomatik ağ adresleri tükenmiş (çok sayıda proje veya eski ağ). MarketCore iç ağ adresini açıkça verdiği için bu hatadan etkilenmez; güncel `docker-compose.yml` ile yeniden dağıtın. Diğer projeleriniz için sunucuda kullanılmayan ağları temizleyin: `docker network prune -f` (çalışan uygulamaları etkilemez). Kalıcı çözüm için aşağıdaki nota bakın. |
| Dağıtım "Pool overlaps with other one on this address space" hatası veriyor | MarketCore'un iç ağ adresi (`10.213.7.0/24`) sunucudaki başka bir ağla çakışıyor. Environment sekmesine `MARKETCORE_SUBNET=10.213.8.0/24` gibi başka bir değer ekleyip yeniden dağıtın. |
| Loglarda sürekli "Veritabanı bekleniyor..." ve `Invalid URL` | Eski sürümde şifredeki `/ ? #` gibi karakterler veritabanı adresini bozuyordu. Güncel sürümle yeniden dağıtın; şifreyi değiştirmeniz gerekmez. |
| Loglarda "password authentication failed" | Veritabanı ilk açılışta o anki `POSTGRES_PASSWORD` ile oluşturulur; sonradan Environment'ta şifreyi değiştirmek mevcut veritabanının şifresini değiştirmez. Eski şifreyi geri yazın (veya veri yoksa postgres birimini silip yeniden dağıtın). |
| Panel açılmıyor | `admin` konteyneri sağlıklı mı (Dokploy → Monitoring)? Domains sekmesinde port 3000 mi? |
| Fiyatlar gelmiyor | Sistem durumu → Veri motoru çalışıyor mu? Sağlayıcılar sayfasındaki hata mesajları; Loglar sayfası. Piyasa kapalıysa (Piyasalar sayfası) parite "Piyasa kapalı" görünür; son fiyat ve son seans yine de API'de ve grafikte vardır. |
| Grafikte geçmiş eksik | Geçmiş veriler sayfası: parite "Kaynak sınırında" ise sağlayıcı daha eskisini vermiyordur (başka bir kaynak ekleyin); "Yeniden denenecek" ise hata mesajına bakın. "Eksikleri şimdi tamamla" ile hemen tarama başlatılır. |
| Haber grafikte işaret olarak çıkmıyor | Haberin başlığında paritenin kodu, adı ya da anahtar kelimesi geçmeli (yalnızca özette geçenler ikincil sayılır). Parite → Genel → Haber eşleştirme'den kelime ekleyin; son 30 günün haberleri kendiliğinden yeniden eşlenir. |
| "MASTER_KEY en az 32 karakter" hatası | Environment sekmesindeki değeri kontrol edin. |
| Kendi IP'nizi engellediniz | Panel kendi IP'nizi engellemenize izin vermez. Yine de olursa: `docker exec -it $(docker ps -qf name=admin) node dist/cli.js unblock IP_ADRESINIZ` |
| Panel IP kısıtlamasıyla dışarıda kaldınız | `docker exec -it $(docker ps -qf name=admin) node dist/cli.js clear-admin-allowlist` |
| Uyarılar gitmiyor | Ayarlar → İletişim servisi → Bağlantıyı test et. Bildirimler → Gönderimler'de hata kodu: `INVALID_API_KEY` (anahtar), `INSUFFICIENT_PERMISSIONS` (izin), `OUTSIDE_CUSTOMER_SERVICE_WINDOW` (WhatsApp şablonu gerekli), `TEMPLATE_PARAM_MISMATCH` (şablon değişken adları). |
| Servis adresi "yerel adres engellendi" diyor | Güvenlik gereği `localhost`/`127.0.0.1` ve bulut meta veri adresleri kullanılamaz. Aynı sunucudaki servis için Docker servis adını (ör. `http://tvbot:8080`) veya sunucunun ağ IP'sini girin. |
| Şifrenizi ve 2FA'yı kaybettiniz | Başka bir yönetici "Geçici şifre ver" ve "2FA sıfırla" yapabilir. Tek yönetici sizseniz: `docker exec -it $(docker ps -qf name=admin) node dist/cli.js reset-admin e-posta@adresiniz.com` |

Tüm acil durum komutları: `docker exec -it $(docker ps -qf name=admin) node dist/cli.js help`

**Arkada dosya bırakmama:** Değiştirilen veya silinen logolar (hiçbir yerde kullanılmayan yüklemeler) her gece 24 saat bekleme süresinden sonra R2'den/diskten silinir; elle çalıştırmak için `node dist/cli.js clean-files`. Yarıda kalan geçici yedek dosyaları, süresi dolan yedekler, eski loglar ve kullanılmayan katalog kayıtları da gece bakımında temizlenir.

**Docker ağ adresi havuzunu büyütmek (isteğe bağlı, kalıcı çözüm):** Docker varsayılan olarak yalnızca ~30 ağ oluşturabilir; Dokploy'da her uygulama en az bir ağ açtığı için çok projeli sunucularda havuz dolar. Sunucuda `/etc/docker/daemon.json` dosyasına (dosya varsa mevcut ayarları silmeden) şunu ekleyin ve Docker'ı yeniden başlatın (`systemctl restart docker`; tüm konteynerler birkaç saniye yeniden başlar):

```json
{
  "default-address-pools": [
    { "base": "172.16.0.0/12", "size": 24 },
    { "base": "192.168.0.0/16", "size": 24 }
  ]
}
```

Bu ayarla her yeni ağ /24 boyutunda açılır ve binlerce ağa yer olur. Dokploy'da bir uygulamada "Isolated Deployment" seçeneğini açarsanız Dokploy ayrıca otomatik adresli bir ağ oluşturur; havuz doluysa bu seçeneği kapalı tutun veya havuzu yukarıdaki gibi büyütün.
