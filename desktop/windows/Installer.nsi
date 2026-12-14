Unicode true
!include "MUI2.nsh"
!include "LogicLib.nsh"
!include "x64.nsh"

Name "易拓 AI"
OutFile "${OUTPUT_FILE}"
InstallDir "$LOCALAPPDATA\Programs\Yituo AI"
InstallDirRegKey HKCU "Software\YituoAI" "InstallDir"
RequestExecutionLevel user
SetCompressor /SOLID zlib
BrandingText "易拓 AI · 手机远控"
VIProductVersion "${FILE_VERSION}"
VIAddVersionKey /LANG=2052 "ProductName" "易拓 AI"
VIAddVersionKey /LANG=2052 "FileDescription" "易拓 AI 安装程序"
VIAddVersionKey /LANG=2052 "FileVersion" "${PRODUCT_VERSION}"
VIAddVersionKey /LANG=2052 "ProductVersion" "${PRODUCT_VERSION}"
VIAddVersionKey /LANG=2052 "LegalCopyright" "易拓 AI · 开源组件版权见随附许可证"

!define MUI_ICON "${APP_DIR}/Pocket.ico"
!define MUI_UNICON "${APP_DIR}/Pocket.ico"
!define MUI_ABORTWARNING
!define MUI_FINISHPAGE_RUN "$INSTDIR\app\Yituo-AI.exe"
!define MUI_FINISHPAGE_RUN_TEXT "$(LaunchApp)"
!define MUI_UNCONFIRMPAGE_TEXT_TOP "$(UninstallNotice)"
!insertmacro MUI_PAGE_WELCOME
!insertmacro MUI_PAGE_DIRECTORY
!insertmacro MUI_PAGE_INSTFILES
!insertmacro MUI_PAGE_FINISH
!insertmacro MUI_UNPAGE_CONFIRM
!insertmacro MUI_UNPAGE_INSTFILES
!insertmacro MUI_LANGUAGE "English"
!insertmacro MUI_LANGUAGE "SimpChinese"
!insertmacro MUI_LANGUAGE "TradChinese"

LangString LaunchApp ${LANG_ENGLISH} "Launch Yituo AI"
LangString LaunchApp ${LANG_SIMPCHINESE} "运行易拓 AI"
LangString LaunchApp ${LANG_TRADCHINESE} "執行易拓 AI"
LangString Need64 ${LANG_ENGLISH} "Yituo AI requires 64-bit Windows."
LangString Need64 ${LANG_SIMPCHINESE} "易拓 AI 需要 64 位 Windows 系统。"
LangString Need64 ${LANG_TRADCHINESE} "易拓 AI 需要 64 位 Windows 系統。"
LangString CloseApp ${LANG_ENGLISH} "Please exit Yituo AI from the system tray, then click Retry. Remote control will stop while the application is closed."
LangString CloseApp ${LANG_SIMPCHINESE} "请先右键系统托盘中的易拓 AI，选择退出，再点击重试。退出期间手机远控会停止。"
LangString CloseApp ${LANG_TRADCHINESE} "請先右鍵系統匣中的易拓 AI，選擇退出，再按重試。退出期間手機遠端控制會停止。"
LangString UninstallNotice ${LANG_ENGLISH} "Yituo AI will be removed. Your local account and pairing settings will be preserved for reinstalling."
LangString UninstallNotice ${LANG_SIMPCHINESE} "即将卸载易拓 AI。本机账号与配对配置会保留，方便重新安装后继续使用。"
LangString UninstallNotice ${LANG_TRADCHINESE} "即將解除安裝易拓 AI。本機帳號與配對設定會保留，方便重新安裝後繼續使用。"

!macro CheckRunning PREFIX
Function ${PREFIX}CheckRunning
  retry:
  System::Call 'kernel32::OpenMutexW(i 0x100000, i 0, w "Local\CodexPocket-EXE-Launcher") p .r0'
  ${If} $0 != 0
    System::Call 'kernel32::CloseHandle(p r0)'
    IfSilent cancel
    MessageBox MB_RETRYCANCEL|MB_ICONEXCLAMATION "$(CloseApp)" IDRETRY retry
    cancel:
    SetErrorLevel 2
    Abort
  ${EndIf}
