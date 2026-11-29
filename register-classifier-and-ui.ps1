$ErrorActionPreference='Stop'
$root='C:\Belajar di Coding Studio\QODER VIBE CODE PROGRAM'
$nl=[Environment]::NewLine

$pkgPath=Join-Path $root 'package.json'
$pkg=[IO.File]::ReadAllText($pkgPath)
if(-not $pkg.Contains('test/document-classifier.test.js')){
  $pkg=$pkg.Replace('test/layout-converter.test.js','test/layout-converter.test.js test/document-classifier.test.js')
}
[IO.File]::WriteAllText($pkgPath,$pkg,[Text.UTF8Encoding]::new($false))

$uiPath=Join-Path $root 'index.html'
$ui=[IO.File]::ReadAllText($uiPath)
$old='            const preprocessing = source.preprocessing;'
$new=@'
            const preprocessing = source.preprocessing;
            const classification = source.documentClassification || null;
            const classificationLabel = classification
                ? ' · tipe: ' + classification.label + ' (' + classification.strength + ')'
                : '';
'@
if(-not $ui.Contains('const classification = source.documentClassification')){
  if(-not $ui.Contains($old)){throw 'Data panel preprocessing source anchor missing'}
  $ui=$ui.Replace($old,$new.TrimEnd())
}
$old="                ' · metode: ' + (source.extractionMethod || currentDataExtraction.extractionMethod || 'parser') + preprocessingLabel;"
$new="                ' · metode: ' + (source.extractionMethod || currentDataExtraction.extractionMethod || 'parser') + classificationLabel + preprocessingLabel;"
if(-not $ui.Contains($old)){throw 'Data source summary end anchor missing'}
$ui=$ui.Replace($old,$new)

$anchor='            const messages = [];'
$add=@'
            const messages = [];
            if (classification) {
                const evidence = (classification.evidence || []).slice(0, 4).join(', ');
                messages.push('Perkiraan jenis dokumen: ' + classification.label + ' (' + classification.strength + '). ' +
                    (evidence ? 'Bukti: ' + evidence + '. ' : '') +
                    'Ini saran awal, bukan kepastian; periksa alternatif tipe dan isi sumber.');
                if (classification.reviewRequired) {
                    messages.push('Klasifikasi dokumen belum cukup kuat atau memiliki kandidat lain yang mirip. Konfirmasi jenis dokumen sebelum menggunakan parser khusus.');
                }
            }
'@
if(-not $ui.Contains('Perkiraan jenis dokumen:')){
  if(-not $ui.Contains($anchor)){throw 'Data warnings message anchor missing'}
  $ui=$ui.Replace($anchor,$add.TrimEnd())
}
[IO.File]::WriteAllText($uiPath,$ui,[Text.UTF8Encoding]::new($false))

$readmePath=Join-Path $root 'README.md'
$readme=[IO.File]::ReadAllText($readmePath)
$section=@'

### Advisory document classification

Extract Data attaches sourceInfo.documentClassification with a semantic document type, container format, evidence, alternatives, strength (high/medium/low) and a reviewRequired flag. The current rule-based classifier covers bank statements, invoices, purchase orders, delivery notes, receipts, contracts, academic papers, forms, letters, reports, presentations, spreadsheets and generic tables. It is deliberately advisory: it never edits OCR text or assigns missing values, and weak/conflicting classifications are surfaced for review.

'@
if(-not $readme.Contains('### Advisory document classification')){
  $readme=$readme.TrimEnd()+$section
  [IO.File]::WriteAllText($readmePath,$readme,[Text.UTF8Encoding]::new($false))
}
Write-Output 'Registered classifier tests and surfaced the advisory document type, evidence and review flag in Extract Data.'
