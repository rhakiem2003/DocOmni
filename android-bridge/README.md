# DocOmni Bridge (APK)

APK jembatan satu klik untuk membuka DocOmni dari HP.

## Perilaku

APK adalah kunci akses. Perangkat yang tidak memiliki APK tidak bisa membuka DocOmni, berapa pun alamat IP atau User-Agent-nya.

1. Saat ikon `DocOmni` diketuk, aplikasi meminta token ke:
   `http://192.168.0.103:3000/api/bridge/token` dengan header `X-DocOmni-Key: <kunci bawaan APK>`.
2. Jika kunci valid, server memberi token sekali pakai yang terikat IP dan kedaluwarsa dalam 60 detik.
3. APK membuka browser ke `http://192.168.0.103:3000/api/bridge/consume?token=...`. Server memvalidasi token, menetapkan cookie sesi `docomni_grant` (HttpOnly, terikat IP, 12 jam), lalu mengalihkan ke halaman DocOmni.
4. Jika permintaan LAN gagal, APK mengulang hal yang sama lewat Tailscale (`http://100.90.88.36:3000`). Jika keduanya gagal, muncul popup **"Aktifkan Tailscale"**; tombol itu membuka aplikasi Tailscale resmi (`com.tailscale.ipn`) atau Play Store bila belum terpasang.
5. Setelah Tailscale tersambung dan pengguna kembali, APK mengulang pengecekan Tailscale.

`/api/health` tetap terbuka hanya untuk diagnosa. Semua halaman dan API lain menolak request non-loopback tanpa cookie sesi. Kunci APK dan `DOCOMNI_BRIDGE_KEY` di server harus sama; rotasi kunci berarti build ulang APK dan restart server.

Tidak ada layar utama atau UI khusus. Tidak ada background service berjalan terus.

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

- APK siap pasang: `DocOmniBridge.apk` (debug-signed, ±862 KB)
- Hasil build mentah: `app/build/outputs/apk/debug/app-debug.apk`
- Source utama: `app/src/main/java/com/docomni/bridge/BridgeActivity.java`
- Probe health: `app/src/main/java/com/docomni/bridge/Probe.java`
- Watchdog penghentian: `app/src/main/java/com/docomni/bridge/DocOmniMonitorJobService.java`

## Pasang di HP

Copy `DocOmniBridge.apk` ke Redmi Note 10 Pro, lalu buka file tersebut dan izinkan install dari sumber tidak dikenal.

## Alamat yang ditanam

| Koneksi | URL |
|---|---|
| LAN | `http://192.168.0.103:3000` |
| Tailscale | `http://100.90.88.36:3000` |

Jika alamat berubah, edit konstanta `LAN_URL` / `TAILNET_URL` di `BridgeActivity.java`, lalu build ulang.

## Build ulang

Toolchain yang dipakai (tersimpan lokal, tidak mengubah sistem):

- JDK 17: `C:\Users\rhaki\AppData\Local\DocOmniToolchain\jdk-17.0.21.1+2`
- Gradle 9.6.0: `C:\Users\rhaki\AppData\Local\DocOmniToolchain\gradle-9.6.0`
- Android SDK: `C:\Users\rhaki\AppData\Local\Android\Sdk` (platform 36, build-tools 36.0.0)

Perintah:

```bash
export JAVA_HOME="C:/Users/rhaki/AppData/Local/DocOmniToolchain/jdk-17.0.21.1+2"
export ANDROID_HOME="C:/Users/rhaki/AppData/Local/Android/Sdk"
export ANDROID_SDK_ROOT="$ANDROID_HOME"
"/c/Users/rhaki/AppData/Local/DocOmniToolchain/gradle-9.6.0/bin/gradle" \
  -p "/c/Belajar di Coding Studio/QODER VIBE CODE PROGRAM/android-bridge" \
  assembleDebug --no-daemon
```

## Catatan

- Karena server masih HTTP, manifest memakai `android:usesCleartextTraffic="true"`.
- Server DocOmni mengizinkan IP HP `192.168.0.109` **dan** `192.168.0.110` (IP terbaru setelah DHCP berubah) serta seluruh tailnet `100.64.0.0/10`. Jika IP HP berubah lagi, tambahkan ke `DOCOMNI_ALLOWED_IPS` di `scripts\docomni-tray.ps1` lalu restart tray.
- APK berstatus debug dan belum di-upload ke Play Store.
- Izin `ACCESS_NETWORK_STATE` dipakai hanya untuk mendeteksi apakah VPN aktif sebelum mengirim perintah putus.
- Watchdog memakai JobScheduler, sehingga tidak memerlukan foreground service atau notifikasi.
