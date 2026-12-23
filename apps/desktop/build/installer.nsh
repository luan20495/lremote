; Versions before 0.1.3 were called NoiDesk.exe. The built-in check only looks for the new file name, so close the old one here.
; Its data survives: the old uninstaller runs with --updated, and the database recovers from its log.
!macro customInit
  nsExec::Exec 'taskkill /F /T /IM NoiDesk.exe'
  Pop $0
  Sleep 800
!macroend
