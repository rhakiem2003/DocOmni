$ErrorActionPreference = 'Continue'
$ProjectRoot = Split-Path -Parent $PSScriptRoot
if (-not $env:DOCOMNI_BRIDGE_KEY) { $env:DOCOMNI_BRIDGE_KEY = 'efcdb56a8e9b0524cbc3fe25989e3d8b' }
Set-Location $ProjectRoot
$env:HOST = '0.0.0.0'
$env:PORT = '3000'
$env:NODE_ENV = 'production'
$LogRoot = Join-Path $env:LOCALAPPDATA 'DocOmni\logs'
New-Item -ItemType Directory -Force -Path $LogRoot | Out-Null
& node (Join-Path $ProjectRoot 'server.js') *>> (Join-Path $LogRoot 'lan-node.log')
