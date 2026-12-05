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


## 2 Desember 2026 — Perbaikan Preserve Layout untuk PDF campuran

### Temuan
- Jalur Preserve Layout sebelumnya hanya menjalankan OCR halaman scan jika seluruh PDF tidak memiliki teks native.
- Pada PDF campuran (halaman digital + halaman scan), halaman digital membuat pemeriksaan global menganggap dokumen sudah memiliki konten editable. Halaman scan kemudian tertinggal sebagai gambar tanpa dicoba OCR.
- Metadata hasil juga belum membedakan dokumen yang seluruh halamannya editable dari dokumen yang masih memiliki fallback gambar.

### Perubahan implementasi
- OCR sekarang dijalankan per halaman untuk setiap halaman yang harus memakai pageImage fallback, tanpa bergantung pada apakah halaman lain memiliki teks native.
- Jika OCR berhasil, halaman scan direkonstruksi sebagai paragraf/heading yang dapat diedit dan gambar halaman penuh dilepas dari output.
- Jika OCR gagal, halaman asli tetap disimpan sebagai gambar agar konten tidak hilang. Hasil mencatat nomor halaman gagal dan tidak mengklaim editabilitas penuh.
- Metadata hasil konversi menambahkan ocrPageCount, imageFallbackPageCount, dan ocrFailedPages.
- API meneruskan metrik tersebut ke sourceInfo dan conversionInfo.
- UI hasil Convert menampilkan jumlah halaman scan yang berhasil di-OCR atau jumlah halaman yang masih berupa gambar.

### Regresi dan verifikasi
- Menambahkan fixture PDF sintetis dua halaman: halaman pertama teks digital, halaman kedua invoice raster.
- Tes campuran memastikan teks halaman digital tetap utuh, halaman scan berhasil di-OCR, dan tidak ada gambar halaman penuh tersisa jika OCR berhasil.
- Tes kegagalan OCR dipaksa secara terkontrol: halaman scan tetap ada di DOCX sebagai gambar, halaman digital tetap tersedia, editableText bernilai false, serta halaman gagal tercatat.
- node --test test/layout-converter.test.js: 8 subtest lulus (termasuk dua regresi PDF campuran).
- node --test test/conversion-output.contract.test.js: 5/5 lulus, termasuk kesesuaian metadata API dengan metadata file unduhan.
- node --check untuk layout-converter.js, server.js, dan test/layout-converter.test.js: lulus.
- JavaScript inline di index.html diperiksa dengan parser Node vm.Script: lulus.
- git diff --check: lulus.

### Batas yang masih ada
- OCR scan pada jalur Preserve Layout masih memakai jalur Tesseract Fast dan rekonstruksi berbasis baris teks; posisi kata/sel yang presisi belum dipulihkan dari koordinat OCR.
- Ilustrasi atau gambar kecil yang tertanam di halaman PDF digital belum direkonstruksi sebagai objek individual.
- UI smoke test penuh dan keseluruhan npm test belum dijalankan ulang setelah perubahan ini. Pengujian saat ini terfokus pada kontrak konversi dan rekonstruksi layout.


## 2 Desember 2026 — Rekonstruksi layout berbasis bounding box OCR

### Perubahan
- Menambahkan tsvToGeometryRows ke layout-rebuild-engine.js untuk mengubah word-level TSV Tesseract menjadi koordinat halaman (point), ukuran kata, confidence, dan baris fisik.
- Mendukung TSV Tesseract.js headerless maupun TSV standar dengan header. Ini penting karena keluaran Tesseract.js pada device AA tidak menyertakan header.
- Mengelompokkan kata berdasarkan kedekatan baseline/overlap vertikal, bukan hanya block_num atau line_num; sel tabel yang dipisah oleh blok OCR berbeda dapat tetap menjadi satu baris visual.
- Menggunakan dimensi halaman level-1 TSV ketika tersedia, sehingga skala bounding box tetap akurat setelah preprocessing mengubah resolusi gambar.
- Menghubungkan koordinat kata ke geometryRowsToBlocks pada jalur PDF scan dan input gambar. Bila TSV tidak tersedia/valid, hasil tetap menggunakan fallback teks per baris dan metriknya ditandai terpisah.
- Jalur Preserve Layout mengunci engine OCR ke Tesseract (disablePaddle: true) agar transcript dan TSV berasal dari mesin yang sama; bounding box Tesseract tidak pernah dipasangkan dengan teks Paddle.
- Deteksi PDF campuran memakai klasifikasi per halaman PDF.js: halaman dengan teks native yang cukup tetap memakai teks native, sedangkan halaman dengan konten gambar dan teks native yang sangat sedikit tetap dirender untuk OCR.
- Batas render scan tetap 40 halaman per dokumen; halaman digital biasa tidak ikut dirender/OCR.
- API dan UI sekarang membawa/menampilkan jumlah kata terpetakan, confidence rata-rata, jumlah halaman yang memakai geometry OCR, jumlah halaman yang memakai fallback teks, serta halaman fallback gambar.

