$ErrorActionPreference = 'Stop'
$ProjectRoot = Split-Path -Parent $PSScriptRoot
$TokenPath = Join-Path $ProjectRoot '.docomni-lan-token'
$TaskName = 'DocOmni-LAN-Processing-Node'
if (-not (Get-Command node -ErrorAction SilentlyContinue)) { throw 'Node.js tidak ditemukan. Instal Node.js LTS terlebih dahulu.' }
if (-not (Test-Path (Join-Path $ProjectRoot 'node_modules'))) { throw 'Dependensi belum terpasang. Jalankan npm ci terlebih dahulu.' }
$privateProfiles = @(Get-NetConnectionProfile | Where-Object { $_.NetworkCategory -eq 'Private' })
if ($privateProfiles.Count -eq 0) {
  Write-Warning 'Tidak ada koneksi dengan profil Private. Node akan tetap berjalan lokal pada komputer ini, tetapi perangkat LAN lain belum dapat masuk sampai jaringan tepercaya diubah ke Private dan aturan firewall dibuat.'
}
if (-not (Test-Path $TokenPath)) {
  $bytes = New-Object byte[] 32
  $rng = [Security.Cryptography.RandomNumberGenerator]::Create()
  $rng.GetBytes($bytes)
  $rng.Dispose()
  [IO.File]::WriteAllText($TokenPath, ([Convert]::ToBase64String($bytes)), [Text.Encoding]::ASCII)
}
$acl = Get-Acl $TokenPath
$acl.SetAccessRuleProtection($true, $false)
$rule = New-Object Security.AccessControl.FileSystemAccessRule($env:USERNAME, 'FullControl', 'Allow')
$acl.SetAccessRule($rule)
Set-Acl -Path $TokenPath -AclObject $acl
$runner = Join-Path $PSScriptRoot 'run-lan-node.ps1'
$argument = '-NoProfile -WindowStyle Hidden -ExecutionPolicy Bypass -File "' + $runner + '"'
$action = New-ScheduledTaskAction -Execute 'powershell.exe' -Argument $argument
$trigger = New-ScheduledTaskTrigger -AtLogOn -User $env:USERNAME
$settings = New-ScheduledTaskSettingsSet -StartWhenAvailable -ExecutionTimeLimit ([TimeSpan]::Zero) -MultipleInstances IgnoreNew
$principal = New-ScheduledTaskPrincipal -UserId $env:USERNAME -LogonType Interactive -RunLevel Limited
Register-ScheduledTask -TaskName $TaskName -Action $action -Trigger $trigger -Settings $settings -Principal $principal -Description 'Menjalankan DocOmni sebagai pemroses dokumen lokal untuk jaringan privat.' -Force | Out-Null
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
Write-Host 'Kunci akses disimpan di .docomni-lan-token (jangan dibagikan melalui chat).'
Write-Host 'Jalankan scripts\lan-node-status.ps1 untuk melihat alamat akses.'
