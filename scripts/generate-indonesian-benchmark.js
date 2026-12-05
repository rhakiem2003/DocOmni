const fs = require('node:fs/promises');
const path = require('node:path');
const PDFDocument = require('pdfkit');
const { renderPdfPages } = require('../pdf-render-engine');

const ROOT = path.join(__dirname, '..');
const FIXTURE_DIR = path.join(ROOT, 'test', 'fixtures', 'indonesian-documents');
const META_PATH = path.join(FIXTURE_DIR, 'manifest.json');

function addText(doc, value, x, y, width, size = 9, bold = false, options = {}) {
  doc.font(bold ? 'Helvetica-Bold' : 'Helvetica')
    .fontSize(size)
    .fillColor(options.color || '#202020')
    .text(String(value ?? ''), x, y, {
      width,
      height: options.height,
      lineGap: options.lineGap ?? 1,
      align: options.align || 'left',
      lineBreak: options.lineBreak !== false
    });
}

function line(doc, x1, y1, x2, y2, color = '#686868', width = 0.55) {
  doc.lineWidth(width).strokeColor(color).moveTo(x1, y1).lineTo(x2, y2).stroke();
}

function addHeader(doc, title, subtitle = 'DOKUMEN SIMULASI - DATA UJI') {
  doc.addPage({ size: 'A4', margin: 0 });
  doc.rect(0, 0, 595, 15).fill('#304b63');
  addText(doc, 'ARSIP CONTOH / BENCHMARK DOCOMNI', 42, 27, 510, 8, true, { color: '#536b80' });
  addText(doc, title, 42, 47, 510, 18, true);
  addText(doc, subtitle, 42, 70, 510, 8, false, { color: '#666666' });
  line(doc, 42, 88, 553, 88, '#304b63', 1);
}

function addFooter(doc, pageLabel) {
  // Fixture provenance is already stated in the top header; avoid a trailing
  // body paragraph that may flow to a spurious page in reconstructed DOCX.
  void doc;
  void pageLabel;
}

function drawTable(doc, x, y, widths, rows, options = {}) {
  const heights = options.heights || rows.map((_, i) => i === 0 ? 28 : 26);
  let top = y;
  const totalWidth = widths.reduce((a, b) => a + b, 0);
  for (let r = 0; r < rows.length; r++) {
    const height = heights[r] || 26;
    let left = x;
    for (let c = 0; c < widths.length; c++) {
      if (r === 0 && options.headerFill !== false) {
        doc.rect(left, top, widths[c], height).fill('#e8edf2');
      }
      doc.rect(left, top, widths[c], height).lineWidth(0.45).strokeColor('#8c969f').stroke();
      const value = rows[r][c] ?? '';
      addText(doc, value, left + 5, top + 6, widths[c] - 10, options.fontSize || 8.2,
        r === 0 || options.boldCells?.some(pair => pair[0] === r && pair[1] === c),
        { height: height - 8, lineGap: 0.5 });
      left += widths[c];
    }
    top += height;
  }
  return { bottom: top, width: totalWidth };
}

async function savePdf(filename, build) {
  const doc = new PDFDocument({ autoFirstPage: false, compress: true });
  const chunks = [];
  doc.on('data', chunk => chunks.push(chunk));
  const done = new Promise((resolve, reject) => {
    doc.on('end', resolve);
    doc.on('error', reject);
  });
  build(doc);
  doc.end();
  await done;
  const output = Buffer.concat(chunks);
  await fs.writeFile(path.join(FIXTURE_DIR, filename), output);
  return output;
}

