<#
  LRemoteService.exe on a real Windows: installing, who may do what, restarting, updating, rolling back and removing.
  Needs an administrator, the packaged app (release\win-unpacked) and a folder with server data.
  It creates a local account for a few seconds. Run it only on a machine that is thrown away afterwards.
#>
param([string]$App, [string]$Data)
$ErrorActionPreference = 'Stop'
$svc = Join-Path $App 'resources\service\LRemoteService.exe'
$program = "$env:ProgramFiles\LRemote Server"
$dir = "$env:ProgramData\LRemote"
$script:failed = 0
function Step($name, [scriptblock]$do) {
  try { $note = & $do; Write-Host "ok   $name$(if ($note) { ": $note" })" }
  catch { $script:failed++; Write-Host "FAIL $name`n     $($_.Exception.Message)" }
}
function Must($ok, $what) { if (-not $ok) { throw $what } }
function Call { $p = Start-Process $svc -ArgumentList $args -Wait -PassThru -WindowStyle Hidden; $p.ExitCode }
function Quote($s) { '"' + $s + '"' }
function Health($address = '127.0.0.1') { try { (& curl.exe -sk --max-time 5 "https://${address}:8787/api/v1/health") -match 'lremote' } catch { $false } }
function WaitHealth($seconds = 60) { for ($i = 0; $i -lt $seconds * 2; $i++) { if (Health) { return $true }; Start-Sleep -Milliseconds 500 }; $false }
$settings = Join-Path $env:TEMP 'server.env.txt'
Set-Content $settings '# no settings'

Step 'not installed yet' { Must ((Call state) -eq 11) 'state is not 11' }
Step 'installs and starts' {
  $t = Get-Date
  $code = Call on (Quote $Data) (Quote $settings) (Quote $App)
  if ($code) { Get-Content "$program\setup.log" -ErrorAction SilentlyContinue | Write-Host }
  Must ($code -eq 0) "exit code $code"
  Must (Health) 'no answer on 8787'
  "$([int]((Get-Date) - $t).TotalSeconds) s"
}
Get-Content "$program\setup.log" -ErrorAction SilentlyContinue | Write-Host
Step 'other machines can reach it' {
  $ip = (Get-NetIPAddress -AddressFamily IPv4 | Where-Object { $_.IPAddress -notmatch '^(127|169\.254)\.' } | Select-Object -First 1).IPAddress
  Must (Health $ip) "no answer on $ip"
  $rules = @(Get-NetFirewallRule -DisplayName 'LRemote Server')
  Must ($rules.Count -eq 2) "$($rules.Count) firewall rules"
  ($rules | ForEach-Object { "$($_.Profile)" }) -join ' / '
}
Step 'starts with Windows, under its own account' {
  $s = Get-CimInstance Win32_Service -Filter "Name='LRemoteServer'"
  Must ($s.StartName -eq 'NT SERVICE\LRemoteServer') "account $($s.StartName)"
  Must ($s.StartMode -eq 'Auto') $s.StartMode
  $all = @(Get-CimInstance Win32_Process -Filter "Name='LRemoteServer.exe' or Name='LRemoteService.exe'")
  Must ($all.Count -ge 2) "$($all.Count) processes"
  foreach ($p in $all) { $o = Invoke-CimMethod -InputObject $p -MethodName GetOwner; Must ($o.User -eq 'LRemoteServer') "$($p.Name) runs as $($o.User)" }
  & sc.exe qprivs LRemoteServer 512 | Out-String | Write-Host
  $s.PathName
}
foreach ($p in $dir, "$dir\data", "$dir\control", "$dir\data\server.key", "$dir\control\status.json", $program) { & icacls.exe $p | Write-Host }

