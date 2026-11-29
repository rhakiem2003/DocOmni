const fs = require('node:fs');
const path = require('node:path');
const { extractStructuredData } = require('../structured-data-engine');

(async () => {
  const filename = 'retail-supermarket-image6.jpeg';
  const image = fs.readFileSync(path.join(__dirname, 'fixtures', filename));
  const started = Date.now();
  const result = await extractStructuredData(image, filename, { ocrMode: 'fast' });
  const itemTable = result.tables.find(table => table.name === 'Receipt Item Dataset');
  const summaryTable = result.tables.find(table => table.name === 'Receipt Summary');
  const mapRow = (table, row) => Object.fromEntries(table.headers.map((header, index) => [header, row[index] ?? '']));
  const report = {
    elapsedMs: Date.now() - started,
    extractionMethod: result.extractionMethod,
    ocr: {
      confidence: result.sourceInfo.ocrConfidence ?? null,
      durationMs: result.sourceInfo.preprocessing?.durationMs ?? null,
      speedMode: result.sourceInfo.preprocessing?.speedMode,
      ocrPassCount: result.sourceInfo.preprocessing?.ocrPassCount,
      selectedVariant: result.sourceInfo.preprocessing?.selectedVariant,
      engineUsed: result.sourceInfo.preprocessing?.engineUsed,
      paddle: result.sourceInfo.preprocessing?.paddle
    },
    tables: result.tables.map(table => ({ name: table.name, rowCount: table.rowCount, headers: table.headers })),
    retail: result.retailReceiptAnalysis ? {
      rowCount: result.retailReceiptAnalysis.rowCount,
      spatialEvidence: result.retailReceiptAnalysis.spatialEvidence,
      checkedRows: result.retailReceiptAnalysis.validation?.checkedRows,
      mismatches: result.retailReceiptAnalysis.validation?.mismatches,
      payment: result.retailReceiptAnalysis.paymentSummary?.validation
    } : null,
    firstItems: itemTable ? itemTable.rows.slice(0, 6).map(row => mapRow(itemTable, row)) : [],
    summary: summaryTable ? summaryTable.rows.map(row => mapRow(summaryTable, row)) : [],
    warnings: result.warnings
  };
  process.stdout.write(JSON.stringify(report, null, 2) + '\\n');
})().catch(error => {
  console.error(error);
  process.exitCode = 1;
});