### Pengujian
- Tes parser sintetis: sel dari blok OCR berbeda direkonstruksi menjadi 4 baris × 3 kolom; TSV headerless diuji; dimensi level-1 TSV diuji untuk mengesampingkan ukuran gambar preprocessing.
- Tes PDF scan end-to-end: invoice inventaris dengan footer digital kecil menghasilkan tabel Word native; kata Item/Router/Laptop/Monitor, Location dan Count berada pada sel yang benar.
- Tes PDF campuran dan skenario OCR gagal tetap lulus.
- node --test test/layout-converter.test.js test/conversion-output.contract.test.js: 16/16 lulus.
- node --test test/api.integration.test.js: 11/11 lulus.
- Kontrak API tambahan untuk word geometry, confidence, serta status geometry/fallback: 1/1 lulus (juga tercakup dalam suite 16 tes).
- npm run test:ui: PASS; Convert menghasilkan file, DOCX hasil unduhan berhasil dibuka ulang, OCR smoke menghasilkan INVOICE TOTAL 12345, dan tidak ada browser error.
- node --check untuk file JavaScript yang diubah dan pemeriksaan JavaScript inline UI: lulus pada tahap implementasi.
- Full npm test belum dijalankan ulang setelah perubahan ini.

### Batas yang masih ada
- Deteksi tabel masih heuristik berbasis alignment kolom dan jarak; merged cells, tabel multi-halaman, header bertingkat, tabel tanpa alignment yang stabil, dan sel yang melengkung perlu dataset/regresi lebih luas.
- OCR geometry mempertahankan posisi kata, bukan segmentasi karakter atau seluruh struktur visual; font, warna, gambar kecil, logo, diagram, header/footer masih belum direkonstruksi secara menyeluruh.
- Confidence adalah nilai OCR, bukan jaminan akurasi isi atau kebenaran sel; hasil tetap perlu ditinjau terhadap sumber.

## 2 Desember 2026 — Pemisahan kolom angka dataset struk

### Perbaikan
- Parser retail tidak lagi mengandalkan ID block/line Tesseract sebagai baris fisik. Token kata dikelompokkan berdasarkan koordinat Y agar deskripsi, QTY, harga satuan, diskon (jika ada), dan total yang berasal dari blok OCR berbeda dapat disejajarkan.
- OCR engine kini membawa TSV full-frame dari kandidat Tesseract CLAHE yang sudah diuji. Jalur Extract Data memakai word boxes tersebut sebagai geometri utama; kotak teks Paddle hanya menjadi bukti header/fallback dan tidak dipakai untuk memperkirakan posisi kata dengan panjang karakter.
- Bila header QTY/HARGA/TOTAL tidak terbaca, parser dapat menginferensikan tiga kolom dari pengulangan pusat-X numerik yang konsisten. Inferensi ditolak bila bukti tidak cukup.
- Kolom diskon hanya diisi bila header diskon/promo/potongan memang terdeteksi. Sampel retail-supermarket-image6 tidak memiliki kolom DISKON, sehingga nilai diskon tetap kosong; tidak dihitung dari selisih harga dan total.
- Token persen, karakter OCR rusak, tanda kutip/semicolon yang menempel pada digit tidak dibuang untuk dijadikan nominal. Fragmen nominal yang berdekatan hanya digabung bila separator dan geometri mendukungnya.
- Status `candidate` mensyaratkan perhitungan qty x harga - diskon cocok dengan total. Baris yang tidak cocok/kurang bukti tetap incomplete/review.
- Fallback generic per-baris dibatasi ketika geometri kolom retail sudah dikenali tetapi tidak cukup kuat dipetakan. Fallback generik tetap diizinkan untuk struk restoran yang memang tidak memiliki layout kolom retail.
- Baris footer OCR yang diawali artefak seperti `<p Total (Termasuk PPN)` dikenali sebagai ringkasan pembayaran, bukan baris item.