async function createLetter() {
  return savePdf('surat-dinas-id.pdf', doc => {
    addHeader(doc, 'SURAT EDARAN', 'CONTOH TATA NASKAH DINAS - FORMAT SURAT');
    addText(doc, 'INSTANSI CONTOH NUSANTARA', 42, 104, 511, 13, true, { align: 'center' });
    addText(doc, 'Jl. Merdeka No. 10, Kota Contoh, Indonesia', 42, 122, 511, 8, false, { align: 'center' });
    line(doc, 42, 140, 553, 140, '#333333', 1.4);
    addText(doc, 'Nomor       : 012/SE/OPS/XI/2026', 60, 158, 360, 9);
    addText(doc, 'Sifat           : Penting', 60, 176, 360, 9);
    addText(doc, 'Lampiran   : 1 (satu) berkas', 60, 194, 360, 9);
    addText(doc, 'Perihal       : Penyesuaian Jadwal Pengiriman', 60, 212, 470, 9, true);
    addText(doc, 'Kota Contoh, 2 Desember 2026', 355, 158, 195, 9, false, { align: 'right' });
    addText(doc, 'Yth. Kepala Bagian Operasional', 60, 252, 475, 9);
    addText(doc, 'di Tempat', 60, 268, 475, 9);
    addText(doc, 'Dengan hormat,', 60, 306, 475, 9);
    const body = [
      '1. Dalam rangka meningkatkan ketepatan layanan dan pengendalian distribusi, diperlukan penyesuaian jadwal pengiriman untuk periode Desember 2026.',
      '2. Setiap unit diminta menyampaikan rencana pengiriman, nama penerima, jumlah koli, berat, serta alamat tujuan paling lambat satu hari kerja sebelum keberangkatan.',
      '3. Perubahan jadwal harus dicatat dalam lembar pemantauan dan dikonfirmasi kepada penerima. Dokumen pendukung disimpan bersama bukti serah terima.',
      'Demikian disampaikan untuk dilaksanakan dengan penuh tanggung jawab. Atas perhatian dan kerja sama Saudara, kami ucapkan terima kasih.'
    ];
    let y = 330;
    for (const paragraph of body) {
      addText(doc, paragraph, 60, y, 475, 9.2, false, { lineGap: 3 });
      y = doc.y + 12;
    }
    addText(doc, 'Kepala Bagian Operasional,', 345, 610, 205, 9);
    addText(doc, '( tanda tangan )', 345, 650, 205, 8, false, { color: '#777777' });
    addText(doc, 'R. Pratama', 345, 682, 205, 9, true);
    addText(doc, 'Tembusan:', 60, 710, 100, 8, true);
    addText(doc, '1. Direktur Administrasi\\n2. Arsip', 60, 724, 220, 8);
    addFooter(doc, 'Halaman 1');
  });
}

async function createForm() {
  return savePdf('formulir-administrasi-id.pdf', doc => {
    addHeader(doc, 'FORMULIR PERMOHONAN ADMINISTRASI', 'Nomor Formulir: ADM-01 / Revisi 02');
    addText(doc, 'Petunjuk: Isi dengan huruf cetak. Beri tanda silang pada pilihan yang sesuai.', 42, 104, 511, 8.5);
    addText(doc, 'A. DATA PEMOHON', 42, 132, 511, 10, true);
    const fields = [
      ['Nama lengkap', 'Tempat / tanggal lahir'],
      ['Nomor identitas', 'Nomor telepon'],
      ['Alamat domisili', 'Alamat email'],
      ['Unit kerja', 'Jabatan']
    ];
    let y = 158;
    for (const pair of fields) {
      for (let c = 0; c < 2; c++) {
        const x = c === 0 ? 42 : 304;
        addText(doc, pair[c], x, y, 240, 8, true);
        line(doc, x, y + 25, x + 238, y + 25, '#697783', 0.55);
      }
      y += 49;
    }
    addText(doc, 'B. JENIS PERMOHONAN', 42, 364, 511, 10, true);
    const choices = ['Surat keterangan', 'Perubahan data', 'Salinan dokumen', 'Lainnya'];
    for (let i = 0; i < choices.length; i++) {
      const x = 48 + (i % 2) * 250;
      const yy = 390 + Math.floor(i / 2) * 28;
      doc.rect(x, yy, 10, 10).lineWidth(0.7).strokeColor('#3f4c56').stroke();
      addText(doc, choices[i], x + 18, yy, 220, 8.5);
    }
    addText(doc, 'C. RINCIAN PERMOHONAN', 42, 454, 511, 10, true);
    addText(doc, 'Uraian / alasan permohonan:', 48, 480, 490, 8, true);
    for (let i = 0; i < 4; i++) line(doc, 48, 507 + i * 25, 545, 507 + i * 25, '#88939b', 0.45);
    addText(doc, 'D. DOKUMEN PENDUKUNG', 42, 620, 511, 10, true);
    drawTable(doc, 42, 645, [35, 280, 120, 76], [
      ['No.', 'Nama dokumen', 'Tersedia', 'Catatan'],
      ['1', 'Identitas pemohon', 'Ya / Tidak', ''],
      ['2', 'Surat pengantar', 'Ya / Tidak', ''],
      ['3', 'Dokumen pendukung lain', 'Ya / Tidak', '']
    ], { heights: [24, 26, 26, 26], fontSize: 7.7 });
    addFooter(doc, 'Halaman 1 dari 2');

    addHeader(doc, 'PERNYATAAN PEMOHON', 'Lampiran Formulir ADM-01');
    addText(doc, 'Saya menyatakan bahwa seluruh informasi dan dokumen yang disampaikan dalam formulir ini benar, lengkap, dan dapat dipertanggungjawabkan.', 48, 125, 495, 10, false, { lineGap: 5 });
    addText(doc, 'Saya bersedia melengkapi data apabila terdapat kekurangan dan memahami bahwa permohonan diproses sesuai ketentuan layanan.', 48, 184, 495, 10, false, { lineGap: 5 });
    addText(doc, 'Kota Contoh, ................................ 2026', 315, 285, 230, 9);
    addText(doc, 'Pemohon,', 390, 315, 150, 9);
    doc.rect(385, 350, 140, 78).lineWidth(0.6).strokeColor('#7c8790').stroke();
    addText(doc, 'Tanda tangan / meterai bila diperlukan', 391, 385, 128, 7, false, { color: '#6b7379', align: 'center' });
    line(doc, 360, 454, 545, 454, '#555555', 0.6);
    addText(doc, 'Nama jelas: ................................................', 360, 465, 185, 8);
    addText(doc, 'UNTUK PETUGAS', 48, 555, 490, 10, true);
    drawTable(doc, 48, 580, [125, 370], [
      ['Pemeriksaan', 'Catatan petugas'],
      ['Kelengkapan', ''],
      ['Verifikasi', ''],
      ['Keputusan', 'Diterima / Perlu perbaikan / Ditolak']
    ], { heights: [28, 42, 42, 42], fontSize: 8 });
    addText(doc, 'Tanggal penerimaan: ............................    Nomor agenda: ............................', 48, 770, 495, 8);
    addFooter(doc, 'Halaman 2 dari 2');
  });
}

