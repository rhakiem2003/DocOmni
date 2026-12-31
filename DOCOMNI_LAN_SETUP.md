# DocOmni LAN Processing Node (Windows)

## Tujuan
Satu komputer Windows yang paling kuat dan paling sering aktif menjadi pemroses utama. Perangkat lain pada jaringan lokal membuka antarmuka DocOmni melalui browser; upload, OCR, ekstraksi, dan konversi dijalankan oleh node pemroses tersebut. Dokumen tidak dikirim ke layanan cloud.

## Persyaratan
- AA saat ini digunakan sebagai node pemroses awal: HP Laptop 14s-fq0xxx, AMD Athlon Gold 3150U (2 core/4 thread), RAM sekitar 6 GB. Gunakan satu pekerjaan OCR/konversi pada satu waktu; hindari batch besar dan pantau penggunaan RAM. Jika node mulai kehabisan memori atau lambat, hentikan pekerjaan berat dan pindahkan node ke perangkat yang lebih kuat saat tersedia.
- Windows 10/11 dan Node.js LTS
- Dependensi proyek terpasang (`npm ci`)
- Komputer pemroses dan perangkat klien berada pada jaringan privat yang sama

## Instalasi pada komputer pemroses
Dari folder proyek, buka PowerShell lalu jalankan:

```powershell
npm ci
powershell -ExecutionPolicy Bypass -File .\scripts\install-lan-node.ps1
```

Instalasi memasang Scheduled Task `DocOmni-Tray-AtStartup` yang menunggu 5 menit setelah pengguna Windows login lalu menjalankan aplikasi system tray DocOmni. Task diizinkan berjalan juga saat laptop memakai baterai (`AllowStartIfOnBatteries` / `DontStopIfGoingOnBatteries`) — jika tidak, Task Scheduler akan melewati trigger login pada kondisi discharging. Installer juga mencoba membuat aturan firewall hanya untuk profil Private dan LocalSubnet pada TCP 3000. Aplikasi berjalan tanpa jendela terminal dan tidak perlu menjalankan `npm start` secara manual. Akses LAN/Tailscale diberikan lewat kunci yang ada di APK bridge (lihat bawah), bukan daftar IP.

### System tray dan launcher satu klik
- Ikon DocOmni (huruf D ungu) tetap berada di system tray selama aplikasi berjalan. Klik ganda untuk membuka `http://127.0.0.1:3000`, klik kanan untuk menu **Buka DocOmni**, **Status server**, dan **Keluar** (Keluar menghentikan server yang dimulai tray). Jika ikon tidak terlihat, lihat panah `^` pada area tray.
- Aktivasi manual cukup **double-click `Jalankan DocOmni.vbs`** di folder proyek — tidak perlu membuka CMD, berpindah direktori, atau mengetik perintah. Kalau tray sudah berjalan, launcher hanya membuka browser; kalau belum, launcher memulai server dan tray.
- Agar DocOmni bisa dicari lewat Windows + S, jalankan sekali `powershell -ExecutionPolicy Bypass -File .\scripts\install-win-app.ps1`. Skrip membuat shortcut `DocOmni.lnk` di Start Menu dengan ikon sendiri yang menuju launcher di atas; nama "DocOmni" langsung muncul di hasil pencarian Start.
- Task lama `DocOmni-LAN-Processing-Node` dinonaktifkan: proses server kini dikelola oleh tray, bukan scheduled task langsung.
- Delay 5 menit dihitung dari **login Windows**, bukan dari tombol power. Jika ingin langsung aktif tanpa menunggu, double-click launcher; untuk menguji delay tanpa menunggu, jalankan `docomni-start-delayed.ps1 -DelaySeconds 0`.

### Profil jaringan dan firewall
Node tidak mengubah profil jaringan Windows secara otomatis. Gunakan profil Private hanya pada Wi-Fi/LAN rumah atau kantor yang dipercaya. Jika jaringan saat ini Public, akses perangkat lain sengaja tidak dibuka. Untuk jaringan tepercaya, ubah profil melalui PowerShell Administrator:

```powershell
Get-NetConnectionProfile
Set-NetConnectionProfile -InterfaceAlias "Wi-Fi" -NetworkCategory Private
New-NetFirewallRule -DisplayName 'DocOmni LAN Processing' -Direction Inbound -Action Allow -Protocol TCP -LocalPort 3000 -Profile Private -RemoteAddress LocalSubnet
```

Ganti `Wi-Fi` dengan nama interface yang ditampilkan di komputer tersebut. Jangan mengubah jaringan publik menjadi Private.

## Mengakses dari perangkat lain
Pada komputer pemroses jalankan:

```powershell
.\scripts\lan-node-status.ps1
```

Buka alamat IPv4 yang ditampilkan dari perangkat yang diizinkan pada Wi-Fi/LAN yang sama, misalnya `http://192.168.0.103:3000`. Tidak perlu memasukkan kunci atau kode pairing — permintaan API langsung diproses.

### Daftar perangkat yang diizinkan
Akses tidak lagi berdasarkan User-Agent atau alamat IP. Perangkat harus memiliki APK jembatan yang berisi `DOCOMNI_BRIDGE_KEY`. APK menukar kunci itu dengan token sekali pakai, lalu browser menerima cookie sesi bertanda tangan. Perangkat tanpa APK mendapat 403 meskipun alamat IP-nya dikenal.

Kunci diatur di `scripts\docomni-tray.ps1` dan `scripts\run-lan-node.ps1` melalui `DOCOMNI_BRIDGE_KEY`, dan harus sama dengan kunci di `android-bridge\app\src\main\java\com\docomni\bridge\Probe.java`. Setelah mengubah kunci, build ulang APK dan restart tray:

