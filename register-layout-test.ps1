$ErrorActionPreference='Stop'
$root='C:\Belajar di Coding Studio\QODER VIBE CODE PROGRAM'
$testPath=Join-Path $root 'test\layout-converter.test.js'
$t=[IO.File]::ReadAllText($testPath)
$start=$t.IndexOf('  const media = zip.getEntries().filter(entry => /^ppt')
if($start -lt 0){throw 'PPTX media assertion start not found'}
$end=$t.IndexOf([Environment]::NewLine,$start)
$newLine='  const media = zip.getEntries().filter(entry => /^ppt\/media\/image.*\.png$/i.test(entry.entryName));'
$t=$t.Remove($start,$end-$start).Insert($start,$newLine)
[IO.File]::WriteAllText($testPath,$t,[Text.UTF8Encoding]::new($false))
$pkgPath=Join-Path $root 'package.json'
$p=[IO.File]::ReadAllText($pkgPath)
if(-not $p.Contains('test/layout-converter.test.js')){
  $p=$p.Replace('test/pdf-scan.test.js','test/pdf-scan.test.js test/layout-converter.test.js')
}
[IO.File]::WriteAllText($pkgPath,$p,[Text.UTF8Encoding]::new($false))
Write-Output 'Registered layout-preserving conversion regression tests.'