async function createPaper() {
  return savePdf('makalah-id.pdf', doc => {
    addHeader(doc, 'PENGELOLAAN ARSIP DIGITAL PADA ORGANISASI', 'MAKALAH / KAJIAN ADMINISTRASI - EDISI SIMULASI');
    addText(doc, 'Dina Puspita¹, Bima Santoso²', 42, 108, 511, 9, true, { align: 'center' });
    addText(doc, '¹Program Studi Administrasi; ²Pusat Dokumentasi Contoh', 42, 125, 511, 8, false, { align: 'center' });
    addText(doc, 'ABSTRAK', 42, 165, 511, 10, true);
    addText(doc, 'Pengelolaan arsip digital membutuhkan tata kelola klasifikasi, penyimpanan, retensi, dan pengendalian akses yang konsisten. Kajian ini membahas alur kerja arsip pada organisasi menengah melalui pendekatan deskriptif. Hasil kajian menunjukkan bahwa metadata baku, penamaan berkas, dan pencatatan perubahan membantu meningkatkan keterlacakan dokumen.', 42, 185, 511, 9, false, { lineGap: 3 });
    addText(doc, 'Kata kunci: arsip digital, metadata, retensi, klasifikasi', 42, 270, 511, 8.5);
    addText(doc, '1. PENDAHULUAN', 42, 315, 511, 10, true);
    addText(doc, 'Dokumen organisasi berasal dari proses administrasi, transaksi, korespondensi, dan pelaporan. Pertumbuhan jumlah berkas menimbulkan kebutuhan terhadap struktur penyimpanan yang dapat ditelusuri. Arsip yang tidak mempunyai metadata memadai akan sulit ditemukan kembali, terutama ketika dokumen digunakan lintas unit.', 42, 336, 511, 9, false, { lineGap: 3 });
    addText(doc, '2. TINJAUAN PUSTAKA', 42, 420, 511, 10, true);
    addText(doc, 'Siklus arsip meliputi penciptaan, penggunaan, pemeliharaan, penyusutan, dan penyimpanan permanen. Klasifikasi harus menggambarkan fungsi organisasi, bukan sekadar jenis ekstensi berkas. Retensi ditetapkan berdasarkan nilai guna dan ketentuan yang berlaku.', 42, 441, 511, 9, false, { lineGap: 3 });
    addFooter(doc, 'Halaman 1 dari 3');

    addHeader(doc, 'MAKALAH - METODE DAN HASIL', 'PENGELOLAAN ARSIP DIGITAL');
    addText(doc, '3. METODE PENELITIAN', 42, 108, 511, 10, true);
    const leftText = [
      'Penelitian menggunakan pendekatan deskriptif dengan tiga tahap. Pertama, memetakan jenis dokumen dan unit pencipta. Kedua, meninjau kelengkapan metadata pada sampel berkas. Ketiga, menyusun rekomendasi pengelolaan untuk proses penerimaan dan peminjaman arsip.',
      'Data contoh dikelompokkan menurut fungsi administrasi, keuangan, operasional, dan sumber daya manusia. Setiap kategori diperiksa berdasarkan identitas dokumen, tanggal, pemilik proses, tingkat akses, serta masa simpan.',
      'Keterbatasan kajian terdapat pada ukuran sampel dan variasi format yang belum mencakup seluruh aplikasi organisasi.'
    ];
    const rightText = [
      '4. HASIL DAN PEMBAHASAN',
      'Hasil peninjauan menunjukkan bahwa penamaan berkas yang konsisten mempermudah pencarian. Metadata minimum yang disarankan meliputi nomor dokumen, tanggal, subjek, unit pencipta, status, dan lokasi penyimpanan.',
      'Pengendalian versi perlu memisahkan berkas kerja, berkas final, dan salinan distribusi. Catatan perubahan membantu memastikan pengguna mengetahui dokumen yang berlaku.',
      '5. KESIMPULAN',
      'Tata kelola arsip digital perlu menggabungkan klasifikasi, metadata, retensi, dan kontrol akses. Penerapan bertahap disertai evaluasi berkala lebih mudah dipelihara.'
    ];
    let yL = 140;
    for (const paragraph of leftText) {
      addText(doc, paragraph, 42, yL, 245, 8.3, false, { lineGap: 2.4 });
      yL = doc.y + 15;
    }
    let yR = 140;
    for (let i = 0; i < rightText.length; i++) {
      const heading = i === 0 || i === 3;
      addText(doc, rightText[i], 307, yR, 245, heading ? 9.2 : 8.3, heading, { lineGap: 2.4 });
      yR = doc.y + (heading ? 10 : 15);
    }
    addFooter(doc, 'Halaman 2 dari 3');

    addHeader(doc, 'DAFTAR PUSTAKA DAN LAMPIRAN', 'PENGELOLAAN ARSIP DIGITAL');
    addText(doc, 'DAFTAR PUSTAKA', 48, 122, 490, 10, true);
    const references = [
      'Arsip Nasional Republik Indonesia. (2016). Pedoman Pengelolaan Arsip Dinamis.',
      'International Organization for Standardization. (2016). ISO 15489-1: Information and documentation - Records management.',
      'Kementerian Pendayagunaan Aparatur Negara. (2020). Pedoman Tata Naskah Dinas.',
      'Sutrisno, A. (2022). Metadata dan temu kembali informasi pada arsip digital. Jurnal Administrasi, 8(2), 41-55.',
      'Wibowo, R. (2024). Pengendalian versi dokumen pada organisasi layanan. Kajian Informasi, 5(1), 12-25.'
    ];
    let y = 150;
    for (const item of references) {
      addText(doc, item, 58, y, 470, 9, false, { lineGap: 2 });
      y = doc.y + 17;
    }
    addText(doc, 'LAMPIRAN A. CONTOH METADATA', 48, 340, 490, 10, true);
    drawTable(doc, 48, 368, [145, 350], [
      ['Elemen', 'Contoh nilai'],
      ['Nomor dokumen', 'ADM/ARSIP/2026/014'],
      ['Tanggal', '02 Desember 2026'],
      ['Unit pencipta', 'Bagian Administrasi'],
      ['Klasifikasi', 'Administrasi umum'],
      ['Retensi', '5 tahun setelah penutupan berkas']
    ], { heights: [28, 32, 32, 32, 32, 38], fontSize: 8.2 });
    addFooter(doc, 'Halaman 3 dari 3');
  });
}

