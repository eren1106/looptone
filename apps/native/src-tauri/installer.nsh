; Added to Tauri's Windows installer (tauri.conf.json, installerHooks).

; Looptone 0.1.0 brought its server, yt-dlp and Deno as programs of their own, 280 MB that the app
; no longer runs. Installing over that version would leave them behind.
!macro NSIS_HOOK_POSTINSTALL
  Delete "$INSTDIR\looptone-server.exe"
  Delete "$INSTDIR\yt-dlp.exe"
  Delete "$INSTDIR\deno.exe"
!macroend
