!include "WordFunc.nsh"

!macro customInit
  ReadRegStr $0 HKCU "Software\Microsoft\Windows\CurrentVersion\Uninstall\${UNINSTALL_APP_KEY}" "DisplayVersion"
  StrCmp $0 "" voz_init_done
  ${VersionCompare} "$0" "${VERSION}" $1
  StrCmp $1 1 0 voz_init_done
  SetErrorLevel 1
  Abort "Uma versão mais recente do Voz já está instalada."
voz_init_done:
!macroend

!macro customRemoveFiles
  SetOutPath "$TEMP"
  !include "${BUILD_RESOURCES_DIR}\electron-install-files.nsh"
  Delete "$INSTDIR\${UNINSTALL_FILENAME}"
  RMDir "$INSTDIR"
!macroend
!macro customCheckAppRunning
voz_check_app:
  ${nsProcess::FindProcess} "${APP_EXECUTABLE_FILENAME}" $R0
  StrCmp $R0 0 0 voz_app_closed
  MessageBox MB_RETRYCANCEL|MB_ICONEXCLAMATION "Feche o Voz antes de continuar." /SD IDCANCEL IDRETRY voz_check_app
  SetErrorLevel 2
  Quit
voz_app_closed:
!macroend
