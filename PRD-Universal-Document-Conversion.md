# PRD: Universal Document Intelligence & Conversion WebApp (DocOmni)

**Versi**：v1.0  
**Penulis**：[Product Manager]  
**Tanggal**：2026-11-28  
**Status**：Draft  

---

## 1. Background & Target

### 1.1 Latar Belakang
Dalam era digital, pekerja profesional, staf administrasi, peneliti, dan mahasiswa sering berurusan dengan berbagai format dokumen yang tidak serasi (PDF terkunci/scan, gambar berformat PNG/JPG berisi tabel, dokumen Word yang harus diubah ke Excel, presentasi PPT yang harus diekstrak ke Word, dll.). Tantangan utama saat ini:
1. **Isolasi Format Dokumen**: Sulit mengekstrak teks dan tabel dari PDF hasil scan atau gambar tanpa merusak format.
2. **Keterbatasan Alat Konversi**: Pengguna harus menggunakan banyak tools berbeda untuk skenario konversi yang berbeda (misal: satu tool untuk PDF ke Word, tool lain untuk Word ke Excel, tool lain untuk OCR gambar).
3. **Kehilangan Struktur**: Proses konversi konvensional seringkali merusak layout tabel, hierarki heading, dan merusak formula/tata letak.
4. **Efisiensi Rendah**: Kebutuhan pemrosesan batch (banyak file sekaligus) sering dibatasi oleh batasan ukuran atau tidak didukung oleh platform gratis.

**Solusi**: Membangun WebApp terpadu (*Universal Document Intelligence & Conversion*) yang mampu melakukan ekstraksi teks/tabel cerdas (OCR + AI table parser) dari PDF & gambar, serta konversi timbal balik antar seluruh format dokumen utama (PDF, Word, Excel, PPT, Gambar, Markdown, TXT) dengan tetap mempertahankan struktur asli.

### 1.2 Target Pengguna
| Peran Pengguna | Deskripsi Karakteristik | Kebutuhan Utama | Skenario Penggunaan |
|---------------|-------------------------|-----------------|---------------------|
| **Staf Keuangan & Administrasi** | Pekerja kantoran yang sering mengolah laporan keuangan & invoice | Ekstraksi tabel dari PDF/Scan ke Excel, konversi PDF ke Excel | Memproses ratusan invoice/laporan bulanan dari PDF ke spreadsheet |
| **Peneliti & Akademisi** | Mahasiswa, dosen, atau peneliti yang membaca jurnal & dokumen cetak | OCR akurat dari PDF/Gambar ke Word/Markdown | Mengekstrak teks dari jurnal lama atau scan buku referensi |
| **Pekerja Profesional (General)** | Manajer, konsultan, pembuat konten | Konversi cepat antar format (PDF ↔ Word ↔ PPT) | Mengubah laporan PDF klien menjadi bahan presentasi PPT atau dokumen edit Word |
| **Developer / Enterprise** | Tim yang membutuhkan integrasi otomatisasi dokumen | API akses, batch processing berkecepatan tinggi | Mengintegrasikan parsing dokumen otomatis ke dalam sistem internal perusahaan |

### 1.3 Tujuan Bisnis & Metrik Keberhasilan (SMART)
| Tujuan | Metrik Pengukuran (KPI) | Target Nilai | Cara Monitoring |
|--------|--------------------------|--------------|-----------------|
| **Adopsi & Retensi Pengguna** | Monthly Active Users (MAU) & Conversion Rate Free-to-Pro | MAU > 50.000 dalam 3 bulan; Free-to-Pro Conversion > 4% | Google Analytics / Mixpanel |
| **Akurasi Pemrosesan** | Tingkat keberhasilan OCR & ekstraksi tabel tanpa error layout | Akurasi ekstraksi teks > 98%, tabel > 95% | Log error otomatis & survei kepuasan user |
| **Performa Sistem** | Waktu rata-rata konversi dokumen standar (<10 halaman) | < 15 detik per file | Application Performance Monitoring (APM) |

---

## 2. Ringkasan Kebutuhan
Platform web SaaS all-in-one yang menyediakan dua pilar layanan utama:
1. **Document & Image Intelligence (Extraction)**: Ekstraksi teks (OCR multi-bahasa) dan ekstraksi tabel terstruktur dari file PDF (scanned/digital) dan gambar (PNG, JPG, WebP) ke format Excel, CSV, JSON, atau TXT.
2. **Universal Format Conversion**: Konversi file dua arah tanpa batas antar format: **PDF, Word (.docx), Excel (.xlsx), PowerPoint (.pptx), Gambar, Markdown, dan TXT** (contoh: PDF ke Word, Word ke Excel, PPT ke PDF, Excel ke PDF, dll.).

---

## 3. Desain Fungsional Detail

