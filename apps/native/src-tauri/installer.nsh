; Added to Tauri's Windows installer (tauri.conf.json, installerHooks).

; Looptone 0.1.0 kept its server in a program of its own, 164 MB that the app no longer runs.
; Installing over that version would leave it behind.
!macro NSIS_HOOK_POSTINSTALL
  Delete "$INSTDIR\looptone-server.exe"
!macroend
