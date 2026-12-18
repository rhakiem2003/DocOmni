# DocOmni Android Launcher — Opsi A: Rancangan lengkap

Status: **arsip**. User membatalkan pendekatan UI/UX. Implementasi aktif adalah APK jembatan tanpa layar utama di `android-bridge/` (lihat `android-bridge/README.md`).  
Tanggal: 2026-12-18  
Skill yang dipakai: `ui-ux-pro-max` (sumber: `nextlevelbuilder/ui-ux-pro-max-skill`, dibaca dari GitHub karena skill belum terpasang lokal)

---

## 0. Jawaban langsung

**Ya.** Tombol fallback **“Buka Tailscale”** mengarah langsung ke **aplikasi Tailscale Android resmi** (`com.tailscale.ipn`) melalui Android launch intent. Tombol itu **bukan** mengunduh APK, dan **bukan** membuka DocOmni. Fungsinya hanya mengaktifkan/memunculkan aplikasi Tailscale agar pengguna bisa menyambung.

Perilaku tombol:

| Kondisi | Label tombol | Tujuan |
|---|---|---|
| Tailscale terpasang | `Buka Tailscale` | `getLaunchIntentForPackage("com.tailscale.ipn")` |
| Tailscale tidak terpasang | `Pasang Tailscale` | `market://details?id=com.tailscale.ipn`, fallback ke Play Store web |
| Play Store tidak tersedia | `Buka situs Tailscale` | `https://pkgs.tailscale.com/stable/#android` |
| Broadcast non-resmi berhasil | tombol tidak muncul | LAN gagal → Tailscale langsung aktif → DocOmni dibuka |

Catatan penting: broadcast `CONNECT_VPN` / `TOGGLE_VPN` ke Tailscale **bersifat non-resmi dan best-effort**. Ia boleh dicoba, tetapi tidak boleh menjadi satu-satunya jalur. Jika state tidak berubah dalam ~3 detik, tombol “Buka Tailscale” tetap harus tersedia.

---

## 1. Keputusan desain inti

| Keputusan | Nilai |
|---|---|
| Produk | Utility tool personal, satu pengguna |
| Platform | Android native, Kotlin + Jetpack Compose |
| Stack | Jetpack Compose 1.11.4 (data skill), minSdk 26, targetSdk mengikuti Play Store terbaru |
| Bahasa UI | Bahasa Indonesia |
| Gaya visual | **Minimalism & Swiss Style** (hasil `--design-system` skill) |
| Navigasi | Satu layar utama + bottom sheet pengaturan + bottom sheet error |
| CTA utama | Tepat satu primary action per layar: **Buka DocOmni** |
| Status | Status machine eksplisit, bukan boolean flags |
| Izin VPN | Tetap sekali persetujuan pengguna; tidak bisa diotomatiskan melewati Android |
| Tailscale | Tidak selalu aktif; hanya disentuh saat LAN gagal |

---

## 2. Design system (dari ui-ux-pro-max)

### 2.1 Style

- **Minimalism & Swiss Style**
- Karakter: bersih, fungsional, grid-based, high contrast, sans-serif, spacious.
- Cocok untuk tool/professional utility.
- Light dan dark didukung keduanya.
- Hindari: emoji sebagai ikon, dekorasi berlebih, beberapa primary CTA dalam satu layar.

### 2.2 Token warna — light

| Peran | Hex | Nama token |
|---|---|---|
| Primary | `#1E293B` | `color.primary` |
| On primary | `#FFFFFF` | `color.onPrimary` |
| Secondary | `#334155` | `color.secondary` |
| Accent / CTA | `#2563EB` | `color.accent` |
| On accent | `#FFFFFF` | `color.onAccent` |
| Background | `#F8FAFC` | `color.background` |
| Foreground | `#0F172A` | `color.foreground` |
| Card | `#FFFFFF` | `color.card` |
| Muted surface | `#F1F2F3` | `color.muted` |
| Muted text | `#475569` | `color.mutedForeground` |
| Border | `#E4E5E7` | `color.border` |
| Destructive | `#DC2626` | `color.destructive` |
| Ring/focus | `#1E293B` | `color.ring` |

