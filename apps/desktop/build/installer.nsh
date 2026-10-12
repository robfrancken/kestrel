; Custom NSIS steps for the Windows installer (electron-builder.config.mjs `nsis.include`).
;
; CONN-10: the command-line launcher, resources\bin\<executable>.cmd, goes on the user's PATH on install and comes off
; it on uninstall. An update uninstalls the old version first, then installs the new one, so the entry stays.

!macro suiteUserPath ACTION
  nsExec::ExecToLog 'powershell.exe -NoProfile -NonInteractive -ExecutionPolicy Bypass -File "$INSTDIR\resources\user-path.ps1" ${ACTION} "$INSTDIR\resources\bin"'
  Pop $0
  ; Tell running programs (Explorer, so new terminals) that the environment changed: HWND_BROADCAST, WM_SETTINGCHANGE.
  SendMessage 0xFFFF 0x1A 0 "STR:Environment" /TIMEOUT=5000
!macroend

!macro customInstall
  !insertmacro suiteUserPath "-Add"
!macroend

!macro customUnInstall
  !insertmacro suiteUserPath "-Remove"
!macroend
