; Only move directories in an existing, registered Kernel installation.
; Never erase a prior recovery folder or an unexpected destination.
!ifndef BUILD_UNINSTALLER
!include "LogicLib.nsh"
Var KernelPrevious
Var KernelSaved

!macro KernelRestore DIR TARGET
  ${If} ${FileExists} "$KernelSaved\${DIR}\*.*"
    ClearErrors
    Rename "$KernelSaved\${DIR}" "${TARGET}\${DIR}"
    ${If} ${Errors}
      MessageBox MB_OK|MB_ICONEXCLAMATION "Kernel: ${DIR} remains in $KernelSaved" /SD IDOK
    ${EndIf}
  ${EndIf}
!macroend

!macro KernelRestoreAll TARGET
  ${If} $KernelSaved != ""
    CreateDirectory "${TARGET}"
    !insertmacro KernelRestore "models" "${TARGET}"
    !insertmacro KernelRestore "workspace" "${TARGET}"
    !insertmacro KernelRestore "skills" "${TARGET}"
    !insertmacro KernelRestore "projects" "${TARGET}"
    !insertmacro KernelRestore "data" "${TARGET}"
    RMDir "$KernelSaved"
    StrCpy $KernelSaved ""
  ${EndIf}
!macroend

Function KernelCancel
  !insertmacro KernelRestoreAll "$KernelPrevious"
FunctionEnd
!define MUI_CUSTOMFUNCTION_ABORT KernelCancel

Function .onInstFailed
  Call KernelCancel
FunctionEnd

; The stock installer also uses Quit on several error paths.
Function .onGUIEnd
  Call KernelCancel
FunctionEnd

!macro KernelPreserve DIR
  ${If} ${FileExists} "$KernelPrevious\${DIR}\*.*"
    ClearErrors
    Rename "$KernelPrevious\${DIR}" "$KernelSaved\${DIR}"
    ${If} ${Errors}
      Call KernelCancel
      MessageBox MB_OK|MB_ICONSTOP "Kernel: cannot back up ${DIR}. Close Kernel before updating." /SD IDOK
      SetErrorLevel 2
      Quit
    ${EndIf}
  ${EndIf}
!macroend

!macro KernelBackup
  ${If} $KernelPrevious != ""
  ${AndIf} ${FileExists} "$KernelPrevious\Kernel.exe"
    GetFullPathName $KernelPrevious "$KernelPrevious\."
    ${If} $KernelPrevious == ""
      SetErrorLevel 2
      Quit
    ${EndIf}
    ${If} ${FileExists} "$KernelPrevious.kernel-backup\*.*"
      MessageBox MB_OK|MB_ICONSTOP "Kernel: check existing backup in $KernelPrevious.kernel-backup" /SD IDOK
      SetErrorLevel 2
      Quit
    ${EndIf}
    ClearErrors
    CreateDirectory "$KernelPrevious.kernel-backup"
    ${If} ${Errors}
      SetErrorLevel 2
      Quit
    ${EndIf}
    StrCpy $KernelSaved "$KernelPrevious.kernel-backup"
    !insertmacro KernelPreserve "models"
    !insertmacro KernelPreserve "workspace"
    !insertmacro KernelPreserve "skills"
    !insertmacro KernelPreserve "projects"
    !insertmacro KernelPreserve "data"
  ${EndIf}
!macroend

; .onInit runs twice when the wizard hands off to an elevated instance.
; Only the instance actually installing files may move the previous data.
; This hidden section runs after the wizard and before the old uninstaller.
!macro customHeader
  Section "-KernelPreserveData"
    SectionIn RO
    !ifndef INSTALL_MODE_PER_ALL_USERS
      ${If} ${Silent}
      ${AndIf} $hasPerMachineInstallation == "1"
        ${IfNot} ${UAC_IsAdmin}
          ; The stock install section launches the elevated child.
          Return
        ${EndIf}
        !insertmacro setInstallModePerAllUsers
      ${EndIf}
    !endif
    ReadRegStr $KernelPrevious SHELL_CONTEXT "${INSTALL_REGISTRY_KEY}" InstallLocation
    ${If} $installMode == "all"
      ; An all-user update also removes an existing per-user installation.
      ReadRegStr $0 HKCU "${INSTALL_REGISTRY_KEY}" InstallLocation
      ${If} $0 != ""
      ${AndIf} ${FileExists} "$0\Kernel.exe"
        ${If} $KernelPrevious != ""
        ${AndIf} $KernelPrevious != $0
          MessageBox MB_OK|MB_ICONSTOP "Kernel: two different installations exist. Check $0 and $KernelPrevious before updating." /SD IDOK
          SetErrorLevel 2
          Quit
        ${EndIf}
        StrCpy $KernelPrevious "$0"
      ${EndIf}
    ${EndIf}
    !insertmacro KernelBackup
  SectionEnd
!macroend

!macro customInstall
  !insertmacro KernelRestoreAll "$INSTDIR"
  Delete "$DESKTOP\Forge Local AI.lnk"
  Delete "$DESKTOP\Forge.lnk"
  Delete "$DESKTOP\Kernel.lnk"
  CreateShortcut "$DESKTOP\Kernel.lnk" "$INSTDIR\Kernel.exe" "" "$INSTDIR\Kernel.exe" 0
!macroend
!endif
