; Ola Windows NSIS Installer / Updater / Uninstaller UI Customization
!ifndef BUILD_UNINSTALLER
  !define MUI_WELCOMEPAGE_TITLE "Ola — Multi-Agent AI Workspace"
  !define MUI_WELCOMEPAGE_TITLE_3LINES
  !define MUI_WELCOMEPAGE_TEXT "Welcome to Ola Setup.$\r$\n$\r$\nThis wizard will install or update Ola on your computer, preserving your existing workspace, models, and local configuration.$\r$\n$\r$\nClick Next to continue."
  !define MUI_FINISHPAGE_TITLE "Ola is ready"
  !define MUI_FINISHPAGE_TITLE_3LINES
  !define MUI_FINISHPAGE_TEXT "Ola has been installed and updated successfully.$\r$\n$\r$\nClick Finish to close setup and launch your AI workspace."
!else
  !define MUI_UNCONFIRMPAGE_TEXT_TOP "You are about to remove the Ola application binary from this computer. Your local workspace data (~/.ola) is preserved unless removed manually."
!endif

!define MUI_ABORTWARNING
; electron-builder already defines MUI_HEADERIMAGE / MUI_HEADERIMAGE_RIGHT and the
; bitmap paths from the nsis.installerHeader / installerSidebar config. Re-defining
; them here makes makensis fail with "already defined" during Windows packaging.
