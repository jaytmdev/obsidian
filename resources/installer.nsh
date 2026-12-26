; Uninstalling would otherwise leave the "start with Windows" entry behind.
!macro customUnInstall
  ${ifNot} ${isUpdated}
    DeleteRegValue HKCU "Software\Microsoft\Windows\CurrentVersion\Run" "app.obsidian.launcher"
    DeleteRegValue HKCU "Software\Microsoft\Windows\CurrentVersion\Explorer\StartupApproved\Run" "app.obsidian.launcher"
  ${endIf}
!macroend
