; CortexChat additions to electron-builder's assisted NSIS installer.
;
; electron-builder has no checkbox for the desktop shortcut in the assisted
; installer (its templates only honour createDesktopShortcut true/false), so
; `createDesktopShortcut: false` turns its own shortcut off and this file
; adds an optional one:
;   - a page after the folder choice with a "Create a desktop shortcut"
;     checkbox (ticked by default; on an upgrade it shows whether one exists);
;   - silent installs (/S) create it unless started with --no-desktop-shortcut;
;     a silent upgrade keeps the user's earlier choice;
;   - uninstalling removes it; the uninstall that runs during an upgrade does not.
; Hooks used: customInit, customPageAfterChangeDir, customInstall,
; customUnInstall (electron-builder templates/nsis).

!define CC_DESKTOP_LINK "$DESKTOP\CortexChat.lnk"

!ifndef BUILD_UNINSTALLER
  !include nsDialogs.nsh
  !include LogicLib.nsh
  !include FileFunc.nsh
  Var CcDesktopShortcut
  Var CcDesktopCheckbox
!endif

!macro customInit
!ifndef BUILD_UNINSTALLER
  ; Default: create the shortcut. An existing installation keeps its choice.
  StrCpy $CcDesktopShortcut "1"
  ${GetParameters} $R9
  ClearErrors
  ${GetOptions} $R9 "--updated" $R8
  ${IfNot} ${Errors}
    ${IfNot} ${FileExists} "${CC_DESKTOP_LINK}"
      StrCpy $CcDesktopShortcut "0"
    ${EndIf}
  ${EndIf}
  ClearErrors
  ${GetOptions} $R9 "--no-desktop-shortcut" $R8
  ${IfNot} ${Errors}
    StrCpy $CcDesktopShortcut "0"
  ${EndIf}
  ClearErrors
!endif
!macroend

!macro customPageAfterChangeDir
  Page custom CcShortcutPageCreate CcShortcutPageLeave

  Function CcShortcutPageCreate
    nsDialogs::Create 1018
    Pop $R0
    ${If} $R0 == error
      Abort
    ${EndIf}
    ${If} $LANGUAGE == 1061
      ${NSD_CreateLabel} 0 0 100% 24u "Vali, kas soovid CortexChati avamiseks töölaua otseteed. Start-menüü kirje luuakse alati."
      Pop $R1
      ${NSD_CreateCheckbox} 0 30u 100% 12u "Loo töölauale otsetee"
    ${Else}
      ${NSD_CreateLabel} 0 0 100% 24u "Choose whether to add a desktop shortcut for CortexChat. A Start menu entry is always created."
      Pop $R1
      ${NSD_CreateCheckbox} 0 30u 100% 12u "Create a desktop shortcut"
    ${EndIf}
    Pop $CcDesktopCheckbox
    ${If} $CcDesktopShortcut == "1"
      ${NSD_Check} $CcDesktopCheckbox
    ${EndIf}
    nsDialogs::Show
  FunctionEnd

  Function CcShortcutPageLeave
    ${NSD_GetState} $CcDesktopCheckbox $R0
    ${If} $R0 == ${BST_CHECKED}
      StrCpy $CcDesktopShortcut "1"
    ${Else}
      StrCpy $CcDesktopShortcut "0"
    ${EndIf}
  FunctionEnd
!macroend

!macro customInstall
!ifndef BUILD_UNINSTALLER
  ${If} $CcDesktopShortcut == "1"
    CreateShortCut "${CC_DESKTOP_LINK}" "$INSTDIR\${APP_EXECUTABLE_FILENAME}" "" "$INSTDIR\${APP_EXECUTABLE_FILENAME}" 0
    WinShell::SetLnkAUMI "${CC_DESKTOP_LINK}" "${APP_ID}"
  ${Else}
    Delete "${CC_DESKTOP_LINK}"
  ${EndIf}
  System::Call 'Shell32::SHChangeNotify(i 0x8000000, i 0, i 0, i 0)'
!endif
!macroend

!macro customUnInstall
  ${IfNot} ${isUpdated}
    Delete "${CC_DESKTOP_LINK}"
    System::Call 'Shell32::SHChangeNotify(i 0x8000000, i 0, i 0, i 0)'
  ${EndIf}
!macroend
