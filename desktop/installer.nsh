; 安装和更新都沿用当前用户的安装登记。
!macro customInstallMode
  StrCpy $isForceCurrentInstall "1"
!macroend

!ifndef BUILD_UNINSTALLER
  Var DirectoryInput
  Var DirectoryPreview
  Var DirectoryInputText
  Var DirectoryDestination
  Var RegisteredDirectory

  !macro customInit
    !insertmacro setInstallModePerUser
    StrCpy $hasPerMachineInstallation "0"
    StrCpy $hasPerUserInstallation "1"
    ReadRegStr $RegisteredDirectory HKCU "${INSTALL_REGISTRY_KEY}" InstallLocation
    StrCpy $DirectoryInputText $INSTDIR
    Call VerifyPreviousInstallation
    ${If} ${Errors}
      ${IfNot} ${Silent}
        MessageBox MB_ICONEXCLAMATION|MB_OK "无法确认旧安装目录只包含程序文件。请检查并移出需要保留的文件。"
      ${EndIf}
      SetErrorLevel 2
      Quit
    ${EndIf}
  !macroend

  !macro customInstall
    WriteRegDWORD HKCU "${INSTALL_REGISTRY_KEY}" ManagedUninstall 1
  !macroend

  !macro customPageAfterChangeDir
    Page custom DirectoryPage DirectoryLeave
  !macroend

  !macro customHeader
  Function DirectoryPage
    ${If} ${isUpdated}
      Abort
    ${EndIf}
    !insertmacro MUI_HEADER_TEXT "选择安装位置" "选择用于保存 ECMWF Downloader 程序文件的目录。"
    nsDialogs::Create 1018
    Pop $0
    ${If} $0 == error
      Abort
    ${EndIf}
    ${NSD_CreateLabel} 0 0 100% 16u "目标目录"
    Pop $0
    ${NSD_CreateDirRequest} 0 18u 77% 14u "$DirectoryInputText"
    Pop $DirectoryInput
    ${NSD_OnChange} $DirectoryInput DirectoryChanged
    ${NSD_CreateBrowseButton} 79% 18u 21% 14u "浏览…"
    Pop $0
    ${NSD_OnClick} $0 DirectoryBrowse
    ${NSD_CreateLabel} 0 44u 100% 16u "最终安装位置"
    Pop $0
    Call DirectoryResolve
    ${NSD_CreateLabel} 0 62u 100% 32u "$DirectoryDestination"
    Pop $DirectoryPreview
    nsDialogs::Show
  FunctionEnd

  Function DirectoryBrowse
    Pop $0
    ${NSD_GetText} $DirectoryInput $0
    nsDialogs::SelectFolderDialog "选择安装位置" "$0"
    Pop $0
    ${If} $0 != error
      ${NSD_SetText} $DirectoryInput $0
      Push $DirectoryInput
      Call DirectoryChanged
    ${EndIf}
  FunctionEnd

  Function DirectoryChanged
    Pop $0
    ${NSD_GetText} $DirectoryInput $DirectoryInputText
    Call DirectoryResolve
    ${NSD_SetText} $DirectoryPreview $DirectoryDestination
  FunctionEnd

  Function DirectoryResolve
    StrCpy $DirectoryDestination ""
    StrCpy $0 $DirectoryInputText 2
    StrCpy $1 $DirectoryInputText 2 1
    ${If} $0 == "\\"
    ${OrIf} $1 == ":\"
    ${OrIf} $1 == ":/"
      System::Call 'kernel32::GetFullPathNameW(w "$DirectoryInputText", i ${NSIS_MAX_STRLEN}, w .r0, p 0) i.r1'
      ${If} $1 > 0
      ${AndIf} $1 < ${NSIS_MAX_STRLEN}
        StrCpy $DirectoryDestination $0
        StrLen $1 $DirectoryDestination
        StrCpy $0 $DirectoryDestination 1 -1
        ${While} $1 > 3
          ${If} $0 != "\"
            ${ExitWhile}
          ${EndIf}
          StrCpy $DirectoryDestination $DirectoryDestination -1
          IntOp $1 $1 - 1
          StrCpy $0 $DirectoryDestination 1 -1
        ${EndWhile}
        ${If} $DirectoryDestination != ""
        ${AndIf} $DirectoryDestination != $RegisteredDirectory
          ${GetFileName} "$DirectoryDestination" $0
          ${If} $0 != "${PRODUCT_NAME}"
            StrCpy $0 $DirectoryDestination 1 -1
            ${If} $0 == "\"
              StrCpy $DirectoryDestination "$DirectoryDestination${PRODUCT_NAME}"
            ${Else}
              StrCpy $DirectoryDestination "$DirectoryDestination\${PRODUCT_NAME}"
            ${EndIf}
          ${EndIf}
        ${EndIf}
      ${EndIf}
    ${EndIf}
  FunctionEnd

  Function DirectoryLeave
    ${NSD_GetText} $DirectoryInput $DirectoryInputText
    Call DirectoryResolve
    ${If} $DirectoryDestination == ""
      MessageBox MB_ICONEXCLAMATION|MB_OK "请选择一个有效的绝对路径。"
      Abort
    ${EndIf}
    ReadEnvStr $0 "LOCALAPPDATA"
    ${If} $0 == ""
      StrCpy $0 "$LocalAppData"
    ${EndIf}
    ${If} $DirectoryDestination == "$0\${PRODUCT_NAME}"
      MessageBox MB_ICONEXCLAMATION|MB_OK "该目录用于保存设置和数据库。请选择其他程序目录。"
      Abort
    ${EndIf}
    ${If} $RegisteredDirectory != ""
    ${AndIf} $DirectoryDestination != $RegisteredDirectory
      StrLen $1 $RegisteredDirectory
      StrCpy $0 $DirectoryDestination $1
      ${If} $0 == $RegisteredDirectory
        StrCpy $0 $DirectoryDestination 1 $1
        ${If} $0 == "\"
          MessageBox MB_ICONEXCLAMATION|MB_OK "请选择原安装目录之外的位置。"
          Abort
        ${EndIf}
      ${EndIf}
    ${EndIf}
    System::Call 'kernel32::GetFileAttributesW(w "$DirectoryDestination") i.r0'
    ${If} $0 != -1
      IntOp $0 $0 & 0x410
      ${If} $0 != 16
        MessageBox MB_ICONEXCLAMATION|MB_OK "请选择普通文件夹作为安装位置。"
        Abort
      ${EndIf}
      ${If} $DirectoryDestination != $RegisteredDirectory
        FindFirst $0 $1 "$DirectoryDestination\*.*"
        ${While} $1 != ""
          ${If} $1 != "."
          ${AndIf} $1 != ".."
            FindClose $0
            MessageBox MB_ICONEXCLAMATION|MB_OK "最终安装目录已有其他文件，请选择空目录。"
            Abort
          ${EndIf}
          FindNext $0 $1
        ${EndWhile}
        FindClose $0
      ${EndIf}
    ${EndIf}
    Call VerifyPreviousInstallation
    ${If} ${Errors}
      MessageBox MB_ICONEXCLAMATION|MB_OK "无法确认旧安装目录只包含程序文件。请检查并移出需要保留的文件。"
      Abort
    ${EndIf}
    StrCpy $INSTDIR $DirectoryDestination
  FunctionEnd

  Function VerifyPreviousInstallation
    ReadRegStr $RegisteredDirectory HKCU "${INSTALL_REGISTRY_KEY}" InstallLocation
    ReadRegStr $0 HKCU "${UNINSTALL_REGISTRY_KEY}" UninstallString
    ${If} $RegisteredDirectory == ""
    ${AndIf} $0 == ""
      ClearErrors
      Return
    ${EndIf}
    ${If} $RegisteredDirectory == ""
    ${OrIf} $0 != '$\"$RegisteredDirectory\${UNINSTALL_FILENAME}$\" /currentuser'
      SetErrors
      Return
    ${EndIf}
    ReadRegDWORD $0 HKCU "${INSTALL_REGISTRY_KEY}" ManagedUninstall
    ${If} $0 != 1
      ReadRegStr $1 HKCU "${UNINSTALL_REGISTRY_KEY}" DisplayVersion
      InitPluginsDir
      File /oname=$PLUGINSDIR\install-layout.ps1 "${PROJECT_DIR}\install-layout.ps1"
      nsExec::ExecToStack '"$SYSDIR\WindowsPowerShell\v1.0\powershell.exe" -NoProfile -NonInteractive -ExecutionPolicy Bypass -File "$PLUGINSDIR\install-layout.ps1" -InstallRoot "$RegisteredDirectory" -InstalledVersion "$1"'
      Pop $0
      Pop $1
      ${If} $0 != 0
        SetErrors
        Return
      ${EndIf}
    ${EndIf}
    ClearErrors
  FunctionEnd
  !macroend
!else
  !macro customHeader
    Function un.RemovePayloadFailed
      ${IfNot} ${Silent}
        MessageBox MB_ICONEXCLAMATION|MB_OK "部分程序文件无法删除。关闭占用文件的程序后，可以从 Windows 设置重试卸载。"
      ${EndIf}
      SetErrorLevel 2
      Abort
    FunctionEnd
  !macroend
!endif

!macro RemovePayloadFile File
  ${If} ${FileExists} "${File}"
    ClearErrors
    Delete "${File}"
    ${If} ${Errors}
      Call un.RemovePayloadFailed
    ${EndIf}
  ${EndIf}
!macroend

!macro customRemoveFiles
  SetOutPath $TEMP
  !include "${BUILD_RESOURCES_DIR}\uninstall-payload.nsh"
  !insertmacro RemovePayloadFile "$INSTDIR\resources\update-layout.json"
  !insertmacro RemovePayloadFile "$INSTDIR\${UNINSTALL_FILENAME}"
  RMDir "$INSTDIR\resources"
  RMDir "$INSTDIR"
!macroend
