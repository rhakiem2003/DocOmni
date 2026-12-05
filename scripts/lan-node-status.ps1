$ErrorActionPreference = 'SilentlyContinue'
$TaskName = 'DocOmni-LAN-Processing-Node'
$task = Get-ScheduledTask -TaskName $TaskName -ErrorAction SilentlyContinue
if ($task) { Write-Host ('Autostart: ' + $task.State) } else { Write-Host 'Autostart: belum dipasang' }
$listener = @(Get-NetTCPConnection -State Listen -LocalPort 3000 -ErrorAction SilentlyContinue)
if ($listener.Count -gt 0) { Write-Host 'Port 3000: aktif' } else { Write-Host 'Port 3000: belum aktif' }
Write-Host 'Alamat akses LAN:'
$addresses = Get-NetIPAddress -AddressFamily IPv4 -ErrorAction SilentlyContinue | Where-Object { $_.IPAddress -notlike '127.*' -and $_.IPAddress -notlike '169.254.*' -and $_.InterfaceAlias -notmatch 'Loopback' }
foreach ($entry in $addresses) { Write-Host ('  http://' + $entry.IPAddress + ':3000  (' + $entry.InterfaceAlias + ')') }
Write-Host 'Profil jaringan:'
Get-NetConnectionProfile -ErrorAction SilentlyContinue | Select-Object InterfaceAlias,NetworkCategory,IPv4Connectivity | Format-Table -AutoSize
Write-Host 'Firewall:'
$rule = Get-NetFirewallRule -DisplayName 'DocOmni LAN Processing' -ErrorAction SilentlyContinue
if ($rule) { $rule | Select-Object DisplayName,Enabled,Profile,Direction,Action | Format-Table -AutoSize } else { Write-Host 'Aturan firewall belum dibuat; akses dari perangkat lain mungkin diblokir.' }