### 3.1 Modul 1: Universal Document Converter (Konversi Antar Dokumen)
**Deskripsi**: Memungkinkan pengguna mengunggah dokumen format apa pun dan mengonversinya ke format target yang diinginkan dengan mempertahankan struktur tata letak (layout, heading, tabel, gambar).  
**User Story**: Sebagai seorang profesional, saya ingin mengunggah file PDF dan mengubahnya menjadi file Word (.docx) atau Excel (.xlsx) agar dapat diedit ulang dengan mudah.  
**Prioritas**: P0 (Core MVP)

**Aturan Bisnis (Business Rules)**:
1. **Format yang Didukung (Input & Output Matrix)**:
   - *Input*: PDF, Word (`.docx`), Excel (`.xlsx`), PowerPoint (`.pptx`), Gambar (`.png`, `.jpg`, `.jpeg`, `.webp`), Text/Markdown (`.txt`, `.md`).
   - *Output Target*: PDF, Word (`.docx`), Excel (`.xlsx`), PowerPoint (`.pptx`), Markdown (`.md`), Text (`.txt`), Gambar (untuk halaman PDF).
2. **Preservasi Layout**: Sistem harus mendeteksi hierarki heading, font styling dasar, gambar tersemat, dan struktur tabel secara otomatis selama konversi.
3. **Batas Ukuran File**: 
   - Akun Free: Maksimal 20 MB / file, maksimal 25 halaman per file.
   - Akun Pro: Maksimal 200 MB / file, tanpa batasan halaman.
4. **Batch Conversion**: Pengguna dapat mengunggah hingga 10 file sekaligus untuk dikonversi ke format target yang sama secara bersamaan.

**Alur Interaksi (Interaction Flow)**:
1. Pengguna masuk ke halaman utama (`/convert`) dan memilih tab "Universal Converter".
2. Pengguna menyeret dan menjatuhkan (*drag & drop*) file ke area upload atau mengeklik tombol "Pilih File".
3. Sistem mendeteksi format file asal, lalu menampilkan pilihan format target yang kompatibel (Dropdown / Grid ikon format).
4. Pengguna mengeklik tombol **"Mulai Konversi"**.
5. Sistem menampilkan progress bar animasi real-time (0% - 100%).
6. Selesai: Sistem menampilkan tombol **"Unduh File"** dan opsi pratinjau (*preview*) dokumen hasil konversi. Jika batch, tombol "Unduh Semua (.zip)".

**Penanganan Exception**:
| Skenario Exception | Penanganan Sistem | Pesan Error ke Pengguna |
|--------------------|-------------------|-------------------------|
| Format file tidak didukung | Menolak file sebelum diunggah | "Format file tidak didukung. Harap unggah file PDF, Word, Excel, PPT, atau Gambar." |
| File rusak / terenkripsi (Password protected PDF) | Menghentikan proses & memunculkan modal input password | "File PDF ini dilindungi sandi. Masukkan sandi untuk melanjutkan." |
| Gagal konversi karena timeout server | Melakukan auto-retry 1x, jika gagal batalkan dan catat log | "Proses konversi gagal karena server sibuk. Silakan coba beberapa saat lagi." |

---

### 3.2 Modul 2: AI Document & Image Intelligence (Extraction)
**Deskripsi**: Ekstraksi cerdas berbasis OCR dan AI vision untuk membaca teks dan tabel rumit dari dokumen PDF hasil scan (tanpa layer teks) maupun foto/gambar, lalu mengekspornya ke format spreadsheet atau data terstruktur.  
**User Story**: Sebagai staf akuntansi, saya ingin mengambil foto struk atau mengunggah PDF scan faktur agar tabel di dalamnya otomatis tersusun rapi ke dalam file Excel.  
**Prioritas**: P0

**Aturan Bisnis (Business Rules)**:
1. **Sumber Input**: File PDF (terutama *scanned PDF*) dan Gambar (`.png`, `.jpg`, `.webp`).
2. **Pengenalan Bahasa (OCR)**: Mendukung multi-bahasa termasuk Bahasa Indonesia, Inggris, Mandarin, Jepang, Arab, dll., dengan deteksi bahasa otomatis.
3. **Ekstraksi Tabel**: Mendeteksi garis grid tabel maupun tabel borderless, merapikan sel, dan mengekspor langsung ke format `.xlsx` atau `.csv`.
4. **Mode Ekstraksi**:
   - *Teks Murni (OCR Text)*: Hanya mengambil seluruh teks berurutan.
   - *Tabel Terstruktur (Table Extraction)*: Khusus mendeteksi dan mengekstrak tabel ke Excel.
   - *Full Document Parse*: Ekstraksi teks + tabel dengan mempertahankan posisi relatif (untuk konversi PDF scan ke Word/PDF searchable).