```powershell
Stop-ScheduledTask -TaskName 'DocOmni-Tray-Activator'
Start-ScheduledTask -TaskName 'DocOmni-Tray-Activator'
```

Untuk mencatat perangkat baru, cukup berikan APK yang sudah dibangun dengan kunci yang sama; tidak perlu mendaftarkan IP. Untuk mencabut akses, ubah kunci di server dan build ulang APK. Jika ingin restart tray:

```powershell
Stop-ScheduledTask -TaskName 'DocOmni-Tray-Activator'
Start-ScheduledTask -TaskName 'DocOmni-Tray-Activator'
```

Perangkat yang tidak cocok keduanya mendapat 403 baik untuk halaman maupun API. Log `%LOCALAPPDATA%\DocOmni\logs\tray-node-out.log` mencatat alamat IP dan User-Agent perangkat yang ditolak — periksa ini kalau HP masih tidak masuk. IP HP bisa berubah setelah DHCP lease diperbarui; cek dengan `arp -a` atau `ipconfig /all` di router.

### Pembaruan otomatis APK

APK v1.3 ke atas mengecek rilis baru di server DocOmni lewat `GET /api/app/version` (memakai header `X-DocOmni-Key`), mengunduh `GET /api/app/download`, memverifikasi SHA-256, lalu meminta konfirmasi pemasangan Android. Rilis baru diterbitkan dari root project:

```powershell
npm run publish:apk -- --notes "Ringkasan perubahan"
```

Perintah itu membangun APK, menaikkan versi, menyalin `android-bridge\DocOmniBridge.apk`, dan menulis `android-bridge\release.json`. Server membaca berkas itu per permintaan sehingga tidak perlu direstart. HP menawarkan pembaruan saat ikon DocOmni dibuka, setelah share selesai, atau lewat notifikasi dari watchdog. Versi 1.3 perlu dipasang manual sekali karena versi sebelumnya belum memiliki kode auto-update; setelah itu tidak perlu mengirim APK lagi.

### Akses lewat Tailscale
DocOmni menerima klien Tailscale yang membawa kunci APK yang valid, jadi HP yang login di tailnet yang sama bisa mengakses tanpa tergantung Wi-Fi yang sama. Alamat Tailscale tidak lagi menjadi dasar izin; yang memeriksa hak akses adalah kunci di APK dan cookie sesi yang dihasilkan server.

1. Pastikan Tailscale di komputer pemroses **login dan online** (`tailscale status` harus menampilkan alamat `100.x.x.x`).
2.Pasang Tailscale di HP dan login dengan akun yang sama.
3. Dari HP buka `http://<alamat-Tailscale-komputer-pemroses>:3000`, misalnya `http://100.90.88.36:3000` (cek alamat terbaru dengan `tailscale ip -4`).
4. Tambahkan aturan firewall berikut sekali melalui **PowerShell Administrator** agar TCP 3000 dari tailnet tidak diblokir:

```powershell
New-NetFirewallRule -DisplayName 'DocOmni Tailscale' -Direction Inbound -Action Allow -Protocol TCP -LocalPort 3000 -Profile Private -RemoteAddress '100.64.0.0/10'
```

Aturan `DocOmni LAN Processing` yang lama hanya mencakup `LocalSubnet`, jadi tidak otomatis mengizinkan alamat `100.x.x.x`.

### Verifikasi otomatis
Tailscale **tidak** dijalankan oleh tray DocOmni; ia adalah layanan Windows tersendiri (`Tailscale`, StartType `Automatic`) yang hidup sejak boot Windows. DocOmni hanya mengizinkan alamat tailnet dan mencatat klien yang masuk.

```powershell
Get-Service Tailscale
tailscale status
tailscale ip -4
```

Status yang benar: service `Running` / `Automatic`, `tailscale status` menampilkan komputer pemroses dan HP dalam akun yang sama, dan `tailscale ip -4` mengembalikan alamat `100.x.x.x`. Setelah APK membuka DocOmni lewat Tailscale, log `%LOCALAPPDATA%\DocOmni\logs\tray-node-out.log` akan berisi baris `Klien Tailscale bersertifikat APK diterima: <IP-HP>`. Jika baris itu tidak muncul, periksa apakah kunci di APK sama dengan `DOCOMNI_BRIDGE_KEY` di server.

## Operasi dan batasan
- Node otomatis mulai 5 menit setelah login Windows melalui tray; tidak berjalan sebelum pengguna login. Untuk menjalankannya lebih cepat, double-click `Jalankan DocOmni.vbs`.
- Perangkat klien tidak menjalankan OCR; semua pekerjaan diproses oleh node utama.
- Hasil dikirim kembali ke browser pengirim. File upload saat ini tetap berada di memori proses sesuai implementasi backend.
- Ini adalah satu processing node, belum failover otomatis atau antrean persisten. Jika komputer utama mati, pekerjaan baru tidak dapat diproses.
- Akses dari internet/WAN tidak didukung. Jangan port-forward TCP 3000 ke internet.
- Browser dan service harus berada pada jaringan lokal yang sama.
- Perangkat non-loopback hanya diterima jika memiliki cookie sesi yang dikeluarkan setelah kunci APK divalidasi; selain itu ditolak 403. Endpoint `/api/health` sengaja terbuka untuk diagnosa.
- UI saat ini memakai aset Tailwind/Lucide dari CDN, sehingga tampilan lengkap memerlukan akses internet saat halaman pertama dimuat. Pemrosesan dokumen tetap lokal.

## Menghentikan / menghapus autostart
```powershell
.\scripts\uninstall-lan-node.ps1
```

Perintah ini menghentikan proses node, menghapus Scheduled Task dan aturan firewall DocOmni, tetapi tidak menghapus source project atau pengaturan perangkat.