async function createFinancialReport() {
  return savePdf('laporan-keuangan-id.pdf', doc => {
    addHeader(doc, 'LAPORAN KEUANGAN INTERNAL', 'PT CONTOH DISTRIBUSI - PERIODE TAHUN 2026');
    addText(doc, 'NERACA PER 31 DESEMBER 2026', 42, 108, 510, 10, true, { align: 'center' });
    addText(doc, '(Dalam Rupiah)', 42, 125, 510, 8, false, { align: 'center' });
    drawTable(doc, 42, 152, [265, 95, 95, 74], [
      ['Uraian', 'Catatan', '2026', '2025'],
      ['ASET', '', '', ''],
      ['Kas dan setara kas', '3', '425.000.000', '380.000.000'],
      ['Piutang usaha', '4', '215.500.000', '198.000.000'],
      ['Persediaan', '5', '162.000.000', '174.500.000'],
      ['Aset tetap - bersih', '6', '890.000.000', '820.000.000'],
      ['TOTAL ASET', '', '1.692.500.000', '1.572.500.000'],
      ['LIABILITAS', '', '', ''],
      ['Utang usaha', '7', '142.500.000', '160.000.000'],
      ['Utang pajak', '8', '35.000.000', '29.500.000'],
      ['TOTAL LIABILITAS', '', '177.500.000', '189.500.000'],
      ['EKUITAS', '', '', ''],
      ['Modal disetor', '9', '1.100.000.000', '1.100.000.000'],
      ['Saldo laba', '10', '415.000.000', '283.000.000'],
      ['TOTAL LIABILITAS DAN EKUITAS', '', '1.692.500.000', '1.572.500.000']
    ], { heights: [28, 23, 27, 27, 27, 27, 30, 23, 27, 27, 30, 23, 27, 27, 32], fontSize: 7.6 });
    addText(doc, 'Disusun oleh: Bagian Keuangan     Diperiksa: Manajer Administrasi', 42, 655, 511, 8);
    addText(doc, 'Catatan: angka pada dokumen ini adalah data sintetis untuk benchmark, bukan laporan perusahaan aktual.', 42, 680, 511, 8, false, { color: '#666666' });
    addFooter(doc, 'Halaman 1 dari 2');

    addHeader(doc, 'LAPORAN OPERASIONAL DAN ARUS KAS', 'PT CONTOH DISTRIBUSI - TAHUN YANG BERAKHIR 31 DESEMBER 2026');
    addText(doc, 'LAPORAN OPERASIONAL', 42, 112, 511, 10, true, { align: 'center' });
    drawTable(doc, 42, 138, [330, 100, 99], [
      ['Uraian', 'Catatan', '2026'],
      ['Pendapatan usaha', '11', '2.850.000.000'],
      ['Beban pokok jasa', '12', '(1.620.000.000)'],
      ['Laba bruto', '', '1.230.000.000'],
      ['Beban operasional', '13', '(820.000.000)'],
      ['Laba usaha', '', '410.000.000'],
      ['Beban keuangan', '14', '(35.000.000)'],
      ['Laba sebelum pajak', '', '375.000.000'],
      ['Beban pajak', '15', '(82.500.000)'],
      ['LABA BERSIH TAHUN BERJALAN', '', '292.500.000']
    ], { heights: [25, 25, 25, 25, 25, 25, 25, 25, 25, 29], fontSize: 7.9 });
    addText(doc, 'LAPORAN ARUS KAS - RINGKASAN', 42, 450, 511, 10, true, { align: 'center' });
    drawTable(doc, 42, 476, [360, 169], [
      ['Uraian', '2026'],
      ['Arus kas dari aktivitas operasi', '315.000.000'],
      ['Arus kas dari aktivitas investasi', '(95.000.000)'],
      ['Arus kas dari aktivitas pendanaan', '(130.000.000)'],
      ['Kenaikan bersih kas', '90.000.000'],
      ['Saldo kas awal tahun', '380.000.000'],
      ['SALDO KAS AKHIR TAHUN', '470.000.000']
    ], { heights: [25, 25, 25, 25, 25, 25, 29], fontSize: 8 });
    addText(doc, 'Seluruh nominal menggunakan format Rupiah. Angka dalam tanda kurung menunjukkan pengurang atau arus kas keluar.', 42, 690, 510, 8);
    addFooter(doc, 'Halaman 2 dari 2');
  });
}