**Alur Interaksi**:
1. Pengguna memilih menu "Ekstraksi PDF & Gambar" (`/extract`).
2. Unggah file dokumen scan atau foto dokumen/tabel.
3. Pengguna memilih mode ekstraksi: *Ekstrak Tabel ke Excel* / *Ekstrak Teks OCR* / *Konversi ke searchable PDF*.
4. Klik **"Proses Ekstraksi"**.
5. Setelah selesai, pengguna dapat melihat pratinjau hasil ekstraksi (tabel interaktif yang dapat diedit langsung secara ringan di web sebelum diunduh).
6. Klik **"Unduh Hasil"** (pilihan format: Excel, CSV, TXT, atau JSON).

**Penanganan Exception**:
| Skenario Exception | Penanganan Sistem | Pesan Error ke Pengguna |
|--------------------|-------------------|-------------------------|
| Resolusi gambar terlalu rendah (< 150 DPI) | Peringatan kualitas gambar rendah, namun tetap mencoba proses | "Peringatan: Resolusi gambar rendah. Hasil ekstraksi teks mungkin kurang akurat." |
| Tidak ada teks/tabel terdeteksi pada gambar | Mengembalikan hasil kosong dengan penjelasan | "Tidak dapat mendeteksi teks atau tabel pada gambar ini. Pastikan gambar cukup jelas." |

---

### Modul 3: Interactive Result Layout & Direct Copy Workspace (Pratinjau & Salin Langsung)
**Deskripsi**: Menyediakan panel pratinjau interaktif di mana hasil ekstraksi teks atau tabel dapat dilihat langsung, disalin ke *clipboard* dengan sekali klik (*One-Click Copy*), atau diedit secara ringan sebelum diunduh, sehingga pengguna tidak wajib mengunduh file terlebih dahulu.  
**User Story**: Sebagai pengguna, saya ingin langsung menyalin teks atau tabel hasil ekstraksi ke clipboard agar bisa langsung saya paste ke Google Docs atau Excel tanpa harus mengunduh file fisiknya terlebih dahulu.  
**Prioritas**: P0 (Core UX)

**Aturan Bisnis (Business Rules)**:
1. **Tampilan Dual-Panel (Side-by-Side View)**: Layar dibagi menjadi dua: Sisi kiri menampilkan dokumen asli (PDF/Gambar), sisi kanan menampilkan hasil ekstraksi (teks terformat atau tabel grid interaktif).
2. **Fitur Salin Cepat (One-Click Copy)**:
   - Tombol "Salin Teks" untuk menyalin seluruh hasil OCR/teks.
   - Tombol "Salin Tabel" untuk menyalin tabel dalam format TSV/HTML sehingga langsung bisa dipaste ke Microsoft Excel atau Google Sheets dengan struktur sel yang rapi.
3. **Editor Ringan (In-Browser Mini Editor)**: Pengguna dapat memperbaiki typo kecil atau menyesuaikan sel tabel langsung di browser sebelum mengekspor atau menyalin.

**Alur Interaksi**:
1. Setelah proses ekstraksi/konversi selesai, sistem otomatis menampilkan halaman hasil dengan layout *Side-by-Side*.
2. Pengguna melihat teks atau tabel di panel kanan.
3. Pengguna mengeklik tombol **"Salin Teks"** atau **"Salin Tabel"**. Notifikasi toast "Berhasil disalin ke clipboard!" muncul.
4. Pengguna membuka aplikasi lain (misal: Excel/Word) dan menekan `Ctrl+V` / `Cmd+V`. Data masuk dengan format yang bersih.
5. Jika ingin mengunduh, pengguna tetap dapat mengeklik tombol "Unduh (.docx / .xlsx)".

---

### 3.4 Modul 4: Riwayat & Manajemen File (Workspace)

---

## 4. Kebutuhan Non-Fungsional (Non-Functional Requirements)

| Kategori | Persyaratan | Standar / Kriteria Keberhasilan |
|----------|-------------|---------------------------------|
| **Performa (Performance)** | Waktu respons web (Load time), kecepatan konversi | First Contentful Paint < 1.5 detik; Konversi file standar < 15 detik. |
| **Keamanan (Security)** | Privasi data dokumen & enkripsi | SSL/TLS 1.3 in-transit; Enkripsi AES-256 at-rest; File otomatis terhapus dari server dalam 24 jam untuk pengguna Free. |
| **Kompatibilitas (Compatibility)** | Dukungan browser & perangkat | Chrome, Safari, Edge, Firefox versi terbaru; Desain responsif (Desktop & Tablet optimized). |
| **Ketersediaan (Availability)** | Uptime layanan | SLA 99.9% uptime tahunan. |

---

## 5. Kebutuhan Data & Metrik (Data Tracking)