### 2.3 Token warna — dark (turunan, wajib diuji kontras)

| Peran | Hex usulan |
|---|---|
| Background | `#0F172A` |
| Card | `#1E293B` |
| Foreground | `#F8FAFC` |
| Muted surface | `#334155` |
| Muted text | `#CBD5E1` |
| Border | `#475569` |
| Accent | `#60A5FA` |
| On accent | `#0F172A` |

Target: teks normal **≥4.5:1**, ikon/state boundary **≥3:1**, di kedua tema.

### 2.4 Tipografi

- Heading: **Outfit** (500/600)
- Body: **Work Sans** (400/500)
- Fallback sistem: `Roboto` bila font Google tidak tersedia.
- Ukuran: heading 20sp, body 14–16sp, caption 12sp.
- Line-height 1.5.
- Mendukung Dynamic Type / `fontScale` pengguna tanpa truncate.

### 2.5 Spasi, radius, ikon

- Spacing rhythm: 4 / 8 / 16 / 24 / 32 dp.
- Radius: 8dp (chip), 12dp (card), 16dp (bottom sheet).
- Touch target minimum: **48×48dp** (Android Material), jarak antar target ≥8dp.
- Ikon: vector family tunggal (Material Symbols atau Phosphor-style), 24dp, stroke 1.5–2px.
- Dilarang emoji sebagai ikon struktural.
- Press feedback: ripple/opacity dalam 80–150ms, tidak menggeser layout.
- Motion: `animate*AsState` / `AnimatedVisibility`, hormati `prefers-reduced-motion`.

---

## 3. Struktur tampilan

### 3.1 Layar utama — `HomeScreen`

```text
┌──────────────────────────────────────┐
│ [logo] DocOmni            [setelan]  │  ← top bar, safe area
├──────────────────────────────────────┤
│  ● STATUS CARD                       │
│  Ikon status + headline besar        │
│  Subline penjelas (1–2 baris)        │
│  Baris alamat aktif (LAN/tailnet)    │
│  Progress linear saat checking       │
│                                      │
│  [ Buka DocOmni ]        ← primary   │
│  [ Buka Tailscale ]      ← secondary │
│  only when needed                    │
├──────────────────────────────────────┤
│  LAN      192.168.0.109     ●        │
│  Tailscale 100.x.x.x        ○        │
├──────────────────────────────────────┤
│  Status notification / terakhir cek  │
└──────────────────────────────────────┘
```

Elemen:

1. **Top app bar**
   - Logo DocOmni berbentuk vector (bukan emoji).
   - Judul `DocOmni`.
   - Ikon setelan dengan `contentDescription = "Pengaturan"`.

2. **Status card** (satu card, informasi paling penting)
   - Ikon status: wifi untuk LAN, shield untuk Tailscale, warning untuk error.
   - Headline: `Tersambung lewat LAN`, `Tersambung lewat Tailscale`, `Mengecek jaringan…`, `Membutuhkan Tailscale`.
   - Subline: kalimat pendek, hanya 1–2 baris.
   - Alamat aktif ditampilkan penuh, bisa wrap (tidak truncate).
   - Progress linear indeterminat hanya saat `Checking*`.

3. **Primary button — Buka DocOmni**
   - Aktif hanya di state `Ready`.
   - Disabled + spinner saat checking.
   - Label berubah jadi `Menunggu koneksi…` saat `WaitingTailscale`.
   - Satu-satunya primary CTA di layar.

4. **Secondary button — Buka Tailscale / Pasang Tailscale**
   - Muncul hanya di state `Error(TailscaleNotActive)` atau `WaitingTailscale` setelah 3 detik.
   - Bukan CTA utama; visual lebih subordinate (outline, bukan filled).

