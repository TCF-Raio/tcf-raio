@echo off
setlocal DisableDelayedExpansion
set "NODE_OPTIONS="
"%~dp0node.exe" "%~dp0navegador-nativo.mjs" %*
