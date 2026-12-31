# Installs or updates OpsPilot for the current Windows user. In Command Prompt or PowerShell:
#   powershell -c "irm https://raw.githubusercontent.com/ParthGawli37/opspilot/main/install.ps1 | iex"
& {
  $ErrorActionPreference = 'Stop'; $ProgressPreference = 'SilentlyContinue'
  [Net.ServicePointManager]::SecurityProtocol = [Net.ServicePointManager]::SecurityProtocol -bor [Net.SecurityProtocolType]::Tls12
  $file = Join-Path $env:TEMP "OpsPilot-Setup-$([guid]::NewGuid().ToString('N')).exe"
  try {
    Write-Host 'Downloading OpsPilot (about 30 MB)'
    Invoke-WebRequest 'https://github.com/ParthGawli37/opspilot/releases/latest/download/OpsPilot-Setup.exe' -OutFile $file -UseBasicParsing
    Write-Host 'Installing'
    $p = Start-Process $file '/S' -Wait -PassThru
    if ($p.ExitCode) { throw "The installer ended with code $($p.ExitCode)." }
    Start-Process (Join-Path ([Environment]::GetFolderPath('Programs')) 'OpsPilot.lnk')
    Write-Host 'OpsPilot is installed and opening now. Look for its icon next to the clock.'
  }
  catch { Write-Host "OpsPilot was not installed. $($_.Exception.Message)" -ForegroundColor Red }
  finally { Remove-Item -LiteralPath $file -ErrorAction SilentlyContinue }
}
