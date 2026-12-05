# Audit Akhir PDF → DOCX Editable — 2 Desember 2026

## Status

Implementasi PDF → DOCX telah melewati pengujian backend dan evaluasi Word pada 11 fixture sintetis. Target utamanya adalah menjaga konten tetap berupa paragraf, heading, tabel, dan gambar asli individual yang dapat dipilih; halaman PDF tidak ditempel sebagai screenshot untuk menutupi kegagalan rekonstruksi.

- `npm test` (pengulangan 2 Desember 2026 setelah perbaikan prioritas geometri vektor): **150 lulus, 0 gagal, 0 skipped**; durasi 307,767 detik.
- `test/pdf-eval-harness.test.js`: **22/22 lulus**, termasuk sel gabungan horizontal dan vertikal.
- `test/raster-grid-engine.test.js`: **2/2 lulus**, termasuk garis tabel parsial di samping area foto.
- Uji Playwright UI aktual pada PDF IndoArsip: upload → pilih DOCX/Preserve Layout → proses → unduh berhasil; API **HTTP 200**, tidak ada JavaScript error atau respons HTTP gagal.
- DOCX unduhan UI berisi **314 paragraf, 3 tabel Word, 3 objek gambar asli, dan 3 section**; judul formulir dan 5.087 karakter teks berhasil diekstrak kembali dari DOCX.
- Ekspor ulang DOCX melalui Microsoft Word menghasilkan **3 halaman A4**, sama dengan jumlah halaman PDF sumber. Screenshot ketiga halaman hasil Word telah diperiksa.
- `git diff --check`: exit code 0; hanya ada peringatan normalisasi LF→CRLF pada working copy Windows. `node --check` untuk modul layout/raster juga lulus.
- Tidak ada dependency baru yang dipasang. Perubahan tidak di-commit atau di-push.

Catatan UI smoke: output juga mencatat `conversionShowsExtractedText: false` untuk fixture gambar uji XSS yang diunggah dalam smoke tersebut. Status keseluruhan tetap PASS, tetapi indikator itu bukan bukti bahwa preview teks tampil untuk fixture khusus itu. File tetap siap diunduh dan DOCX berhasil dibuka kembali.

## Perbaikan utama yang telah dilakukan

1. **Geometri teks PDF:** posisi teks ditransformasikan melalui viewport PDF.js, termasuk CropBox yang bergeser dan halaman yang diputar. Metadata tinggi, ukuran font, dan bounding box ikut dibawa.
2. **Paragraf:** baris teks disatukan berdasarkan ukuran font, baseline, tepi kiri, indentasi, dan panjang baris; hyphenation antarbaris ditangani tanpa menghapus tanda hubung kata berulang.
3. **Urutan baca:** XY-cut memisahkan area judul yang melintasi halaman dan kolom kiri/kanan. Kolom paralel kini dipertahankan sebagai dua sel tata letak Word tanpa garis, sehingga teks tidak lagi mengalir menimpa kolom tetangga.
4. **Tabel bergaris:** garis vektor PDF digunakan untuk membangun grid Word asli; sel kosong, teks terbungkus, colspan dan rowspan dipertahankan. Tinggi minimum setiap baris kini mengikuti tinggi baris sumber.
5. **Tabel tanpa garis:** deteksi tetap berbasis kesejajaran anchor dan jarak. Ini heuristik, bukan pemahaman semantik tabel.
6. **Style:** bold, italic, dan keluarga font umum (Arial, Times New Roman, Courier New) dipetakan. Heading diberi warna hitam eksplisit agar tidak mengambil warna biru tema Heading bawaan Microsoft Word.
7. **Gambar:** gambar kecil yang benar-benar tertanam pada PDF digital dapat direkonstruksi sebagai objek gambar individual. Gambar halaman penuh yang hanya menjadi background pada halaman yang sudah memiliki teks native sengaja diabaikan; halaman tersebut tidak diganti screenshot.
8. **Halaman landscape:** orientasi section DOCX ditulis sesuai geometri halaman sumber dan sudah diuji menggunakan Word.
9. **Rotasi 90°/180°/270°:** koordinat teks dinormalisasi ke bidang media PDF asli agar teks Word tetap terbaca dan editable. Ini tidak mempertahankan orientasi tampilan hasil viewer PDF secara persis; peringatan dikirim pada metadata konversi.
10. **Evaluasi:** harness kini memilih Microsoft Word COM jika tersedia, atau LibreOffice sebagai alternatif. Baseline lama tetap dipertahankan dan tidak ditimpa.
11. **Garis formulir parsial:** ditambahkan `raster-grid-engine.js` untuk membaca garis tabel yang hanya terwakili oleh strok raster/render PDF. Raster dipakai sebagai sumber geometri saja, tidak pernah dimasukkan sebagai gambar halaman.
12. **Proteksi objek foto:** area gambar PDF asli dimask saat deteksi garis, lalu logo/foto/tanda tangan dipetakan ke sel Word yang memuatnya sebagai objek `ImageRun` individual.
13. **Prioritas geometri:** grid vektor PDF asli dipilih jika cakupan sel/teksnya memadai; deteksi raster menjadi fallback. Ini menjaga `rowSpan`/`columnSpan` yang lebih presisi dan mencegah grid raster mengganti sel gabungan yang valid.

