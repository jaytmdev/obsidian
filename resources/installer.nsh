; Keep the native assisted wizard, including its translated text and keyboard navigation.
; Only the new Obsidian-specific copy is English; other languages use the Modern UI labels.
!macro customWelcomePage
  !insertmacro skipPageIfUpdated
  !define MUI_PAGE_CUSTOMFUNCTION_SHOW ObsidianSetupWelcome
  !insertmacro MUI_PAGE_WELCOME

  Function ObsidianSetupWelcome
    ${If} $LANGUAGE == 1033 ; English (US)
      SendMessage $mui.WelcomePage.Title ${WM_SETTEXT} 0 "STR:Welcome to Obsidian"
      SendMessage $mui.WelcomePage.Text ${WM_SETTEXT} 0 "STR:One library for every PC game you own.$\r$\n$\r$\nChoose who can use Obsidian and where to install it. Use a dedicated launcher folder, away from your games, saves and backups.$\r$\n$\r$\nUpdates can replace the installation folder. Move personal files out before updating. Obsidian's standard user data is kept."
    ${EndIf}
  FunctionEnd
!macroend

!macro customUnWelcomePage
  !define MUI_PAGE_CUSTOMFUNCTION_SHOW un.ObsidianRemoveWelcome
  !insertmacro MUI_UNPAGE_WELCOME

  Function un.ObsidianRemoveWelcome
    ${If} $LANGUAGE == 1033 ; English (US)
      SendMessage $mui.WelcomePage.Title ${WM_SETTEXT} 0 "STR:Uninstall Obsidian"
      SendMessage $mui.WelcomePage.Text ${WM_SETTEXT} 0 "STR:Uninstall removes the entire launcher installation folder and its shortcuts. Move any personal files out of that folder before continuing.$\r$\n$\r$\nObsidian's standard user data, and any games, saves or backups stored outside the installation folder, are kept."
    ${EndIf}
  FunctionEnd
!macroend

; Uninstalling would otherwise leave the "start with Windows" entry behind.
!macro customUnInstall
  ${ifNot} ${isUpdated}
    DeleteRegValue HKCU "Software\Microsoft\Windows\CurrentVersion\Run" "app.obsidian.launcher"
    DeleteRegValue HKCU "Software\Microsoft\Windows\CurrentVersion\Explorer\StartupApproved\Run" "app.obsidian.launcher"
  ${endIf}
!macroend
