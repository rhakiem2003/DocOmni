# DocOmni — Penyempurnaan OCR Tabel PDF Scan
Tanggal: 5 Desember 2026

## Ringkasan

Pengembangan ini berfokus pada PDF hasil scan yang masih terbaca manusia. Lima dokumen publik berisi data fiktif (total delapan halaman) diuji terhadap kunci jawaban. Hasil v2:

- 5/5 dokumen berhasil dikonversi menjadi DOCX.
- 8/8 halaman diproses OCR lokal.
- Tidak ada halaman yang ditempel sebagai gambar penuh; tidak ada fallback gambar penuh.
- Rata-rata kecocokan kata unik terhadap transkrip: **98,13%**.
- Rata-rata kecocokan token angka: **94,93%**.
- 5/5 hasil DOCX mempertahankan jumlah halaman sumber saat diekspor melalui Microsoft Word.
- Suite regresi proyek: **159 lulus, 0 gagal**.

Kecocokan kata/angka adalah ukuran lexical terhadap kunci jawaban, bukan jaminan pemahaman semantik, ketepatan setiap posisi sel, atau keamanan penggunaan legal/keuangan.

## Perbaikan inti

1. Halaman scan dirender pada skala 2,0 untuk mempertahankan detail angka kecil; halaman digital biasa tidak ikut dinaikkan beban OCR-nya.
2. OCR scan menggunakan PSM 11 sebagai default pada alur konversi PDF karena matriks uji menunjukkan baris dan kolom tabel lebih lengkap pada sampel ini.
3. Header dan batas kolom finansial dideteksi dari koordinat kata OCR; hasil dibangun sebagai tabel Word asli yang dapat diedit.
4. Qty, harga satuan, dan jumlah dibaca ulang dari crop per sel. Deskripsi juga dibaca ulang dengan crop per baris.
5. Hasil crop hanya diterima dengan bukti keyakinan/overlap yang cukup. Pembacaan angka yang lemah dapat diterima bila ketiga sel pada baris yang sama lolos pemeriksaan Qty × Harga Satuan = Jumlah. Pemeriksaan aritmetika hanya memvalidasi hasil OCR; tidak digunakan untuk mengisi atau mengarang angka yang tidak terbaca.
6. Parser finansial mengenali format angka Indonesia dan internasional seperti `1.234,00`, `1,234.00`, `1.234.567,00`, dan angka negatif dalam tanda kurung.
7. Header lokal seperti `Nama Barang`, `Uraian`, `Qty/Kuantitas`, `Harga Satuan`, dan `Jumlah` masuk cakupan tes.

## Hasil per dokumen

| Dokumen | Halaman PDF → Word | Tabel Word (jumlah baris) | Kecocokan kata | Token angka |
|---|---:|---:|---:|---:|
| Pemberitahuan 200 DPI | 1 → 1 | 1 (5) | 99,19% | 92,86% |
| Invoice 200 DPI | 1 → 1 | 1 (7) | 98,53% | 95,74% |
| Surat 150 DPI | 1 → 1 | 0 | 96,15% | 94,44% |
| Laporan 150 DPI | 3 → 3 | 2 (13) | 97,80% | 95,16% |
| Perjanjian sewa 150 DPI | 2 → 2 | 1 (3) | 98,97% | 96,43% |

### Invoice 200 DPI

- Satu tabel Word asli: satu baris header + enam baris barang.
- 18/18 sel Qty, harga satuan, dan jumlah berhasil dibaca ulang.
- 6/6 baris lolos pemeriksaan perkalian.
- 6/6 deskripsi item berhasil dibaca ulang dengan dukungan overlap terhadap OCR awal.
- DOCX berisi satu halaman Word dan tidak memiliki media gambar.

### Batas yang terlihat pada pemeriksaan visual

- Pemberitahuan: isi tabel jadwal menjadi tabel Word 5 baris, tetapi judul/tanda tangan masih memiliki noise OCR.
- Laporan 3 halaman: dua tabel terdeteksi dan pagination tetap 3 halaman. Beberapa token angka/kata masih menyatu atau terpisah oleh noise; layout tabel finansial belum identik dengan sumber.
- Perjanjian sewa: angka ₹18.500 dan ₹55.000 terbaca benar; daftar perlengkapan dan tanda tangan masih belum direkonstruksi sebagai tabel dengan rapi.
- Header/footer masih dapat berbeda posisi dari PDF sumber walaupun jumlah halaman sama.

Jangan gunakan hasil scan untuk keputusan keuangan atau dokumen legal tanpa pengecekan manusia terhadap PDF sumber.

## Verifikasi teknis

- `npm test`: 159/159 lulus, 0 gagal, 0 skipped.
- `node --check` untuk `ocr-table-engine.js`, `ocr-engine.js`, `layout-converter.js`, dan `layout-rebuild-engine.js`: lulus.
- `git diff --check`: lulus; hanya peringatan normalisasi line ending Windows.
- DOCX hasil diekspor ulang melalui Microsoft Word, lalu PDF hasilnya dirender dan diperiksa visual.
- Semua konversi dan crop OCR terjadi di jalur lokal pada device pengujian; tidak ada layanan cloud OCR yang dipanggil oleh kode baru.

## Isi paket

- PDF sumber scan dan JSON kunci jawaban.
- Lima DOCX hasil v2.
- Lima PDF hasil ekspor Microsoft Word.
- Gambar render setiap halaman Word untuk pemeriksaan visual.
- Manifes hasil OCR, kecocokan kata/angka, dan pagination.
- Worklog pengembangan.

## Status proyek

Perubahan masih lokal di branch `main`. Tidak ada commit, push, atau deployment.
