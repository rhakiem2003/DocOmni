$ErrorActionPreference = 'Stop'
$ProjectRoot = Split-Path -Parent $PSScriptRoot
$TaskName = 'DocOmni-Tray-AtStartup'
if (-not (Get-Command node -ErrorAction SilentlyContinue)) { throw 'Node.js tidak ditemukan. Instal Node.js LTS terlebih dahulu.' }
if (-not (Test-Path (Join-Path $ProjectRoot 'node_modules'))) { throw 'Dependensi belum terpasang. Jalankan npm ci terlebih dahulu.' }
$privateProfiles = @(Get-NetConnectionProfile | Where-Object { $_.NetworkCategory -eq 'Private' })
if ($privateProfiles.Count -eq 0) {
  Write-Warning 'Tidak ada koneksi dengan profil Private. Node akan tetap berjalan lokal pada komputer ini, tetapi perangkat LAN lain belum dapat masuk sampai jaringan tepercaya diubah ke Private dan aturan firewall dibuat.'
}
$runner = Join-Path $PSScriptRoot 'docomni-start-delayed.ps1'
$argument = '-NoProfile -WindowStyle Hidden -ExecutionPolicy Bypass -File "' + $runner + '"'
$action = New-ScheduledTaskAction -Execute 'powershell.exe' -Argument $argument
$trigger = New-ScheduledTaskTrigger -AtLogOn -User $env:USERNAME
$settings = New-ScheduledTaskSettingsSet -StartWhenAvailable -ExecutionTimeLimit ([TimeSpan]::Zero) -MultipleInstances IgnoreNew
$principal = New-ScheduledTaskPrincipal -UserId $env:USERNAME -LogonType Interactive -RunLevel Limited
Register-ScheduledTask -TaskName $TaskName -Action $action -Trigger $trigger -Settings $settings -Principal $principal -Description 'Menjalankan DocOmni di system tray 5 menit setelah login pengguna.' -Force | Out-Null
try {
  if ($privateProfiles.Count -gt 0 -and -not (Get-NetFirewallRule -DisplayName 'DocOmni LAN Processing' -ErrorAction SilentlyContinue)) {
    New-NetFirewallRule -DisplayName 'DocOmni LAN Processing' -Direction Inbound -Action Allow -Protocol TCP -LocalPort 3000 -Profile Private -RemoteAddress LocalSubnet | Out-Null
    Write-Host 'Aturan firewall dibuat untuk profil Private dan LocalSubnet.'
  }
} catch {
  Write-Warning 'Aturan firewall otomatis tidak dapat dibuat. Jalankan PowerShell sebagai Administrator untuk menambahkan aturan Private/LocalSubnet pada TCP 3000.'
}
Start-ScheduledTask -TaskName $TaskName
Write-Host ''
Write-Host 'DocOmni LAN node terpasang dan dijalankan.'
Write-Host 'Service berjalan otomatis setelah pengguna Windows login.'
Write-Host 'Perangkat LAN yang diizinkan diatur lewat DOCOMNI_ALLOWED_DEVICES di scripts\run-lan-node.ps1 (default: Redmi Note 10 Pro).'
Write-Host 'Jalankan scripts\lan-node-status.ps1 untuk melihat alamat akses.'
