const test = require('node:test');
const assert = require('node:assert/strict');
const { classifyDocumentType } = require('../document-classifier');
const { extractStructuredData } = require('../structured-data-engine');

test('classifies Indonesian bank statements from content even when the container is XLSX', () => {
  const result = classifyDocumentType({
    filename: 'mutasi-rekening.xlsx',
    format: 'xlsx',
    text: 'REKENING KORAN\nNomor Rekening 123456\nTanggal Transaksi\nDebit\nKredit\nSaldo Awal\nSaldo Akhir\nMutasi Rekening'
  });
  assert.equal(result.documentType, 'bank_statement');
  assert.equal(result.label, 'Bank Statement / Rekening Koran');
  assert.equal(result.containerFormat, 'xlsx');
  assert.equal(result.strength, 'high');
  assert.ok(result.evidence.some(item => /rekening koran/i.test(item)));
  assert.equal(result.method, 'rule-based-advisory');
});

test('classifies purchase orders and delivery notes as distinct logistics document types', () => {
  const po = classifyDocumentType({
    filename: 'po.pdf', format: 'pdf',
    text: 'PURCHASE ORDER\nPO No. PO-2026-001\nSupplier PT A\nBuyer PT B\nShip To Jakarta\nQuantity Unit Price'
  });
  const delivery = classifyDocumentType({
    filename: 'surat-jalan.pdf', format: 'pdf',
    text: 'SURAT JALAN\nNomor STT 001\nPengirim PT A\nPenerima PT B\nTujuan Pengiriman Bandung\nDriver Nopol'
  });
  assert.equal(po.documentType, 'purchase_order');
  assert.equal(delivery.documentType, 'delivery_note');
  assert.equal(delivery.strength, 'high');
});

test('distinguishes invoice, academic paper, contract, letter, form and report', () => {
  const cases = [
    ['invoice', 'TAX INVOICE\nInvoice No INV-001\nBill To PT A\nDue Date 30 November\nSubtotal VAT Total Due'],
    ['academic_paper', 'ABSTRACT\nKeywords: document analysis\nDOI: 10.1234/example\nJournal Volume 12 Issue 2\nReferences'],
    ['contract', 'PERJANJIAN KERJA SAMA\nPasal 1\nPihak Pertama dan Pihak Kedua\nHak dan Kewajiban\nBerlaku sejak tanggal'],
    ['letter', 'Nomor Surat 001\nTanggal Surat 29 November\nKepada Yth\nPerihal\nDengan Hormat\nHormat Kami'],
    ['form', 'APPLICATION FORM\nFull Name\nDate of Birth\nNationality\nPlease Complete\nTick One'],
    ['financial_statement', 'LAPORAN KEUANGAN INTERNAL\nNERACA\nTOTAL ASET\nTOTAL LIABILITAS DAN EKUITAS\nLAPORAN OPERASIONAL\nLAPORAN ARUS KAS'],
    ['report', 'LAPORAN MANAJEMEN\nExecutive Summary\nTemuan dan Rekomendasi\nPeriode Laporan\nKesimpulan']
  ];
  for (const [expected, text] of cases) {
    const result = classifyDocumentType({ filename: 'source.pdf', format: 'pdf', text });
    assert.equal(result.documentType, expected, text);
    assert.ok(['high', 'medium'].includes(result.strength), JSON.stringify(result));
  }
});

test('uses file format only as a fallback for presentations and generic spreadsheets', () => {
  const presentation = classifyDocumentType({ filename: 'deck.pptx', text: 'Quarterly review' });
  const spreadsheet = classifyDocumentType({ filename: 'workbook.xlsx', text: '' });
  assert.equal(presentation.documentType, 'presentation');
  assert.equal(spreadsheet.documentType, 'spreadsheet');
  assert.equal(spreadsheet.containerFormat, 'xlsx');
});

test('generic tables are classified without inventing a semantic business document type', () => {
  const result = classifyDocumentType({
    filename: 'table.pdf',
    format: 'pdf',
    text: 'Name  Value\nAlpha  10\nBeta  20',
    tables: [{ name: 'Table 1', headers: ['Name', 'Value'], rows: [['Alpha', '10'], ['Beta', '20']] }]
  });
  assert.equal(result.documentType, 'generic_table');
  assert.equal(result.strength, 'low');
  assert.equal(result.reviewRequired, true);
});

test('ambiguous and unknown content stays low confidence and explicitly reviewable', () => {
  const result = classifyDocumentType({ filename: 'unknown.pdf', text: 'January 2026\nSummary\n100\n200' });
  assert.equal(result.documentType, 'general_document');
  assert.equal(result.strength, 'low');
  assert.equal(result.reviewRequired, true);
  assert.equal(result.evidence.length, 0);
});

test('Extract Data exposes advisory document classification in sourceInfo for CSV input', async () => {
  const csv = 'Transaction Date,Description,Debit,Credit,Balance\n2026-11-01,Opening Balance,,,"1500000"\n2026-11-02,Transfer,250000,,1250000';
  const result = await extractStructuredData(Buffer.from(csv), 'bank-statement.csv');
  assert.equal(result.success, true);
  assert.equal(result.sourceInfo.documentClassification.documentType, 'bank_statement');
  assert.equal(result.sourceInfo.documentClassification.containerFormat, 'csv');
  assert.equal(result.sourceInfo.documentClassification.method, 'rule-based-advisory');
});