5. **Network summary rows**
   - Dua baris ringkas: LAN dan Tailscale.
   - Indikator dot punya label teks, tidak hanya warna (`Tersedia` / `Tidak tersedia`).

6. **Status text dengan live region**
   - `semantics { liveRegion = LiveRegionMode.Polite }`
   - Perubahan status dibacakan pembaca layar tanpa memindahkan fokus.

### 3.2 Bottom sheet — `SettingsSheet`

- Judul: `Pengaturan koneksi`
- Field teks:
  - `Alamat LAN` — default `http://192.168.0.109:3000`
  - `Alamat Tailscale` — default `http://100.x.x.x:3000` atau MagicDNS `http://<pc>.<tailnet>.ts.net:3000`
- Timeout probe: chip `Cepat (800ms)` / `Normal (1500ms)` / `Sabar (3000ms)`
- Toggle:
  - `Tampilkan notifikasi status` — default on
  - `Coba aktifkan Tailscale otomatis (best-effort)` — default on
  - `Putus Tailscale setelah selesai` — default **off**, dengan penjelasan risiko one-click berikutnya
- Tombol: `Tes koneksi` (secondary), `Simpan` (primary di sheet ini)
- Back / swipe down menutup sheet, tidak keluar aplikasi.

### 3.3 Bottom sheet — `ErrorSheet`

- Muncul saat state `Error`.
- Struktu:
  - Judul error singkat
  - Penjelasan 1–2 kalimat
  - Dua aksi maksimal: `Coba lagi` (primary) + `Buka Tailscale` / `Pasang Tailscale` (secondary)
- Error tidak hanya berupa warna; selalu ada ikon + teks.
- Error muncul dekat kartu status, bukan hanya di snackbar.

### 3.4 Notifikasi status

- Channel: `docomni_status`, importance `IMPORTANT_LOW` / `DEFAULT`.
- Judul mengikuti state: `Mengecek jaringan`, `Mengaktifkan Tailscale`, `Terhubung via Tailscale`.
- Action: `Buka lagi` → deep link ke aplikasi; `Setelan` → buka settings sheet.
- Notifikasi aplikasi dihentikan setelah DocOmni terbuka; notifikasi VPN sistem Tailscale tetap menjadi tanggung jawab Tailscale.

---

## 4. Alur navigasi tombol

### 4.1 State machine

Gunakan sealed interface, bukan boolean flags (sesuai guideline Compose dari skill).

```kotlin
sealed interface DocOmniUiState {
    data object Idle : DocOmniUiState
    data object CheckingLan : DocOmniUiState
    data object CheckingTailscale : DocOmniUiState
    data object RequestingTailscale : DocOmniUiState
    data object WaitingTailscale : DocOmniUiState
    data class Ready(val url: String, val mode: Mode) : DocOmniUiState
    data class Error(val reason: Reason, val canOpenTailscale: Boolean) : DocOmniUiState

    enum class Mode { LAN, TAILNET }
    enum class Reason {
        LAN_TIDAK_TERSEDIA,
        TAILSCALE_TIDAK_AKTIF,
        TAILSCALE_BELUM_LOGIN,
        SERVER_TIDAK_MERESPONS,
        IZIN_VPN_DITOLAK,
        JARINGAN_TIDAK_ADA
    }
}
```

### 4.2 Transisi

