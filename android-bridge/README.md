# DocOmni Bridge (APK)

APK jembatan satu klik untuk membuka DocOmni dari HP, sekaligus menjadi target **share sheet** Android untuk foto dan berkas — termasuk jalur **Deep OCR** khusus foto.

## Perilaku

APK adalah kunci akses. Perangkat yang tidak memiliki APK tidak bisa membuka DocOmni, berapa pun alamat IP atau User-Agent-nya.

1. Saat ikon `DocOmni` diketuk, aplikasi meminta token ke:
   `http://192.168.0.103:3000/api/bridge/token` dengan header `X-DocOmni-Key: <kunci bawaan APK>`.
2. Jika kunci valid, server memberi token sekali pakai yang terikat IP dan kedaluwarsa dalam 60 detik.
3. APK membuka browser ke `http://192.168.0.103:3000/api/bridge/consume?token=...`. Server memvalidasi token, menetapkan cookie sesi `docomni_grant` (HttpOnly, terikat IP, 12 jam), lalu mengalihkan ke halaman DocOmni.
4. Jika permintaan LAN gagal, APK mengulang hal yang sama lewat Tailscale (`http://100.90.88.36:3000`). Jika keduanya gagal, muncul popup **"Aktifkan Tailscale"**; tombol itu membuka aplikasi Tailscale resmi (`com.tailscale.ipn`) atau Play Store bila belum terpasang.
5. Setelah Tailscale tersambung dan pengguna kembali, APK mengulang pengecekan Tailscale.

`/api/health` tetap terbuka hanya untuk diagnosa. Semua halaman dan API lain menolak request non-loopback tanpa cookie sesi. Kunci APK dan `DOCOMNI_BRIDGE_KEY` di server harus sama; rotasi kunci berarti build ulang APK dan restart server.

Tidak ada layar utama atau UI khusus. Share target memakai aktivitas transparan; satu-satunya layar adalah viewer hasil teks minimal yang dibuka dari notifikasi.

### Pembaruan otomatis (auto-update)

Mulai versi 1.3 (versionCode 4), APK memperbarui dirinya dari server DocOmni tanpa perlu mengirim ulang berkas APK ke HP.

1. Setiap kali ikon **DocOmni** dibuka, setelah token didapat APK memanggil `GET /api/app/version` di server yang sama (LAN atau Tailscale) dengan header `X-DocOmni-Key`.
2. Jika `versionCode` di rilis lebih besar dari versi terpasang, muncul dialog **Pembaruan DocOmni** berisi versi dan catatan rilis, dengan tombol **Perbarui** / **Nanti**.
3. **Perbarui** mengunduh `GET /api/app/download` ke cache aplikasi, memverifikasi ukuran dan SHA-256 terhadap metadata, lalu menyerahkan APK ke `PackageInstaller` Android. Android menampilkan layar konfirmasi; pengguna cukup menekan **Install**.
4. Jika izin "Install unknown apps" belum aktif, APK membuka layar izin Android lalu melanjutkan pemasangan saat pengguna kembali.
5. Pembaruan juga diperiksa di latar belakang setelah share selesai (`ShareUploadService`) dan saat watchdog Tailscale berjalan (`DocOmniMonitorJobService`). Jika ada versi baru, muncul notifikasi **Pembaruan DocOmni tersedia** (satu kali per versi); ketuk untuk membuka dialog pembaruan.

Server membaca `android-bridge/release.json` dan `android-bridge/DocOmniBridge.apk` pada setiap permintaan, jadi rilis baru langsung tersedia tanpa restart server. Kedua endpoint rilis tetap memerlukan kunci APK, sama seperti `/api/client-check`.

Menerbitkan rilis baru (membangun APK, menaikkan versi otomatis, menyalin APK, menulis metadata):

```bash
npm run publish:apk -- --notes "Ringkasan perubahan untuk dialog pembaruan"
```

- `--no-bump` — jangan menaikkan `versionCode`/`versionName` otomatis (gagal jika versi tidak lebih baru dari rilis terakhir).
- `--skip-build` — pakai APK hasil build terakhir tanpa menjalankan Gradle.

Catatan penting:

- Versi sebelum 1.3 belum memiliki kode auto-update, jadi **v1.3 perlu dipasang manual satu kali**. Setelah itu pembaruan berikutnya cukup lewat dialog di HP.
- APK harus ditandatangani dengan keystore yang sama seperti versi terpasang (saat ini debug keystore di `%USERPROFILE%\.android\debug.keystore`). Jika keystore berubah, Android menolak pembaruan dan APK lama harus di-uninstall dulu.
- Pemasangan tetap memerlukan satu ketukan **Install** di layar konfirmasi Android; Android tidak mengizinkan aplikasi biasa memasang APK tanpa interaksi pengguna.

