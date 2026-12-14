@if exist "%~dp0cyclepilot.ts" (
  node --disable-warning=ExperimentalWarning "%~dp0cyclepilot.ts" %*
  exit /b
) else (
  node --disable-warning=ExperimentalWarning "%~dp0cyclepilot.js" %*
  exit /b
)
