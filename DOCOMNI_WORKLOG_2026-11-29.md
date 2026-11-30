# DocOmni Work Log — 29 November 2026

## Ringkasan keputusan

Fokus produk dan riset dikembalikan ke **dokumen universal**, bukan struk belanja. OCR dan konversi sekarang dipisahkan sebagai dua alur:
- OCR/Extract Text: transkripsi cepat.
- Extract Data: tabel/dataset yang dapat diedit, dengan provenance dan penanda review.
- Convert Format: Preserve Layout, Editable Content, Structured Data (untuk XLSX), atau Original Copy.

Dokumen visi DOCOMNI_VISION_ENGINE.md diperbarui dengan benchmark seimbang: artikel/laporan, buku/paper, surat/kontrak/formulir, tabel/statement/spreadsheet, presentasi/diagram, dokumen bisnis, struk, serta PDF campuran. Struk adalah adapter spesialis, bukan fondasi OCR generik.

## Implementasi pada sesi ini

### OCR dan ekstraksi
- Pengolahan crop item digabungkan dalam satu proses Python per batch (maksimal 24 area) untuk menghindari start-up Python berulang.
- Pembacaan ulang Tesseract per area tetap dilakukan, dan fallback lama tetap tersedia bila batch crop gagal.
- Menambahkan metrik tahap preprocessing, Tesseract, PaddleOCR, batch crop, dan OCR region.
- Menambahkan quality gate untuk menentukan kapan PaddleOCR perlu dijalankan. Hasil berkeyakinan tinggi, lengkap dan konsisten dapat menghindari cold start yang mahal; hasil ambigu tetap mendapat pemeriksaan engine kedua.
- Parser angka lokal mendukung format ribuan/desimal Indonesia dan internasional. Token OCR ambigu seperti B.400 tidak dipaksa menjadi angka.
- Metadata sumber tetap dipisah dari kolom dataset agar skema tabel lama tidak berubah.
- PDF.js + @napi-rs/canvas menggantikan parser PDF lama untuk render halaman. Halaman digital tetap memakai teks native; halaman scan dirender lalu diproses OCR. PDF campuran mempertahankan kedua jenis halaman.
- Deteksi halaman PDF yang hanya berisi sedikit teks diperbaiki: halaman native pendek tidak otomatis dianggap scan kecuali ada objek gambar yang mendukung keputusan OCR.

### Konversi
- Menambahkan layout-converter.js.
- PDF → DOCX: setiap halaman sumber menjadi gambar halaman penuh pada section Word dengan ukuran halaman sumber.
- PDF → PPTX: setiap halaman sumber menjadi satu slide penuh.
- PDF → PDF: menyalin byte sumber tanpa perubahan.
- Gambar → PDF/DOCX/PPTX: gambar sumber dipertahankan sebagai halaman atau slide.
- PDF → XLSX: menggunakan tabel/dataset hasil ekstraksi, bukan membuat satu kolom berisi seluruh teks.
- Mode Editable Content tetap tersedia dengan peringatan eksplisit bahwa posisi, font, gambar, header/footer, rumus, dan layout kompleks dapat berubah.
- UI menyediakan pilihan mode, petunjuk berdasarkan format sumber, serta pratinjau PDF sumber di workspace hasil.
- Preservasi visual lintas-format untuk sumber DOCX/XLSX/PPTX belum diaktifkan. Otomasi Word/Office tidak stabil pada sesi headless ini dan LibreOffice tidak terpasang. Aplikasi tidak mengklaim layout identik untuk rute tersebut.

### Keamanan dan dependency
- pdf-parse yang tidak lagi digunakan dihapus.
- pdfjs-dist dan @napi-rs/canvas ditambahkan untuk render halaman.
- Override image-size dinaikkan ke 2.2.0 agar salinan transitif yang dipakai pptxgenjs tidak lagi rentan.
- npm audit akhir: **0 vulnerabilities** (0 info, 0 low, 0 moderate, 0 high, 0 critical).

## Hasil pengujian

| Pengujian | Hasil |
|---|---:|
| Backend npm test | **94 passed, 0 failed** |
| Durasi backend suite | 291.883 detik |
| UI smoke test | **PASS**, tidak ada browser error |
| API integration | 10/10 lulus |
| Layout converter unit tests | 4/4 lulus |
| PDF mixed digital + scan | Lulus |
| JavaScript syntax checks | Semua file yang disentuh lulus |
| Dependency audit | **0 vulnerabilities** |

UI smoke mengonfirmasi:
- Konverter memiliki mode Preserve Layout sebagai pilihan awal dan mode Editable tetap bekerja.
- DOCX hasil editable dapat dibuka kembali.
- Extract Text tetap memakai jalur Fast.
- Extract Data batch tetap berjalan dan ekspor worksheet dapat dibuka kembali.
- Tidak ada pageerror pada browser.

## Pengukuran dan catatan performa

