const fs = require('node:fs/promises');
const path = require('node:path');
const { extractPdfTextGeometry } = require('../pdf-render-engine');

function digits(value) {
  return String(value).replace(/\D/g, '');
}

async function main() {
  const root = path.join(__dirname, '..');
  const base = path.join(root, 'test', 'fixtures', 'indonesian-documents');
  const outDir = path.join(root, 'test', 'artifacts', 'indonesian-benchmark');
  const source = await extractPdfTextGeometry(await fs.readFile(path.join(base, 'rekening-koran-id.pdf')));
  const sourceText = source.pages.flatMap(page =>
    page.rows.map(row => row.items.map(item => item.text).join(' '))
  ).join('\n');

  const dates = [...new Set(sourceText.match(/\b\d{2}[\/.-]\d{2}[\/.-]\d{4}\b/g) || [])];
  const amounts = [...new Set(sourceText.match(/\b\d{1,3}(?:\.\d{3})+\b/g) || [])];
  const expectedDateDigits = dates.map(digits);
  const expectedAmountDigits = amounts.map(digits);
  const comparisonPath = path.join(outDir, 'scan-psm-comparison.json');
  const report = JSON.parse(await fs.readFile(comparisonPath, 'utf8'));
  const rows = [];

  for (const item of report.results.filter(value => value.fixture === 'rekening-koran-scan.pdf')) {
    const text = item.sampleText || '';
    const dateTokens = (text.match(/\b(?:\d{2}[\/.-]\d{2}[\/.-]\d{4}|\d{8,10})\b/g) || []).map(digits);
    const amountTokens = (text.match(/\d[\d.,]*/g) || []).map(digits).filter(Boolean);
    const matchedDates = expectedDateDigits.filter(value => dateTokens.includes(value));
    const matchedAmounts = expectedAmountDigits.filter(value => amountTokens.includes(value));
    rows.push({
      fixture: item.fixture,
      psm: item.psm,
      expectedDateCount: expectedDateDigits.length,
      matchedDateCount: matchedDates.length,
      dateRecallPercent: Number((100 * matchedDates.length / expectedDateDigits.length).toFixed(1)),
      missingDates: dates.filter((value, index) => !matchedDates.includes(expectedDateDigits[index])),
      expectedUniqueAmountCount: expectedAmountDigits.length,
      matchedUniqueAmountCount: matchedAmounts.length,
      amountExactMatchPercent: Number((100 * matchedAmounts.length / expectedAmountDigits.length).toFixed(1)),
      missingAmounts: amounts.filter((value, index) => !matchedAmounts.includes(expectedAmountDigits[index])),
      meanConfidence: item.meanConfidence,
      wordCount: item.wordCount
    });
  }

  const output = {
    generatedAt: new Date().toISOString(),
    groundTruth: 'Native text extracted from matching synthetic rekening-koran-id.pdf fixture',
    measurementStage: 'Raw Tesseract text from PSM comparison, before TSV-to-Word geometry reconstruction',
    matching: 'Exact normalized digit-token match; no substring matching',
    results: rows
  };
  const jsonPath = path.join(outDir, 'scan-field-accuracy.json');
  const mdPath = path.join(outDir, 'scan-field-accuracy.md');
  await fs.writeFile(jsonPath, JSON.stringify(output, null, 2) + '\n');

  const lines = [
    '# Rekening Koran Scan - Field Accuracy',
    '',
    'Ground truth is taken from the matching synthetic digital PDF, not handwritten or third-party data.',
    'Measurement stage: raw Tesseract text, before TSV-to-Word geometry reconstruction.',
    'Matching compares complete normalized digit tokens; substring matches are rejected.',
    '',
    '| PSM | Exact dates | Date recall | Exact unique amounts | Amount exact match | Mean confidence | Words |',
    '|---:|---:|---:|---:|---:|---:|---:|'
  ];
  for (const row of rows) {
    lines.push('| ' + row.psm + ' | ' + row.matchedDateCount + '/' + row.expectedDateCount + ' | ' +
      row.dateRecallPercent + '% | ' + row.matchedUniqueAmountCount + '/' + row.expectedUniqueAmountCount +
      ' | ' + row.amountExactMatchPercent + '% | ' + row.meanConfidence + ' | ' + row.wordCount + ' |');
  }
  lines.push('', '## Dates not matched', '');
  for (const row of rows) {
    lines.push('### PSM ' + row.psm, '');
    lines.push(row.missingDates.length ? row.missingDates.join(', ') : 'None');
    lines.push('');
  }
  lines.push('## Amounts not matched', '');
  for (const row of rows) {
    lines.push('### PSM ' + row.psm, '');
    lines.push(row.missingAmounts.length ? row.missingAmounts.join(', ') : 'None');
    lines.push('');
  }
  lines.push('- This metric checks exact numeric tokens, but does not validate that each amount landed in the correct debit, credit, or balance column.');
  lines.push('- OCR confidence is not a substitute for checking dates and monetary values.');
  await fs.writeFile(mdPath, lines.join('\n') + '\n');
  console.log(JSON.stringify(output, null, 2));
  console.log('FIELD_ACCURACY_MD=' + mdPath);
}

main().catch(error => {
  console.error(error);
  process.exitCode = 1;
});