### Share intent (foto dan berkas)

`ShareActivity` terdaftar sebagai target `ACTION_SEND` dan `ACTION_SEND_MULTIPLE` untuk:

- `image/*` — foto dari Galeri, Google Photos, file manager (label **DocOmni**, OCR cepat)
- `application/*` — PDF, DOCX, XLSX, PPTX, dan berkas dokumen lain
- `text/*` — berkas teks; teks biasa tanpa lampiran juga dibuat menjadi `.txt`

Untuk foto tersedia target kedua, `ShareDeepActivity` dengan label **DocOmni Deep**, yang terdaftar untuk `image/*` (`ACTION_SEND` dan `ACTION_SEND_MULTIPLE`) dan mengirim `ocrMode=deep` ke server. Target ini menjalankan Tesseract + PaddleOCR sehingga lebih akurat untuk foto sulit, tetapi jauh lebih lama (di laptop saat ini sekitar 29–46 detik per foto).

Alur setelah pengguna memilih **DocOmni** atau **DocOmni Deep** di share sheet:

1. `ShareActivity` / `ShareDeepActivity` membaca `EXTRA_STREAM` / `ClipData` (dan `EXTRA_TEXT` bila tidak ada lampiran).
2. URI `content://` disalin ke cache aplikasi selama izin baca masih berlaku; nama dan MIME dideteksi dari `ContentResolver`, fallback dari ekstensi.
3. `ShareUploadService` berjalan sebagai foreground service (`dataSync`) dengan notifikasi progres.
4. Service mencari DocOmni di LAN lalu Tailscale, membuka sesi `docomni_grant`, dan mengunggah tiap berkas ke `POST /api/extract` dengan `ocrMode=fast` atau `ocrMode=deep` sesuai target, serta field `file`.
5. Hasil teks disimpan ke `SharedPreferences` (`docomni_share`). Notifikasi selesai dapat diketuk untuk membuka `ShareResultActivity` (salin teks / buka DocOmni). Jika gagal, notifikasi menyediakan aksi **Buka DocOmni** untuk memicu alur Tailscale.

Batasan: maksimal 10 berkas per share, 20 MB per berkas; Deep hanya tersedia untuk foto (`image/*`); hasil tidak diunggah ke mana pun selain server DocOmni lokal/tailnet Anda. Deep memakai timeout baca 300 detik dan sebaiknya digunakan saat DocOmni sudah hangat agar tidak menanggung startup model.

Manifest yang relevan:

```xml
<uses-permission android:name="android.permission.POST_NOTIFICATIONS" />
<uses-permission android:name="android.permission.FOREGROUND_SERVICE" />
<uses-permission android:name="android.permission.FOREGROUND_SERVICE_DATA_SYNC" />

<activity
    android:name=".ShareActivity"
    android:exported="true"
    android:excludeFromRecents="true"
    android:noHistory="true"
    android:label="@string/share_target_label"
    android:theme="@style/Theme.DocOmni.Share">
    <intent-filter android:label="@string/share_target_label">
        <action android:name="android.intent.action.SEND" />
        <category android:name="android.intent.category.DEFAULT" />
        <data android:mimeType="image/*" />
    </intent-filter>
    <intent-filter android:label="@string/share_target_label">
        <action android:name="android.intent.action.SEND" />
        <category android:name="android.intent.category.DEFAULT" />
        <data android:mimeType="application/*" />
    </intent-filter>
    <intent-filter android:label="@string/share_target_label">
        <action android:name="android.intent.action.SEND" />
        <category android:name="android.intent.category.DEFAULT" />
        <data android:mimeType="text/*" />
    </intent-filter>
    <intent-filter android:label="@string/share_target_label">
        <action android:name="android.intent.action.SEND_MULTIPLE" />
        <category android:name="android.intent.category.DEFAULT" />
        <data android:mimeType="image/*" />
    </intent-filter>
    <intent-filter android:label="@string/share_target_label">
        <action android:name="android.intent.action.SEND_MULTIPLE" />
        <category android:name="android.intent.category.DEFAULT" />
        <data android:mimeType="application/*" />
    </intent-filter>
    <intent-filter android:label="@string/share_target_label">
        <action android:name="android.intent.action.SEND_MULTIPLE" />
        <category android:name="android.intent.category.DEFAULT" />
        <data android:mimeType="text/*" />
    </intent-filter>
</activity>

<!-- Target Deep khusus foto. -->
<activity
    android:name=".ShareDeepActivity"
    android:exported="true"
    android:excludeFromRecents="true"
    android:noHistory="true"
    android:label="@string/share_deep_target_label"
    android:theme="@style/Theme.DocOmni.Share">
    <intent-filter android:label="@string/share_deep_target_label">
        <action android:name="android.intent.action.SEND" />
        <category android:name="android.intent.category.DEFAULT" />
        <data android:mimeType="image/*" />
    </intent-filter>
    <intent-filter android:label="@string/share_deep_target_label">
        <action android:name="android.intent.action.SEND_MULTIPLE" />
        <category android:name="android.intent.category.DEFAULT" />
        <data android:mimeType="image/*" />
    </intent-filter>
</activity>

<service
    android:name=".ShareUploadService"
    android:exported="false"
    android:foregroundServiceType="dataSync" />
```

