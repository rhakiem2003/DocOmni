param([int]$DelaySeconds = 300)

$ErrorActionPreference = 'Continue'
foreach ($proxyName in @('http_proxy', 'https_proxy', 'no_proxy', 'all_proxy')) {
  [Environment]::SetEnvironmentVariable($proxyName, $null, 'Process')
}
if ($DelaySeconds -gt 0) {
  Start-Sleep -Seconds $DelaySeconds
}
$trayScript = Join-Path $PSScriptRoot 'docomni-tray.ps1'
$running = Get-CimInstance Win32_Process | Where-Object {
  $_.Name -eq 'powershell.exe' -and $_.CommandLine -like '*docomni-tray.ps1*'
}
if ($running) { exit 0 }
$powershellExe = Join-Path $PSHOME 'powershell.exe'
$arguments = '-NoProfile -STA -WindowStyle Hidden -ExecutionPolicy Bypass -File "' + $trayScript + '"'
Start-Process -FilePath $powershellExe -ArgumentList $arguments -WindowStyle Hidden