Step 'an ordinary person cannot read the accounts, send requests or replace the program' {
  $word = -join ((48..57) + (65..90) + (97..122) | Get-Random -Count 20 | ForEach-Object { [char]$_ }) + '!aA1'
  $secret = ConvertTo-SecureString $word -AsPlainText -Force
  New-LocalUser plain -Password $secret | Out-Null
  Add-LocalGroupMember -SID S-1-5-32-545 -Member plain -ErrorAction SilentlyContinue
  try {
    $out = "$env:PUBLIC\plain.txt"
    $try = @"
`$r = @{}
function T(`$n, `$f) { try { & `$f | Out-Null; `$r[`$n] = 'ALLOWED' } catch { `$r[`$n] = 'denied (' + (`$_.Exception.Message -replace '[;\r\n]', ' ') + ')' } }
`$ErrorActionPreference = 'Stop'
T 'read key' { Get-Content '$dir\data\server.key' }
T 'list data' { Get-ChildItem '$dir\data' }
T 'read status' { Get-Content '$dir\control\status.json' }
T 'send request' { Set-Content '$dir\control\ask-x.json' 'x' }
T 'change program' { Set-Content '$program\x.txt' 'x' }
T 'stop service' { Stop-Service LRemoteServer }
T 'run program folder' { Get-ChildItem '$program' }
(`$r.GetEnumerator() | Sort-Object Name | ForEach-Object { "`$(`$_.Name)=`$(`$_.Value)" }) -join '; ' | Set-Content '$out'
"@
    $file = "$env:PUBLIC\try.ps1"
    Set-Content $file $try
    Start-Process powershell.exe -Credential (New-Object PSCredential("$env:COMPUTERNAME\plain", $secret)) -WorkingDirectory $env:PUBLIC -Wait -ArgumentList '-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', $file
    $got = Get-Content $out
    Write-Host "     $got"
    foreach ($n in 'read key', 'list data', 'read status', 'send request', 'change program', 'stop service') { Must ($got -match "$n=denied") "$n was not denied" }
  } finally { Remove-LocalUser plain }
}
Step 'comes back after the server is killed' {
  $before = (Get-Process LRemoteServer).Id
  Stop-Process -Name LRemoteServer -Force
  Start-Sleep 2
  Must (WaitHealth 30) 'not back'
  Must ((Get-Process LRemoteServer).Id -ne $before) 'same process'
}
Step 'stops cleanly and starts again, as on a restart of the PC' {
  $t = Get-Date
  Stop-Service LRemoteServer
  $took = [int]((Get-Date) - $t).TotalSeconds
  Must (-not (Get-Process LRemoteServer -ErrorAction SilentlyContinue)) 'the server is still there'
  Must (-not (Test-Path "$dir\control\status.json")) 'it was cut off instead of closing'
  Must ((Call state) -eq 10) 'state is not 10'
  Start-Service LRemoteServer
  Must (WaitHealth) 'not back'
  "stopped in $took s"
}
Step 'settings that do not work are rolled back' {
  Set-Content $settings 'TURN_URLS=turn:example.test'
  Must ((Call config (Quote $settings)) -eq 22) 'not refused'
  Must (WaitHealth) 'not back'
}
Step 'updates, and rolls back an update that does not start' {
  Must ((Call update (Quote $App)) -eq 0) 'update failed'
  Must (Health) 'no answer after the update'
  $bad = Join-Path $env:TEMP 'bad-app'
  New-Item -ItemType Directory -Force "$bad\resources" | Out-Null
  Copy-Item "$App\LRemote.exe" $bad
  Set-Content "$bad\resources\app.asar" 'x'
  Must ((Call update (Quote $bad)) -eq 22) 'a broken update was accepted'
  Must (WaitHealth) 'not back'
  Must (@(Get-ChildItem $env:ProgramFiles -Filter 'LRemote Server*').Count -eq 1) 'leftover folders'
}
if ($script:failed) { Get-Content "$dir\data\service.log" -Tail 30 -ErrorAction SilentlyContinue | Write-Host }
Step 'removes itself and hands the data back unchanged' {
  $code = Call off
  Must ($code -eq 0) "exit code $code"
  Must ((Call state) -eq 11) 'still installed'
  Must (-not (Test-Path $program)) 'program folder left'
  Must (-not (Get-NetFirewallRule -DisplayName 'LRemote Server' -ErrorAction SilentlyContinue)) 'firewall rules left'
  foreach ($f in 'server.key', 'tls.json') { Must ((Get-FileHash "$dir\handover\$f").Hash -eq (Get-FileHash "$Data\$f").Hash) "$f changed" }
  Must (-not (Test-Path "$dir\data")) 'a second copy is left'
}
Write-Host $(if ($script:failed) { "$($script:failed) FAILED" } else { 'All steps passed' })
exit [int]($script:failed -gt 0)