async function createBankStatement() {
  return savePdf('rekening-koran-id.pdf', doc => {
    addHeader(doc, 'REKENING KORAN', 'BANK CONTOH - PRODUK SIMULASI / BUKAN REKENING AKTUAL');
    addText(doc, 'Nama pemilik rekening : NASABAH DEMO', 42, 108, 300, 9, true);
    addText(doc, 'Nomor rekening : XXXX-XXXX-3210', 42, 126, 300, 9);
    addText(doc, 'Periode : 01 Oktober 2026 s.d. 31 Oktober 2026', 42, 144, 400, 9);
    addText(doc, 'Mata uang : IDR', 42, 162, 200, 9);
    drawTable(doc, 42, 194, [120, 190, 68, 68, 65], [
      ['Tanggal', 'Uraian transaksi', 'Debit', 'Kredit', 'Saldo'],
      ['01/10/2026', 'SALDO AWAL', '-', '-', '125.000.000'],
      ['02/10/2026', 'Transfer masuk - Pelanggan A', '-', '18.500.000', '143.500.000'],
      ['03/10/2026', 'Pembayaran vendor logistik', '12.750.000', '-', '130.750.000'],
      ['05/10/2026', 'Biaya administrasi', '25.000', '-', '130.725.000'],
      ['07/10/2026', 'Setoran tunai', '-', '7.000.000', '137.725.000'],
      ['09/10/2026', 'Pembelian perlengkapan', '3.250.000', '-', '134.475.000'],
      ['11/10/2026', 'Transfer masuk - Pelanggan B', '-', '22.000.000', '156.475.000'],
      ['14/10/2026', 'Pembayaran bahan bakar', '4.800.000', '-', '151.675.000'],
      ['17/10/2026', 'Pembayaran vendor gudang', '15.000.000', '-', '136.675.000'],
      ['20/10/2026', 'Transfer masuk - Pelanggan C', '-', '12.500.000', '149.175.000']
    ], { heights: [28, 29, 34, 34, 29, 29, 34, 29, 29, 29, 34], fontSize: 7.1 });
    addText(doc, 'Saldo berjalan mencerminkan transaksi yang tercatat sampai tanggal pada setiap baris.', 42, 625, 510, 8);
    addFooter(doc, 'Halaman 1 dari 2');

    addHeader(doc, 'REKENING KORAN - LANJUTAN', 'BANK CONTOH - PERIODE OKTOBER 2026');
    addText(doc, 'Nomor rekening : XXXX-XXXX-3210     Nama : NASABAH DEMO', 42, 108, 510, 9);
    drawTable(doc, 42, 146, [120, 190, 68, 68, 65], [
      ['Tanggal', 'Uraian transaksi', 'Debit', 'Kredit', 'Saldo'],
      ['22/10/2026', 'Pembayaran sewa kendaraan', '8.000.000', '-', '141.175.000'],
      ['24/10/2026', 'Transfer masuk - Pelanggan D', '-', '31.250.000', '172.425.000'],
      ['25/10/2026', 'Pembayaran listrik dan internet', '1.850.000', '-', '170.575.000'],
      ['27/10/2026', 'Pembayaran upah operasional', '21.000.000', '-', '149.575.000'],
      ['29/10/2026', 'Transfer masuk - Pelanggan E', '-', '9.750.000', '159.325.000'],
      ['30/10/2026', 'Biaya layanan rekening', '50.000', '-', '159.275.000'],
      ['31/10/2026', 'SALDO AKHIR', '-', '-', '159.275.000']
    ], { heights: [28, 34, 34, 34, 34, 34, 34, 30], fontSize: 7.3 });
    addText(doc, 'Ringkasan:', 42, 490, 120, 9, true);
    drawTable(doc, 42, 516, [250, 261], [
      ['Keterangan', 'Jumlah (IDR)'],
      ['Total debit', '67.725.000'],
      ['Total kredit', '101.000.000'],
      ['Saldo awal', '125.000.000'],
      ['Saldo akhir', '159.275.000']
    ], { heights: [27, 27, 27, 27, 29], fontSize: 8 });
    addText(doc, 'Dokumen simulasi. Tidak terhubung dengan bank atau rekening nasabah sebenarnya.', 42, 685, 510, 8, false, { color: '#666666' });
    addFooter(doc, 'Halaman 2 dari 2');
  });
}