| Dari | Aksi/cond | Ke |
|---|---|---|
| `Idle` | tombol aplikasi dibuka | `CheckingLan` |
| `CheckingLan` | `/api/health` LAN sukses | `Ready(urlLan, LAN)` |
| `CheckingLan` | gagal | `CheckingTailscale` |
| `CheckingTailscale` | health Tailscale sukses | `Ready(urlTailnet, TAILNET)` |
| `CheckingTailscale` | Tailscale tidak terhubung | `RequestingTailscale` |
| `RequestingTailscale` | broadcast diterima / launch intent | `WaitingTailscale` |
| `WaitingTailscale` | health sukses ≤20 detik | `Ready(urlTailnet, TAILNET)` |
| `WaitingTailscale` | timeout | `Error(TAILSCALE_TIDAK_AKTIF, true)` |
| `Ready` | klik **Buka DocOmni** | buka Custom Tab / WebView, notification stop |
| `Error` | klik **Coba lagi** | `CheckingLan` |
| `Error` | klik **Buka Tailscale** | launch intent Tailscale, tetap di state + update UI ke `WaitingTailscale` |
| `SettingsSheet` | simpan | kembali ke state sebelumnya, reset ke `CheckingLan` |

### 4.3 Perilaku tombol

| Tombol | State | Perilaku |
|---|---|---|
| `Buka DocOmni` | `Ready` | enabled, buka URL aktif |
| `Buka DocOmni` | `Checking*` | disabled, spinner, label `Menunggu koneksi…` |
| `Buka DocOmni` | `Error` | disabled, digantikan `Coba lagi` di error sheet |
| `Buka Tailscale` | `Error` / `WaitingTailscale` | launch intent resmi; fallback Play Store |
| `Pasang Tailscale` | paket tidak ada | market URI → web fallback |
| `Coba lagi` | `Error` | ulangi dari `CheckingLan` |
| Ikon setelan | semua state | buka SettingsSheet |
| Back | `SettingsSheet` / `ErrorSheet` | tutup sheet |
| Back | `HomeScreen` | keluar aplikasi |

### 4.4 Back behavior

- Tidak boleh ada dead-end: setiap sheet punya tombol tutup + gesture back.
- Dari `Ready`, tombol back sistem menutup aplikasi, bukan membuka browser baru.

---

## 5. Detail implementasi

### 5.1 Modul

| File | Tanggung jawab |
|---|---|
| `MainActivity.kt` | Compose host, state collection, efek samping navigasi |
| `HomeScreen.kt` | Status card + button matrix |
| `SettingsSheet.kt` | ModalBottomSheet pengaturan |
| `ErrorSheet.kt` | ModalBottomSheet error + recovery |
| `DocOmniViewModel.kt` | State machine, `mutableStateOf`/`StateFlow`, probe orchestration |
| `NetworkProbe.kt` | OkHttp GET `/api/health`, timeout, validasi `ok == true` |
| `TailscaleController.kt` | Cek paket, launch intent, broadcast best-effort, deteksi state |
| `DocOmniOpener.kt` | Custom Tab (default) atau WebView opsional |
| `StatusNotifier.kt` | Notification channel + foreground service |
| `SettingsStore.kt` | Jetpack DataStore Preferences |
| `NetworkSecurityConfig.xml` | Cleartext policy |

### 5.2 Network probe

```kotlin
suspend fun probe(url: String, timeoutMs: Long): ProbeResult {
    val client = OkHttpClient.Builder()
        .callTimeout(timeoutMs, TimeUnit.MILLISECONDS)
        .connectTimeout(timeoutMs, TimeUnit.MILLISECONDS)
        .build()
    val request = Request.Builder().url("$url/api/health").build()
    return try {
        client.newCall(request).execute().use { response ->
            val body = response.body?.string().orEmpty()
            if (response.isSuccessful && body.contains("\"ok\"\\s*:\\s*true".toRegex())) {
                ProbeResult.Ok
            } else {
                ProbeResult.BadResponse(response.code)
            }
        }
    } catch (e: Exception) {
        ProbeResult.Failed(e)
    }
}
```

- LAN: 800ms default.
- Tailscale: 1500ms default.
- Maksimal retry tailnet: 3 kali dalam 20 detik.
- Hindari polling di background; hanya saat tombol ditekan.

### 5.3 Tailscale controller