## Evaluasi Word pada fixture

| Fixture | PDF | DOCX di Word | Selisih halaman | Kemiripan RGB |
|---|---:|---:|---:|---:|
| single-column.pdf | 1 | 1 | 0 | 98,11% |
| two-column.pdf | 1 | 1 | 0 | 97,77% |
| ruled-table.pdf | 1 | 1 | 0 | 98,92% |
| merged-cells-table.pdf | 1 | 1 | 0 | 99,09% |
| unruled-table-empty-cells.pdf | 1 | 1 | 0 | 99,30% |
| landscape.pdf | 1 | 1 | 0 | 99,01% |
| rotate-90.pdf | 1 | 1 | 0 | 99,15% |
| cropbox-shifted.pdf | 1 | 1 | 0 | 99,26% |
| styled-text.pdf | 1 | 1 | 0 | 99,69% |
| image-and-text.pdf | 1 | 1 | 0 | 98,79% |
| full-page-background-text.pdf | 1 | 1 | 0 | 86,42% |

Kemiripan di atas dihitung dengan perbandingan RGB sederhana setelah kedua halaman disamakan ukurannya menjadi 256×256 piksel. Itu metrik kasar, bukan SSIM/persepsi visual. Screenshot Word ukuran render penuh telah diperiksa secara manual untuk single-column, two-column, dan ruled-table setelah perbaikan: heading hitam, dua kolom tidak tumpang tindih, dan tinggi baris tabel lebih sesuai sumber. Fixture lain dinilai dengan Word pagination dan metrik pixel harness; tidak semua halaman diperiksa manual per piksel.

Skor background 86,42% memang lebih rendah karena gambar background halaman penuh sengaja tidak dimasukkan ke dokumen editable ketika teks native sudah ada. Solusi yang mempertahankan background persis akan membutuhkan rekonstruksi elemen latar yang dapat diedit; memasukkan screenshot halaman penuh bukan solusi yang dipakai.

## Hasil Uji PDF IndoArsip melalui UI dan Microsoft Word (2 Desember 2026)

Sampel `IndoArsip-Form-Arif-Rahman-Hakim.pdf` berisi 3 halaman formulir. Konversi di UI DocOmni berhasil dengan HTTP 200 dan DOCX berhasil diunduh. DOCX hasil unduhan:

- Ukuran 396.274 byte.
- 3 section Word, 3 tabel Word, 314 paragraf, dan 3 objek gambar asli (logo, foto, tanda tangan).
- Judul formulir dan 5.087 karakter teks dapat dibaca kembali dari DOCX.
- Ekspor ulang melalui Microsoft Word menghasilkan 3 halaman A4; masing-masing halaman dirender dan diperiksa secara visual.
- Tidak ada screenshot halaman PDF yang ditempel sebagai pengganti teks/tabel. Foto/logo/tanda tangan tetap berupa objek gambar individual.

Tata letak sudah jauh lebih terstruktur, tetapi belum identik piksel demi piksel dengan Adobe. Beberapa sel/kolom formulir masih memiliki perbedaan penggabungan atau wrapping, terutama area identitas dan riwayat pekerjaan; ini menjadi sasaran penyempurnaan berikutnya. Satu pesan `404` muncul pada console browser, tetapi tidak ada `pageerror` maupun respons HTTP berstatus gagal yang tertangkap, dan tidak memengaruhi konversi/unduhan.

File hasil akhir disalin ke folder Downloads Windows:

- `C:\\Users\\rhaki\\Downloads\\IndoArsip-Form-Arif-Rahman-Hakim_DocOmni.docx`
- `C:\\Users\\rhaki\\Downloads\\IndoArsip-Form-Arif-Rahman-Hakim_DocOmni-preview.pdf`

## Kendala yang mungkin dihadapi pada PDF nyata

### Kendala isi dan OCR

