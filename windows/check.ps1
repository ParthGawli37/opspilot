# Installs OpsPilot silently, uses it the way a person would, updates it and removes it. Meant for a throwaway Windows machine.
$ErrorActionPreference = 'Stop'
$setup = Resolve-Path 'out\OpsPilot-Setup.exe'
$app = "$env:LOCALAPPDATA\Programs\OpsPilot"; $data = "$env:LOCALAPPDATA\OpsPilot\live"
$lnk = "$([Environment]::GetFolderPath('Programs'))\OpsPilot.lnk"
function Say($t) { Write-Host "OK  $t" }
function Meta { try { Invoke-RestMethod 'http://127.0.0.1:4317/api/meta' -TimeoutSec 3 -UseBasicParsing } catch { $null } }
function Wait-For([scriptblock]$ok, [string]$what) { for ($n = 0; $n -lt 40; $n++) { if (& $ok) { Say $what; return }; Start-Sleep -Milliseconds 750 }; if (Test-Path "$data\opspilot.log") { Get-Content "$data\opspilot.log" }; throw "Did not happen: $what" }
function Run($exe, $arguments) { $p = Start-Process $exe $arguments -Wait -PassThru; if ($p.ExitCode) { throw "$exe ended with $($p.ExitCode)" } }

# Without Node.js on the path, as on a new computer.
$env:Path = ($env:Path -split ';' | Where-Object { $_ -and -not (Test-Path (Join-Path $_ 'node.exe') -ErrorAction SilentlyContinue) }) -join ';'
if (Get-Command node -ErrorAction SilentlyContinue) { throw 'Node.js is still on the path' }

$t = Get-Date; Run $setup '/S'; Say "installed in $([int]((Get-Date) - $t).TotalSeconds) seconds"
Start-Process $lnk; Wait-For { $m = Meta; $m -and $m.tray } 'the Start menu shortcut starts OpsPilot from the tray'
$page = Invoke-WebRequest 'http://127.0.0.1:4317/' -UseBasicParsing; if ($page.Content -notmatch 'id="root"') { throw 'No page' }; Say 'the page loads'
$h = @{ Origin = 'http://127.0.0.1:4317' }
[void](Invoke-RestMethod 'http://127.0.0.1:4317/api/tasks' -Method Post -Headers $h -ContentType 'application/json' -Body '{"title":"Kept after an update","owner":"You","deadline":"2020-01-01"}' -UseBasicParsing)
if (-not (Test-Path "$data\opspilot.db")) { throw 'The data is in the wrong place' }; Say 'data is kept outside the program folder'
Start-Sleep 22 # The tray looks for reminders every 20 seconds. A crash there would close it.
if (@(Get-CimInstance Win32_Process -Filter "Name='powershell.exe'" | Where-Object CommandLine -match 'tray\.ps1').Count -ne 1) { throw 'The tray is not running once' }; Say 'the tray is still running after checking reminders'
Start-Process $lnk; Start-Sleep 5
if (@(Get-CimInstance Win32_Process -Filter "Name='powershell.exe'" | Where-Object CommandLine -match 'tray\.ps1').Count -ne 1) { throw 'A second tray icon appeared' }; Say 'opening it twice keeps one icon'

Run $setup '/S'; if (Meta) { throw 'The old version is still running' }; Say 'an update closes the running version first'
Start-Process $lnk; Wait-For { Meta } 'it starts again after the update'
if (-not ((Invoke-RestMethod 'http://127.0.0.1:4317/api/tasks' -UseBasicParsing).title -contains 'Kept after an update')) { throw 'Data was lost' }; Say 'data survives an update'

Start-Process "$app\Uninstall.exe" '/S' -Wait; Wait-For { -not (Test-Path "$app\node.exe") -and -not (Test-Path $lnk) } 'uninstalling removes the program and the shortcut'
if (Meta) { throw 'Still running after uninstall' }; if (-not (Test-Path "$data\opspilot.db")) { throw 'A silent uninstall deleted the data' }; Say 'a silent uninstall keeps the data'