```kotlin
private const val TAILSCALE_PACKAGE = "com.tailscale.ipn"

fun isTailscaleInstalled(context: Context): Boolean =
    runCatching { context.packageManager.getPackageInfo(TAILSCALE_PACKAGE, 0) }.isSuccess

fun openTailscale(context: Context) {
    val launch = context.packageManager.getLaunchIntentForPackage(TAILSCALE_PACKAGE)
    if (launch != null) {
        launch.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
        context.startActivity(launch)
        return
    }
    val market = Intent(Intent.ACTION_VIEW, Uri.parse("market://details?id=$TAILSCALE_PACKAGE"))
    try {
        context.startActivity(market)
    } catch (_: ActivityNotFoundException) {
        context.startActivity(
            Intent(Intent.ACTION_VIEW, Uri.parse("https://play.google.com/store/apps/details?id=$TAILSCALE_PACKAGE"))
        )
    }
}

fun tryBestEffortConnect(context: Context) {
    runCatching {
        context.sendBroadcast(Intent("com.tailscale.ipn.CONNECT_VPN").setPackage(TAILSCALE_PACKAGE))
    }
}
```

`tryBestEffortConnect` harus:

- bisa dimatikan dari setelan;
- tidak dianggap berhasil hanya karena broadcast terkirim;
- selalu diverifikasi lewat `probe(tailnetUrl)`;
- memiliki fallback tombol “Buka Tailscale”.

### 5.4 Membuka DocOmni

Default: **Custom Tabs** (`androidx.browser:browser`), bukan WebView penuh.

```kotlin
fun openDocOmni(context: Context, url: String) {
    CustomTabsIntent.Builder()
        .setShowTitle(true)
        .build()
        .launchUrl(context, Uri.parse(url))
}
```

Alasan: ringan, cookie/browser state tersedia, tidak perlu mengelola WebView cleartext. Jika kemudian diputuskan WebView internal, gunakan `network_security_config.xml` yang membatasi cleartext hanya pada host yang dikonfigurasi.

### 5.5 Manifest & permission

```xml
<uses-permission android:name="android.permission.INTERNET" />
<uses-permission android:name="android.permission.ACCESS_NETWORK_STATE" />
<uses-permission android:name="android.permission.POST_NOTIFICATIONS" />
<uses-permission android:name="android.permission.FOREGROUND_SERVICE" />
<uses-permission android:name="android.permission.FOREGROUND_SERVICE_SPECIAL_USE" />

<queries>
    <package android:name="com.tailscale.ipn" />
</queries>

<application
    android:usesCleartextTraffic="true"
    android:networkSecurityConfig="@xml/network_security_config">
    <service
        android:name=".StatusNotifier"
        android:exported="false"
        android:foregroundServiceType="specialUse" />
</application>
```

Catatan keamanan:

- `usesCleartextTraffic=true` hanya sementara karena server DocOmni masih HTTP.
- Lebih baik migrasi ke MagicDNS `*.ts.net` agar aturan cleartext bisa discoped per domain di `network_security_config.xml`.
- Jangan meminta `QUERY_ALL_PACKAGES`; cukup `<queries>` untuk `com.tailscale.ipn`.

### 5.6 Error copy

| Reason | Judul | Penjelasan | Aksi |
|---|---|---|---|
| `LAN_TIDAK_TERSEDIA` | `LAN tidak ditemukan` | PC mungkin tidak ada di Wi-Fi yang sama. | `Coba lagi`, `Buka Tailscale` |
| `TAILSCALE_TIDAK_AKTIF` | `Tailscale belum aktif` | Aplikasi Tailscale perlu disambungkan sekali. | `Buka Tailscale`, `Coba lagi` |
| `TAILSCALE_BELUM_LOGIN` | `Tailscale belum masuk` | Masuk ke akun Tailscale Anda dulu. | `Buka Tailscale` |
| `SERVER_TIDAK_MERESPONS` | `DocOmni tidak merespons` | PC menyala, tetapi server belum siap. | `Coba lagi` |
| `IZIN_VPN_DITOLAK` | `Izin VPN diperlukan` | Android meminta konfirmasi sekali. | `Buka setelan VPN` |
| `JARINGAN_TIDAK_ADA` | `Tidak ada jaringan` | Wi-Fi/data sedang mati. | `Coba lagi` |

