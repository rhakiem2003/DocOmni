param(
  [Parameter(Mandatory = $true)][string]$InputPath,
  [Parameter(Mandatory = $true)][string]$OutputPath
)

$ErrorActionPreference = 'Stop'
$application = $null
$document = $null
$workbook = $null
$stage = 'initialization'

function Release-ComObject([object]$Value) {
  if ($null -ne $Value -and [System.Runtime.InteropServices.Marshal]::IsComObject($Value)) {
    try { [void][System.Runtime.InteropServices.Marshal]::FinalReleaseComObject($Value) } catch {}
  }
}

function Invoke-ComWithRetry([scriptblock]$Action, [int]$Attempts = 12) {
  for ($attempt = 1; $attempt -le $Attempts; $attempt++) {
    try { return & $Action }
    catch {
      $rejected = $_.Exception.HResult -eq -2147418111 -or $_.Exception.Message -match 'rejected by callee|server is busy'
      if (-not $rejected -or $attempt -ge $Attempts) { throw }
      Start-Sleep -Milliseconds ([Math]::Min(2500, 250 * $attempt))
    }
  }
}

try {
  if (-not (Test-Path -LiteralPath $InputPath -PathType Leaf)) {
    throw 'Berkas sumber tidak ditemukan.'
  }

  $resolvedInput = (Resolve-Path -LiteralPath $InputPath).Path
  $resolvedOutput = [System.IO.Path]::GetFullPath($OutputPath)
  $outputDirectory = [System.IO.Path]::GetDirectoryName($resolvedOutput)
  if (-not (Test-Path -LiteralPath $outputDirectory -PathType Container)) {
    New-Item -ItemType Directory -Path $outputDirectory -Force | Out-Null
  }
  if (Test-Path -LiteralPath $resolvedOutput) {
    Remove-Item -LiteralPath $resolvedOutput -Force
  }

  $extension = [System.IO.Path]::GetExtension($resolvedInput).ToLowerInvariant()

  if ($extension -in @('.docx', '.docm')) {
    $application = New-Object -ComObject Word.Application
    $application.Visible = $false
    $application.DisplayAlerts = 0
    try { $application.AutomationSecurity = 3 } catch {}
    try { $application.Options.UpdateLinksAtOpen = $false } catch {}
    try { $application.Options.SaveNormalPrompt = $false } catch {}

    $document = $application.Documents.Open($resolvedInput, $false, $true, $false)
    $document.ExportAsFixedFormat(
      $resolvedOutput, 17, $false, 0, 0, 1, 9999999, 0,
      $true, $true, 0, $true, $true, $false
    )
    $document.Close(0)
    Release-ComObject $document
    $document = $null
    $application.Quit()
    Release-ComObject $application
    $application = $null
  }
  elseif ($extension -in @('.xlsx', '.xlsm')) {
    $stage = 'starting Microsoft Excel'
    $application = New-Object -ComObject Excel.Application
    $application.Visible = $false
    $application.DisplayAlerts = $false
    $application.AskToUpdateLinks = $false
    $application.EnableEvents = $false
    $application.ScreenUpdating = $false
    $application.Interactive = $false
    try { $application.AutomationSecurity = 3 } catch {}
    Start-Sleep -Milliseconds 1500

    $stage = 'opening workbook in read-only mode'
    $workbook = Invoke-ComWithRetry { $application.Workbooks.Open($resolvedInput, 0, $true, [Type]::Missing, [Type]::Missing, [Type]::Missing, $true) }
    $stage = 'exporting workbook to PDF'
    Invoke-ComWithRetry { $workbook.ExportAsFixedFormat(0, $resolvedOutput, 0, $true, $false) } | Out-Null
    $stage = 'closing workbook'
    $workbook.Close($false)
    Release-ComObject $workbook
    $workbook = $null
    $application.Quit()
    Release-ComObject $application
    $application = $null
  }
  else {
    throw "Format Office tidak didukung untuk ekspor PDF: $extension"
  }

  if (-not (Test-Path -LiteralPath $resolvedOutput -PathType Leaf)) {
    throw 'Aplikasi Office tidak menghasilkan file PDF.'
  }
  $file = Get-Item -LiteralPath $resolvedOutput
  if ($file.Length -lt 100) {
    throw 'PDF hasil ekspor terlalu kecil atau tidak valid.'
  }
  $stream = [System.IO.File]::OpenRead($resolvedOutput)
  try {
    $signature = New-Object byte[] 5
    [void]$stream.Read($signature, 0, 5)
  }
  finally {
    $stream.Dispose()
  }
  if ([System.Text.Encoding]::ASCII.GetString($signature) -ne '%PDF-') {
    throw 'Output Office bukan file PDF yang valid.'
  }

  Write-Output ('OFFICE_PDF=' + $file.FullName)
  Write-Output ('OFFICE_PDF_BYTES=' + $file.Length)
  Write-Output ('OFFICE_PDF_ENGINE=' + $(if ($extension -in @('.docx', '.docm')) { 'Microsoft Word' } else { 'Microsoft Excel' }))
}
catch {
  throw ('Office PDF export gagal saat ' + $stage + ': ' + $_.Exception.Message)
}
finally {
  if ($document -ne $null) {
    try { $document.Close(0) } catch {}
    Release-ComObject $document
  }
  if ($workbook -ne $null) {
    try { $workbook.Close($false) } catch {}
    Release-ComObject $workbook
  }
  if ($application -ne $null) {
    try { $application.Quit() } catch {}
    Release-ComObject $application
  }
  [GC]::Collect()
  [GC]::WaitForPendingFinalizers()
}
