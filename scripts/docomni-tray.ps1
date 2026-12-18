$ErrorActionPreference = 'Continue'
Add-Type -AssemblyName System.Windows.Forms
Add-Type -AssemblyName System.Drawing

$createdNew = $false
$singleton = [System.Threading.Mutex]::new($true, 'Local\DocOmniTraySingleton', [ref]$createdNew)
if (-not $createdNew) {
  Start-Process 'http://127.0.0.1:3000/'
  $singleton.Dispose()
  exit 0
}

$projectRoot = Split-Path -Parent $PSScriptRoot
$url = 'http://127.0.0.1:3000/'
$logDir = Join-Path $env:LOCALAPPDATA 'DocOmni\logs'
New-Item -ItemType Directory -Force -Path $logDir | Out-Null

function New-DocomniIcon {
  $path = Join-Path $env:LOCALAPPDATA 'DocOmni\docomni-tray.ico'
  if (-not (Test-Path $path)) {
    try {
      $bitmap = New-Object System.Drawing.Bitmap 32, 32
      $graphics = [System.Drawing.Graphics]::FromImage($bitmap)
      $graphics.Clear([System.Drawing.Color]::FromArgb(79, 70, 229))
      $font = [System.Drawing.Font]::new('Segoe UI', 18, [System.Drawing.FontStyle]::Bold)
      $graphics.DrawString('D', $font, [System.Drawing.Brushes]::White, 4, 2)
      $hicon = $bitmap.GetHicon()
      $iconFromHandle = [System.Drawing.Icon]::FromHandle($hicon)
      $stream = [System.IO.File]::Create($path)
      $iconFromHandle.Save($stream)
      $stream.Dispose()
      $iconFromHandle.Dispose()
      $font.Dispose()
      $graphics.Dispose()
      $bitmap.Dispose()
    } catch {
      return [System.Drawing.SystemIcons]::Application
    }
  }
  try { return [System.Drawing.Icon]::new($path) } catch { return [System.Drawing.SystemIcons]::Application }
}

$nodeProcess = $null
$existing = Get-NetTCPConnection -LocalPort 3000 -State Listen -ErrorAction SilentlyContinue
if ($existing) {
  $serverState = 'terhubung ke server yang sudah berjalan'
} else {
  $nodeExe = (Get-Command node -ErrorAction SilentlyContinue).Source
  if ($nodeExe) {
    foreach ($proxyName in @('http_proxy', 'https_proxy', 'no_proxy', 'all_proxy')) {
      [Environment]::SetEnvironmentVariable($proxyName, $null, 'Process')
    }
    $env:HOST = '0.0.0.0'
    $env:PORT = '3000'
    $env:NODE_ENV = 'production'
    $env:DOCOMNI_BRIDGE_KEY = 'efcdb56a8e9b0524cbc3fe25989e3d8b'
    $nodeArgs = '"' + (Join-Path $projectRoot 'server.js') + '"'
    $nodeProcess = Start-Process -FilePath $nodeExe -ArgumentList $nodeArgs -WorkingDirectory $projectRoot -WindowStyle Hidden -RedirectStandardOutput (Join-Path $logDir 'tray-node-out.log') -RedirectStandardError (Join-Path $logDir 'tray-node-err.log') -PassThru
    Start-Sleep -Seconds 8
    $serverState = if (Get-NetTCPConnection -LocalPort 3000 -State Listen -ErrorAction SilentlyContinue) { 'server aktif' } else { 'server gagal dimulai; lihat log tray-node-err.log' }
  } else {
    $serverState = 'Node.js tidak ditemukan'
  }
}

$tray = New-Object System.Windows.Forms.NotifyIcon
$tray.Icon = New-DocomniIcon
$tray.Text = 'DocOmni - klik kanan untuk menu'
$tray.Visible = $true

$menu = New-Object System.Windows.Forms.ContextMenuStrip
$openItem = $menu.Items.Add('Buka DocOmni')
$statusItem = $menu.Items.Add('Status server')
$menu.Items.Add('-') | Out-Null
$exitItem = $menu.Items.Add('Keluar')
$tray.ContextMenuStrip = $menu

$openItem.add_Click({ Start-Process $url })
$tray.add_DoubleClick({ Start-Process $url })
$statusItem.add_Click({
  try {
    $health = Invoke-RestMethod -Uri ($url + 'api/health') -TimeoutSec 5
    $detail = 'Tesseract: ' + $health.ocrEngines.tesseract + ' · batas ' + [math]::Round($health.maxFileSizeBytes / 1MB) + ' MB'
    $tray.ShowBalloonTip(4000, 'DocOmni aktif', $detail, [System.Windows.Forms.ToolTipIcon]::Info)
  } catch {
    $tray.ShowBalloonTip(4000, 'DocOmni', 'Server tidak merespons.', [System.Windows.Forms.ToolTipIcon]::Error)
  }
})
$exitItem.add_Click({
  $tray.Visible = $false
  if ($nodeProcess -and -not $nodeProcess.HasExited) {
    Stop-Process -Id $nodeProcess.Id -Force -ErrorAction SilentlyContinue
  }
  $tray.Dispose()
  $menu.Dispose()
  [System.Windows.Forms.Application]::Exit()
  $singleton.Dispose()
})

$tray.ShowBalloonTip(5000, 'DocOmni siap', $serverState + ' - klik ikon untuk membuka.', [System.Windows.Forms.ToolTipIcon]::Info)
[System.Windows.Forms.Application]::Run()
