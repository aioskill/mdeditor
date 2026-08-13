@echo off
setlocal

rem Start the editor using the directory where this launcher is installed.
rem The caller's current directory remains the workspace root.
python "%~dp0app.py" %*

endlocal