### Catatan keamanan

Kunci tersimpan sebagai string di DEX APK dan dapat diekstrak oleh orang yang menguasai file APK. Ini adalah **kunci kepemilikan**, bukan bukti identitas kriptografis: siapa pun yang menyalin APK bisa menyalin kuncinya. Token sekali pakai dan cookie berbasis HMAC mencegah token dipakai ulang atau dipalsukan, tetapi tidak mencegah penyalinan kunci. Untuk keamanan lebih tinggi, gunakan Tailscale ACL atau sertifikat klien (mTLS).

## Penghentian otomatis Tailscale

Jika DocOmni dibuka lewat Tailscale, APK menjadwalkan `JobScheduler` (id `1001`):

- Cek `http://100.90.88.36:3000/api/client-check` dengan header kunci setiap **15 menit** (minimum interval Android).
- Jika gagal **2 kali berturut-turut**, dianggap DocOmni sudah mati.
- APK lalu:
  1. mengecek apakah ada VPN aktif lewat `NetworkCapabilities.TRANSPORT_VPN`;
  2. mengirim broadcast `com.tailscale.ipn.TOGGLE_VPN` ke Tailscale;
  3. menghapus flag `monitoring` dan `failures` dari SharedPreferences;
  4. membatalkan job agar tidak berjalan lagi.

Penanganan kondisi khusus:

- **DocOmni sudah mati saat job pertama** → gagal ke-1 hanya dicatat, gagal ke-2 memutus Tailscale.
- **DocOmni belum aktif / baru starting** → ada toleransi 1 kali gagal.
- **Tidak ada VPN aktif** → broadcast tidak dikirim; state tetap dibersihkan.
- **APK dibuka lagi di LAN yang sehat** → job dibatalkan dan state dihapus (tidak perlu tailnet).
- **APK dihentikan sistem / HP restart** → job tidak di-persist; tidak ada proses yatim.

Batasan penting: Android **tidak menyediakan API resmi** bagi aplikasi lain untuk memutus VPN Tailscale. Broadcast `TOGGLE_VPN` bersifat **non-resmi dan best-effort**; bisa diabaikan oleh versi Tailscale tertentu. Jika diabaikan, pengguna tetap perlu memutus Tailscale manual dari aplikasi Tailscale.

## File

- APK siap pasang: `DocOmniBridge.apk` (debug-signed, ±888 KB)
- Metadata rilis untuk auto-update: `release.json` (versionCode, versionName, sha256, size, notes, publishedAt)
- Hasil build mentah: `app/build/outputs/apk/debug/app-debug.apk`
- Skrip publikasi rilis: `../scripts/publish-apk.js` (`npm run publish:apk`)
- Source utama: `app/src/main/java/com/docomni/bridge/BridgeActivity.java`
- Auto-update & installer: `app/src/main/java/com/docomni/bridge/AppUpdater.java`
- Share target: `app/src/main/java/com/docomni/bridge/ShareActivity.java`
- Share target Deep foto: `app/src/main/java/com/docomni/bridge/ShareDeepActivity.java`
- Upload foreground: `app/src/main/java/com/docomni/bridge/ShareUploadService.java`
- Viewer hasil: `app/src/main/java/com/docomni/bridge/ShareResultActivity.java`
- Penyimpanan hasil: `app/src/main/java/com/docomni/bridge/ShareStore.java`
- Probe/sesi/upload/update: `app/src/main/java/com/docomni/bridge/Probe.java`
- Watchdog penghentian: `app/src/main/java/com/docomni/bridge/DocOmniMonitorJobService.java`
- Layout hasil: `app/src/main/res/layout/activity_share_result.xml`

## Pasang di HP

