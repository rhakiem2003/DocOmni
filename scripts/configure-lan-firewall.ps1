$ErrorActionPreference = 'Stop'

# Relaunch this script with Administrator privileges when needed.
$principal = New-Object Security.Principal.WindowsPrincipal([Security.Principal.WindowsIdentity]::GetCurrent())
if (-not $principal.IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)) {
    Write-Host 'Requesting Administrator permission...' -ForegroundColor Yellow
    $argLine = '-NoProfile -ExecutionPolicy Bypass -File "' + $PSCommandPath + '"'
    try {
        Start-Process -FilePath 'powershell.exe' -Verb RunAs -ArgumentList $argLine
    } catch {
        Write-Host ('Could not request Administrator permission: ' + $_.Exception.Message) -ForegroundColor Red
        Read-Host 'Press Enter to close'
    }
    exit
}

try {
    $expectedNetworkName = (Read-Host 'Enter the exact name of the trusted Wi-Fi network').Trim()
    if ([string]::IsNullOrWhiteSpace($expectedNetworkName)) {
        throw 'Safety check failed: a trusted Wi-Fi network name is required. No changes were made.'
    }
    $interfaceAlias = 'Wi-Fi'
    $ruleName = 'DocOmni LAN Processing'
    $port = 3000

    Write-Host 'DocOmni LAN network configuration' -ForegroundColor Cyan
    $profile = Get-NetConnectionProfile -InterfaceAlias $interfaceAlias -ErrorAction Stop
    if ($profile.Name -ne $expectedNetworkName) {
        throw "Safety check failed: Wi-Fi network is '$($profile.Name)', expected '$expectedNetworkName'. No changes were made."
    }
    if ($profile.IPv4Connectivity -eq 'Disconnected' -and $profile.IPv6Connectivity -eq 'Disconnected') {
        throw 'Safety check failed: Wi-Fi does not appear connected. No changes were made.'
    }

    if ($profile.NetworkCategory -ne 'Private') {
        Set-NetConnectionProfile -InterfaceAlias $interfaceAlias -NetworkCategory Private
    }

    Get-NetFirewallRule -DisplayName $ruleName -ErrorAction SilentlyContinue | Remove-NetFirewallRule
    $ruleParams = @{
        DisplayName = $ruleName
        Description = 'DocOmni access from the trusted local subnet only; TCP 3000.'
        Direction = 'Inbound'
        Action = 'Allow'
        Enabled = 'True'
        Protocol = 'TCP'
        LocalPort = $port
        RemoteAddress = 'LocalSubnet'
        Profile = 'Private'
    }
    New-NetFirewallRule @ruleParams | Out-Null

    Write-Host ''
    Write-Host '--- Wi-Fi profile ---' -ForegroundColor Cyan
    Get-NetConnectionProfile -InterfaceAlias $interfaceAlias | Format-List Name, InterfaceAlias, NetworkCategory, IPv4Connectivity
    Write-Host '--- Firewall rule ---' -ForegroundColor Cyan
    $rule = Get-NetFirewallRule -DisplayName $ruleName -ErrorAction Stop
    $rule | Format-List DisplayName, Enabled, Direction, Action, Profile
    $rule | Get-NetFirewallPortFilter | Format-List Protocol, LocalPort
    $rule | Get-NetFirewallAddressFilter | Format-List RemoteAddress
    Write-Host '--- Wi-Fi IPv4 address ---' -ForegroundColor Cyan
    Get-NetIPAddress -InterfaceAlias $interfaceAlias -AddressFamily IPv4 | Where-Object { $_.IPAddress -notlike '169.254*' } | Format-Table -AutoSize IPAddress, PrefixLength
    Write-Host ''
    Write-Host 'Configuration complete. Access is limited to the trusted local subnet.' -ForegroundColor Green
} catch {
    Write-Host ''
    Write-Host 'CONFIGURATION FAILED:' -ForegroundColor Red
    Write-Host $_.Exception.Message -ForegroundColor Red
    Write-Host $_.ScriptStackTrace
} finally {
    Read-Host 'Press Enter to close'
}
