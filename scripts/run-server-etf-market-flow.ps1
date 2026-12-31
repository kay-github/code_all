param(
    [switch]$Install,
    [ValidateSet('run', 'check')]
    [string]$Mode = 'run'
)
$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'
if ((Get-TimeZone).Id -ne 'China Standard Time') { throw 'Expected China Standard Time' }
if ($Install) {
    $trigger = New-ScheduledTaskTrigger -Weekly -DaysOfWeek Monday,Tuesday,Wednesday,Thursday,Friday,Saturday -At '10:10'
    $exe = "$env:SystemRoot\System32\WindowsPowerShell\v1.0\powershell.exe"
    $action = New-ScheduledTaskAction -Execute $exe -Argument ('-NoProfile -NonInteractive -WindowStyle Hidden -ExecutionPolicy Bypass -File "' + $PSCommandPath + '"')
    $settings = New-ScheduledTaskSettingsSet -MultipleInstances IgnoreNew -StartWhenAvailable -WakeToRun -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries -ExecutionTimeLimit (New-TimeSpan -Minutes 6)
    $principal = New-ScheduledTaskPrincipal -UserId ([Security.Principal.WindowsIdentity]::GetCurrent().Name) -LogonType S4U -RunLevel Limited
    Register-ScheduledTask -TaskName 'CodeAll-ETF-MarketFlow' -Action $action -Trigger $trigger -Settings $settings -Principal $principal -Description 'Trigger all-market ETF flows at 10:10 Beijing time' -Force | Out-Null
    exit 0
}

$dir = Join-Path $env:LOCALAPPDATA 'CodeAllMarketTasks'
New-Item -ItemType Directory -Force -Path $dir | Out-Null
$log = Join-Path $dir ('etf-market-flow-' + (Get-Date -Format 'yyyy-MM-dd') + '.log')
('Started ETF flow {0} at {1:o}' -f $Mode,(Get-Date)) | Add-Content -LiteralPath $log -Encoding UTF8
$env:WSL_UTF8 = '1'
[Console]::OutputEncoding = [Text.UTF8Encoding]::new($false)
$ErrorActionPreference = 'Continue'
& "$env:SystemRoot\System32\wsl.exe" -d Ubuntu-22.04 -u root --exec /usr/sbin/runuser -u codeall-etf -- /usr/bin/timeout -k 10s 4m /usr/local/lib/codeall-etf/etf-market-flow.sh "--$Mode" 2>&1 |
    ForEach-Object { $_.ToString() | Add-Content -LiteralPath $log -Encoding UTF8 }
$result = $LASTEXITCODE
('Finished ETF flow with exit code {0} at {1:o}' -f $result,(Get-Date)) | Add-Content -LiteralPath $log -Encoding UTF8
exit $result