Copy `DocOmniBridge.apk` ke Redmi Note 10 Pro, lalu buka file tersebut dan izinkan install dari sumber tidak dikenal. Ini hanya perlu dilakukan sekali untuk versi 1.3; setelah itu pembaruan dikirim dari server lewat menu **Perbarui** di aplikasi atau notifikasi **Pembaruan DocOmni tersedia**.

Saat pertama kali menekan **Perbarui**, Android akan meminta izin **Install unknown apps / Izinkan dari sumber ini** untuk DocOmni. Aktifkan izin tersebut, kembali ke aplikasi, dan pemasangan berlanjut otomatis ke layar konfirmasi Android. Jika server belum memiliki `release.json`, endpoint versi mengembalikan 404 dan APK tetap berjalan seperti biasa tanpa menawarkan pembaruan.

Setelah install, buka aplikasi DocOmni sekali dan izinkan notifikasi (Android 13+) agar progres share terlihat. Jika tombol "Aktifkan Tailscale" masih membuka Play Store padahal Tailscale sudah terpasang, pastikan Anda memasang **APK versi terbaru**. Versi sebelum 19 Desember 2026 menargetkan SDK 36 tetapi tidak mendeklarasikan `<queries>` untuk `com.tailscale.ipn`; Android menyembunyikan paket itu dari `PackageManager`, sehingga aplikasi mengira Tailscale tidak ada. APK terbaru menambahkan deklarasi tersebut dan mencoba launcher eksplisit sebelum jatuh ke Play Store. Setelah install, izinkan juga notifikasi/VPN jika Android meminta, dan pastikan Tailscale serta DocOmni tidak dibatasi oleh battery optimizer Redmi.

Untuk menguji share: buka Galeri, pilih foto, ketuk **Share**, lalu pilih **DocOmni** untuk OCR cepat atau **DocOmni Deep** untuk foto yang sulit. Untuk berkas: buka file manager, pilih PDF/DOCX, ketuk **Share**, pilih **DocOmni**.

## Alamat yang ditanam

| Koneksi | URL |
|---|---|
| LAN | `http://192.168.0.103:3000` |
| Tailscale | `http://100.90.88.36:3000` |

Jika alamat berubah, edit konstanta `LAN_URL` / `TAILNET_URL` di `Probe.java`, lalu build ulang.

## Build ulang dan rilis

Cara termudah — satu perintah dari root project (membangun APK, menaikkan versi bila perlu, menyalin APK, menulis `release.json`):

```bash
npm run publish:apk -- --notes "Catatan perubahan singkat"
```

Toolchain yang dipakai (tersimpan lokal, tidak mengubah sistem):

- JDK 17: `C:\Users\rhaki\AppData\Local\DocOmniToolchain\jdk-17.0.21.1+2`
- Gradle 9.6.0: `C:\Users\rhaki\AppData\Local\DocOmniToolchain\gradle-9.6.0`
- Android SDK: `C:\Users\rhaki\AppData\Local\Android\Sdk` (platform 36, build-tools 36.0.0)

Perintah manual (tanpa publikasi):

```bash
export JAVA_HOME="C:/Users/rhaki/AppData/Local/DocOmniToolchain/jdk-17.0.21.1+2"
export ANDROID_HOME="C:/Users/rhaki/AppData/Local/Android/Sdk"
export ANDROID_SDK_ROOT="$ANDROID_HOME"
"/c/Users/rhaki/AppData/Local/DocOmniToolchain/gradle-9.6.0/bin/gradle" \
  -p "/c/Belajar di Coding Studio/QODER VIBE CODE PROGRAM/android-bridge" \
  assembleDebug --no-daemon
```

Setelah rilis baru dipublikasikan, HP yang membuka DocOmni atau menerima share akan melihat tawaran pembaruan pada pengecekan berikutnya. Server tidak perlu direstart.

## Catatan

- Karena server masih HTTP, manifest memakai `android:usesCleartextTraffic="true"`.
- Akses non-loopback memakai kunci APK + token sekali pakai + cookie sesi; IP/User-Agent tidak lagi menjadi dasar allowlist.
- Izin `REQUEST_INSTALL_PACKAGES` dipakai untuk memasang APK pembaruan yang diunduh dari server DocOmni; Android tetap menampilkan layar konfirmasi pemasangan.
- APK berstatus debug dan belum di-upload ke Play Store.
- Izin `ACCESS_NETWORK_STATE` dipakai untuk mendeteksi apakah VPN aktif sebelum mengirim perintah putus.
- Watchdog memakai JobScheduler; foreground service hanya hidup selama upload share berlangsung.
