$ErrorActionPreference='Stop'
$root='C:\Belajar di Coding Studio\QODER VIBE CODE PROGRAM'
$nl=[Environment]::NewLine

$docPath=Join-Path $root 'document-engine.js'
$doc=[IO.File]::ReadAllText($docPath)
$anchor='    ocrPages'
$idx=$doc.IndexOf($anchor,$doc.IndexOf('async function extractPdf'))
if($idx -lt 0){throw 'PDF OCR return anchor not found'}
if(-not $doc.Contains('nativePages: rendered.pages.filter')){
  $doc=$doc.Insert($idx,'    nativePages: rendered.pages.filter(page => !page.image).map(page => ({ pageNumber: page.pageNumber, text: page.nativeText })),'+$nl)
}
[IO.File]::WriteAllText($docPath,$doc,[Text.UTF8Encoding]::new($false))

$sdPath=Join-Path $root 'structured-data-engine.js'
$sd=[IO.File]::ReadAllText($sdPath)
$anchor='      const pageTables = [];'
$idx=$sd.IndexOf($anchor,$sd.IndexOf("} else if (extension === '.pdf')"))
if($idx -lt 0){throw 'PDF pageTables anchor not found'}
if(-not $sd.Contains('for (const page of (extracted.nativePages || []))')){
  $insert=@'
      const pageTables = [];
      for (const page of (extracted.nativePages || [])) {
        const pageText = String(page.text || '');
        let nativeTables = detectTablesFromText(pageText, 'pdf');
        if (!nativeTables.length) {
          const lines = pageText.split(/\r?\n/).map(line => line.trim()).filter(Boolean);
          if (lines.length) nativeTables = [buildDatasetTable('PDF Text · Page ' + page.pageNumber, [
            ['Line', 'Extracted text'], ...lines.map((line, index) => [String(index + 1), line])
          ], {
            index: pageTables.length + 1,
            headerDetected: true,
            extractionMethod: 'pdf-native-text-lines',
            confidence: null,
            reviewRequired: true,
            warnings: ['Teks halaman PDF asli diekstrak tanpa OCR. Ditampilkan sebagai baris teks karena tabel terstruktur tidak terdeteksi.']
          })].filter(Boolean);
        }
        for (const table of nativeTables) {
          if ((extracted.nativePages || []).length + extracted.ocrPages.length > 1) table.name += ' · P' + page.pageNumber;
          pageTables.push(table);
        }
      }
'@
  $sd=$sd.Remove($idx,$anchor.Length).Insert($idx,$insert.TrimEnd())
}
$start=$sd.IndexOf('      extractionMethod = tables.some(table => table.name.startsWith(''Receipt Item Dataset''))',$idx)
if($start -lt 0){throw 'PDF extractionMethod statement not found'}
$end=$sd.IndexOf($nl+'      if (receiptAnalysis?.warnings?.length)', $start)
if($end -lt 0){throw 'PDF extractionMethod end not found'}
$newBlock=@'
      extractionMethod = (extracted.nativePages || []).length
        ? (tables.some(table => table.name.startsWith('Receipt Item Dataset')) ? 'pdf-mixed-text-and-scan-ocr' : 'pdf-mixed-text-and-scan-structured')
        : (tables.some(table => table.name.startsWith('Receipt Item Dataset')) ? 'pdf-scan-ocr-receipt-dataset' : (tables.length ? 'pdf-scan-ocr-structured' : 'pdf-scan-ocr-text'));
'@
$sd=$sd.Remove($start,$end-$start).Insert($start,$newBlock.TrimEnd())
[IO.File]::WriteAllText($sdPath,$sd,[Text.UTF8Encoding]::new($false))
Write-Output 'Mixed PDF page handling added: native text and scan OCR are both preserved.'
