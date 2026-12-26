# Çamaşır Sarayı

**Yurt Çamaşırhanesi Dijital Sıra ve Makine Takip Uygulaması** (`com.camasirsarayi.app` · v1.13)

Çamaşır Sarayı, öğrenci yurtlarındaki ortak çamaşırhanelerde yaşanan boş makine bulamama, sıra karışıklığı, unutulan çamaşır nedeniyle sıranın tıkanması ve yoğunluk belirsizliği problemlerini çözmek için geliştirilmiş bir Android uygulamasıdır. Uygulama Google Play Store'da üretim sürümünde yayımlanmıştır.

---

## Temel Özellikler

### Öğrenci Tarafı
- **Anlık makine takibi:** Boş, ayrılmış (`CLAIMED`), çalışıyor (`RUNNING`), boşaltma bekliyor (`AWAITING_UNLOAD`) ve arızalı (`OUT_OF_SERVICE`) durumlarını salon bazlı görüntüleme.
- **Tahmini boşalma ve kişisel kuyruk süresi:** Çalışan makineler için tahmini boşalma saati (`~14:15 boşalır`) ve kuyruk konumuna göre `"Sıraya girersen ~X dk sonra sıra sende"` tahmini.
- **Adil FIFO dijital sıra:** Katılma zamanına göre otomatik ilerleyen sıra ve **5 dakikalık** kullanım hakkı.
- **Yoğunluk tahmini ve en iyi zaman önerisi:** Geçmiş 3 haftalık kullanımdan en yoğun ve daha sakin saat önerisi.
- **Yıkama süresi ve boşaltma onayı:** 1–240 dk süre seçimi/uzatma, fiziksel boşaltma onayı ve arıza bildirimi (1 dk spam korumalı).
- **Çevrimdışı hata yönetimi:** İnternet kesildiğinde çökmeden eski veri uyarısı ve yeniden deneme akışı.

### Yönetici ve Yurt Personeli Tarafı
- **Üye ve katılım kodu yönetimi:** 6 haneli katılım kodu oluşturma/yenileme ve öğrenci başvurularını onaylama.
- **Makine yönetimi ve fiziksel boşaltma onayı:** Makine ekleme/düzenleme, bakım/pasif/arşiv yönetimi ve 10 dk geciken boşaltmaları fiziksel kontrol sonrası onaylayıp sırayı ilerletme.
- **Anormal makine (>2 saat) otomatik tespiti:** 2 saatten uzun süre dolu veya boşaltılmadan atıl kalan makinelerin otomatik işaretlenmesi ve yöneticilere tek seferlik FCM uyarısı.
- **Haftalık kullanım istatistikleri:** Bu hafta / önceki hafta toplam yıkama, en yoğun saatler ve 12'li sayfalanmış makine grafiği (3 haftalık önbellekli özet, ≤16 KiB).

---

## Kişisel Teknik Kısıt: FCM Bildirimleri ve Güvenilirlik

Uygulamanın kişisel teknik kısıtı **Firebase Cloud Messaging (FCM)** ile uygulama kapalıyken dahi güvenilir bildirim teslimidir:
- **Sunucu taraflı kuyruk (`pushOutbox`):** Olaylar Firestore Transaction içinde yazılır, Cloudflare Workers 1 dakikalık Cron (`* * * * *`) ile 120 sn kiralama (`lease`) yaparak FCM HTTP v1 API'ye `HIGH` öncelikli veri mesajı gönderir.
- **Kalıcı / geçici hata ayrımı (`classifyFcmFailure`):**
  - `400 INVALID_ARGUMENT`, `403 SENDER_ID_MISMATCH`, `404 UNREGISTERED` → **Kalıcı hata**, 1. denemede kuyruktan silinir (ücretsiz çağrı bütçesini tüketmez).
  - `429 QUOTA_EXCEEDED` (`Retry-After`) ve `500–504 UNAVAILABLE` → **Geçici hata**, aynı olay ID'si ile sonraki Cron turunda tekrar denenir.
- **Tekil teslim ve izin reddi:** Android tarafında `QueueMessagingService` + `QueuePush.postOnce()` son 100 olay ID'sini saklayarak çift bildirimi önler; bildirim izni reddedildiğinde uygulama çökmeden çalışmayı sürdürür.
- **Tetiklenen bildirimler:** Sıraya katılma, sıra yaklaşması, sıra hakkı (5 dk), 10 dk boşaltma hatırlatması, boşaltma tamamlandı ve yönetici >2 saat anormal makine uyarısı.

---

## Sistem Mimarisi

![Çamaşır Sarayı Sistem Mimarisi](docs/mimari-diyagram.svg)

- **İstemci:** Kotlin (JVM 17), XML + ViewBinding, Material 3, RecyclerView, ViewModel + LiveData, Cronet, Firebase Auth, FCM, App Check (Play Integrity).
- **Sunucu:** Cloudflare Workers (ESM), 1 dk Cron Trigger, 40 alt istek bütçesi (`requestBudget`), Web Crypto RS256 OAuth2 JWT ile Firestore REST API.
- **Veritabanı & Güvenlik:** Cloud Firestore (Spark ücretsiz plan). `firestore.rules` istemciden doğrudan tüm yazmaları engeller (`allow read, write: if false`); tüm kritik işlemler sunucuda **Firestore Transaction** ile yürütülür.

