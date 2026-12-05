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

Instalasi membuat kunci acak lokal, memasang Scheduled Task untuk menjalankan node setelah pengguna Windows login, dan mencoba membuat aturan firewall hanya untuk profil Private dan LocalSubnet pada TCP 3000. Service berjalan tanpa jendela terminal dan tidak perlu menjalankan `npm start` secara manual.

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

Buka alamat IPv4 yang ditampilkan dari perangkat lain yang berada pada Wi-Fi/LAN yang sama. Saat pertama kali memproses, browser meminta kunci akses LAN. Kunci berada di file `.docomni-lan-token` pada komputer pemroses. Bagikan hanya kepada pengguna/perangkat yang dipercaya. Browser menyimpan kunci dalam session storage untuk sesi tab tersebut.

## Operasi dan batasan
- Node otomatis mulai setelah login Windows; tidak berjalan sebelum pengguna login.
- Perangkat klien tidak menjalankan OCR; semua pekerjaan diproses oleh node utama.
- Hasil dikirim kembali ke browser pengirim. File upload saat ini tetap berada di memori proses sesuai implementasi backend.
- Ini adalah satu processing node, belum failover otomatis atau antrean persisten. Jika komputer utama mati, pekerjaan baru tidak dapat diproses.
- Akses dari internet/WAN tidak didukung. Jangan port-forward TCP 3000 ke internet.
- Browser dan service harus berada pada jaringan lokal yang sama.
- API dari perangkat non-loopback memerlukan bearer key acak; endpoint health dan halaman UI tidak memerlukan key.
- UI saat ini memakai aset Tailwind/Lucide dari CDN, sehingga tampilan lengkap memerlukan akses internet saat halaman pertama dimuat. Pemrosesan dokumen tetap lokal.

## Menghentikan / menghapus autostart
```powershell
.\scripts\uninstall-lan-node.ps1
```

Perintah ini menghentikan proses node, menghapus Scheduled Task dan aturan firewall DocOmni, tetapi tidak menghapus source project atau kunci lokal.
