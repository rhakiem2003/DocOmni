param(
  [Parameter(Mandatory = $true)][string]$DocxPath,
  [Parameter(Mandatory = $true)][string]$PdfPath
)

$ErrorActionPreference = 'Stop'
$word = $null
$document = $null

try {
  if (-not (Test-Path -LiteralPath $DocxPath -PathType Leaf)) {
    throw "DOCX tidak ditemukan: $DocxPath"
  }

  $resolvedDocx = (Resolve-Path -LiteralPath $DocxPath).Path
  $resolvedPdf = [System.IO.Path]::GetFullPath($PdfPath)
  $parent = Split-Path -Parent $resolvedPdf
  if ($parent -and -not (Test-Path -LiteralPath $parent)) {
    New-Item -ItemType Directory -Path $parent -Force | Out-Null
  }
  if (Test-Path -LiteralPath $resolvedPdf) {
    Remove-Item -LiteralPath $resolvedPdf -Force
  }

  $word = New-Object -ComObject Word.Application
  $word.Visible = $false
  $word.DisplayAlerts = 0
  $word.Options.SaveNormalPrompt = $false
  $document = $word.Documents.Open($resolvedDocx, $false, $true, $false)
  $document.ExportAsFixedFormat($resolvedPdf, 17, $false, 0, 0, 1, 9999999, 0, $false, $false, 0, $true, $true, $false)
  $document.Close(0)
  $document = $null
  $word.Quit()
  $word = $null

  if (-not (Test-Path -LiteralPath $resolvedPdf -PathType Leaf)) {
    throw 'Microsoft Word tidak menghasilkan PDF.'
  }
  $file = Get-Item -LiteralPath $resolvedPdf
  if ($file.Length -lt 100) {
    throw 'PDF hasil ekspor Word terlalu kecil atau tidak valid.'
  }
  Write-Output ("WORD_PDF=" + $file.FullName)
  Write-Output ("WORD_PDF_BYTES=" + $file.Length)
}
catch {
  if ($document -ne $null) {
    try { $document.Close(0) } catch {}
  }
  if ($word -ne $null) {
    try { $word.Quit() } catch {}
  }
  throw
}
finally {
  if ($document -ne $null) {
    try { [void][System.Runtime.InteropServices.Marshal]::FinalReleaseComObject($document) } catch {}
  }
  if ($word -ne $null) {
    try { [void][System.Runtime.InteropServices.Marshal]::FinalReleaseComObject($word) } catch {}
  }
}