async function createInvoice() {
  return savePdf('faktur-invoice-id.pdf', doc => {
    addHeader(doc, 'INVOICE SIMULASI', 'BUKAN FAKTUR PAJAK RESMI - DATA SINTETIS');
    addText(doc, 'PT CONTOH NIAGA', 42, 112, 240, 13, true);
    addText(doc, 'Jl. Perdagangan No. 8, Kota Contoh', 42, 132, 250, 8);
    addText(doc, 'Email: billing@contoh.invalid', 42, 148, 250, 8);
    addText(doc, 'Nomor Invoice: INV-2026-017', 345, 112, 208, 9, true, { align: 'right' });
    addText(doc, 'Tanggal: 02 Desember 2026', 345, 130, 208, 8, false, { align: 'right' });
    addText(doc, 'Jatuh tempo: 16 Desember 2026', 345, 146, 208, 8, false, { align: 'right' });
    line(doc, 42, 178, 553, 178, '#52697d', 1);
    addText(doc, 'DITAGIHKAN KEPADA', 42, 196, 220, 8, true);
    addText(doc, 'PT NUSANTARA DEMO', 42, 216, 250, 10, true);
    addText(doc, 'Jl. Industri Blok C-12, Kota Contoh', 42, 234, 250, 8);
    addText(doc, 'NPWP: 00.000.000.0-000.000 (placeholder)', 42, 250, 300, 8);
    addText(doc, 'Rincian barang dan jasa', 42, 292, 511, 10, true);
    drawTable(doc, 42, 318, [34, 230, 48, 85, 55, 59], [
      ['No.', 'Deskripsi', 'Qty', 'Harga satuan', 'Diskon', 'Jumlah'],
      ['1', 'Jasa pengiriman reguler', '12', '125.000', '50.000', '1.450.000'],
      ['2', 'Biaya penanganan barang', '4', '75.000', '0', '300.000'],
      ['3', 'Kemasan tambahan', '10', '15.000', '0', '150.000']
    ], { heights: [29, 43, 43, 43], fontSize: 7.5 });
    drawTable(doc, 315, 510, [140, 96], [
      ['Ringkasan', 'Rupiah'],
      ['Subtotal', '1.900.000'],
      ['Diskon', '(50.000)'],
      ['Dasar pengenaan', '1.850.000'],
      ['PPN simulasi 11%', '203.500'],
      ['TOTAL TAGIHAN', '2.053.500']
    ], { heights: [26, 25, 25, 25, 25, 31], fontSize: 7.6 });
    addText(doc, 'Pembayaran melalui transfer ke rekening perusahaan. Cantumkan nomor invoice pada berita transfer.', 42, 700, 510, 8, false, { lineGap: 2 });
    addText(doc, 'Hormat kami, Bagian Penagihan', 42, 744, 250, 8, true);
    addFooter(doc, 'Halaman 1');
  });
}

