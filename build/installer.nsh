; Ola Windows NSIS Installer / Updater / Uninstaller UI Customization

!define MUI_HEADER_TRANSPARENT_TEXT
!define MUI_ABORTWARNING

!ifndef BUILD_UNINSTALLER
  !define MUI_WELCOMEPAGE_TITLE "$(OLA_WELCOME_TITLE)"
  !define MUI_WELCOMEPAGE_TITLE_3LINES
  !define MUI_WELCOMEPAGE_TEXT "$(OLA_WELCOME_TEXT)"
  !define MUI_FINISHPAGE_TITLE "$(OLA_FINISH_TITLE)"
  !define MUI_FINISHPAGE_TITLE_3LINES
  !define MUI_FINISHPAGE_TEXT "$(OLA_FINISH_TEXT)"
!else
  !define MUI_UNCONFIRMPAGE_TEXT_TOP "$(OLA_UNCONFIRM_TEXT)"
!endif

; `customHeader` is invoked by electron-builder right after `!insertmacro addLangs`,
; where `${LANG_ENGLISH}` and `${LANG_SIMPCHINESE}` are guaranteed to be defined.
!macro customHeader
  BrandingText "Ola"

  !ifndef BUILD_UNINSTALLER
    LangString OLA_WELCOME_TITLE ${LANG_ENGLISH} "Welcome to Ola"
    LangString OLA_WELCOME_TITLE ${LANG_SIMPCHINESE} "欢迎安装 Ola"

    LangString OLA_WELCOME_TEXT ${LANG_ENGLISH} "Multi-Agent AI Workspace for your desktop.$\r$\n$\r$\nThis wizard will install or update Ola while preserving your existing workspace, models, and local configuration.$\r$\n$\r$\nClick Next to continue."
    LangString OLA_WELCOME_TEXT ${LANG_SIMPCHINESE} "新一代 AI 多智能体协作工作台。$\r$\n$\r$\n此向导将在您的电脑上安装或更新 Ola，原有工作区、模型配置及本地数据均会自动保留。$\r$\n$\r$\n点击「下一步」继续。"

    LangString OLA_FINISH_TITLE ${LANG_ENGLISH} "Ola is ready"
    LangString OLA_FINISH_TITLE ${LANG_SIMPCHINESE} "Ola 已准备就绪"

    LangString OLA_FINISH_TEXT ${LANG_ENGLISH} "Ola has been installed and updated successfully.$\r$\n$\r$\nClick Finish to close setup and launch your AI workspace."
    LangString OLA_FINISH_TEXT ${LANG_SIMPCHINESE} "Ola 已成功安装并更新完成。$\r$\n$\r$\n点击「完成」关闭向导并立即启动您的 AI 工作台。"
  !else
    LangString OLA_UNCONFIRM_TEXT ${LANG_ENGLISH} "You are about to remove the Ola application from this computer. Your local workspace data (~/.ola) is preserved unless removed manually."
    LangString OLA_UNCONFIRM_TEXT ${LANG_SIMPCHINESE} "即将从此电脑中卸载 Ola 应用程序。您的本地工作区数据（~/.ola）将被保留，不会被自动删除。"
  !endif
!macroend

; electron-builder already defines MUI_HEADERIMAGE / MUI_HEADERIMAGE_RIGHT and the
; bitmap paths from the nsis.installerHeader / installerSidebar config. Re-defining
; them here makes makensis fail with "already defined" during Windows packaging.
