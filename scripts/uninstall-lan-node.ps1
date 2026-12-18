$ProjectRoot = Split-Path -Parent $PSScriptRoot
$TaskName = 'DocOmni-Tray-AtStartup'
Stop-ScheduledTask -TaskName $TaskName -ErrorAction SilentlyContinue
Unregister-ScheduledTask -TaskName $TaskName -Confirm:$false -ErrorAction SilentlyContinue
Get-CimInstance Win32_Process | Where-Object {
  $_.Name -eq 'node.exe' -and $_.CommandLine -like ('*' + $ProjectRoot + '*server.js*')
} | ForEach-Object { Stop-Process -Id $_.ProcessId -Force -ErrorAction SilentlyContinue }
Get-NetFirewallRule -DisplayName 'DocOmni LAN Processing' -ErrorAction SilentlyContinue | Remove-NetFirewallRule
Write-Host 'Autostart, proses DocOmni LAN, dan aturan firewall DocOmni dihentikan/dihapus.'
Write-Host 'File proyek dan pengaturan perangkat tidak dihapus.'