- Deep OCR pada foto Warung Pasta pada backend suite terakhir memerlukan sekitar **104,4 detik**. Nilai ini tidak boleh dianggap sebagai waktu normal semua file; ini satu kasus foto sulit dengan engine kedua.
- Foto tabel umum pada test fixture memerlukan sekitar **51,1 detik**.
- PDF scan satu halaman pada jalur Fast menghasilkan empat baris dataset kandidat sekitar **11,6 detik** pada benchmark yang dijalankan sebelumnya.
- Bottleneck terbesar yang sudah terukur tetap cold start dan inferensi PaddleOCR pada Deep. Jangan menonaktifkan pemeriksaan kedua secara global hanya demi kecepatan.

## Batas yang harus dijelaskan kepada pengguna

1. DOCX/PPTX hasil Preserve Layout berisi gambar halaman penuh. Tampilan dijaga, tetapi teks di dalam halaman tidak bisa diedit per kata.
2. PDF visual dirender menjadi raster pada resolusi terkendali; kualitas sangat kecil, gambar besar, atau teks halus tetap bergantung pada resolusi render.
3. Maksimal 40 halaman dirender per proses konversi visual pada build lokal. Berkas lebih panjang perlu dipisah.
4. Office → PDF / Office → Office dengan preservasi visual belum didukung. Gunakan Editable Content (dengan potensi reflow) atau salin format yang sama tanpa perubahan.
5. Independent OCR model yang dilatih sendiri belum selesai. Runtime DocOmni saat ini mengorkestrasi Tesseract dan PaddleOCR; model shortlist di dokumen visi masih perlu benchmark dan seleksi.

## Prioritas kerja berikutnya

1. Tambahkan renderer Office yang stabil untuk DOCX/XLSX/PPTX → PDF (misalnya LibreOffice/Gotenberg dalam proses lokal/container yang teruji). Setelah itu jalur PDF visual dapat dipakai kembali untuk menghasilkan Word/slide visual.
2. Bangun representasi layout yang dapat diedit: geometri halaman, blok teks, reading order, tabel/cell, gambar, style, header/footer, section break dan provenance.
3. Perluas benchmark non-struk dengan dokumen Indonesia/Inggris: laporan, surat, formulir, paper, tabel, statement, presentasi dan dokumen campuran. Pisahkan template/source antar train/validation/test.
4. Benchmark kandidat model secara terkendali: PP-OCRv6 untuk baseline CPU; PaddleOCR-VL dan GLM-OCR untuk parsing layout di GPU; Surya dan MinerU hanya setelah pemeriksaan lisensi bobot/ketentuan penggunaan.
5. Optimalkan worker Deep dengan pengukuran warm/cold, pooling, batch halaman, penggunaan memori, dan batas waktu.
6. Tambahkan evaluasi SSIM/screenshot similarity untuk Preserve Layout dan CER/WER, digit accuracy, cell accuracy, reading order serta latency untuk OCR.

## Sumber teknis untuk evaluasi model dan konversi

- PaddleOCR / PP-OCRv6: https://github.com/PaddlePaddle/PaddleOCR
- PaddleOCR documentation: https://swhl.github.io/PaddleOCR/latest/en/
- PaddleOCR-VL: https://github.com/PaddlePaddle/PaddleOCR/blob/main/docs/version3.x/algorithm/PaddleOCR-VL/PaddleOCR-VL.en.md
- GLM-OCR: https://github.com/zai-org/GLM-OCR
- Surya: https://github.com/datalab-to/surya
- MinerU: https://github.com/opendatalab/MinerU
- Gotenberg / LibreOffice: https://gotenberg.dev/docs/libreoffice/convert
## Additional universal document classification

- Added document-classifier.js as a format-aware, evidence-based advisory classifier.
- Semantic types include bank statements, invoices, purchase orders, delivery notes, receipts, contracts, academic papers, forms, letters, reports, presentations, spreadsheets, generic tables and general documents.
- containerFormat is stored separately from documentType; a spreadsheet can therefore be classified semantically as a bank statement, for example.
- sourceInfo.documentClassification includes label, strength, matched evidence, alternatives, method and review flag. Weak/competing classifications are explicitly reviewable.
- The Extract Data panel displays the suggested type and strength, plus a warning/evidence summary.
- The rule-based classifier has dedicated tests for the listed document families and for unknown/ambiguous files. It is not a trained ML model and does not modify OCR text or table values.
- Added test/document-classifier.test.js to the npm test script.

## 30 November 2026 — Deep OCR worker diagnosis and tuning