- PDF hasil scan, foto miring/buram, bayangan, lipatan, resolusi kecil, dan kontras rendah tetap dapat menghasilkan OCR salah. Confidence OCR bukan jaminan kebenaran kata atau nilai angka.
- Pada jalur PDF scan, teks direkonstruksi dari word bounding box Tesseract jika tersedia. Bila TSV/koordinat tidak tersedia, fallback teks per baris dapat kehilangan susunan kolom.
- Jika OCR satu halaman gagal menghasilkan konten editable, konversi dibatalkan dengan pesan halaman yang gagal. Konten tidak disamarkan sebagai halaman screenshot; pengguna harus memperbaiki kualitas sumber atau menjalankan OCR terpisah.
- Tulisan vertikal, teks melengkung, tulisan tangan, superscript/subscript, simbol matematika, karakter sangat rapat, dan bahasa/alfabet di luar dukungan model dapat turun akurasinya.

### Kendala tata letak

- Kolom sederhana yang terdeteksi XY-cut kini diubah menjadi dua sel Word tanpa garis. Kolom bersarang, kolom yang berubah di tengah halaman, sidebar, teks mengambang, callout, dan urutan baca majalah masih dapat membutuhkan aturan khusus.
- Tabel bergaris menggunakan garis vektor asli bila lengkap, atau fallback garis raster lokal untuk border parsial. Garis tipis yang putus, foto yang menutupi border, header bertingkat, sel gabungan tidak beraturan, dan tabel lintas halaman masih memerlukan peninjauan.
- Tabel tanpa garis berpotensi salah diklasifikasikan ketika alignment angka/teks kebetulan menyerupai kolom. Hasil perlu ditinjau terhadap PDF sumber.
- Header/footer berulang, nomor halaman, footnote, watermark, stempel, tanda tangan, checkbox, field form, anotasi, hyperlink, dan struktur dokumen legal kompleks belum dijamin identik.
- Grafik vektor dekoratif, logo berbasis path, clipping path, soft mask, transparency group, dan background tidak semuanya dipulihkan sebagai objek editable.
- Font custom/embedded dan warna teks PDF belum dipetakan lengkap. Font yang hilang di komputer penerima dapat mengubah wrap dan pagination. Saat ini keluarga font umum dipetakan; warna heading default hitam ketika metadata warna sumber belum tersedia.

### Kendala kompatibilitas Word dan operasional

- Word dan LibreOffice dapat berbeda dalam font metrics, pagination, line spacing, tabel, dan gambar. Hasil final perlu diperiksa pada aplikasi/versi Office yang dipakai penerima.
- Printer default, font yang terpasang, template Normal.dotm, dan setting Word lokal dapat mengubah page break meskipun DOCX valid.
- Halaman PDF yang diputar dinormalisasi ke bidang media asli supaya teks dapat dibaca/edit. Orientasi tampilan 90° dari viewer PDF tidak dipertahankan persis.
- Proses konversi dibatasi jumlah halaman render (saat ini maksimum 40 halaman dalam jalur terkait) dan batas ukuran/jumlah gambar untuk menjaga memori. Dokumen besar sebaiknya dipecah.
- Evaluasi 11 fixture sintetis belum mewakili semua PDF dunia nyata. Sebelum dipakai untuk arsip/legal/keuangan, perlu uji pada sampel organisasi yang beragam dan pemeriksaan manusia.

## File utama

- `pdf-render-engine.js` — ekstraksi geometri teks, viewport, path vektor, dan gambar PDF.
- `layout-rebuild-engine.js` — rekonstruksi paragraf/kolom/tabel, style, dan serialisasi DOCX/PPTX.
- `layout-converter.js` — orkestrasi konversi PDF/gambar dan OCR halaman scan.
- `raster-grid-engine.js` — deteksi batas grid tabel dari render lokal dengan masking area gambar sumber.
- `test/raster-grid-engine.test.js` — regresi garis tabel parsial di dekat area foto.
- `scripts/eval-convert.js` — evaluasi struktural/pixel dengan Word atau LibreOffice.
- `scripts/render-docx-with-word.ps1` — ekspor DOCX → PDF melalui Microsoft Word COM untuk evaluasi.
- `test/pdf-eval-harness.test.js` — regresi layout PDF, termasuk kolom, warna heading, tinggi baris, rotasi, CropBox, gambar, dan merged cells.
- `test/fixtures/pdf/` — fixture evaluasi.
- `eval-baseline.json` — baseline awal yang dipertahankan.

## Status Git

Branch tetap `main`. Tidak ada commit, push, atau deployment. Working tree sudah memiliki banyak perubahan dari pekerjaan sebelum audit ini; perubahan tersebut dipertahankan, tidak di-reset. Perubahan khusus audit ini belum di-commit sehingga dapat ditinjau bersama perubahan yang sudah ada.
