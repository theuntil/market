# Güvenlik

## Gizli bilgiler

- Sunucuda yalnızca üç değer bulunur: veritabanı adresi, Redis adresi ve `MASTER_KEY`. Sağlayıcı anahtarları, Cloudflare R2, comms hub, IP Management API ve Telegram bilgileri panelden girilir.
- Panelde girilen her gizli değer `MASTER_KEY`'den türetilen anahtarla **AES-256-GCM** ile şifrelenip veritabanında saklanır. Panele geri gönderilmez; yalnızca son birkaç karakteri ipucu olarak gösterilir ("Kayıtlı ••••3f9a"). Değiştirmek için yeniden girilir.
- Proje API anahtarları ve gönderim belirteçleri veritabanında yalnızca HMAC özeti olarak tutulur; oluşturulduğu anda bir kez gösterilir.
- Şifreler **Argon2id** ile saklanır. Denetim kayıtlarında ve loglarda gizli alanlar `[gizli]` olarak maskelenir.
- Günlük yedek alınırken veritabanı şifresi komut satırına yazılmaz (ortam değişkeniyle verilir).

## Panel erişimi

| Önlem | Ayrıntı |
|---|---|
| Oturum | 256 bit rastgele belirteç, `HttpOnly`, `Secure`, `SameSite=Strict` çerez; veritabanında özeti tutulur. Süre ve hareketsizlik sınırı ayarlanabilir. |
| CSRF | Her değişiklik isteğinde özel `x-mc-csrf` başlığı ve `Origin` denetimi. |
| İki adımlı doğrulama | TOTP (Google Authenticator, 1Password…), aynı kodun tekrar kullanımı engelli, 10 tek kullanımlık kurtarma kodu. Herkese zorunlu yapılabilir. |
| Kaba kuvvet | IP başına 10 dakikada 20 giriş denemesi. Bir hesaba aynı IP'den 5 hatalı denemede o IP kilitlenir; gerçek kullanıcı başka yerden girebildiği için saldırgan hesabı kilitleyerek sahibini dışarıda bırakamaz. Çok sayıda IP'den dağıtık denemede hesap tümüyle kilitlenir ve bildirim gider. 2FA kodunda 8 hatada oturum düşürülür. |
| Kullanıcı tespiti | Olmayan e-posta ile hatalı şifre aynı mesajı ve benzer yanıt süresini verir; "şifremi unuttum" (e-posta veya telefon) kayıtlı olup olmadığını belli etmez. |
| Telefonla sıfırlama | Kod Communication Hub OTP ile hesaba kayıtlı telefona gider; yanıt ve 30 sn yeniden gönderme beklemesi herkes için aynıdır, kod arka planda istenir. IP başına 15 dakikada 5 istek / 15 deneme, hesap başına 5 hatalı kod; sonrasında 15 dk beklenir. Başarılı sıfırlamada tüm oturumlar kapanır. |
| Hız sınırı yanıtları | Tüm 429 yanıtları `Retry-After` başlığıyla ne kadar beklenmesi gerektiğini bildirir. |
| Yetkiler | Rol bazlı, sayfa ve işlem düzeyinde (görüntüle / düzenle / sil / anahtar değiştir…). Süper yönetici yetkisini yalnızca süper yönetici verebilir; son süper yönetici silinemez veya düşürülemez. |
| Hassas işlemler | Anahtar değiştirme, kullanıcı yönetimi, güvenlik/iletişim/depolama ayarları, yedek indirme için 15 dakika geçerli şifre doğrulaması (sudo). |
| Panel IP kısıtı | İsteğe bağlı: panele yalnızca belirli IP'lerden girilebilir. |
| Denetim kaydı | Her değişiklik kimin yaptığı, IP'si ve önceki/sonraki değerleriyle saklanır. |
| Tarayıcı | Satır içi betiğe izin vermeyen CSP, `frame-ancestors 'none'`, `nosniff`, `same-origin` politikaları. |

## Dış API

