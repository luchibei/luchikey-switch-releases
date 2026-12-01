!macro NSIS_HOOK_POSTINSTALL
  Delete "$INSTDIR\portable.ini"
!macroend

!macro NSIS_HOOK_POSTUNINSTALL
  ${If} $UpdateMode <> 1
    DeleteRegValue HKCU "Software\Microsoft\Windows\CurrentVersion\Run" "LuchiKey Switch"
  ${EndIf}
!macroend
