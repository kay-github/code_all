param(
    [switch]$Install,
    [ValidateSet('run', 'check')]
    [string]$Mode = 'run'
)
$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'
$taskName = 'CodeAll-Pulse-Morning'
if ((Get-TimeZone).Id -ne 'China Standard Time') { throw 'Expected China Standard Time' }

if ($Install) {
    $weekdays = 'Monday','Tuesday','Wednesday','Thursday','Friday'
    # The 12:45 check has its own lock and never starts a new collection.
    $triggers = foreach ($time in '11:40','11:55','12:15','12:35','12:45') {
        New-ScheduledTaskTrigger -Weekly -DaysOfWeek $weekdays -At $time
    }
    $exe = "$env:SystemRoot\System32\WindowsPowerShell\v1.0\powershell.exe"
    $action = New-ScheduledTaskAction -Execute $exe -Argument ('-NoProfile -NonInteractive -WindowStyle Hidden -ExecutionPolicy Bypass -File "' + $PSCommandPath + '"')
    $settings = New-ScheduledTaskSettingsSet -MultipleInstances Parallel -StartWhenAvailable -WakeToRun -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries -ExecutionTimeLimit (New-TimeSpan -Minutes 18)
    $principal = New-ScheduledTaskPrincipal -UserId ([Security.Principal.WindowsIdentity]::GetCurrent().Name) -LogonType S4U -RunLevel Limited
    Register-ScheduledTask -TaskName $taskName -Action $action -Trigger $triggers -Settings $settings -Principal $principal -Description 'CodeAll Pulse morning collection and retries (11:40-12:45 Beijing)' -Force | Out-Null
    exit 0
}

$dir = Join-Path $env:LOCALAPPDATA 'CodeAllMarketTasks'
New-Item -ItemType Directory -Force -Path $dir | Out-Null
$log = Join-Path $dir ('pulse-morning-' + (Get-Date -Format 'yyyy-MM-dd') + '.log')
('Started Pulse morning {0} at {1:o}' -f $Mode,(Get-Date)) | Add-Content -LiteralPath $log -Encoding UTF8
$env:WSL_UTF8 = '1'
[Console]::OutputEncoding = [Text.UTF8Encoding]::new($false)
$ErrorActionPreference = 'Continue'
& "$env:SystemRoot\System32\wsl.exe" -d Ubuntu-22.04 -u root --exec /usr/sbin/runuser -u codeall-etf -- /usr/bin/timeout -k 10s 16m /var/lib/codeall-etf/pulse-am/server-pulse-am.sh "--$Mode" 2>&1 |
    ForEach-Object { $_.ToString() | Add-Content -LiteralPath $log -Encoding UTF8 }
$result = $LASTEXITCODE
('Finished Pulse morning with exit code {0} at {1:o}' -f $result,(Get-Date)) | Add-Content -LiteralPath $log -Encoding UTF8
exit $result