- **Anahtar türleri:** Gizli anahtar sunucuda kullanılır. Herkese açık anahtar yalnızca izinli sitelerden (`Origin`) ve izinli mobil uygulamalardan (`X-App-Id`) çalışır; kopyalanıp başka yerde kullanılamaz.
- **Kısıtlar:** Yetki (scope), izinli IP/CIDR, bitiş tarihi, varlık sınıfı kısıtı; proje duraklatma; dakikalık/günlük limit ve WebSocket bağlantı/abonelik sınırları.
- **Anahtar yenileme:** Eski anahtar seçilen süre boyunca (ör. 24 saat) çalışmaya devam ederken yenisi verilir; kesintisiz geçiş.
- **İptal:** İptal edilen veya duraklatılan anahtar tüm gateway süreçlerinde anında reddedilir.
- **Haber verisi:** Haber zaman çizelgesi, TradingView haber işaretleri ve WebSocket `news:SEMBOL` kanalı `news` yetkisi ister; yetkisiz anahtara işaret listesi boş döner, abonelik reddedilir. TradingView işaret metinleri HTML'e karşı kaçışlıdır; haber başlıkları kayıt sırasında HTML'den temizlenir.
- **Piyasa takvimi:** Özel gün ekleme/silme `symbols.edit` yetkisi, CSRF başlığı ister ve denetim kaydına yazılır; tarih, tür ve saat sıkı doğrulanır (en fazla ±3 yıl).

## Akıllı engelleme

Her IP için bir şüphe puanı tutulur ve puan 5 dakikalık yarı ömürle söner:

| Davranış | Puan |
|---|---|
| Zafiyet taraması (`/.env`, `/wp-login.php`, `/.git`…) | 25 |
| WebSocket kötüye kullanımı (mesaj seli) | 15 |
| IP başına hız sınırını aşma | 8 |
| Geçersiz anahtar denemesi | 6 |
| İzinsiz köken | 4 |
| Hatalı istek | 3 |
| Anahtar limitini zorlama | 2 |
| 404 | 1 |

Puan eşiği (varsayılan 100) geçilince IP uygulama düzeyinde engellenir (varsayılan 30 dk). "Tekrarlayanları sunucuda engelle" açıksa aynı IP belirlenen sürede tekrar engellenirse **IP Management API** üzerinden sunucu firewall'una ve tüm Cloudflare alan adlarına eklenir. "Sadece izle" modu ile önce yalnızca kayıt tutup eşikleri gözlemleyebilirsiniz.

Hiçbir zaman engellenmeyenler: izin listesindeki IP'ler, özel ağ adresleri (sunucunun kendisi, Docker ağı), Cloudflare adresleri ve korunan IP'ler. Panel, yöneticinin kendi IP'sini engellemesine izin vermez.

**Gerçek IP tespiti:** Başlıklar yalnızca güvenilir vekilden (Traefik/Docker ağı ve tanımladığınız adresler) gelirse okunur. `X-Forwarded-For` sağdan sola okunur; istemcinin eklediği sahte değerler atlanır. `CF-Connecting-IP` yalnızca bağlantı gerçekten bir Cloudflare adresinden geliyorsa kullanılır. Cloudflare adres listesi her gün güncellenir.

## IP Management API entegrasyonu

Dokümandaki kurallara birebir uyulur:

- Anahtar yalnızca panelde şifreli saklanır; loglara, hata mesajlarına ve denetim kaydına yazılmaz.
- İstekler kuyruktan saniyede en fazla 1 adet gönderilir.
- **401/403 yanıtında asla tekrar denenmez** (5 hatalı deneme tüm projeleri kilitler); hata panelde gösterilir.
- 400'de tekrar denenmez. 429'da 60 sn beklenir. 5xx ve ağ hatalarında 1, 5, 15, 60 dakika aralıklarla tekrar denenir.
- Korunan IP'ler (72.61.80.106, 2a02:4780:41:8bde::1 ve panelden eklenenler), özel ağ ve Cloudflare adresleri hiçbir koşulda gönderilmez.
- Yalnızca bu sistemin eklediği engeller kaldırılır; başka kaynaklardan eklenen engellere dokunulmaz. Aynı IP için başka aktif sunucu engeli varsa kaldırma isteği gönderilmez.
- "Bağlantıyı test et" sağlık uç noktasını ve belgelerdeki örnek IP (203.0.113.50) sorgusunu kullanır; anahtar hatalıysa tekrar denemeden önce uyarır.

