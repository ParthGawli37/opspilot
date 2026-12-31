# Installs or updates OpsPilot for the current Windows user. In Command Prompt or PowerShell:
#   powershell -c "irm https://raw.githubusercontent.com/ParthGawli37/opspilot/main/install.ps1 | iex"
& {
  $ErrorActionPreference = 'Stop'; $ProgressPreference = 'SilentlyContinue'
  [Net.ServicePointManager]::SecurityProtocol = [Net.ServicePointManager]::SecurityProtocol -bor [Net.SecurityProtocolType]::Tls12
  $from = 'https://github.com/ParthGawli37/opspilot/releases/latest/download'
  $about = 'https://api.github.com/repos/ParthGawli37/opspilot/releases/latest'
  if ($env:OPSPILOT_TEST_FROM) { $from = $env:OPSPILOT_TEST_FROM; $about = "$from/about" } # Used by the automatic tests.
  $name = 'OpsPilot-Setup.exe'
  $file = Join-Path $env:TEMP "OpsPilot-Setup-$([guid]::NewGuid().ToString('N')).exe"
  $curl = Join-Path $env:SystemRoot 'System32\curl.exe' # Part of Windows 10 and 11. It can carry on where a dropped download stopped.
  try {
    $sum = $null
    for ($n = 1; -not $sum; $n++) {
      try { $r = Invoke-WebRequest "$from/$name.sha256" -UseBasicParsing -TimeoutSec 30; $sum = ([Text.Encoding]::ASCII.GetString([byte[]]@($r.RawContentStream.ToArray())) -split '\s')[0] }
      catch {
        if ($_.Exception.Response -and [int]$_.Exception.Response.StatusCode -eq 404) {
          # The first release has no checksum file, so ask GitHub for the one it worked out itself.
          $asset = $null; try { $asset = (Invoke-RestMethod $about -UseBasicParsing -TimeoutSec 30).assets | Where-Object { $_.name -eq $name } } catch { }
          if (-not $asset) { throw 'The installer has not been published on GitHub yet, or is still being built. Try again in a few minutes.' }
          $sum = $asset.digest -replace '^sha256:', ''; if (-not $sum) { throw 'GitHub has no checksum for the installer yet. Try again in a few minutes.' }
          continue
        }
        if ($n -ge 1) { throw "GitHub could not be reached. Check your internet connection and try again. ($($_.Exception.Message))" }
        Start-Sleep 2
      }
    }
    Write-Host 'Downloading OpsPilot (about 30 MB)'
    $ok = $false
    for ($n = 1; $n -le 12 -and -not $ok; $n++) {
      if ($n -gt 1) { Write-Host "The connection dropped. Carrying on (try $n of 12)"; Start-Sleep 2 }
      if ((Test-Path $curl) -and $n -le 9) {
        & $curl -fL -# --connect-timeout 20 --speed-limit 500 --speed-time 30 -C - -o $file "$from/$name"
        if ($LASTEXITCODE -eq 33) { Remove-Item -LiteralPath $file -ErrorAction SilentlyContinue }
        if ($LASTEXITCODE) { continue }
      }
      else { try { Invoke-WebRequest "$from/$name" -OutFile $file -UseBasicParsing } catch { continue } }
      # Not Get-FileHash: Windows PowerShell cannot find it when it is started from PowerShell 7.
      $data = [IO.File]::OpenRead($file); $sha = [Security.Cryptography.SHA256]::Create()
      try { $hash = [BitConverter]::ToString($sha.ComputeHash($data)) -replace '-', '' } finally { $data.Dispose(); $sha.Dispose() }
      if ($hash -eq $sum) { $ok = $true } else { Remove-Item -LiteralPath $file } # Damaged on the way: start over.
    }
    if (-not $ok) { throw "The download kept failing. Try again, or download it in your browser: $from/$name" }
    Write-Host 'Installing'
    $p = Start-Process $file '/S' -Wait -PassThru
    if ($p.ExitCode) { throw "The installer ended with code $($p.ExitCode)." }
    Start-Process (Join-Path ([Environment]::GetFolderPath('Programs')) 'OpsPilot.lnk')
    Write-Host 'OpsPilot is installed and opening now. Look for its icon next to the clock.'
  }
  catch { Write-Host "OpsPilot was not installed. $($_.Exception.Message)" -ForegroundColor Red }
  finally { Remove-Item -LiteralPath $file -ErrorAction SilentlyContinue }
}
