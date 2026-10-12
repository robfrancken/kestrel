@echo off
rem Command-line launcher (CONN-10), installed as resources\bin\<executable>.cmd and put on the user PATH by the
rem installer. Starts <executable>.exe with these arguments, detached from the console; when the app is already
rem running, the new instance hands them to it and quits.
setlocal
rem Editors built on Electron export ELECTRON_RUN_AS_NODE, which would start the app as plain Node.
set "ELECTRON_RUN_AS_NODE="
start "" "%~dp0..\..\%~n0.exe" %*
