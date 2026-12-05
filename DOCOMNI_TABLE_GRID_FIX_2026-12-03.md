# DocOmni PDF → DOCX — Perbaikan Grid Tabel
Tanggal: 3 Desember 2026

## Ringkasan perubahan
- Detektor raster sekarang menangkap garis horizontal parsial yang memisahkan subkolom/baris, dengan syarat ujung garis sejajar pada garis vertikal grid dan memiliki kontinuitas piksel memadai.
- Area gambar sumber dimask saat deteksi, sehingga detail gelap di foto/logo/tanda tangan tidak dianggap border.
- Konverter membandingkan grid dasar dengan grid yang sudah diperluas. Grid dasar yang valid dipertahankan; garis parsial dipilih ketika kandidat ekspansi valid dan menambah setidaknya 25% sel yang dapat direkonstruksi (atau grid dasar tidak valid).
- Tabel yang memakai garis parsial mendapat tinggi minimum baris 98% dari geometri sumber dengan aturan Word ATLEAST, sehingga Word masih boleh memperbesar baris bila konten membutuhkan ruang.
- Jarak footer section disetel 0 karena nomor halaman dibuat sebagai paragraf editable berdasarkan posisi PDF.

## Hasil uji
- Suite penuh `npm test`: **151 pass, 0 fail, 0 skipped**, durasi 376.184 ms (sekitar 6 menit 16 detik).
- Uji terarah layout/grid: **41 pass, 0 fail**, termasuk regresi garis parsial dan sel gabungan vertikal.
- Uji UI IndoArsip: HTTP 200, API success, tidak ada page error, console error, atau HTTP error.
- DOCX: 3 tabel Word, 362 paragraf, 3 objek gambar individual, 3 section; 5.154 karakter teks dapat diekstrak kembali.
- Ekspor melalui Microsoft Word: **3 halaman A4**. Ketiga halaman dirender dan diperiksa secara visual; nomor halaman 1–3, 2–3, dan 3–3 masing-masing berada pada halaman yang benar.
- Halaman 2: subkolom DARI/SAMPAI dan AWAL/AKHIR terpisah; sel rincian perusahaan tetap tergabung vertikal.
- Tidak ada screenshot halaman penuh yang disisipkan sebagai pengganti teks/tabel.
- `node --check` untuk `raster-grid-engine.js`, `layout-converter.js`, dan `layout-rebuild-engine.js` lulus. `git diff --check` exit code 0; yang tersisa hanya peringatan normalisasi akhir baris LF→CRLF pada working copy Windows.

## Batasan
- Tata letak masih belum pixel-identical dengan Adobe; beberapa sel formulir identitas dan dokumen padat masih berbeda pada wrapping atau detail penggabungan.
- Hasil tetap perlu diperiksa oleh pengguna sebelum dijadikan arsip final/legal.
- Tidak ada commit, push, atau deployment. Working tree dibiarkan untuk peninjauan.

## File hasil
- IndoArsip-Form-Arif-Rahman-Hakim_DocOmni.docx
- IndoArsip-Form-Arif-Rahman-Hakim_DocOmni-preview.pdf
