$ErrorActionPreference = 'Stop'
$ProjectRoot = Split-Path -Parent $PSScriptRoot
$TokenPath = Join-Path $ProjectRoot '.docomni-lan-token'
if (-not (Test-Path $TokenPath)) { throw 'Kunci akses LAN belum tersedia. Jalankan install-lan-node.ps1 terlebih dahulu.' }
$Token = (Get-Content -Raw $TokenPath).Trim()
if ($Token.Length -lt 40) { throw 'Kunci akses LAN tidak valid. Jalankan ulang install-lan-node.ps1.' }
Set-Location $ProjectRoot
$env:HOST = '0.0.0.0'
$env:PORT = '3000'
$env:DOCOMNI_LAN_TOKEN = $Token
$env:NODE_ENV = 'production'
$LogRoot = Join-Path $env:LOCALAPPDATA 'DocOmni\logs'
New-Item -ItemType Directory -Force -Path $LogRoot | Out-Null
& node (Join-Path $ProjectRoot 'server.js') *>> (Join-Path $LogRoot 'lan-node.log')
