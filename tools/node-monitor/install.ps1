# Run once under the same Windows user as the browser. Paths are optional for portable clients.
param([string]$V2rayNConfig, [string]$ClashVergeProfiles)
$ErrorActionPreference = 'Stop'
$destination = Join-Path $env:LOCALAPPDATA 'Ounify\NodeMonitor'
$utf8 = New-Object System.Text.UTF8Encoding($false)
$clients = [ordered]@{}
if (-not $V2rayNConfig) {
    $app = Get-Process v2rayN -ErrorAction SilentlyContinue | Select-Object -First 1
    if ($app) { $V2rayNConfig = Join-Path (Split-Path $app.Path) 'guiConfigs\guiNConfig.json' }
    if (-not $V2rayNConfig -or -not (Test-Path -LiteralPath $V2rayNConfig)) {
        $V2rayNConfig = Join-Path $env:APPDATA 'v2rayN\guiConfigs\guiNConfig.json'
    }
}
if (Test-Path -LiteralPath $V2rayNConfig -PathType Leaf) {
    $clients.v2rayN = (Resolve-Path -LiteralPath $V2rayNConfig).Path
}
if (-not $ClashVergeProfiles) {
    $ClashVergeProfiles = Join-Path $env:APPDATA 'io.github.clash-verge-rev.clash-verge-rev\profiles.yaml'
}
if (Test-Path -LiteralPath $ClashVergeProfiles -PathType Leaf) {
    $clients.clashVerge = (Resolve-Path -LiteralPath $ClashVergeProfiles).Path
}
if (!$clients.Count) { throw 'Start v2rayN or specify -V2rayNConfig or -ClashVergeProfiles with the path to the active settings file.' }
New-Item -ItemType Directory -Force $destination | Out-Null
$python = Join-Path $destination 'venv\Scripts\python.exe'
if (-not (Test-Path $python)) {
    if (Get-Command py -ErrorAction SilentlyContinue) { py -3 -m venv (Join-Path $destination venv) }
    else { python -m venv (Join-Path $destination venv) }
    if ($LASTEXITCODE) { throw 'Python 3 and venv are required.' }
}
& $python -m pip install --disable-pip-version-check watchdog PyYAML
if ($LASTEXITCODE) { throw 'Could not install watchdog and PyYAML.' }
Copy-Item -LiteralPath (Join-Path $PSScriptRoot 'monitor.py') -Destination $destination -Force
[IO.File]::WriteAllText((Join-Path $destination 'clients.json'), ($clients | ConvertTo-Json), $utf8)
$launcher = Join-Path $destination 'host.cmd'
[IO.File]::WriteAllText($launcher, "@echo off`r`n`"%~dp0venv\Scripts\python.exe`" -I -u `"%~dp0monitor.py`"`r`n", $utf8)
$hostName = 'org.ounify.proxy_monitor'
$manifest = Join-Path $destination "$hostName.json"
$entry = @{ name = $hostName; description = 'Ounify proxy node notifications'; type = 'stdio'; path = $launcher;
    allowed_origins = @('chrome-extension://debeocenbgffdhpjloaafebmbmgafcji/') }
[IO.File]::WriteAllText($manifest, ($entry | ConvertTo-Json), $utf8)
foreach ($browser in 'Google\Chrome', 'Microsoft\Edge', 'Chromium', 'BraveSoftware\Brave-Browser') {
    $key = "HKCU:\Software\$browser\NativeMessagingHosts\$hostName"
    New-Item -Force $key | Out-Null
    Set-Item -Path $key -Value $manifest
}
Write-Host "Registered for the current user: $($clients.Keys -join ', '). Reload the Ounify extension."