---

## Kurulum ve Çalıştırma

### Gereksinimler
- **Android Studio** ve **JDK 17** (Android Studio JBR)
- **Node.js 20+** (otomatik iş kuralı testleri için)
- Firebase projesi (`google-services.json`, Git dışında tutulur) ve Cloudflare Workers hesabı

### 1. Otomatik Testleri Çalıştırma
```bash
node --test functions/laundry.test.js functions/week4.test.js functions/week5.test.js functions/usage-statistics.test.js functions/worker-budget.test.mjs functions/week6.test.js
```

### 2. Android Uygulamasını Derleme
1. Firebase Console'dan indirilen `google-services.json` dosyasını `app/` klasörüne koyun.
2. `gradle.properties` dosyasında Worker adresini tanımlayın:
   ```properties
   camasirWorkerUrl=https://<worker-adiniz>.workers.dev
   ```
3. Debug APK üretmek için:
   ```bash
   ./gradlew :app:assembleDebug
   ```
4. İmzalı Release APK / AAB üretmek için Android Studio'da **Build → Generate Signed App Bundle / APK** menüsünü kullanın (keystore dosyası Git dışındadır).

### 3. Cloudflare Worker Dağıtımı
Gerekli gizli anahtarları (`FIRESTORE_SERVICE_ACCOUNT`, `FCM_SERVICE_ACCOUNT`, `FIREBASE_API_KEY`, `ENROLLMENT_IP_SECRET`) `wrangler secret put` ile tanımladıktan sonra:
```bash
npx wrangler deploy
```

---

## Ölçek Notu (Parçalı Özet Mimarisi)

Cloudflare Workers Free (10 ms CPU / 50 alt istek) ve Firestore belge boyutu (1 MiB) sınırlarını korumak amacıyla mevcut sürümde:
- Haftalık istatistikler ve öğrenci yoğunluk tahmini, yurt belgesi içinde tutulan **3 haftalık önbellekli özet (≤16 KiB)** üzerinden sıfır ek okuma ile çalışır.
- İlk özet hazırlığında geçmiş okumasına **128 KiB** koruma sınırı konulmuştur (aktif üretim yurtları şu an `0,85–10,5 KiB` aralığındadır).
- İleride tek bir yurdun yıllık yıkama geçmişi 128 KiB / 1 MiB sınırına yaklaştığında, `history` dizisinin `dorms/{dormId}/usageShards/{YYYY-MM}` şeklinde **haftalık/aylık parçalı (sharded) Firestore alt koleksiyonlarına** taşınması planlanmıştır.

---

## Güvenlik, Anahtar Yönetimi ve Keystore Kurtarma Planı

1. **Worker Servis Hesabı ve Gizli Anahtarlar:** `FIRESTORE_SERVICE_ACCOUNT`, `FCM_SERVICE_ACCOUNT`, `FIREBASE_API_KEY` ve `ENROLLMENT_IP_SECRET` değerleri kaynak kodda veya GitHub'da yer almaz; yalnızca şifreli **Cloudflare Secrets** olarak saklanır. `.gitignore` tüm `.jks`, `.keystore`, `serviceAccount*.json`, `.dev.vars*` ve `google-services.json` dosyalarını dışarıda tutar; `preview_urls` kapalıdır.
2. **İstek Hız Sınırı (Rate Limiting) ve Kötüye Kullanım Koruması:** `worker/rate-limit.mjs` ücretsiz planda sıfır ek maliyetle IP başına dakika sınırı (`60/dk`, kimlik doğrulama öncesinde `429` + `Retry-After`), kullanıcı başına yazma sınırı (`20/dk`), aynı yazma işleminin 2 saniye içinde tekrarlanmasına karşı bekleme koruması, `16 KiB` gövde sınırı ve `40` alt istek bütçesi (`requestBudget`) uygular.
3. **JWT Erişim Süreleri ve Oturum İptali:** Firebase Auth ID Token'ları her istekte `Identity Toolkit accounts:lookup` ile canlı doğrulanır; `exp`, `aud`, `iss`, `user.disabled` ve `token.auth_time < user.validSince` kontrolleri ile süresi dolan veya iptal edilen oturumlar anında `401` ile reddedilir. Worker'ın Google API için imzaladığı RS256 OAuth2 JWT ise yalnızca **10 dakika (`600 sn`)** ömürlüdür.
4. **Keystore Yedekleme ve Kurtarma Süreci:** İmzalama anahtarı (`keystore`) Git deposundan ayrı tutulur; çevrimdışı USB yedeği **SHA-256 hash** karşılaştırması ile doğrulanmış, şifre ise ayrı güvenli ortamda saklanmıştır. **Google Play App Signing** etkin olduğu için olası anahtar kaybında Play Console üzerinden yükleme anahtarı sıfırlama (upload key reset) süreci ile kesintisiz güncelleme yapılabilir.
