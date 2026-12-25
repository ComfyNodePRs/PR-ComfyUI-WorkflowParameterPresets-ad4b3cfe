@echo off
setlocal EnableExtensions EnableDelayedExpansion

set "SCRIPT_DIR=%~dp0"
if "%SCRIPT_DIR:~-1%"=="\" set "SCRIPT_DIR=%SCRIPT_DIR:~0,-1%"
set "PUBLISHER=T:\code\python\repo-publisher\publish_repo.py"
if defined REPO_PUBLISHER set "PUBLISHER=%REPO_PUBLISHER%"
set "CONFIG=%SCRIPT_DIR%\github_publish.json"
set "PAUSE_ON_EXIT=1"
set "FORWARD_ARGS=--progress-every 500"
set "COMMIT_ARGS="

rem VS Code may put a copilot.exe shim on PATH even when the standalone CLI is
rem installed elsewhere. Prefer the real WinGet package so the publisher never
rem invokes a launcher that cannot locate the runtime it is supposed to wrap.
for /d %%D in ("%LOCALAPPDATA%\Microsoft\WinGet\Packages\GitHub.Copilot_*") do (
	if exist "%%~fD\copilot.exe" set "COPILOT_DIR=%%~fD"
)
if not defined COPILOT_DIR if exist "%LOCALAPPDATA%\github-copilot-sdk\cli" (
	for /f "delims=" %%V in ('dir /b /ad /o-n "%LOCALAPPDATA%\github-copilot-sdk\cli" 2^>nul') do (
		if not defined COPILOT_DIR if exist "%LOCALAPPDATA%\github-copilot-sdk\cli\%%V\copilot.exe" set "COPILOT_DIR=%LOCALAPPDATA%\github-copilot-sdk\cli\%%V"
	)
)
if defined COPILOT_DIR set "PATH=%COPILOT_DIR%;%PATH%"

:parse_args
if "%~1"=="" goto args_done
if /I "%~1"=="--no-pause" (
	set "PAUSE_ON_EXIT=0"
	shift
	goto parse_args
)
if /I "%~1"=="--pause" (
	set "PAUSE_ON_EXIT=1"
	shift
	goto parse_args
)
if /I "%~1"=="--copilot" (
	shift
	goto parse_args
)
if /I "%~1"=="--commit-message" (
	if "%~2"=="" (
		echo --commit-message requires a value.
		set "EXIT_CODE=1"
		goto finish
	)
	set "COMMIT_ARGS=--commit-message ^"%~2^""
	shift
	shift
	goto parse_args
)
set "FORWARD_ARGS=!FORWARD_ARGS! %~1"
shift
goto parse_args

:args_done

if not exist "%PUBLISHER%" (
	echo Shared repository publisher not found: "%PUBLISHER%"
	set "EXIT_CODE=1"
	goto finish
)

if not exist "%CONFIG%" (
	echo Publish configuration not found: "%CONFIG%"
	set "EXIT_CODE=1"
	goto finish
)

python "%PUBLISHER%" --config "%CONFIG%" %COMMIT_ARGS% %FORWARD_ARGS%
set "EXIT_CODE=%errorlevel%"

:finish
if not defined EXIT_CODE set "EXIT_CODE=0"
if "%PAUSE_ON_EXIT%"=="0" exit /b %EXIT_CODE%

echo.
if "%EXIT_CODE%"=="0" (
	echo Done. Press any key to close.
) else (
	echo Failed with exit code %EXIT_CODE%. Press any key to close.
)
pause >nul
exit /b %EXIT_CODE%