async function createDeliveryNote() {
  return savePdf('surat-jalan-id.pdf', doc => {
    addHeader(doc, 'SURAT JALAN BARANG', 'BUKTI PENGANTARAN DAN SERAH TERIMA - SIMULASI');
    addText(doc, 'No. Surat Jalan: SJ-2026-0087', 42, 110, 265, 10, true);
    addText(doc, 'Tanggal: 02 Desember 2026', 340, 110, 213, 9, false, { align: 'right' });
    addText(doc, 'PENGIRIM', 42, 152, 245, 8, true);
    addText(doc, 'PT CONTOH DISTRIBUSI\\nJl. Gudang Raya No. 4, Kota Contoh\\nKontak: 021-555-0101', 42, 170, 245, 8);
    addText(doc, 'PENERIMA', 310, 152, 245, 8, true);
    addText(doc, 'PT TOKO NUSANTARA DEMO\\nJl. Niaga Utama No. 20, Kota Tujuan\\nKontak: 021-555-0202', 310, 170, 245, 8);
    line(doc, 42, 238, 553, 238, '#73808b', 0.6);
    addText(doc, 'Tujuan pengiriman: Gudang Penerima - Kota Tujuan', 42, 254, 511, 8.5);
    addText(doc, 'Nomor kendaraan: B 1234 XYZ       Pengemudi: S. Nugraha       Jenis layanan: Reguler', 42, 273, 511, 8.1);
    addText(doc, 'DAFTAR BARANG', 42, 315, 511, 10, true);
    drawTable(doc, 42, 342, [38, 220, 65, 75, 95, 18], [
      ['No.', 'Nama barang', 'Koli', 'Berat (kg)', 'Keterangan', ''],
      ['1', 'Dokumen arsip dalam boks', '4', '32,5', 'Tidak mudah pecah', ''],
      ['2', 'Perlengkapan kantor', '3', '18,0', 'Kemasan tertutup', ''],
      ['3', 'Perangkat jaringan', '2', '12,0', 'Perlu penanganan', '']
    ], { heights: [28, 42, 42, 42], fontSize: 7.6 });
    addText(doc, 'Catatan pengiriman:', 42, 548, 500, 8, true);
    line(doc, 42, 578, 553, 578, '#89939b', 0.45);
    line(doc, 42, 604, 553, 604, '#89939b', 0.45);
    addText(doc, 'Total koli: 9             Total berat: 62,5 kg', 42, 624, 511, 9, true);
    addText(doc, 'PENGIRIM', 58, 680, 135, 8, true, { align: 'center' });
    addText(doc, 'PENGEMUDI', 230, 680, 135, 8, true, { align: 'center' });
    addText(doc, 'PENERIMA', 405, 680, 135, 8, true, { align: 'center' });
    line(doc, 58, 746, 193, 746, '#555555', 0.6);
    line(doc, 230, 746, 365, 746, '#555555', 0.6);
    line(doc, 405, 746, 540, 746, '#555555', 0.6);
    addText(doc, 'Nama / tanggal', 58, 753, 135, 7, false, { align: 'center' });
    addText(doc, 'Nama / tanggal', 230, 753, 135, 7, false, { align: 'center' });
    addText(doc, 'Nama / tanggal', 405, 753, 135, 7, false, { align: 'center' });
    addFooter(doc, 'Halaman 1');
  });
}

async function createScannedCopy(sourceName, scanName, options = {}) {
  const source = await fs.readFile(path.join(FIXTURE_DIR, sourceName));
  const rendered = await renderPdfPages(source, {
    renderAllPages: true,
    scale: options.scale || 1.8,
    maxDimension: 1800,
    maxPixels: 3000000
  });
  if (!rendered.pages.length || rendered.pages.some(page => !page.image)) {
    throw new Error('Tidak semua halaman berhasil dirender untuk membuat scan: ' + sourceName);
  }
  const doc = new PDFDocument({ autoFirstPage: false, compress: true });
  const chunks = [];
  doc.on('data', chunk => chunks.push(chunk));
  const done = new Promise((resolve, reject) => {
    doc.on('end', resolve);
    doc.on('error', reject);
  });
  for (const page of rendered.pages) {
    const width = Number(page.widthPoints) || page.width * 72 / 96;
    const height = Number(page.heightPoints) || page.height * 72 / 96;
    doc.addPage({ size: [width, height], margin: 0 });
    doc.image(page.image, 0, 0, { width, height });
  }
  doc.end();
  await done;
  const output = Buffer.concat(chunks);
  await fs.writeFile(path.join(FIXTURE_DIR, scanName), output);
  return output;
}