## Communication Hub entegrasyonu

- API anahtarı yalnızca sunucuda, şifreli tutulur; panele, tarayıcıya, mobil koda ve loglara gitmez. Telegram bot belirteci hata mesajlarına yazılmaz.
- Her mesaj `Idempotency-Key` ile gönderilir: ağ hatası veya 429/5xx sonrası yeniden denemede aynı mesaj ikinci kez gitmez. Diğer 4xx hatalarında yeniden denenmez.
- **Webhook doğrulaması:** `X-Comms-Signature` = HMAC-SHA256(`zaman.gövde`), zamanlamaya dayanıklı karşılaştırma; 5 dakikadan eski zaman damgası reddedilir (tekrar oynatma koruması); aynı `X-Comms-Delivery` ikinci kez işlenmez. Gizli anahtar tanımlı değilse uç nokta 404 döner; hatalı imza güvenlik olayı olarak kaydedilir.
- Webhook uç noktası çerez/oturum kullanmadığı için CSRF denetiminden muaftır; yalnızca imzayla kabul edilir ve gövde 256 KB ile sınırlıdır.

## Dosyalar ve dış adresler

- Yüklenen görseller içerik imzasından doğrulanır (uzantıya güvenilmez), yeniden işlenir ve meta verileri temizlenir.
- SVG dosyalarında betik, olay işleyici, `javascript:` bağlantısı, dış kaynak veya `foreignObject` varsa yükleme reddedilir. SVG'ler ayrıca `sandbox` CSP başlığıyla sunulur.
- Adresten görsel indirme ve haber kaynağı testleri **SSRF korumalıdır**: özel ağ, localhost, bulut meta veri adresleri (169.254.169.254), `file:` ve sayısal/şaşırtmalı IP yazımları reddedilir; yönlendirmeler de aynı kontrolden geçer.
- Yöneticinin girdiği servis adresleri (sağlayıcılar, WebSocket akışları, Communication Hub, IP Management API) için daha esnek bir kural uygulanır: Docker ağındaki kendi servisleriniz kullanılabilir, ancak `localhost`/loopback ve bulut meta veri adresleri her zaman reddedilir. Kontrol DNS çözümlemesi anında yapılır (DNS yeniden bağlama saldırısına karşı).
- `/files` altında yol geçişi (`../`) mümkün değildir.
- Haber kaynaklarından gelen (RSS, API, kendi botunuz) başlık ve özetlerdeki HTML temizlenir; bağlantı ve görsel adresi olarak yalnızca `http(s)` kabul edilir (`javascript:`/`data:` saklanmaz). Böylece `/v1/news` verisini kullanan siteleriniz kötü niyetli bir akıştan etkilenmez. Proje, sağlayıcı ve genel ayarlardaki web adresleri de yalnızca `http(s)` olabilir; panel, veriden gelen bağlantıları ayrıca denetler.
- Sağlayıcı testinde sağlayıcının hata mesajı anahtarı geri yansıtsa bile panelde maskelenir. Gateway loglarında URL'deki `api_key`/`token` değerleri ve `/udf/k/<anahtar>` yolu `***` ile gizlenir.
- Bağımlılıklar bilinen açıklara karşı taranır (`pnpm audit --prod`: açık yok).
- Katalog araması ve eşitleme yalnızca oturum açmış yöneticilere açıktır; arama girdisi uzunluk sınırlı ve parametreli sorguyla çalışır (LIKE joker karakterleri kaçışlanır). Sağlayıcılarda canlı arama en fazla 2,5 sn beklenir, aynı arama 10 dakika tekrarlanmaz. Panelin canlı fiyat akışı oturum gerektirir, en fazla 100 parite ve süreç başına 200 bağlantıyla sınırlıdır.

## Yapılan güvenlik testleri

