; Versions before 0.1.3 were called NoiDesk.exe. The built-in check only looks for the new file name, so close the old one here.
; Its data survives: the old uninstaller runs with --updated, and the database recovers from its log.
!macro customInit
  nsExec::Exec 'taskkill /F /T /IM NoiDesk.exe'
  Pop $0
  Sleep 800
!macroend

; Removing the app also removes its Windows service, which needs administrator rights once more. The server's accounts are
; handed back to %ProgramData%\LRemote\handover, where a later installation picks them up. Updates leave the service alone.
!macro customUnInstall
  ${ifNot} ${isUpdated}
    IfFileExists "$INSTDIR\resources\service\LRemoteService.exe" 0 lremote_no_service
    ExecWait '"$INSTDIR\resources\service\LRemoteService.exe" state' $0
    ${if} $0 != 11
      ExecWait '"$INSTDIR\resources\service\LRemoteService.exe" off' $0
    ${endif}
    lremote_no_service:
  ${endif}
!macroend