const CASES = [
  { fixture: 'surat-dinas-id.pdf', category: 'surat_dinas', expectedType: 'letter',
    expectedAnchors: ['SURAT EDARAN', '012/SE/OPS/XI/2026', 'Perihal', 'Dengan hormat', 'Tembusan'] },
  { fixture: 'formulir-administrasi-id.pdf', category: 'formulir', expectedType: 'form',
    expectedAnchors: ['FORMULIR PERMOHONAN ADMINISTRASI', 'DATA PEMOHON', 'JENIS PERMOHONAN', 'DOKUMEN PENDUKUNG', 'PERNYATAAN PEMOHON'] },
  { fixture: 'makalah-id.pdf', category: 'makalah', expectedType: 'academic_paper',
    expectedAnchors: ['PENGELOLAAN ARSIP DIGITAL', 'ABSTRAK', 'Kata kunci', 'METODE PENELITIAN', 'HASIL DAN PEMBAHASAN', 'DAFTAR PUSTAKA'] },
  { fixture: 'laporan-keuangan-id.pdf', category: 'laporan_keuangan', expectedType: 'financial_statement',
    expectedAnchors: ['LAPORAN KEUANGAN INTERNAL', 'NERACA', 'TOTAL ASET', 'TOTAL LIABILITAS DAN EKUITAS', 'LAPORAN OPERASIONAL', 'LAPORAN ARUS KAS'] },
  { fixture: 'rekening-koran-id.pdf', category: 'rekening_koran', expectedType: 'bank_statement',
    expectedAnchors: ['REKENING KORAN', 'SALDO AWAL', 'TANGGAL', 'DEBIT', 'KREDIT', 'SALDO AKHIR'] },
  { fixture: 'faktur-invoice-id.pdf', category: 'invoice', expectedType: 'invoice',
    expectedAnchors: ['INVOICE SIMULASI', 'INV-2026-017', 'PT CONTOH NIAGA', 'PPN', 'TOTAL TAGIHAN'] },
  { fixture: 'surat-jalan-id.pdf', category: 'surat_jalan', expectedType: 'delivery_note',
    expectedAnchors: ['SURAT JALAN BARANG', 'SJ-2026-0087', 'PENGIRIM', 'PENERIMA', 'Total koli'] },
  { fixture: 'formulir-administrasi-scan.pdf', category: 'formulir_scan', expectedType: 'form',
    scan: true, ocrPsm: 4, expectedAnchors: ['FORMULIR PERMOHONAN ADMINISTRASI', 'DATA PEMOHON', 'JENIS PERMOHONAN', 'PERNYATAAN PEMOHON'] },
  { fixture: 'rekening-koran-scan.pdf', category: 'rekening_koran_scan', expectedType: 'bank_statement',
    scan: true, ocrPsm: 11, expectedAnchors: ['REKENING KORAN', 'SALDO AWAL', 'SALDO AKHIR', 'BANK CONTOH'] },
  { fixture: 'surat-jalan-scan.pdf', category: 'surat_jalan_scan', expectedType: 'delivery_note',
    scan: true, ocrPsm: 4, expectedAnchors: ['SURAT JALAN BARANG', 'SJ-2026-0087', 'PENGIRIM', 'PENERIMA'] }
];

async function generateIndonesianBenchmarkFixtures() {
  await fs.mkdir(FIXTURE_DIR, { recursive: true });
  await createLetter();
  await createForm();
  await createPaper();
  await createFinancialReport();
  await createBankStatement();
  await createInvoice();
  await createDeliveryNote();
  await createScannedCopy('formulir-administrasi-id.pdf', 'formulir-administrasi-scan.pdf');
  await createScannedCopy('rekening-koran-id.pdf', 'rekening-koran-scan.pdf');
  await createScannedCopy('surat-jalan-id.pdf', 'surat-jalan-scan.pdf');
  await fs.writeFile(META_PATH, JSON.stringify({
    schemaVersion: 1,
    generatedAt: new Date().toISOString(),
    fixtureNature: 'synthetic-indonesian-document-benchmark',
    privacy: 'All names, account references, companies and values are synthetic test data.',
    cases: CASES
  }, null, 2) + '\\n');
  return { directory: FIXTURE_DIR, cases: CASES, manifestPath: META_PATH };
}

if (require.main === module) {
  generateIndonesianBenchmarkFixtures()
    .then(result => console.log('Indonesian benchmark fixtures generated:', result.directory, 'cases:', result.cases.length))
    .catch(error => { console.error(error); process.exitCode = 1; });
}

module.exports = { generateIndonesianBenchmarkFixtures, FIXTURE_DIR, CASES };
