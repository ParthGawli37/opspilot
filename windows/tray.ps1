# The OpsPilot icon in the Windows tray. It starts the server, opens the page, shows reminders and stops the server on Quit.
param([switch]$Launch, [switch]$Demo, [switch]$Quit)
$ErrorActionPreference = 'Stop'
$root = Split-Path -Parent $PSScriptRoot
$port = 4317; $name = 'OpsPilot'; $folder = 'live'; $extra = ''
if ($Demo) { $port = 4318; $name = 'OpsPilot sample'; $folder = 'demo'; $extra = ' -Demo' }
$url = "http://localhost:$port"
$ps = Join-Path $env:SystemRoot 'System32\WindowsPowerShell\v1.0\powershell.exe'

# The installed app brings its own Node.js and keeps its data outside the program folder, so updating never touches it.
$node = Join-Path $root 'node.exe'; $data = Join-Path $root "data\$folder"
if (Test-Path -LiteralPath $node) { $data = Join-Path $env:LOCALAPPDATA "OpsPilot\$folder"; $env:OPSPILOT_DATA = $data }
else { $node = (Get-Command node -CommandType Application -ErrorAction SilentlyContinue | Select-Object -First 1).Source }

# The installer uses this to close a running OpsPilot before it replaces or removes the files.
if ($Quit) {
  foreach ($p in 4317, 4318) {
    $running = $null
    if (-not [System.Threading.Mutex]::TryOpenExisting("Local\OpsPilot-$p", [ref]$running)) { continue }
    $ask = $null
    if ([System.Threading.EventWaitHandle]::TryOpenExisting("Local\OpsPilot-$p-quit", [ref]$ask)) { [void]$ask.Set() }
    try { if ($running.WaitOne(15000)) { $running.ReleaseMutex() } } catch [System.Threading.AbandonedMutexException] { $running.ReleaseMutex() }
    $running.Dispose()
  }
  exit 0
}

# Start again without a console window, then let the visible one close.
if ($Launch) {
  $i = New-Object System.Diagnostics.ProcessStartInfo
  $i.FileName = $ps; $i.Arguments = "-NoProfile -STA -ExecutionPolicy Bypass -File `"$PSCommandPath`"$extra"
  $i.WorkingDirectory = $root; $i.UseShellExecute = $false; $i.CreateNoWindow = $true
  [void][System.Diagnostics.Process]::Start($i)
  exit 0
}

Add-Type -AssemblyName System.Windows.Forms
Add-Type -AssemblyName System.Drawing
function Open-Page([string]$page = '') { Start-Process "$url/$page" }

# Only one icon. Opening OpsPilot a second time just opens the page.
$first = $false
$mutex = New-Object System.Threading.Mutex($true, "Local\OpsPilot-$port", [ref]$first)
if (-not $first) { Open-Page; exit 0 }
$quitAsked = New-Object System.Threading.EventWaitHandle($false, [System.Threading.EventResetMode]::AutoReset, "Local\OpsPilot-$port-quit")

$script:server = $null; $script:seen = @(); $script:openWhenReady = $true; $script:told = $false; $script:page = ''
function Get-Meta { try { Invoke-RestMethod -Uri "http://127.0.0.1:$port/api/meta" -TimeoutSec 3 -UseBasicParsing } catch { $null } }
function Start-Server {
  $script:told = $false
  if (Get-Meta) { return } # Already running, for example from a terminal.
  $i = New-Object System.Diagnostics.ProcessStartInfo
  if (-not $node) { throw 'Node.js was not found.' }
  $i.FileName = $node
  $i.Arguments = '--disable-warning=ExperimentalWarning server/main.ts --tray'
  if ($Demo) { $i.Arguments += ' --demo' }
  $i.WorkingDirectory = $root; $i.UseShellExecute = $false; $i.CreateNoWindow = $true; $i.RedirectStandardInput = $true
  $script:server = [System.Diagnostics.Process]::Start($i)
}
function Stop-Server {
  if ($script:server -and -not $script:server.HasExited) {
    $script:server.StandardInput.Close() # Asks it to close properly, including the WhatsApp window.
    if (-not $script:server.WaitForExit(8000)) { $script:server.Kill() }
  }
}

# Shortcuts for Start with Windows and the Start menu.
function Get-Link([string]$place) { Join-Path ([Environment]::GetFolderPath($place)) "$name.lnk" }
function Switch-Link([string]$place) {
  $path = Get-Link $place
  if (Test-Path -LiteralPath $path) { Remove-Item -LiteralPath $path; return }
  $s = (New-Object -ComObject WScript.Shell).CreateShortcut($path)
  $s.TargetPath = $ps; $s.Arguments = "-NoProfile -WindowStyle Hidden -ExecutionPolicy Bypass -File `"$PSCommandPath`" -Launch$extra"
  $s.WorkingDirectory = $root; $s.IconLocation = Join-Path $PSScriptRoot 'opspilot.ico'; $s.WindowStyle = 7; $s.Save()
}

