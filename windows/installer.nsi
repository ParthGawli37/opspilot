; One-click installer for the current Windows user. No administrator rights. Build: node windows/package.mjs, then makensis windows/installer.nsi
Unicode true
!include "x64.nsh"
!include "FileFunc.nsh"
!ifndef VERSION
  !define VERSION "0.1.0"
!endif
!define KEY "Software\Microsoft\Windows\CurrentVersion\Uninstall\OpsPilot"
!define TRAY '-NoProfile -WindowStyle Hidden -ExecutionPolicy Bypass -File "$INSTDIR\windows\tray.ps1"'

Name "OpsPilot"
OutFile "..\out\OpsPilot-Setup.exe"
Icon "opspilot.ico"
UninstallIcon "opspilot.ico"
RequestExecutionLevel user
InstallDir "$LOCALAPPDATA\Programs\OpsPilot"
SetCompressor /SOLID lzma
AutoCloseWindow true
ShowInstDetails nevershow
BrandingText " "
Page instfiles
UninstPage uninstConfirm
UninstPage instfiles
VIProductVersion "${VERSION}.0"
VIAddVersionKey "ProductName" "OpsPilot"
VIAddVersionKey "FileDescription" "OpsPilot setup"
VIAddVersionKey "FileVersion" "${VERSION}"
VIAddVersionKey "LegalCopyright" " "

!macro CloseApp
  IfFileExists "$INSTDIR\windows\tray.ps1" 0 +2
    nsExec::Exec '"$WINDIR\System32\WindowsPowerShell\v1.0\powershell.exe" ${TRAY} -Quit'
!macroend
; Removes only what this installer put there.
!macro RemoveFiles
  RMDir /r "$INSTDIR\server"
  RMDir /r "$INSTDIR\dist"
  RMDir /r "$INSTDIR\web"
  RMDir /r "$INSTDIR\windows"
  RMDir /r "$INSTDIR\node_modules"
  Delete "$INSTDIR\node.exe"
  Delete "$INSTDIR\NODE-LICENSE.txt"
  Delete "$INSTDIR\package.json"
  Delete "$INSTDIR\package-lock.json"
  Delete "$INSTDIR\README.md"
!macroend

Function .onInit
  ${IfNot} ${RunningX64}
    MessageBox MB_OK|MB_ICONSTOP "OpsPilot needs 64-bit Windows." /SD IDOK
    Abort
  ${EndIf}
  ${DisableX64FSRedirection}
FunctionEnd
Function un.onInit
  ${DisableX64FSRedirection}
FunctionEnd

Section
  !insertmacro CloseApp
  !insertmacro RemoveFiles
  SetOutPath "$INSTDIR"
  File /r "..\out\app\*"
  WriteUninstaller "$INSTDIR\Uninstall.exe"
  CreateShortcut "$SMPROGRAMS\OpsPilot.lnk" "$WINDIR\System32\WindowsPowerShell\v1.0\powershell.exe" '${TRAY} -Launch' "$INSTDIR\windows\opspilot.ico" 0 SW_SHOWMINIMIZED
  WriteRegStr HKCU "${KEY}" "DisplayName" "OpsPilot"
  WriteRegStr HKCU "${KEY}" "DisplayVersion" "${VERSION}"
  WriteRegStr HKCU "${KEY}" "DisplayIcon" "$INSTDIR\windows\opspilot.ico"
  WriteRegStr HKCU "${KEY}" "InstallLocation" "$INSTDIR"
  WriteRegStr HKCU "${KEY}" "UninstallString" '"$INSTDIR\Uninstall.exe"'
  WriteRegStr HKCU "${KEY}" "QuietUninstallString" '"$INSTDIR\Uninstall.exe" /S'
  WriteRegDWORD HKCU "${KEY}" "NoModify" 1
  WriteRegDWORD HKCU "${KEY}" "NoRepair" 1
  ${GetSize} "$INSTDIR" "/S=0K" $0 $1 $2
  IntFmt $0 "0x%08X" $0
  WriteRegDWORD HKCU "${KEY}" "EstimatedSize" "$0"
  IfSilent +2
    Exec '"$WINDIR\System32\WindowsPowerShell\v1.0\powershell.exe" ${TRAY} -Launch'
SectionEnd

Section "Uninstall"
  !insertmacro CloseApp
  !insertmacro RemoveFiles
  Delete "$INSTDIR\Uninstall.exe"
  RMDir "$INSTDIR"
  Delete "$SMPROGRAMS\OpsPilot.lnk"
  Delete "$SMSTARTUP\OpsPilot.lnk"
  DeleteRegKey HKCU "${KEY}"
  IfFileExists "$LOCALAPPDATA\OpsPilot\*.*" 0 kept
  MessageBox MB_YESNO|MB_ICONQUESTION|MB_DEFBUTTON2 "Also delete your OpsPilot messages, tasks and saved keys from this computer? This cannot be undone.$\n$\nChoose No to keep them for a later install." /SD IDNO IDNO kept
  RMDir /r "$LOCALAPPDATA\OpsPilot"
  kept:
SectionEnd
