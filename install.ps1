& { [Net.ServicePointManager]::SecurityProtocol = 'Tls12'; $u = 'https://raw.githubusercontent.com/ParthGawli37/opspilot/main'; if ($env:OPSPILOT_TEST_FROM) { $u = $env:OPSPILOT_TEST_FROM }
foreach ($n in 1..12) { try { $s = irm "$u/windows/install.ps1" -TimeoutSec 20 } catch { $s = '' }; if ($s -match '# END\s*$') { iex $s; return }; sleep 2 }
Write-Host 'The connection to GitHub keeps dropping. Try again, or download it in your browser: https://github.com/ParthGawli37/opspilot/releases/latest' }
# Small on purpose, so that a dropped connection cannot cut it in half. It checks that the real script arrived whole.
