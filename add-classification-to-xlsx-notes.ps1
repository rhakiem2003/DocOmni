$ErrorActionPreference='Stop'
$path='C:\Belajar di Coding Studio\QODER VIBE CODE PROGRAM\structured-data-engine.js'
$s=[IO.File]::ReadAllText($path)
$old="      ['Receipt analysis included', sourceInfo.receiptAnalysis ? 'Yes' : 'No']," + [Environment]::NewLine + "      []," + [Environment]::NewLine + "      ['Table', 'Rows', 'Columns', 'Method', 'Confidence', 'Review required', 'Warnings']"
$new=@'
      ['Receipt analysis included', sourceInfo.receiptAnalysis ? 'Yes' : 'No'],
      ['Document type', sourceInfo.documentClassification?.label || ''],
      ['Classification strength', sourceInfo.documentClassification?.strength || ''],
      ['Classification evidence', (sourceInfo.documentClassification?.evidence || []).join(' | ')],
      ['Classification review required', sourceInfo.documentClassification?.reviewRequired ? 'Yes' : 'No'],
      [],
      ['Table', 'Rows', 'Columns', 'Method', 'Confidence', 'Review required', 'Warnings']
'@
if(-not $s.Contains($old)){throw 'XLSX extraction notes metadata insertion anchor missing'}
$s=$s.Replace($old,$new.TrimEnd())
$s=$s.Replace('    notes.getRow(9).font = { bold: true };','    notes.getRow(13).font = { bold: true };')
[IO.File]::WriteAllText($path,$s,[Text.UTF8Encoding]::new($false))

$testPath='C:\Belajar di Coding Studio\QODER VIBE CODE PROGRAM\test\structured-data.test.js'
$t=[IO.File]::ReadAllText($testPath)
$old="  const output = await createStructuredExport('xlsx', tables, { filename: 'source.pdf', type: 'pdf' });"
$new="  const output = await createStructuredExport('xlsx', tables, { filename: 'source.pdf', type: 'pdf', documentClassification: { label: 'Invoice / Faktur', strength: 'high', evidence: ['invoice no', 'amount due'], reviewRequired: false } });"
if(-not $t.Contains($old)){throw 'XLSX export test source metadata anchor missing'}
$t=$t.Replace($old,$new)
$anchor="  assert.equal(workbook.getWorksheet('Vendors').getCell('B2').value, 'Depok');"
$extra=$anchor+[Environment]::NewLine+"  const notes = workbook.getWorksheet('Extraction Notes');"+[Environment]::NewLine+"  assert.equal(notes.getCell('B8').value, 'Invoice / Faktur');"+[Environment]::NewLine+"  assert.equal(notes.getCell('B9').value, 'high');"+[Environment]::NewLine+"  assert.equal(notes.getCell('B10').value, 'invoice no | amount due');"
if(-not $t.Contains('assert.equal(notes.getCell(''B8'').value, ''Invoice / Faktur'');')){
  if(-not $t.Contains($anchor)){throw 'XLSX export notes assertions anchor missing'}
  $t=$t.Replace($anchor,$extra)
}
[IO.File]::WriteAllText($testPath,$t,[Text.UTF8Encoding]::new($false))
Write-Output 'XLSX Extraction Notes now include advisory document type, strength, evidence and review status.'