### Temuan dari kode dan environment aktual
- Worker Python memang persisten; dugaan bahwa setiap permintaan selalu membuat model baru tidak sesuai kode saat ini.
- Namun worker lama mengirim `ready` sebelum import PaddleOCR dan memuat model. Akibatnya cold-start tersamarkan sebagai waktu inferensi. Handshake sekarang baru menyatakan siap setelah pipeline benar-benar dibuat; kegagalan startup mengirim pesan error eksplisit.
- Komputer pengujian menggunakan 4 logical CPU, CPU-only (CUDA tidak tersedia), PaddlePaddle 3.2.0 dan PaddleOCR 3.7.0. Paket lokal mengatur PP-OCRv6 sebagai default untuk kombinasi bahasa yang dipakai.
- Default PaddleOCR CPU thread adalah 10. Worker DocOmni sekarang memilih maksimum 3 thread secara default pada mesin ini (menyisakan kapasitas untuk Node/Tesseract/OS); dapat diatur melalui `DOCOMNI_PADDLE_CPU_THREADS`.
- Paddle menerima full-frame PNG dari kandidat OpenCV yang sudah menjalani koreksi perspektif/deskew, bukan gambar mentah yang kemudian di-unwarp ulang. Tiga modul geometri Paddle dinonaktifkan sebagai profil default yang lebih ringan; untuk benchmark dokumen yang diputar/terdistorsi, profil penuh dapat diaktifkan dengan `DOCOMNI_PADDLE_GEOMETRY_MODE=full`.
- Batas startup dan inferensi sekarang terpisah dan dapat dikonfigurasi melalui `DOCOMNI_PADDLE_STARTUP_TIMEOUT_MS` dan `DOCOMNI_PADDLE_INFERENCE_TIMEOUT_MS` (default masing-masing 180.000 ms).
- Diagnostik worker sekarang menyimpan durasi startup (termasuk import), thread CPU, status model geometri, durasi prediksi, dan durasi request. Timeout dibedakan dari kegagalan startup dan fallback umum. Tesseract tetap dipakai saat Paddle gagal/timeout.

### Perubahan kode pada sesi ini
- `paddle-ocr-worker.py`: lazy loader dibuat menjadi startup loader yang tervalidasi sebelum handshake; pengaturan thread/engine eksplisit; metrik startup dan predict; profil geometri OpenCV-first.
- `paddle-ocr-engine.js`: startup watchdog kini mengukur sampai pipeline siap; inference watchdog terpisah; menyimpan dan membersihkan diagnosa worker dengan benar; menampilkan informasi startup/CPU.
- `ocr-engine.js`: Paddle menerima seluruh frame hasil OpenCV; metadata mencakup initializationMs/cpuThreads/predictionMs/requestMs; timeout dan startup-error tidak lagi dilabeli sekadar engine unavailable.

### Verifikasi sesi ini
- `node --check paddle-ocr-engine.js`: lulus.
- `node --check ocr-engine.js`: lulus.
- `.venv-paddle\Scripts\python.exe -m py_compile paddle-ocr-worker.py`: lulus.
- Unit tests gabungan `ocr-fast-path` + `document-classifier`: 16/16 lulus sebelum penyesuaian pesan diagnostik terakhir.
- Unit test `ocr-fast-path` setelah penyesuaian diagnostik terakhir: 9/9 lulus.
- Golden test foto asli Warung Pasta: 1/1 lulus (durasi test 143,7 detik; durasi suite 154,9 detik). Assertion asli tetap dipakai: empat item, nominal cocok, PB1 hasil inferensi aritmetika ditandai terpisah, bukti region refinement tersedia.
- `npm audit --omit=dev` dari root proyek: 0 vulnerabilities.
- `git diff --check`: lulus.
- Backend dimuat ulang; `GET /api/health` menjawab HTTP 200 dengan status `ok`, Paddle terkonfigurasi.
- Full backend suite: **102/102 lulus**, 0 gagal (484.007 ms). UI smoke Playwright: **PASS**; PDF GAHub menghasilkan 2.475 karakter teks nyata dengan bagian yang diharapkan, DOCX hasil unduhan berhasil dibuka ulang, OCR menghasilkan `INVOICE TOTAL 12345`, alur Deep OCR Warung Pasta lulus, navigasi mobile lulus, dan tidak ada pageerror.
- Benchmark 143,7 detik tidak sepenuhnya terkontrol karena komputer juga menjalankan test suite lain pada waktu yang sama. Jangan menyimpulkan peningkatan latency final sebelum menjalankan benchmark berulang tanpa beban lain dan membandingkan startupMs vs predictionMs.

### Langkah berikutnya
1. Jalankan benchmark warm/cold terkontrol (tanpa test suite paralel) pada satu fixture teks umum, satu tabel umum dan Warung Pasta; simpan startupMs, predictionMs, total Deep, peak memory, serta jumlah thread.
2. Uji dokumen yang diputar 90° dan foto melengkung dengan profil OpenCV-first. Bandingkan dengan `DOCOMNI_PADDLE_GEOMETRY_MODE=full`; jangan menganggap profil ringan cukup untuk semua geometri sebelum hasil ini ada.
3. Setelah benchmark, putuskan apakah profil geometri perlu auto-escalation khusus untuk dokumen yang tidak terbaca; jangan menonaktifkan Paddle secara global.