### Verifikasi
- `node --test test/retail-receipt-parser.test.js`: 15/15 lulus (termasuk header tidak terbaca, penggabungan fragmen nominal, penolakan persen/artefak OCR, dan kolom diskon eksplisit).
- `node --test test/retail-receipt-parser.test.js test/structured-data.test.js`: 38/38 lulus pada revisi integrasi sebelumnya.
- `node --test test/api.integration.test.js`: 11/11 lulus.
- `npm run test:ui`: PASS setelah penyesuaian fallback; file DOCX smoke berhasil diunduh/dibuka, OCR smoke menampilkan `INVOICE TOTAL 12345`, tanpa browser error.
- Ekstraksi langsung terbaru pada `test/fixtures/retail-supermarket-image6.jpeg` melalui `extractStructuredData` (fast) menghasilkan `ocr-retail-item-dataset`, 26 baris item, QTY terisi 22 baris, unit price 19 baris, line total 12 baris, discount 0 baris. Confidence OCR 54; seluruh 26 baris ditandai perlu pemeriksaan dan tidak ada yang berstatus kandidat siap pakai.
- `git diff --check` lulus; belum ada commit atau deploy.

### Batas yang tersisa
- Foto sampel masih buram; sejumlah digit/huruf tidak terbaca benar. Pemisahan kolom sudah berbasis posisi, tetapi nilai yang salah dibaca OCR tetap tidak boleh dikoreksi/dianggap valid otomatis.
- Foto sumber tidak menampilkan header DISKON; kolom diskon kosong adalah hasil berbasis bukti, bukan kegagalan pemetaan. Pada struk dengan header DISKON eksplisit, tes parser memastikan kolom tersebut dipetakan terpisah.
- Mode Deep belum dijalankan ulang untuk sampel ini dalam sesi ini karena memori bebas perangkat saat pengecekan tinggal sekitar 0,74 GB; pengujian aktual yang terbaru menggunakan Fast/Tesseract.

## 5 Desember 2026 — Penyempurnaan OCR tabel scan dan nominal lokal

### Sasaran
Menindaklanjuti benchmark lima PDF scan: OCR kata umum sudah tinggi, tetapi nominal salah, baris item invoice terpecah, dan hasil Word bertambah halaman. Prioritas adalah angka/nominal serta struktur tabel, tanpa fallback screenshot halaman penuh.

### Perubahan implementasi
- Jalur PDF scan kini merender default pada skala 2,0 (batas dimensi 2.400 px dan 4,5 juta piksel) untuk mempertahankan detail angka kecil; hanya halaman scan yang dirender/OCR.
- Segmentasi scan default beralih ke Tesseract PSM 11. Pemilihan ini didasarkan pada matriks uji empat halaman: pada invoice, pemberitahuan, dan laporan, PSM 11 memberi geometri baris/sel lebih lengkap daripada PSM 6.
- Ditambahkan `ocr-table-engine.js` untuk mendeteksi header tabel finansial dari koordinat kata, membangun kolom Deskripsi/Qty/Harga Satuan/Jumlah, dan membuat tabel Word native yang editable.
- Ditambahkan OCR ulang crop kecil per sel untuk Qty, harga satuan, dan jumlah, serta crop baris untuk deskripsi. Pembacaan ulang hanya diterima bila bukti kata/confidence cukup; nominal confidence rendah hanya diterima bila seluruh tiga sel hasil OCR lolos pemeriksaan Qty × Harga Satuan = Jumlah. Aritmetika tidak pernah dipakai untuk mengarang atau mengisi angka yang tidak terbaca.
- Fragmen satu-dua kata OCR yang berada di kolom deskripsi dan pada baseline yang sama dengan item digabungkan ke area tabel agar tidak muncul sebagai teks liar.
- Penempatan footer dipadatkan agar footer tidak mendorong halaman kosong baru. Pada satu sampel, footer masih berada di area akhir konten, belum identik dengan posisi PDF sumber.
- Pembaca tabel finansial sekarang mengenali header Indonesia seperti Nama Barang, Uraian, Qty/Kuantitas, Harga Satuan, dan Jumlah.
- Parser angka mengenali pemisah Indonesia dan internasional, termasuk 1.234,00, 1,234.00, 1.234.567,00, nilai negatif dalam tanda kurung, serta nilai nol/desimal.
- Gambar hasil render tetap hanya menjadi input OCR/geometri internal. Tidak ada gambar halaman penuh yang ditempel ke DOCX.

### Hasil validasi invoice 200 DPI
- DOCX hasil: 1 halaman Word, 1 tabel native, 7 baris tabel (header + 6 item), 0 gambar media, 0 full-page image fallback.
- Sel Qty/Harga Satuan/Jumlah: 18 dari 18 dibaca ulang; 6 dari 6 baris lolos pemeriksaan aritmetika; 0 sel review.
- Deskripsi barang: 6 dari 6 diperbaiki/dikonfirmasi oleh crop OCR yang memiliki overlap dengan teks awal.
- Microsoft Word membuka DOCX dan mengekspor PDF satu halaman. Screenshot hasil Word diperiksa manual; keenam baris tampil sebagai tabel, bukan gambar.
- Satu sampel invoice kini mempertahankan pagination 1→1; baseline sebelumnya 1→2 dan enam item tidak terstruktur sebagai tabel utuh.

