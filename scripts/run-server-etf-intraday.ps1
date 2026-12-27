param(
    [switch]$Install,
    [ValidateSet('run', 'check')]
    [string]$Mode = 'run'
)
$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'
$taskName = 'CodeAll-ETF-Intraday'
if ((Get-TimeZone).Id -ne 'China Standard Time') { throw 'Expected China Standard Time' }

if ($Install) {
    $weekdays = 'Monday','Tuesday','Wednesday','Thursday','Friday'
    # Keep WSL warm. Subsequent triggers only start if the previous process exited.
    $triggers = foreach ($time in '14:10','14:14','14:19','14:25','14:31','14:34','14:39','14:45','14:50') {
        New-ScheduledTaskTrigger -Weekly -DaysOfWeek $weekdays -At $time
    }
    $exe = "$env:SystemRoot\System32\WindowsPowerShell\v1.0\powershell.exe"
    $action = New-ScheduledTaskAction -Execute $exe -Argument ('-NoProfile -NonInteractive -WindowStyle Hidden -ExecutionPolicy Bypass -File "' + $PSCommandPath + '"')
    $settings = New-ScheduledTaskSettingsSet -MultipleInstances IgnoreNew -StartWhenAvailable -WakeToRun -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries -ExecutionTimeLimit (New-TimeSpan -Minutes 50)
    $principal = New-ScheduledTaskPrincipal -UserId ([Security.Principal.WindowsIdentity]::GetCurrent().Name) -LogonType S4U -RunLevel Limited
    Register-ScheduledTask -TaskName $taskName -Action $action -Trigger $triggers -Settings $settings -Principal $principal -Description 'CodeAll ETF intraday collection and retries (Beijing 14:15 and 14:35 bars)' -Force | Out-Null
    exit 0
}

$dir = Join-Path $env:LOCALAPPDATA 'CodeAllMarketTasks'
New-Item -ItemType Directory -Force -Path $dir | Out-Null
$log = Join-Path $dir ('etf-intraday-' + (Get-Date -Format 'yyyy-MM-dd') + '.log')
('Started ETF intraday {0} at {1:o}' -f $Mode,(Get-Date)) | Add-Content -LiteralPath $log -Encoding UTF8
$env:WSL_UTF8 = '1'
[Console]::OutputEncoding = [Text.UTF8Encoding]::new($false)
$ErrorActionPreference = 'Continue'
& "$env:SystemRoot\System32\wsl.exe" -d Ubuntu-22.04 -u root --exec /usr/sbin/runuser -u codeall-etf -- /usr/bin/timeout -k 10s 47m /usr/local/lib/codeall-etf/etf-intraday.sh "--$Mode" 2>&1 |
    ForEach-Object { $_.ToString() | Add-Content -LiteralPath $log -Encoding UTF8 }
$result = $LASTEXITCODE
('Finished ETF intraday with exit code {0} at {1:o}' -f $result,(Get-Date)) | Add-Content -LiteralPath $log -Encoding UTF8
exit $result