Semua error memiliki ikon + teks + jalur pemulihan. Tidak ada silent failure.

### 5.7 Branding

- Gunakan aset logo DocOmni yang sudah ada di repo; jangan menggambar ulang secara bebas.
- Ikon Tailscale memakai aset resmi Tailscale dengan clear space yang benar.
- Tidak ada emoji sebagai ikon.

---

## 6. Penerapan aturan ui-ux-pro-max

Searches yang dijalankan:

1. `"document utility launcher minimal material" --design-system -p "DocOmni Launcher"` → Minimalism & Swiss Style, palet document grey + scan blue.
2. `"connection status error feedback" --domain ux` → submit feedback, error recovery, error near problem.
3. `"icon button accessible label" --domain icons` → icon context accessibility.
4. `"jetpack-compose loading button state" --stack jetpack-compose` → sealed UI state, `mutableStateOf`, `animate*AsState`.

Checklist yang dipakai:

- [x] Satu primary CTA per layar.
- [x] Touch target ≥48dp, jarak ≥8dp.
- [x] Kontras teks ≥4.5:1 di light & dark.
- [x] Loading button disabled + progress.
- [x] Error dekat masalah + tombol pemulihan.
- [x] Ikon vector, bukan emoji.
- [x] Live region untuk perubahan status.
- [x] Safe area via `WindowInsets.safeDrawing`.
- [x] Reduced motion & Dynamic Type didukung.
- [x] Back behavior jelas; tidak ada gesture-only action.

Belum diverifikasi sampai implementasi: kontras aktual di device, perilaku landscape, Dynamic Type ekstrem, dan dark mode di Redmi Note 10 Pro.

---

## 7. Batasan yang tetap berlaku

- Tidak bisa menghilangkan persetujuan VPN Android sepenuhnya.
- Broadcast Tailscale non-resmi bisa diabaikan versi berikutnya.
- APK tidak menginstal Tailscale secara silent.
- Tailscale tetap menyala setelah tersambung sampai dimatikan pengguna atau di-auto-disconnect (opsional, default off).
- Tidak mengubah server DocOmni, allowlist, tray Windows, atau scheduled task.

---

## 8. Rencana pengujian

| Pengujian | Skenario | Ekspektasi |
|---|---|---|
| Unit | state machine transisi | semua transisi sesuai tabel |
| Unit | probe LAN sukses / gagal | `Ready(LAN)` / lanjut ke tailnet |
| UI Compose | lebar 360dp | tidak ada horizontal scroll |
| UI Compose | font scale 1.3 | teks wrap, tidak truncate |
| UI Compose | dark mode | kontras memenuhi 4.5:1 |
| Manual | Redmi, Wi-Fi rumah | langsung LAN, Tailscale mati |
| Manual | Redmi, data seluler | Tailscale aktif, DocOmni terbuka |
| Manual | PC dimatikan | error + `Coba lagi` |
| Manual | Tailscale belum login | `Buka Tailscale` → login |
| Manual | reduced motion on | tanpa animasi mengganggu |

---

## 9. Ringkasan

Opsi A tetap menjadi jalur paling realistis: ringan, cepat dibangun, tidak mengubah backend, dan jujur terhadap batasan Android. Tombol “Buka Tailscale” secara eksplisit mengarah ke aplikasi Tailscale resmi, dengan fallback pemasangan bila belum ada. Satu klik benar-benar tercapai setelah pengguna melakukan setup sekali: memasang Tailscale, login, dan menyetujui VPN.
