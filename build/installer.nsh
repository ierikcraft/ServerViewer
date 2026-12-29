; Permite conexiones entrantes a ServerViewer solo desde la red local.
!macro customInstall
  nsExec::Exec 'netsh advfirewall firewall delete rule name="ServerViewer"'
  Pop $0
  nsExec::Exec 'netsh advfirewall firewall add rule name="ServerViewer" dir=in action=allow program="$INSTDIR\ServerViewer.exe" profile=any remoteip=localsubnet'
  Pop $0
!macroend

!macro customUnInstall
  ${ifNot} ${isUpdated}
    nsExec::Exec 'netsh advfirewall firewall delete rule name="ServerViewer"'
    Pop $0
    DeleteRegValue HKCU "Software\Microsoft\Windows\CurrentVersion\Run" "ServerViewer"
  ${endIf}
!macroend