$icon = New-Object System.Windows.Forms.NotifyIcon
$icon.Icon = New-Object System.Drawing.Icon((Join-Path $PSScriptRoot 'opspilot.ico'), [System.Windows.Forms.SystemInformation]::SmallIconSize)
$icon.Text = "$name is starting"
$menu = New-Object System.Windows.Forms.ContextMenuStrip
function Add-Item([string]$text, [scriptblock]$do) { $m = New-Object System.Windows.Forms.ToolStripMenuItem($text); $m.add_Click($do); [void]$menu.Items.Add($m); $m }
$open = Add-Item "Open $name" { Open-Page }
$open.Font = New-Object System.Drawing.Font($open.Font, [System.Drawing.FontStyle]::Bold)
$due = Add-Item 'Reminders' { Open-Page '#reminders' }
$review = Add-Item 'Review' { Open-Page '#review' }
[void]$menu.Items.Add((New-Object System.Windows.Forms.ToolStripSeparator))
$auto = Add-Item 'Start with Windows' { Switch-Link 'Startup' }
$start = Add-Item 'Show in Start menu' { Switch-Link 'Programs' }
$again = Add-Item 'Start again' { Stop-Server; $script:openWhenReady = $true; Start-Server; $timer.Interval = 1000 }
[void]$menu.Items.Add((New-Object System.Windows.Forms.ToolStripSeparator))
function Close-All { $timer.Stop(); $listen.Stop(); $icon.Visible = $false; Stop-Server; [System.Windows.Forms.Application]::Exit() }
[void](Add-Item 'Quit' { Close-All })
$menu.add_Opening({ $auto.Checked = Test-Path -LiteralPath (Get-Link 'Startup'); $start.Checked = Test-Path -LiteralPath (Get-Link 'Programs') })
$icon.ContextMenuStrip = $menu
$icon.add_MouseClick({ param($from, $e) if ($e.Button -eq [System.Windows.Forms.MouseButtons]::Left) { Open-Page } })
$icon.add_BalloonTipClicked({ if ($script:page -eq 'log') { Start-Process notepad.exe "`"$(Join-Path $data 'opspilot.log')`"" } else { Open-Page $script:page } })
function Show-Tip([string]$title, [string]$text, [string]$page) { $script:page = $page; $icon.ShowBalloonTip(8000, $title, $text, [System.Windows.Forms.ToolTipIcon]::Info) }

$timer = New-Object System.Windows.Forms.Timer
$timer.Interval = 1000 # Checks every second until the page is ready, then every 20 seconds.
$timer.add_Tick({
  $m = Get-Meta
  if (-not $m) {
    if (-not $script:server -or $script:server.HasExited) {
      $icon.Text = "$name has stopped"
      if (-not $script:told) { $script:told = $true; Show-Tip "$name has stopped" 'Click to see why. Right-click the icon and choose Start again to restart it.' 'log' }
    }
    return
  }
  $timer.Interval = 20000; $script:told = $false
  $now = @($m.due | Where-Object { $_ })
  $icon.Text = "$name, reminders: $($now.Count)"; $due.Text = "Reminders ($($now.Count))"; $review.Text = "Review ($($m.reviewCount))"
  $fresh = @($now | Where-Object { $script:seen -notcontains $_.id })
  $script:seen = @($now | ForEach-Object { $_.id })
  if ($script:openWhenReady) { $script:openWhenReady = $false; Open-Page }
  if ($fresh.Count -eq 1) { Show-Tip 'OpsPilot reminder' $fresh[0].title '#reminders' }
  elseif ($fresh.Count -gt 1) { Show-Tip "$($fresh.Count) OpsPilot reminders" (($fresh | Select-Object -First 3 | ForEach-Object { $_.title }) -join "`n") '#reminders' }
})

$listen = New-Object System.Windows.Forms.Timer
$listen.Interval = 500
$listen.add_Tick({ if ($quitAsked.WaitOne(0)) { Close-All } })

$icon.Visible = $true
try { Start-Server; $timer.Start(); $listen.Start(); [System.Windows.Forms.Application]::Run() }
catch { [void][System.Windows.Forms.MessageBox]::Show("$name could not start. $($_.Exception.Message)", $name) }
finally { $icon.Visible = $false; $icon.Dispose(); Stop-Server; $mutex.ReleaseMutex() }