### Regresi ulang lima PDF scan
| Sumber | Halaman PDF→Word | Tabel Word | Kecocokan kata unik | Kecocokan token angka |
|---|---:|---:|---:|---:|
| Pemberitahuan 200 DPI | 1→1 | 1 (5 baris) | 99,19% | 92,86% |
| Invoice 200 DPI | 1→1 | 1 (7 baris) | 98,53% | 95,74% |
| Surat 150 DPI | 1→1 | 0 | 96,15% | 94,44% |
| Laporan 150 DPI, 3 halaman | 3→3 | 2 (13 baris) | 97,80% | 95,16% |
| Perjanjian sewa 150 DPI | 2→2 | 1 (3 baris) | 98,97% | 96,43% |

- 5/5 PDF berhasil dikonversi; seluruh 8 halaman diproses OCR.
- Rata-rata kecocokan kata unik terhadap transkrip kunci: 98,13%.
- Rata-rata kecocokan token angka: 94,93%.
- 5/5 DOCX berhasil dibuka dan diekspor oleh Microsoft Word; jumlah halaman Word sama dengan sumber untuk kelima dokumen.
- 0 halaman fallback gambar penuh; semua halaman scan yang diuji menjadi teks/elemen Word editable.

### Pemeriksaan visual dan batas yang masih ada
- Invoice: tabel enam item berhasil dan angka item cocok. Header tanggal/nomor dan footer belum sedekat sumber; tata letak belum pixel-perfect.
- Pemberitahuan: tabel jadwal empat baris menjadi tabel Word. Judul utama/kalimat penutup/tanda tangan masih memiliki noise OCR (contoh fragmen huruf besar “VAAN”).
- Laporan: dua tabel terdeteksi dan 3 halaman tetap 3 halaman. Beberapa angka dan kata masih salah/terpisah (contoh angka hari buka terkontaminasi noise; kata “audiobooks” terpisah).
- Perjanjian sewa: nominal biaya bulanan ₹18.500 dan deposit ₹55.000 terbaca benar pada hasil Word. Jadwal perlengkapan dan area tanda tangan masih perlu rekonstruksi lebih baik.
- Hasil lexical recall tidak sama dengan akurasi semantik/sel; khususnya angka harus diverifikasi terhadap dokumen sumber sebelum dipakai untuk keuangan/legal.
- Skala render 2× meningkatkan beban waktu/memori dibanding 1,5×. Perlu benchmark resource terkontrol pada berkas besar sebelum menetapkannya untuk semua kondisi.

### Tes
- Tes OCR-table unit terbaru: 7/7 lulus, termasuk format angka Indonesia/internasional dan header Nama Barang/Qty/Harga Satuan/Jumlah.
- Full suite terbaru sebelum penambahan dua tes locale: 157/157 lulus.
- Full suite harus dijalankan kembali setelah penambahan tes locale dan parser nomor; hasil akhirnya dicatat pada revisi worklog berikutnya.

### File utama baru/berubah
- `ocr-table-engine.js`
- `ocr-engine.js`
- `layout-converter.js`
- `layout-rebuild-engine.js`
- `test/ocr-table-engine.test.js`
- `test/ocr-table-engine.integration.test.js`
- `package.json`
- Bukti v2: `test/fixtures/external-pdf-benchmark/good-scans/conversion-v2-quality-results.json` dan `word-export-v2/word-pagination-v2-results.json`

Belum ada commit, push, atau deployment. Perubahan tetap pada working copy lokal branch `main`; perubahan lama pengguna tidak di-reset.

### Verifikasi final setelah penambahan parser format Indonesia (5 Desember 2026)
- `npm test`: **159/159 lulus**, 0 gagal, 0 cancelled, 0 skipped; durasi sekitar 323 detik.
- Termasuk 7/7 tes `ocr-table-engine.test.js` dan tes integrasi invoice scan end-to-end.
- Tes baru memverifikasi parsing `Rp 1.234,00`, `1,234.00`, `Rp 1.234.567,00`, angka negatif dalam tanda kurung, dan format header Indonesia `Nama Barang / Qty / Harga Satuan / Jumlah`.
- Hasil regresi v2 lima scan dan pagination Word tercatat pada `test/fixtures/external-pdf-benchmark/good-scans/conversion-v2-quality-results.json` serta `word-export-v2/word-pagination-v2-results.json`.
- Tidak ada perubahan dari benchmark v2 yang di-commit, di-push, atau di-deploy.