`node server/test/security/run.mjs` çalışan sisteme karşı 124 saldırı ve doğrulama senaryosu uygular. Son çalıştırma: **124/124 başarılı.** Communication Hub akışı (`node server/test/e2e/comms-flow.mjs`, sahte hub ile 31 senaryo) imza sahteciliği, eski zaman damgası, tekrar teslim, telefonla sıfırlamada kullanıcı tespiti ve kod kaba kuvvetini de dener.

| Alan | Denenen saldırılar |
|---|---|
| Giriş | Kaba kuvvet ve hesap kilitleme, kilitleme ile hizmet engelleme (DoS), kullanıcı tespiti (mesaj ve zamanlama), IP başına deneme sınırı |
| Oturum | Çerez bayrakları, CSRF (başlıksız ve yabancı Origin), uydurma oturum çerezi, oturumsuz erişim |
| Yetki | Salt okunur rolle kullanıcı listesi, parite düzenleme, sağlayıcı ekleme, ayar okuma; kendine süper yönetici rolü verme; sudo olmadan hassas ayar |
| 2FA | Kodsuz erişim, yanlış kod, kodun tekrar kullanımı, kod kaba kuvveti, kurtarma kodunun tek kullanımlığı |
| Enjeksiyon | SQL enjeksiyonu (arama alanları, zaman tabanlı), saklı XSS, bozuk JSON, 3 MB gövde, yol karakterli kod |
| Dosya / SSRF | Zararlı SVG, uzantı taklitli çalıştırılabilir dosya, 4 farklı yol geçişi kalıbı, 7 farklı SSRF hedefi (localhost, meta veri, IPv6, özel ağ, file:, onaltılık IP) |
| IP sahteciliği | Sahte `CF-Connecting-IP`, sahte `X-Forwarded-For` zinciri |
| API anahtarları | Anahtarsız, uydurma, iptal edilmiş, süresi dolmuş anahtar; yetki dışı uç nokta; herkese açık anahtarın başka siteden ve Origin'siz kullanımı; IP kısıtı; dakikalık limit; duraklatılmış proje |
| Akıllı engelleme | Zafiyet taraması, anahtar tahmini, istek seli; engellenen IP'nin geçerli anahtarla erişimi; özel adreslerin muafiyeti; engel kaldırma; yöneticinin kendini engellemesi |
| WebSocket | Mesaj seli, kimliksiz abonelik |
| Bot gönderimi | Uydurma belirteçle fiyat enjeksiyonu, proje anahtarıyla gönderim |
| Kurulum | Kurulum sonrası kurulum ucu, uydurma sıfırlama bağlantısı |
| Katalog ve canlı veri | Oturumsuz erişim (canlı akış, kurlar, katalog), salt okunur rolle parite ekleme/kaynak bağlama/eşitleme, aşırı uzun arama, 500'den fazla toplu ekleme, geçersiz ve SQL içeren kodlar, aramada SQL ve joker karakter enjeksiyonu, `/v1/rates` girdi doğrulaması |
| Piyasa, geçmiş, haber işaretleri | Oturumsuz erişim (piyasalar, geçmiş özeti, grafik, parite haberleri), salt okunur rolle özel tatil ekleme ve geçmiş taraması tetikleme, CSRF'siz özel gün, tarih alanında SQL enjeksiyonu, aralık dışı tarih, geçersiz tür ve saat, piyasa kimliğinde yol geçişi, paritede geçersiz piyasa, geçersiz `range`, anahtarsız ve aşırı geniş haber zaman çizelgesi |
| İçerik | `javascript:` web adresi, haber akışında `javascript:`/`data:` bağlantı ve HTML/betik enjeksiyonu, imzasız webhook, ayarlarda prototip kirletme (`__proto__`) |

## Öneriler

1. İlk girişten sonra iki adımlı doğrulamayı herkese zorunlu yapın.
2. Panel alan adını Cloudflare Access veya panel IP kısıtıyla koruyun.
3. `MASTER_KEY`'i şifre yöneticinizde saklayın.
4. Akıllı korumayı ilk birkaç gün "Sadece izle" modunda çalıştırıp Engelleme → Olaylar sekmesinden eşikleri gözden geçirin, sonra "Engelle" moduna alın.
5. Kendi sunucularınızın IP'lerini Engelleme → İzin listesine ekleyin.
