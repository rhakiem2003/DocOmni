$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName System.Drawing

$projectRoot = Split-Path -Parent $PSScriptRoot
$launcher = Join-Path $projectRoot 'Jalankan DocOmni.vbs'
if (-not (Test-Path $launcher)) { throw 'Launcher Jalankan DocOmni.vbs tidak ditemukan.' }

$iconPath = Join-Path $env:LOCALAPPDATA 'DocOmni\docomni-tray.ico'
if (-not (Test-Path $iconPath)) {
  New-Item -ItemType Directory -Force -Path (Split-Path $iconPath) | Out-Null
  try {
    $bitmap = New-Object System.Drawing.Bitmap 32, 32
    $graphics = [System.Drawing.Graphics]::FromImage($bitmap)
    $graphics.Clear([System.Drawing.Color]::FromArgb(79, 70, 229))
    $font = [System.Drawing.Font]::new('Segoe UI', 18, [System.Drawing.FontStyle]::Bold)
    $graphics.DrawString('D', $font, [System.Drawing.Brushes]::White, 4, 2)
    $handleIcon = [System.Drawing.Icon]::FromHandle($bitmap.GetHicon())
    $stream = [System.IO.File]::Create($iconPath)
    $handleIcon.Save($stream)
    $stream.Dispose()
    $handleIcon.Dispose()
    $font.Dispose()
    $graphics.Dispose()
    $bitmap.Dispose()
  } catch {
    $iconPath = Join-Path $env:SystemRoot 'System32\shell32.dll'
    $iconPath += ',13'
  }
}
$iconLocation = if ($iconPath -like '*,*') { $iconPath } else { $iconPath + ',0' }

$programs = Join-Path $env:APPDATA 'Microsoft\Windows\Start Menu\Programs'
$shortcutPath = Join-Path $programs 'DocOmni.lnk'
$shell = New-Object -ComObject WScript.Shell
$shortcut = $shell.CreateShortcut($shortcutPath)
$shortcut.TargetPath = Join-Path $env:SystemRoot 'System32\wscript.exe'
$shortcut.Arguments = '"' + $launcher + '"'
$shortcut.WorkingDirectory = $projectRoot
$shortcut.IconLocation = $iconLocation
$shortcut.Description = 'DocOmni - OCR, konversi, dan ekstraksi dokumen lokal'
$shortcut.Save()

Write-Host 'DocOmni terdaftar di Start Menu Windows.'
Write-Host "Shortcut: $shortcutPath"
Write-Host 'Cari "DocOmni" di kotak pencarian Start / Windows + S.'