| Nama Event (Event Name) | Kondisi Pemicu (Trigger) | Atribut Kunci (Properties) | Kegunaan Bisnis |
|-------------------------|--------------------------|---------------------------|-----------------|
| `file_uploaded` | Pengguna berhasil mengunggah file | `file_type`, `file_size_kb`, `tool_mode` | Menganalisis format file yang paling sering diunggah |
| `conversion_started` | Pengguna mengeklik tombol mulai konversi | `source_format`, `target_format`, `is_batch` | Mengukur popularitas arah konversi (misal: PDF->Word vs Word->PDF) |
| `conversion_completed` | Proses konversi selesai sukses | `duration_ms`, `output_file_size_kb` | Memantau performa dan kecepatan mesin pemrosesan |
| `export_clicked` | Pengguna mengunduh file hasil | `format`, `session_id` | Menghitung conversion funnel & tingkat keberhasilan user |

---

## 6. Kriteria Penerimaan (Acceptance Criteria)

Format *Given-When-Then*:

| No | Skenario Pengujian | Given (Kondisi Awal) | When (Aksi Pengguna) | Then (Hasil yang Diharapkan) |
|----|--------------------|----------------------|----------------------|------------------------------|
| 1 | Konversi PDF ke Word | Pengguna berada di halaman converter dengan file `laporan.pdf` terunggah | Pengguna memilih format target `.docx` dan mengeklik "Mulai Konversi" | Sistem memproses file, menampilkan progress 100%, dan menyediakan tombol unduh `laporan.docx` dengan format layout terjaga |
| 2 | Ekstraksi Tabel dari Gambar | Pengguna mengunggah gambar foto tabel penjualan (`tabel.png`) | Pengguna memilih mode "Ekstrak Tabel" dan mengeklik "Proses" | Sistem mendeteksi tabel, menampilkan preview tabel interaktif, dan memungkinkan unduh dalam format `.xlsx` |
| 3 | File Terenkripsi / Password | Pengguna mengunggah file PDF yang dilindungi password | Pengguna mengeklik konversi | Sistem mendeteksi proteksi sandi, memunculkan modal input password, dan melanjutkan proses setelah password benar |
| 4 | Batasan Ukuran Akun Free | Pengguna Free mencoba mengunggah file PDF berukuran 45 MB (batas 20MB) | Pengguna menjatuhkan file ke area upload | Sistem menolak file dan menampilkan pesan batas ukuran maksimal akun Free |

---

## 7. Rencana Pengembangan (Milestones & Timeline)

| Fase | Estimasi Waktu | Ketergantungan (Dependency) | Risiko & Mitigasi |
|------|---------------|-----------------------------|-------------------|
| **Fase 1: Desain & Arsitektur Core Engine** | Minggu 1 - 2 | - | Risiko: Akurasi OCR bahasa lokal kurang. Mitigasi: Integrasi engine OCR multi-model terbaik. |
| **Fase 2: Pengembangan Backend (Conversion & OCR pipeline)** | Minggu 3 - 5 | Fase 1 selesai | Risiko: Beban server tinggi saat file besar. Mitigasi: Antrean asynchronous (Queue worker). |
| **Fase 3: Pengembangan Frontend (UI/UX & WebApp)** | Minggu 4 - 6 | Fase 1 selesai | - |
| **Fase 4: Integrasi, QA & Security Testing** | Minggu 7 | Fase 2 & 3 selesai | Risiko: Kebocoran data file user. Mitigasi: Uji penetrasi & auto-deletion policy. |
| **Fase 5: Peluncuran Beta & Publik (Launch)** | Minggu 8 | Fase 4 lulus QA | - |

---

## 8. Risiko & Ketergantungan (Risks & Dependencies)

| Risiko | Probabilitas | Dampak | Tindakan Mitigasi |
|--------|--------------|--------|-------------------|
| Beban server melonjak saat konversi file PDF besar secara bersamaan | Sedang | Tinggi | Menerapkan sistem antrean (*job queue* seperti Redis/Celery) dan pembatasan kuota rate-limiting. |
| Ketidaksempurnaan layout pada dokumen kompleks (tabel bertingkat / font khusus) | Tinggi | Sedang | Menyediakan fitur edit tabel sederhana di web sebelum diunduh dan opsi masukan pengguna (feedback bug). |
| Isu privasi dan regulasi data dokumen pengguna | Rendah | Tinggi | Kebijakan retensi data ketat (auto-delete 24 jam) dan enkripsi penuh end-to-end. |

---

## Lampiran & Referensi
- **Referensi Produk Sejenis**: ILovePDF, Smallpdf, Adobe Acrobat Online, Mathpix (untuk ekstraksi rumus/tabel).
- **Mockup UI/UX Wireframe**: [Tautan Figma Wireframe -待补充]
