param(
    [switch]$Install,
    [ValidateSet('run', 'check', 'verify')]
    [string]$Mode = 'run'
)

$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'
$taskName = 'CodeAll-Market-Watchdog'

if ($Install) {
    if ((Get-TimeZone).Id -ne 'China Standard Time') { throw 'Expected China Standard Time' }
    $today = [DateTime]::Today.ToString('yyyy-MM-dd')
    function New-MarketTrigger([string]$Time, [string]$Days) {
        @"
<CalendarTrigger>
  <StartBoundary>${today}T${Time}:00</StartBoundary>
  <ScheduleByWeek><DaysOfWeek>$Days</DaysOfWeek><WeeksInterval>1</WeeksInterval></ScheduleByWeek>
</CalendarTrigger>
"@
    }
    $weekdays = '<Monday/><Tuesday/><Wednesday/><Thursday/><Friday/>'
    $triggers = foreach ($time in '08:35', '10:42', '11:35') {
        New-MarketTrigger $time ($weekdays + '<Saturday/>')
    }
    $triggers += foreach ($time in '14:20', '14:37', '17:30', '21:15', '22:45', '23:25') {
        New-MarketTrigger $time $weekdays
    }
    $sid = [Security.Principal.WindowsIdentity]::GetCurrent().User.Value
    $script = [Security.SecurityElement]::Escape($PSCommandPath)
    $exe = [Security.SecurityElement]::Escape("$env:SystemRoot\System32\WindowsPowerShell\v1.0\powershell.exe")
    $xml = @"
<Task version="1.3" xmlns="http://schemas.microsoft.com/windows/2004/02/mit/task">
  <RegistrationInfo><Description>Public market data scan and conditional CodeAll Actions recovery</Description></RegistrationInfo>
  <Triggers>$($triggers -join '')</Triggers>
  <Principals><Principal id="Operator"><UserId>$sid</UserId><LogonType>InteractiveToken</LogonType><RunLevel>LeastPrivilege</RunLevel></Principal></Principals>
  <Settings>
    <MultipleInstancesPolicy>IgnoreNew</MultipleInstancesPolicy>
    <DisallowStartIfOnBatteries>false</DisallowStartIfOnBatteries>
    <StopIfGoingOnBatteries>false</StopIfGoingOnBatteries>
    <StartWhenAvailable>true</StartWhenAvailable>
    <ExecutionTimeLimit>PT6M</ExecutionTimeLimit>
  </Settings>
  <Actions Context="Operator"><Exec><Command>$exe</Command><Arguments>-NoProfile -NonInteractive -WindowStyle Hidden -ExecutionPolicy Bypass -File &quot;$script&quot;</Arguments></Exec></Actions>
</Task>
"@
    Register-ScheduledTask -TaskName $taskName -Xml $xml -Force | Out-Null
    exit 0
}

$logDirectory = Join-Path $env:LOCALAPPDATA 'CodeAllMarketTasks'
New-Item -ItemType Directory -Force -Path $logDirectory | Out-Null
$log = Join-Path $logDirectory ('watchdog-' + (Get-Date -Format 'yyyy-MM-dd') + '.log')
('Starting watchdog {0} at {1:o}' -f $Mode, (Get-Date)) | Add-Content -LiteralPath $log -Encoding UTF8
$wsl = Join-Path $env:SystemRoot 'System32\wsl.exe'
$env:WSL_UTF8 = '1'
[Console]::OutputEncoding = [Text.UTF8Encoding]::new($false)
$ErrorActionPreference = 'Continue'
& $wsl -d Ubuntu-22.04 -u root -- /usr/sbin/runuser -u codeall-etf -- /usr/bin/timeout -k 10s 4m /usr/local/lib/codeall-etf/market-watchdog.sh "--$Mode" 2>&1 |
    ForEach-Object { $_.ToString() | Add-Content -LiteralPath $log -Encoding UTF8 }
$result = $LASTEXITCODE
('Finished watchdog with exit code {0} at {1:o}' -f $result, (Get-Date)) | Add-Content -LiteralPath $log -Encoding UTF8
exit $result
