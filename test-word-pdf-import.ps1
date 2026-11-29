$ErrorActionPreference='Stop'
$base='C:\Belajar di Coding Studio\QODER VIBE CODE PROGRAM'
$sourcePdf=Join-Path $base 'test\fixtures\GAHub-PRD-V2-Astryx-V1-1.pdf'
$outputDocx=Join-Path $base 'test\fixtures\GAHub-PRD-V2-Astryx-V1-1-word-import.docx'
$word=$null;$doc=$null
try {
  Write-Output 'WORD_START'
  $word=New-Object -ComObject Word.Application
  $word.Visible=$false
  $word.DisplayAlerts=0
  try{$word.AutomationSecurity=3}catch{}
  $word.Options.ConfirmConversions=$false
  Write-Output 'WORD_READY'
  $doc=$word.Documents.Open([string]$sourcePdf,$false,$true,$false)
  Write-Output 'PDF_OPENED'
  $doc.SaveAs2([string]$outputDocx,16)
  Write-Output 'DOCX_SAVED'
  $doc.Close($false);$doc=$null
  $info=Get-Item $outputDocx
  Write-Output ("WORD_PDF_IMPORT_OK SIZE="+$info.Length)
} catch {
  Write-Output ("WORD_IMPORT_ERROR "+$_.Exception.Message)
  exit 2
} finally {
  if($doc){try{$doc.Close($false)}catch{}}
  if($word){try{$word.Quit()}catch{};[Runtime.InteropServices.Marshal]::ReleaseComObject($word)|Out-Null}
  [GC]::Collect();[GC]::WaitForPendingFinalizers()
}