FunctionEnd
!macroend
!insertmacro CheckRunning ""
!insertmacro CheckRunning "un."

Function .onInit
  SetShellVarContext current
  ${IfNot} ${RunningX64}
    MessageBox MB_OK|MB_ICONSTOP "$(Need64)"
    SetErrorLevel 3
    Abort
  ${EndIf}
  SetRegView 64
  Call CheckRunning
FunctionEnd

Function un.onInit
  SetShellVarContext current
  SetRegView 64
  Call un.CheckRunning
FunctionEnd

Section "易拓 AI" MainSection
  SectionIn RO
  Call CheckRunning
  SetOutPath "$INSTDIR\app"
  File /r "${APP_DIR}/*"
  WriteUninstaller "$INSTDIR\Uninstall.exe"
  CreateShortcut "$SMPROGRAMS\易拓 AI.lnk" "$INSTDIR\app\Yituo-AI.exe" "" "$INSTDIR\app\Pocket.ico"
  CreateShortcut "$DESKTOP\易拓 AI.lnk" "$INSTDIR\app\Yituo-AI.exe" "" "$INSTDIR\app\Pocket.ico"
  WriteRegStr HKCU "Software\YituoAI" "InstallDir" "$INSTDIR"
  WriteRegStr HKCU "Software\Microsoft\Windows\CurrentVersion\Uninstall\YituoAI" "DisplayName" "易拓 AI"
  WriteRegStr HKCU "Software\Microsoft\Windows\CurrentVersion\Uninstall\YituoAI" "DisplayVersion" "${PRODUCT_VERSION}"
  WriteRegStr HKCU "Software\Microsoft\Windows\CurrentVersion\Uninstall\YituoAI" "Publisher" "易拓 AI"
  WriteRegStr HKCU "Software\Microsoft\Windows\CurrentVersion\Uninstall\YituoAI" "InstallLocation" "$INSTDIR"
  WriteRegStr HKCU "Software\Microsoft\Windows\CurrentVersion\Uninstall\YituoAI" "DisplayIcon" "$INSTDIR\app\Pocket.ico"
  WriteRegStr HKCU "Software\Microsoft\Windows\CurrentVersion\Uninstall\YituoAI" "UninstallString" '$"$INSTDIR\Uninstall.exe$"'
  WriteRegStr HKCU "Software\Microsoft\Windows\CurrentVersion\Uninstall\YituoAI" "QuietUninstallString" '$"$INSTDIR\Uninstall.exe$" /S'
  WriteRegStr HKCU "Software\Microsoft\Windows\CurrentVersion\Uninstall\YituoAI" "URLInfoAbout" "https://www.yituohub.si/remote-control"
  WriteRegDWORD HKCU "Software\Microsoft\Windows\CurrentVersion\Uninstall\YituoAI" "EstimatedSize" ${INSTALLED_KB}
  WriteRegDWORD HKCU "Software\Microsoft\Windows\CurrentVersion\Uninstall\YituoAI" "NoModify" 1
  WriteRegDWORD HKCU "Software\Microsoft\Windows\CurrentVersion\Uninstall\YituoAI" "NoRepair" 1
SectionEnd

Section "Uninstall"
  Call un.CheckRunning
  ; Delete only packaged files; never recursively remove a user-selected folder.
  !include "${UNINSTALL_FILES}"
  Delete "$DESKTOP\易拓 AI.lnk"
  Delete "$SMPROGRAMS\易拓 AI.lnk"
  DeleteRegKey HKCU "Software\Microsoft\Windows\CurrentVersion\Uninstall\YituoAI"
  DeleteRegKey HKCU "Software\YituoAI"
  Delete "$INSTDIR\Uninstall.exe"
  RMDir "$INSTDIR"
SectionEnd
