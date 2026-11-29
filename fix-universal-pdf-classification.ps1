$ErrorActionPreference='Stop'
$root='C:\Belajar di Coding Studio\QODER VIBE CODE PROGRAM'
$nl=[Environment]::NewLine

# 1) PDF scan detection: short native text is OCR'd only when the page also contains embedded image objects.
$pdfPath=Join-Path $root 'pdf-render-engine.js'
$pdf=[IO.File]::ReadAllText($pdfPath)
$old='        const needsOcr = nativeText.length < minNativeCharacters || textItemCount < 2;'
$new=@'
        let needsOcr = nativeText.length < minNativeCharacters || textItemCount < 2;
        let imageObjectCount = 0;
        if (needsOcr && nativeText.length > 0) {
          const operatorList = await page.getOperatorList();
          const imageOps = new Set([
            pdfjs.OPS.paintImageXObject,
            pdfjs.OPS.paintJpegXObject,
            pdfjs.OPS.paintInlineImageXObject,
            pdfjs.OPS.paintImageMaskXObject,
            pdfjs.OPS.paintSolidColorImageMask
          ].filter(value => Number.isInteger(value)));
          imageObjectCount = operatorList.fnArray.filter(operation => imageOps.has(operation)).length;
          needsOcr = imageObjectCount > 0;
        }
'@
if(-not $pdf.Contains($old)){throw 'PDF OCR classification anchor missing'}
$pdf=$pdf.Replace($old,$new.TrimEnd())
$old='          textItemCount,'+$nl+'          scanned: needsOcr,'
$new='          textItemCount,'+$nl+'          imageObjectCount,'+$nl+'          scanned: needsOcr,'
if(-not $pdf.Contains($old)){throw 'PDF page record metadata anchor missing'}
$pdf=$pdf.Replace($old,$new)
[IO.File]::WriteAllText($pdfPath,$pdf,[Text.UTF8Encoding]::new($false))

# 2) Only create page-line fallback tables for pages with substantive text, not one-line footers.
$structuredPath=Join-Path $root 'structured-data-engine.js'
$structured=[IO.File]::ReadAllText($structuredPath)
$old="          if (lines.length) nativeTables = [buildDatasetTable("
$new="          if (pageText.length >= 80 || lines.length >= 3) nativeTables = [buildDatasetTable("
if(-not $structured.Contains($old)){throw 'Native PDF fallback condition anchor missing'}
$structured=$structured.Replace($old,$new)
[IO.File]::WriteAllText($structuredPath,$structured,[Text.UTF8Encoding]::new($false))

# 3) Keep Receipt Items at three columns; preserve raw source lines as table metadata instead.
$receiptPath=Join-Path $root 'receipt-understanding.js'
$receipt=[IO.File]::ReadAllText($receiptPath)
$old=@'
  const itemRows = hasQuantity
    ? [['Qty', 'Item', 'Amount', 'Source Text'], ...items]
    : [['Item', 'Amount', 'Source Text'], ...items.map(row => row.slice(1))];
'@
$new=@'
  const itemRows = hasQuantity
    ? [['Qty', 'Item', 'Amount'], ...items.map(row => row.slice(0, 3))]
    : [['Item', 'Amount'], ...items.map(row => row.slice(1, 3))];
'@
if(-not $receipt.Contains($old)){throw 'Receipt table columns block missing'}
$receipt=$receipt.Replace($old,$new)
$old='    rowCount: itemRows.length - 1, columnCount: itemRows[0].length,'
$new='    rowCount: itemRows.length - 1, columnCount: itemRows[0].length,'+$nl+'    sourceLines: items.map(row => row[3]),'
if(-not $receipt.Contains($old)){throw 'Receipt table source metadata anchor missing'}
$receipt=$receipt.Replace($old,$new)
[IO.File]::WriteAllText($receiptPath,$receipt,[Text.UTF8Encoding]::new($false))

$retailPath=Join-Path $root 'retail-receipt-parser.js'
$retail=[IO.File]::ReadAllText($retailPath)
$old="    const sourceEvidence = row.filter(value => String(value || '').trim()).join(' | ');"
$new="    const sourceEvidence = receiptItemsTable.sourceLines?.[index] || row.filter(value => String(value || '').trim()).join(' | ');"
if(-not $retail.Contains($old)){throw 'Generic receipt source evidence anchor missing'}
$retail=$retail.Replace($old,$new)
[IO.File]::WriteAllText($retailPath,$retail,[Text.UTF8Encoding]::new($false))

$testPath=Join-Path $root 'test\receipt-golden.test.js'
$test=[IO.File]::ReadAllText($testPath)
$test=$test.Replace("  assert.equal(items.rows[0][3], '1 Cheezy Freezy HM 25.000 o rr');","  assert.equal(tables.find(table => table.name === 'Receipt Items').sourceLines[0], '1 Cheezy Freezy HM 25.000 o rr');")
[IO.File]::WriteAllText($testPath,$test,[Text.UTF8Encoding]::new($false))
Write-Output 'Fixed sparse native-page OCR classification and kept receipt table column schema stable with separate provenance.'
